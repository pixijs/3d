import { GlobalResourceRegistry, ShaderOverrides } from 'pixi.js';
import type { BindGroup, RenderBundle, Shader, WebGPURenderer } from 'pixi.js';

import type { View3D } from '../../scene/View3D';
import type { Mesh3DBatch } from '../batcher/Mesh3DBatch';
import type { Mesh3DData } from '../batcher/Mesh3DData';
import { EMPTY_BUFFER_RESOURCE } from '../buffers/emptyBufferResource';
import { cpuSubmissionLimit, resolveCullProducer, transformFrustumToBatch } from '../cull';
import { DrawModeBit } from '../DrawPipe';
import type { PipeDrawOptions } from '../DrawPipe';
import { meshShaderInputs } from '../MeshPipe';
import type { MeshPipe, MeshPipeBackend } from '../MeshPipe';
import type { CullResult } from '../render-passes/CullResult';
import { CullResults } from '../render-passes/CullResults';
import type { RenderPass } from '../render-passes/RenderPass';
import type { RenderSession } from '../render-passes/RenderSession';
import { calculateTransparentDistances } from '../render-passes/transparent/transparentSortUtils';
import type { ShaderDescriptor } from '../shader/ShaderDescriptor';
import { produceCpuCompaction, produceVisibilityCompaction } from './cull';
import type { MeshPipeSharedGpu } from './MeshPipeSharedGpu';
import {
  createMeshPipeBindGroupGpu,
  meshPipeBitsGpu,
  meshPipePluginsGpu,
  meshPipeTrailingBitsGpu,
} from './shader/meshPipeBitGpu';

/** Pixi's `getPipelineKey` reads `overrides.id`, so a shader without overrides would key as NaN */
const NO_OVERRIDES = new ShaderOverrides({});

/**
 * The WebGPU half of a view's mesh pipe, which draws its batches; `MeshPipe.update` makes it
 * @internal
 */
export class MeshPipeGpu implements MeshPipeBackend {
  public readonly bindGroup: BindGroup;

  public readonly shared: MeshPipeSharedGpu;

  private readonly _meshPipe: MeshPipe;
  private readonly _view3d: View3D;
  private readonly _renderer: WebGPURenderer;
  private readonly _indirectFirstInstance: boolean;

  /** Last-seen `bufferVersion` of each shared store; `-1` makes the first update rebuild the draw data */
  private _lastAtlasBufferVersion = -1;
  private _lastMorphStoreBufferVersion = -1;
  private _lastGeometryStoreBufferVersion = -1;

  /** Each pass's cull results by `passUid`, a shaded pass's or a shadow cascade's, until `releasePass` */
  private readonly _culls: Record<number, CullResults | undefined> = Object.create(null);

  constructor(meshPipe: MeshPipe, renderer: WebGPURenderer, shared: MeshPipeSharedGpu) {
    this._meshPipe = meshPipe;
    this._view3d = meshPipe.view3d;
    this._renderer = renderer;
    this.shared = shared;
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
    ownDescriptor: ShaderDescriptor | undefined,
  ): { shader: Shader; bindsMaterial: boolean } {
    const material3d = this._renderer.material3d;
    const material = mesh.material;
    const descriptor =
      ownDescriptor && ownDescriptor.template
        ? ownDescriptor
        : material3d._passShaderDescriptor(material, pass, this._view3d, ownDescriptor, meshShaderInputs(mesh));

    return material3d.compileShader(
      meshPipeBitsGpu,
      descriptor,
      material,
      meshPipeTrailingBitsGpu(mesh),
      meshPipePluginsGpu,
      batch.instanceStoreBuffer?.layout,
    );
  }

  /** Call after the mesh pipe has built the mesh's entry for `pass` this frame */
  public ensureMergedShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass): Shader {
    const view3d = this._view3d;
    const material3d = this._renderer.material3d;
    const cache = mesh._passCache[pass.bit];
    if (cache.mergedShader) return cache.mergedShader;

    const materialEntry = mesh.material._passes[pass.bit];
    const passEntry = pass.descriptor;
    const ownDescriptor =
      (materialEntry && materialEntry.shaderDescriptor) || (passEntry && passEntry.shaderDescriptor);

    const descriptor =
      ownDescriptor && ownDescriptor.template
        ? ownDescriptor
        : material3d._passShaderDescriptor(mesh.material, pass, view3d, ownDescriptor, meshShaderInputs(mesh));
    cache.mergedShader = material3d.compileShader(
      meshPipeBitsGpu,
      descriptor,
      mesh.material,
      meshPipeTrailingBitsGpu(mesh),
      meshPipePluginsGpu,
      batch.instanceStoreBuffer?.layout,
      'merged',
    ).shader;

    return cache.mergedShader;
  }

  /**
   * A reallocated store rebuilds the draw data, since the cached draws bound the old buffer. Then each pass's cull
   * results drop the batches that left
   */
  public update(): void {
    const { atlasPool, geometryDataStoreBuffer: geometryStore, morphStoreBuffer: morphStore } = this.shared;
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

    const culls = this._culls;
    for (const passUid in culls) culls[passUid]!.removeDetached(this._meshPipe);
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
  public prepare(draw: PipeDrawOptions, session: RenderSession): void {
    if (!draw.cache) return;

    const view3d = this._view3d;
    const renderer = this._renderer;
    const batcher = this.shared.batcher;
    const passBit = draw.passBit;
    const cullResults = (this._culls[draw.passUid] ??= new CullResults());

    for (const batch of this._meshPipe.batches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list) continue;
      const renderables = list.view;
      if (renderables.count === 0) continue;

      if (!list.nextBuild(view3d._updateTick)) continue;

      const gpuData = list.gpuData;
      gpuData.instanceBuffer.populateIds(renderables);

      batcher.render({
        renderables,
        globalBindGroup: session.globalBindGroup,
        commandList: list.commandList,
        drawData: list.drawData,
        passBit,
        batch,
        view3d,
        meshPipe: this,
      });

      gpuData.instanceBuffer.upload(renderables.count);
    }

    const cpuSubmission = cpuSubmissionLimit(draw.mode === DrawModeBit.DEPTH ? 'shadow' : 'forward');
    const boundsBuffer = this.shared.geometryDataStoreBuffer.buffer;
    const planes = draw.cullFrustum.planesData;

    for (const batch of this._meshPipe.batches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list || list.view.count === 0) continue;

      list.claimDrawBuilt();

      const direct = list.view.count <= cpuSubmission;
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
        list.view.count,
      );
    }
  }

  /**
   * Replays the valid bundles in one `executeBundle` after the walk, since WebGPU resets the pass state after each
   * call. An uncached pass binds each batch's storage every frame, rebuilt or not.
   */
  public draw(draw: PipeDrawOptions, session: RenderSession): void {
    const view3d = this._view3d;
    const renderer = this._renderer;
    const encoder = renderer.encoder;
    const batcher = this.shared.batcher;
    const gcNow = renderer.gc.now;
    const { passBit, cameraData, cache } = draw;
    const cullResults = (this._culls[draw.passUid] ??= new CullResults());
    const sortByDistance = draw.sort === 'distance';
    const planes = draw.cullFrustum.planesData;
    const boundsBuffer = this.shared.geometryDataStoreBuffer.buffer;
    const cpuSubmission = cpuSubmissionLimit(draw.mode === DrawModeBit.DEPTH ? 'shadow' : 'forward');
    const pipeBindGroup = this.bindGroup;

    let bundleIndex = 0;

    for (const batch of this._meshPipe.batches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list) continue;
      const renderables = list.view;

      if (renderables.count === 0) {
        list.claimDrawEmpty();
        if (cache) {
          const result = cullResults.get(batch);
          if (result) {
            result.bundle = null;
            result.claimBundleRecorded(list, cameraData.bindGroup);
          }
        }
        continue;
      }

      const result = cullResults.ensure(batch);

      if (cache) {
        const recorded = result.bundle;

        if (!recorded || result.isBundleStale(list, cameraData.bindGroup) || !encoder.isBundleValid(recorded)) {
          bindBatchStorage(pipeBindGroup, batch, result);
          encoder.beginBundle(
            draw.mode === DrawModeBit.DEPTH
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

          batcher.render({
            renderables,
            globalBindGroup: session.globalBindGroup,
            commandList: list.commandList,
            drawData: list.drawData,
            passBit,
            batch,
            view3d,
            meshPipe: this,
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

      if (cache) {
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

/** Binds the empty buffer for a batch with no instance store, so no draw reads another batch's store */
function bindBatchStorage(pipeBindGroup: BindGroup, batch: Mesh3DBatch, result: CullResult): void {
  pipeBindGroup.setResource(batch.storeBuffer.bufferResource, 'uRenderableStorage');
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
