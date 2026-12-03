import { GlobalResourceRegistry } from 'pixi.js';
import type { BindGroup, RenderBundle } from 'pixi.js';

import { updateView3DMeshes } from '../../scene/utils/updateView3DScene';
import type { View3D } from '../../scene/View3D';
import type { Mesh3DBatch } from '../batcher/Mesh3DBatch';
import { EMPTY_BUFFER_RESOURCE } from '../buffers/emptyBufferResource';
import { cpuSubmissionLimit, resolveCullProducer, transformFrustumToBatch } from '../cull';
import { DrawModeBit } from '../DrawPipe';
import type { DrawPipe, PipeDraw } from '../DrawPipe';
import type { CullResult } from '../render-passes/CullResult';
import type { RenderSession } from '../render-passes/RenderSession';
import { calculateTransparentDistances } from '../render-passes/transparent/transparentSortUtils';
import { produceCpuCompaction, produceVisibilityCompaction } from './cull';
import { getGlobalGpuData } from './shader/globalBitGpu';
import type { View3DPipeGpu } from './View3DPipeGpu';

/**
 * Draws a view's mesh batches on WebGPU
 * @internal
 */
export class MeshPipeGpu implements DrawPipe {
  private readonly _view3d: View3D;
  private readonly _viewPipe: View3DPipeGpu;

  constructor(view3d: View3D, viewPipe: View3DPipeGpu) {
    this._view3d = view3d;
    this._viewPipe = viewPipe;
  }

  /** Re-binds the stores every frame, after the scene update may have grown them */
  public update(): void {
    const view3d = this._view3d;
    const viewPipe = this._viewPipe;
    const pipeBindGroup = getGlobalGpuData(view3d, viewPipe.renderer).pipeBindGroup;

    updateView3DMeshes(view3d, viewPipe);

    pipeBindGroup.setResource(view3d._bonePit.bufferResource, 'uBonePitStorage');
    pipeBindGroup.setResource(viewPipe._morphStoreBuffer.bufferResource, 'uMorphStorage');
    pipeBindGroup.setResource(viewPipe.geometryDataStoreBuffer.bufferResource, 'uGeometryStorage');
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
    const batcher = renderer.material3d.batcher;
    const { passBit, cullResults } = draw;

    for (const batch of view3d._meshBatches) {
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
      });

      gpuData.instanceBuffer.upload(renderables.count);
    }

    const cpuSubmission = cpuSubmissionLimit(draw.mode === DrawModeBit.DEPTH ? 'shadow' : 'forward');
    const boundsBuffer = this._viewPipe.geometryDataStoreBuffer.buffer;
    const planes = draw.cullFrustum.planesData;

    cullResults.removeDetached(view3d);

    for (const batch of view3d._meshBatches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list || list.view.count === 0) continue;

      list.claimDrawBuilt();

      const direct = list.view.count <= cpuSubmission;
      const result = cullResults.ensure(batch, draw.cullIndex);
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
    const batcher = renderer.material3d.batcher;
    const gcNow = renderer.gc.now;
    const { passBit, cameraData, cullResults, cullIndex, cache } = draw;
    const sortByDistance = draw.sort === 'distance';
    const planes = draw.cullFrustum.planesData;
    const boundsBuffer = this._viewPipe.geometryDataStoreBuffer.buffer;
    const cpuSubmission = cpuSubmissionLimit(draw.mode === DrawModeBit.DEPTH ? 'shadow' : 'forward');
    const pipeBindGroup = getGlobalGpuData(view3d, renderer).pipeBindGroup;

    if (!cache) cullResults.removeDetached(view3d);

    let bundleIndex = 0;

    for (const batch of view3d._meshBatches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list) continue;
      const renderables = list.view;

      if (renderables.count === 0) {
        list.claimDrawEmpty();
        if (cache) {
          const result = cullResults.get(batch, cullIndex);
          if (result) {
            result.bundle = null;
            result.claimBundleRecorded(list, cameraData.bindGroup);
          }
        }
        continue;
      }

      const result = cullResults.ensure(batch, cullIndex);

      if (cache) {
        const recorded = result.bundle;

        if (!recorded || result.isBundleStale(list, cameraData.bindGroup) || !encoder.isBundleValid(recorded)) {
          bindBatchStorage(pipeBindGroup, batch, result);
          encoder.beginBundle(
            draw.mode === DrawModeBit.DEPTH
              ? `shadow cascade ${cullIndex} batch ${batch.uid}`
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
          });

          gpuData.instanceBuffer.upload(renderables.count);
        }

        const direct = renderables.count <= cpuSubmission;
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
