import { GlobalResourceRegistry, ShaderOverrides } from 'pixi.js';
import type { BindGroup, RenderBundle, Shader, WebGPURenderer } from 'pixi.js';

import { DrawModeBit } from '../../../core/DrawPipe';
import type { PipeDrawOptions } from '../../../core/DrawPipe';
import type { RenderPass } from '../../../core/render-passes/RenderPass';
import type { RenderSession } from '../../../core/render-passes/RenderSession';
import type { View3D } from '../../../scene/View3D';
import type { Mesh3DBatch } from '../batch/Mesh3DBatch';
import type { Mesh3DData } from '../batch/Mesh3DData';
import { cpuSubmissionLimit, resolveCullProducer, transformFrustumToBatch } from '../cull';
import { calculateTransparentDistances } from '../draw/transparentSortUtils';
import { meshShaderInputs } from '../MeshPipe';
import type { MeshAdaptor, MeshPipe } from '../MeshPipe';
import { createMeshPipeBindGroupGpu, meshShaderBitsGpu, meshPipePluginsGpu } from './bits/meshPipeBitGpu';
import { produceCpuCompaction, produceVisibilityCompaction } from './cull';
import type { CullResult } from './CullResult';
import { CullResults } from './CullResults';
import { EMPTY_BUFFER_RESOURCE } from './emptyBufferResource';

/** Pixi's `getPipelineKey` reads `overrides.id`, so a shader without overrides would key as NaN */
const NO_OVERRIDES = new ShaderOverrides({});

/**
 * The WebGPU adaptor of a view's mesh pipe, which draws its batches; `MeshPipe.update` makes it
 * @internal
 */
export class MeshAdaptorGpu implements MeshAdaptor {
  public readonly bindGroup: BindGroup;

  private readonly _meshPipe: MeshPipe;
  private readonly _view3d: View3D;
  private readonly _renderer: WebGPURenderer;
  private readonly _indirectFirstInstance: boolean;

  /** Last-seen `bufferVersion` of each of the renderer's stores; `-1` makes the first update rebuild the draw data */
  private _lastAtlasBufferVersion = -1;
  private _lastMorphStoreBufferVersion = -1;
  private _lastGeometryStoreBufferVersion = -1;

  /** Last-seen `MeshPipe.batchesDirtyId`, so a frame with the same batch list sweeps no cull results */
  private _lastBatchesDirtyId = -1;

  /** Each pass's cull results by `passUid`, a shaded pass's or a shadow cascade's, until `releasePass` */
  private readonly _culls: Record<number, CullResults | undefined> = Object.create(null);

  constructor(meshPipe: MeshPipe, renderer: WebGPURenderer) {
    this._meshPipe = meshPipe;
    this._view3d = meshPipe.view3d;
    this._renderer = renderer;
    this._indirectFirstInstance = renderer.gpu.device.features.has('indirect-first-instance');
    this.bindGroup = createMeshPipeBindGroupGpu(meshPipe);
  }

  /** The pipeline key of the mesh's entry for the pass, from pixi: the batcher splits its runs on it */
  public computeBatchKey(item: Mesh3DData, bit: number): number {
    const cache = item._passCache[bit];
    return this._renderer.pipeline.getPipelineKey(
      item.geometry,
      cache.shader.gpuProgram,
      cache.state,
      cache.topology,
      cache.shader._overrides ?? NO_OVERRIDES,
    );
  }

  public compilePassShader(
    mesh: Mesh3DData,
    batch: Mesh3DBatch,
    pass: RenderPass,
  ): { shader: Shader; bindsMaterial: boolean } {
    return this._renderer.material3d.compilePassShader(mesh.material, pass, this._view3d, meshShaderBitsGpu(mesh), {
      inputs: meshShaderInputs(mesh),
      bind: false,
      plugins: meshPipePluginsGpu,
      instanceLayout: batch.instanceStoreBuffer?.layout,
    });
  }

  /**
   * A reallocated store rebuilds the draw data, since the cached draws bound the old buffer. Then, when the batch
   * list changed, each pass's cull results drop the batches that left
   */
  public update(): void {
    const { atlasPool, geometryDataStoreBuffer: geometryStore, morphStoreBuffer: morphStore } = this._renderer.mesh3d;
    geometryStore.update();
    atlasPool.update();

    if (
      this._lastAtlasBufferVersion !== atlasPool.bufferVersion ||
      this._lastMorphStoreBufferVersion !== morphStore.bufferVersion ||
      this._lastGeometryStoreBufferVersion !== geometryStore.bufferVersion
    ) {
      this._lastAtlasBufferVersion = atlasPool.bufferVersion;
      this._lastMorphStoreBufferVersion = morphStore.bufferVersion;
      this._lastGeometryStoreBufferVersion = geometryStore.bufferVersion;
      this._meshPipe.invalidateDrawCaches();
    }

    const pipeBindGroup = this.bindGroup;
    pipeBindGroup.setResource(this._meshPipe.bonePit.bufferResource, 'uBonePitStorage');
    pipeBindGroup.setResource(morphStore.bufferResource, 'uMorphStorage');
    pipeBindGroup.setResource(geometryStore.bufferResource, 'uGeometryStorage');

    const batchesDirtyId = this._meshPipe.batchesDirtyId;
    if (this._lastBatchesDirtyId !== batchesDirtyId) {
      this._lastBatchesDirtyId = batchesDirtyId;

      const batches = this._meshPipe.batches;
      const culls = this._culls;
      for (const passUid in culls) culls[passUid]!.removeDetached(batches);
    }
  }

  /** The pass's cull result for `batch`, if it has one; it mints nothing */
  public cullResultFor(passUid: number, batch: Mesh3DBatch): CullResult | undefined {
    return this._culls[passUid]?.get(batch);
  }

  /** Frees the cull results of a pass or a shadow cascade that went away */
  public releasePass(passUid: number): void {
    this._culls[passUid]?.release();
    delete this._culls[passUid];
  }

  /**
   * Rebuilds a cached pass's stale draw data, then culls it, so the cull compute runs before the draws. It claims
   * each list before the cull, so the other passes on the bit reuse it rather than rebuild it. Only `'off'` may
   * skip a frame; the frustum producers can't, as the camera has no change signal.
   */
  public prepare(options: PipeDrawOptions, session: RenderSession): void {
    if (!options.cacheable) return;

    const view3d = this._view3d;
    const renderer = this._renderer;
    const batcher = this._renderer.mesh3d.batcher;
    const passBit = options.passBit;
    const cullResults = (this._culls[options.passUid] ??= new CullResults());
    const cpuSubmission = cpuSubmissionLimit(options.mode === DrawModeBit.DEPTH ? 'shadow' : 'shaded');
    const boundsBuffer = this._renderer.mesh3d.geometryDataStoreBuffer.buffer;
    const planes = options.cullFrustum.planesData;

    for (const batch of this._meshPipe.batches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list) continue;
      const renderables = list.view;
      if (renderables.count === 0) continue;

      if (list.nextBuild(view3d._updateTick)) {
        const gpuData = list.gpuData;
        gpuData.instanceBuffer.populateIds(renderables);

        batcher.build({
          renderables,
          globalBindGroup: session.globalBindGroup,
          commandList: list.commandList,
          drawData: list.drawData,
          passBit,
          batch,
          view3d,
        });

        gpuData.instanceBuffer.upload(renderables.count);
      }

      list.claimDrawBuilt();

      const direct = renderables.count <= cpuSubmission;
      this._checkIndirect(direct);
      const result = cullResults.ensure(batch);
      result.sync(list, direct);

      const producer = resolveCullProducer(batch, !direct);
      if (producer === 'off') {
        produceVisibilityCompaction(renderer.compute3d, list, batch, boundsBuffer, result);
        continue;
      }
      if (producer === 'cpu') {
        produceCpuCompaction(list, batch, planes, result);
        continue;
      }

      const batchPlanes = transformFrustumToBatch(planes, batch.storeBuffer.data);
      renderer.compute3d.dispatch(
        result.indirectDrawData.drawCallsBuffer,
        list.gpuData.instanceBuffer.buffer,
        result.survivors.buffer,
        batch.storeBuffer.buffer,
        boundsBuffer,
        batchPlanes,
        list.commandList.count,
        renderables.count,
      );
    }
  }

  /**
   * Replays the valid bundles in one `executeBundle` after the walk, since WebGPU resets the pass state after each
   * call. An uncached pass binds each batch's storage every frame, rebuilt or not.
   */
  public draw(options: PipeDrawOptions, session: RenderSession): void {
    const view3d = this._view3d;
    const renderer = this._renderer;
    const encoder = renderer.encoder;
    const batcher = this._renderer.mesh3d.batcher;
    const gcNow = renderer.gc.now;
    const { passBit, cameraData, cacheable } = options;
    const cullResults = (this._culls[options.passUid] ??= new CullResults());
    const sortByDistance = options.sort === 'distance';
    const planes = options.cullFrustum.planesData;
    const boundsBuffer = this._renderer.mesh3d.geometryDataStoreBuffer.buffer;
    const cpuSubmission = cpuSubmissionLimit(options.mode === DrawModeBit.DEPTH ? 'shadow' : 'shaded');
    const pipeBindGroup = this.bindGroup;

    let bundleIndex = 0;

    for (const batch of this._meshPipe.batches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list) continue;
      const renderables = list.view;

      if (renderables.count === 0) {
        list.claimDrawEmpty();
        if (cacheable) {
          const result = cullResults.get(batch);
          if (result) {
            result.bundle = null;
            result.claimBundleRecorded(list, cameraData.bindGroup);
          }
        }
        continue;
      }

      const result = cullResults.ensure(batch);

      if (cacheable) {
        const recorded = result.bundle;

        if (!recorded || result.isBundleStale(list, cameraData.bindGroup) || !encoder.isBundleValid(recorded)) {
          bindBatchStorage(pipeBindGroup, batch, result);
          encoder.beginBundle(
            options.mode === DrawModeBit.DEPTH
              ? `shadow cascade batch ${batch.uid}`
              : `view3d pass ${passBit} batch ${batch.uid}`,
          );
          if (result.direct) {
            list.commandList.replayDirect(encoder, result.indirectDrawData, cameraData, pipeBindGroup);
          } else {
            list.commandList.replay(
              encoder,
              renderer.buffer,
              result.indirectDrawData,
              cameraData,
              pipeBindGroup,
              0,
              list.commandList.bodyCount,
            );
          }
          result.bundle = encoder.endBundle();
          result.claimBundleRecorded(list, cameraData.bindGroup);
        }
      } else {
        let rebuild = true;
        if (sortByDistance) {
          calculateTransparentDistances(renderables, batch.storeBuffer.data, cameraData.position);
          rebuild = list.isDrawStale() || list.isOrderStale();
        } else {
          list.nextBuild(view3d._updateTick, true);
        }
        const gpuData = list.gpuData;

        if (rebuild) {
          gpuData.instanceBuffer.populateIds(renderables);

          batcher.build({
            renderables,
            globalBindGroup: session.globalBindGroup,
            commandList: list.commandList,
            drawData: list.drawData,
            passBit,
            batch,
            view3d,
          });

          gpuData.instanceBuffer.upload(renderables.count);
        }

        const direct = renderables.count <= cpuSubmission;
        this._checkIndirect(direct);
        result.sync(list, direct);

        bindBatchStorage(pipeBindGroup, batch, result);

        const producer = resolveCullProducer(batch, !sortByDistance && !direct);
        if (producer === 'gpu') {
          const batchPlanes = transformFrustumToBatch(planes, batch.storeBuffer.data);
          renderer.compute3d.dispatch(
            result.indirectDrawData.drawCallsBuffer,
            gpuData.instanceBuffer.buffer,
            result.survivors.buffer,
            batch.storeBuffer.buffer,
            boundsBuffer,
            batchPlanes,
            list.commandList.count,
            list.view.count,
          );
        } else {
          produceCpuCompaction(list, batch, producer === 'cpu' ? planes : null, result);
        }
      }

      list.claimDrawBuilt();

      if (cacheable) {
        const commandList = list.commandList;
        commandList.touch(gcNow);
        bundleRun[bundleIndex++] = result.bundle!;
        if (!result.direct && commandList.count > commandList.bodyCount) {
          bindBatchStorage(pipeBindGroup, batch, result);
          commandList.replay(
            encoder,
            renderer.buffer,
            result.indirectDrawData,
            cameraData,
            pipeBindGroup,
            commandList.bodyCount,
          );
        }
      } else if (result.direct) {
        list.commandList.replayDirect(encoder, result.indirectDrawData, cameraData, pipeBindGroup);
      } else {
        list.commandList.replay(encoder, renderer.buffer, result.indirectDrawData, cameraData, pipeBindGroup);
      }
    }

    if (bundleIndex > 0) {
      encoder.executeBundle(bundleRun);
      bundleRun.length = 0;
    }
  }

  public destroy(): void {
    this.bindGroup.destroy();
    for (const passUid in this._culls) this._culls[passUid]!.release();
    (this._culls as Record<number, CullResults | undefined> | null) = null;
  }

  /** Only a mesh batch's indirect draw needs `indirect-first-instance`, so a view that draws no mesh runs without it */
  private _checkIndirect(direct: boolean): void {
    if (direct || this._indirectFirstInstance) return;

    throw new Error(
      "@pixi/3d draws meshes with the WebGPU 'indirect-first-instance' feature, which this device doesn't have.",
    );
  }
}

/**
 * Binds the empty buffer for a batch with no instance store, so no draw reads another batch's store, and the store
 * itself as its previous copy while it keeps none, which reads as no motion
 */
function bindBatchStorage(pipeBindGroup: BindGroup, batch: Mesh3DBatch, result: CullResult): void {
  const store = batch.storeBuffer;

  pipeBindGroup.setResource(store.bufferResource, 'uRenderableStorage');
  pipeBindGroup.setResource((store.previous ?? store).bufferResource, 'uPreviousRenderableStorage');
  pipeBindGroup.setResource(result.survivors.bufferResource, 'uRenderableInstanceStorage');
  pipeBindGroup.setResource(batch.instanceStoreBuffer?.bufferResource ?? EMPTY_BUFFER_RESOURCE, 'uInstanceStorage');
}

/** Emptied after each replay, since a bundle held between calls pins every resource it recorded */
const bundleRun: RenderBundle[] = [];
GlobalResourceRegistry.register({
  clear: () => {
    bundleRun.length = 0;
  },
});
