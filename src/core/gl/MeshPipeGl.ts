import type { BindGroup } from 'pixi.js';

import { updateView3DMeshes } from '../../scene/utils/updateView3DScene';
import type { View3D } from '../../scene/View3D';
import type { Mesh3DBatch } from '../batcher/Mesh3DBatch';
import type { DrawPipe, PipeDraw } from '../DrawPipe';
import type { DrawList } from '../render-passes/DrawList';
import type { RenderSession } from '../render-passes/RenderSession';
import {
  calculateDistancesFromStore,
  calculateDistancesFromWorldMatrix,
} from '../render-passes/transparent/transparentSortUtils';
import { UINT_EMPTY } from '../textures/DefaultTextures';
import { getGlobalGlData } from './shader/globalBitGl';
import type { View3DPipeGl } from './View3DPipeGl';

/**
 * Draws a view's mesh batches on WebGL
 * @internal
 */
export class MeshPipeGl implements DrawPipe {
  private readonly _view3d: View3D;
  private readonly _viewPipe: View3DPipeGl;

  constructor(view3d: View3D, viewPipe: View3DPipeGl) {
    this._view3d = view3d;
    this._viewPipe = viewPipe;
  }

  /** Re-binds the bone pit and the stores every frame, to pick up a texture that growth replaced */
  public update(): void {
    const view3d = this._view3d;
    const viewPipe = this._viewPipe;
    const pipeBindGroup = getGlobalGlData(view3d, viewPipe.renderer).pipeBindGroup;

    updateView3DMeshes(view3d, viewPipe);

    pipeBindGroup.setResource(view3d._bonePit.texture.source, 'uBonePitTexture');
    pipeBindGroup.setResource(viewPipe._morphStoreBuffer.texture.source, 'uMorphTexture');
    pipeBindGroup.setResource(viewPipe.geometryDataStoreBuffer.texture.source, 'uGeometryTexture');
  }

  /** WebGL builds and culls a batch as it draws it */
  public prepare(): void {}

  /** Binds each batch's store textures from `.texture.source` every frame, which picks up a texture that growth replaced */
  public draw(draw: PipeDraw, session: RenderSession): void {
    const view3d = this._view3d;
    const renderer = this._viewPipe.renderer;
    const batcher = renderer.material3d.batcher;
    const { passBit, cameraData, cullFrustum } = draw;
    const sortByDistance = draw.sort === 'distance';
    const pipeBindGroup = getGlobalGlData(view3d, renderer).pipeBindGroup;

    for (const batch of view3d._meshBatches) {
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list) continue;
      const renderables = list.view;
      if (renderables.count === 0) continue;

      let build: boolean;
      if (sortByDistance) {
        if (batch.isUserBatch) {
          calculateDistancesFromStore(
            renderables,
            cameraData.position,
            batch.storeBuffer.data,
            batch.renderData.worldTransform,
          );
        } else {
          calculateDistancesFromWorldMatrix(renderables, cameraData.position);
        }
        build = list.isDrawStale() || list.isOrderStale();
      } else {
        build = list.nextBuild(view3d._updateTick, !draw.cache);
      }

      if (build) {
        list.claimDrawBuilt();
        batcher.build({
          renderables,
          list: list,
          globalBindGroup: session.globalBindGroup,
          passBit,
        });
      }

      bindBatchStorage(pipeBindGroup, batch, list);
      batcher.draw(renderer, list, batch, cullFrustum, cameraData, pipeBindGroup);
    }
  }
}

/**
 * Binds a batch's store textures before its draws, so no draw reads another batch's stores
 * @internal
 */
export function bindBatchStorage(pipeBindGroup: BindGroup, batch: Mesh3DBatch, list: DrawList): void {
  pipeBindGroup.setResource(batch.storeBuffer.texture.source, 'uMeshStoreTexture');
  if (list.glData.indexTexture) {
    pipeBindGroup.setResource(list.glData.indexTexture.texture.source, 'uRenderInstanceTexture');
  }
  pipeBindGroup.setResource(batch.instanceStoreBuffer?.texture.source ?? UINT_EMPTY.source, 'uInstanceStoreTexture');
}
