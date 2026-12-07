import { GlobalResourceRegistry, ShaderOverrides } from 'pixi.js';
import type { BindGroup, RenderBundle, Shader } from 'pixi.js';

import type { View3D } from '../../scene/View3D';
import type { Mesh3DBatch } from '../batcher/Mesh3DBatch';
import { MeshPassCache } from '../batcher/Mesh3DData';
import type { Mesh3DData } from '../batcher/Mesh3DData';
import { EMPTY_BUFFER_RESOURCE } from '../buffers/emptyBufferResource';
import { cpuSubmissionLimit, resolveCullProducer, transformFrustumToBatch } from '../cull';
import { DrawModeBit } from '../DrawPipe';
import type { PipeDraw } from '../DrawPipe';
import { meshShaderInputs } from '../MeshPipe';
import type { MeshPipe, MeshPipeBackend } from '../MeshPipe';
import type { CullResult } from '../render-passes/CullResult';
import { CullResults } from '../render-passes/CullResults';
import { RenderPassBit } from '../render-passes/RenderPass';
import type { RenderPass } from '../render-passes/RenderPass';
import type { RenderSession } from '../render-passes/RenderSession';
import { calculateTransparentDistances } from '../render-passes/transparent/transparentSortUtils';
import { produceCpuCompaction, produceVisibilityCompaction } from './cull';
import type { MeshPipeSharedGpu } from './MeshPipeSharedGpu';
import {
  createMeshPipeBindGroupGpu,
  meshPipeBitsGpu,
  meshPipePluginsGpu,
  meshPipeTrailingBitsGpu,
} from './shader/meshPipeBitGpu';
import type { View3DPipeGpu } from './View3DPipeGpu';

/** Pixi's `getPipelineKey` reads `overrides.id`, so a shader without overrides would key as NaN */
const NO_OVERRIDES = new ShaderOverrides({});

/** Frames an owner's cull results outlive its last draw, as grass keeps its per-camera culls */
const IDLE_FRAMES = 120;

/**
 * The WebGPU half of a view's mesh pipe, which draws its batches; `MeshPipe.update` makes it
 * @internal
 */
export class MeshPipeGpu implements MeshPipeBackend {
  public readonly bindGroup: BindGroup;

  public readonly shared: MeshPipeSharedGpu;

  private readonly _meshPipe: MeshPipe;
  private readonly _view3d: View3D;
  private readonly _viewPipe: View3DPipeGpu;
  private readonly _indirectFirstInstance: boolean;

  /** Last-seen `bufferVersion` of each shared store; `-1` makes the first update rebuild the draw data */
  private _lastAtlasBufferVersion = -1;
  private _lastMorphStoreBufferVersion = -1;
  private _lastGeometryStoreBufferVersion = -1;

  /** Each draw owner's cull results: a forward pass's, or a shadow cascade's */
  private readonly _culls = new Map<object, CullResults>();
  private _frame = 0;
  private readonly _sweepCulls = (results: CullResults, owner: object): void => {
    if (this._frame - results.usedFrame > IDLE_FRAMES) {
      results.release();
      this._culls.delete(owner);
      return;
    }
    results.removeDetached(this._meshPipe);
  };

  constructor(meshPipe: MeshPipe, viewPipe: View3DPipeGpu, shared: MeshPipeSharedGpu) {
    this._meshPipe = meshPipe;
    this._view3d = meshPipe.view3d;
    this._viewPipe = viewPipe;
    this.shared = shared;
    this._indirectFirstInstance = viewPipe.renderer.gpu.device.features.has('indirect-first-instance');
    this.bindGroup = createMeshPipeBindGroupGpu(meshPipe);
  }

  /** The pipeline key of the mesh's entry for the pass, from pixi: the batcher splits its runs on it */
  public computeBatchKey(item: Mesh3DData, bit: number): number {
    const cache = item._passCache[bit];
    return this._viewPipe.renderer.pipeline.getPipelineKey(
      item.geometry,
      cache.shader.gpuProgram,
      cache.state,
      cache.topology,
      cache.shader._overrides ?? NO_OVERRIDES,
    );
  }

  /**
   * Writes the mesh's shader, state and topology for `pass` into its pass entry, in place, since
   * other code holds the entry; it drops the merged shader, which `ensureMergedShader` rebuilds
   */
  public ensurePassShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass): void {
    const view3d = this._view3d;
    const material3d = this._viewPipe.renderer.material3d;
    const bit = pass.bit;
    const material = mesh.material;
    const materialEntry = material._passes[bit];
    const ownDescriptor =
      (materialEntry && materialEntry.shaderDescriptor) || (pass.descriptor && pass.descriptor.shaderDescriptor);
    const level = pass.level;
    const drawsAsPass = !!level || !!ownDescriptor;

    if (!drawsAsPass && bit !== (material._passBit & RenderPassBit.MATERIAL_PASS_MASK)) return;

    const passEntry = drawsAsPass ? pass.descriptor : undefined;
    const state = (materialEntry && materialEntry.state) || (passEntry && passEntry.state) || material.state;
    const topology =
      (materialEntry && materialEntry.topology) ||
      (passEntry && passEntry.topology) ||
      material.topology ||
      mesh.geometry.topology;
    const viewShaderVersion = this._meshPipe.shaderVersion;
    const cache = mesh._passCache[bit];

    if (cache && !cache.isStaleFor(mesh, viewShaderVersion)) {
      cache.state = state;
      cache.topology = topology;

      return;
    }

    if (ownDescriptor && !level && !ownDescriptor.template) {
      throw new Error(
        `[MaterialSystemGpu] The '${pass.name}' pass draws ${material.constructor.name} with a shader that has no ` +
          "template. Give the pass a `level`, such as 'shape', to draw it with the material's own bits, or " +
          'give the shader a template of its own.',
      );
    }

    const descriptor =
      ownDescriptor && ownDescriptor.template
        ? ownDescriptor
        : material3d._passShaderDescriptor(material, pass, view3d, ownDescriptor, meshShaderInputs(mesh));
    const { shader, bindsMaterial } = material3d.compileShader(
      meshPipeBitsGpu,
      descriptor,
      material,
      meshPipeTrailingBitsGpu(mesh),
      meshPipePluginsGpu,
      batch.instanceStoreBuffer?.layout,
    );

    if (cache) {
      cache.shader = shader;
      cache.mergedShader = null;
      cache.state = state;
      cache.topology = topology;
      cache.bindsMaterial = bindsMaterial;
      cache.claimBuiltFrom(mesh, viewShaderVersion);
    } else {
      (mesh._passCache[bit] = new MeshPassCache(shader, state, topology, bindsMaterial)).claimBuiltFrom(
        mesh,
        viewShaderVersion,
      );
    }
  }

  /** Call after `ensurePassShader` has built the mesh's entry for `pass` this frame */
  public ensureMergedShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass): Shader {
    const view3d = this._view3d;
    const material3d = this._viewPipe.renderer.material3d;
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
   * A reallocated store rebuilds the draw data, since the cached draws bound the old buffer. Then each owner's cull
   * results drop the batches that left, and an owner unused for {@link IDLE_FRAMES} frames loses its results
   */
  public update(): void {
    const { atlasPool, geometryDataStoreBuffer: geometryStore, _morphStoreBuffer: morphStore } = this.shared;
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

    this._frame++;
    this._culls.forEach(this._sweepCulls);
  }

  /** The owner's cull result for `batch`, if it has one; it mints nothing, and leaves the owner's idle count alone */
  public cullResultFor(owner: object, batch: Mesh3DBatch): CullResult | undefined {
    return this._culls.get(owner)?.get(batch);
  }

  /**
   * Rebuilds a cached pass's stale draw data, then culls it, so the cull compute runs before the draws. It claims
   * each list before the cull, so the other passes on the bit reuse it rather than rebuild it. Only `'off'` may
   * skip a frame; the frustum producers can't, as the camera has no change signal.
   */
  public prepare(draw: PipeDraw, session: RenderSession): void {
    if (!draw.cache) return;

    const view3d = this._view3d;
    const renderer = this._viewPipe.renderer;
    const batcher = this.shared.batcher;
    const passBit = draw.passBit;
    const cullResults = this._cullResultsFor(draw.owner);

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
  public draw(draw: PipeDraw, session: RenderSession): void {
    const view3d = this._view3d;
    const renderer = this._viewPipe.renderer;
    const encoder = renderer.encoder;
    const batcher = this.shared.batcher;
    const gcNow = renderer.gc.now;
    const { passBit, cameraData, cache } = draw;
    const cullResults = this._cullResultsFor(draw.owner);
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
    for (const results of this._culls.values()) results.release();
    (this._culls as Map<object, CullResults> | null) = null;
  }

  /** Marks the owner used this frame, so the sweep in `update` keeps its results */
  private _cullResultsFor(owner: object): CullResults {
    let results = this._culls.get(owner);
    if (!results) this._culls.set(owner, (results = new CullResults()));
    results.usedFrame = this._frame;
    return results;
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
