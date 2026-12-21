import type { BindGroup, Shader, WebGLRenderer } from 'pixi.js';

import type { PipeDrawOptions } from '../../../core/DrawPipe';
import type { RenderPass } from '../../../core/render-passes/RenderPass';
import type { RenderSession } from '../../../core/render-passes/RenderSession';
import { UINT_EMPTY } from '../../../core/textures/DefaultTextures';
import type { View3D } from '../../../scene/View3D';
import type { Mesh3DBatch } from '../batch/Mesh3DBatch';
import type { Mesh3DData } from '../batch/Mesh3DData';
import type { DrawList } from '../draw/DrawList';
import { calculateDistancesFromStore, calculateTransparentDistances } from '../draw/transparentSortUtils';
import { meshShaderInputs } from '../MeshPipe';
import type { MeshAdaptor, MeshPipe } from '../MeshPipe';
import { createMeshPipeBindGroupGl, meshShaderBitsGl, meshPipePluginsGl } from './bits/meshPipeBitGl';
import { materialRowBitGl } from './bits/meshPipeVertexBitGl';
import { packGlBatchKey } from './packGlBatchKey';

/**
 * The WebGL adaptor of a view's mesh pipe, which draws its batches; `MeshPipe.update` makes it
 * @internal
 */
export class MeshAdaptorGl implements MeshAdaptor {
  public readonly bindGroup: BindGroup;

  private readonly _meshPipe: MeshPipe;
  private readonly _view3d: View3D;
  private readonly _renderer: WebGLRenderer;

  /** Last-seen `bufferVersion` of the atlas pool and the morph store; `-1` makes the first update rebuild the draw data */
  private _lastAtlasBufferVersion = -1;
  private _lastMorphStoreBufferVersion = -1;

  constructor(meshPipe: MeshPipe, renderer: WebGLRenderer) {
    this._meshPipe = meshPipe;
    this._view3d = meshPipe.view3d;
    this._renderer = renderer;
    this.bindGroup = createMeshPipeBindGroupGl(renderer.mesh3d.batcher);
  }

  /** The shader, state and topology of the mesh's entry for the pass, packed: the batcher splits its runs on it */
  public computeBatchKey(item: Mesh3DData, bit: number): number {
    const cache = item._passCache[bit];

    return packGlBatchKey(cache.shader.uid, cache.state, cache.topology);
  }

  public compilePassShader(
    mesh: Mesh3DData,
    batch: Mesh3DBatch,
    pass: RenderPass,
  ): { shader: Shader; bindsMaterial: boolean } {
    return this._renderer.material3d.compilePassShader(mesh.material, pass, this._view3d, meshShaderBitsGl(mesh), {
      inputs: meshShaderInputs(mesh),
      bind: false,
      plugins: meshPipePluginsGl,
      instanceLayout: batch.instanceStoreBuffer?.layout,
      materialRowBitGl,
    });
  }

  /**
   * A reallocated atlas or morph store rebuilds the draw data; a grown geometry store needs no rebuild, since this
   * re-binds its texture every frame, as it does the bone pit's
   */
  public update(): void {
    const { atlasPool, geometryDataStoreBuffer: geometryStore, morphStoreBuffer: morphStore } = this._renderer.mesh3d;
    atlasPool.update();
    geometryStore.update();

    if (
      this._lastAtlasBufferVersion !== atlasPool.bufferVersion ||
      this._lastMorphStoreBufferVersion !== morphStore.bufferVersion
    ) {
      this._lastAtlasBufferVersion = atlasPool.bufferVersion;
      this._lastMorphStoreBufferVersion = morphStore.bufferVersion;
      this._meshPipe.invalidateDrawCaches();
    }

    const pipeBindGroup = this.bindGroup;
    pipeBindGroup.setResource(this._meshPipe.bonePit.texture.source, 'uBonePitTexture');
    pipeBindGroup.setResource(morphStore.texture.source, 'uMorphTexture');
    pipeBindGroup.setResource(geometryStore.texture.source, 'uGeometryTexture');
  }

  /** Binds each batch's store textures from `.texture.source` every frame, which picks up a texture that growth replaced */
  public draw(options: PipeDrawOptions, session: RenderSession): void {
    const view3d = this._view3d;
    const renderer = this._renderer;
    const batcher = this._renderer.mesh3d.batcher;
    const { passBit, cameraData, cullFrustum } = options;
    const sortByDistance = options.sort === 'distance';
    const pipeBindGroup = this.bindGroup;

    for (const batch of this._meshPipe.batches) {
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
          calculateTransparentDistances(renderables, batch.storeBuffer.data, cameraData.position);
        }
        build = list.isDrawStale() || list.isOrderStale();
      } else {
        build = list.nextBuild(view3d._updateTick, !options.cacheable);
      }

      if (build) {
        list.claimDrawBuilt();
        batcher.build({
          renderables,
          list: list,
          globalBindGroup: session.globalBindGroup,
          passBit,
          batch,
          view3d,
        });
      }

      bindBatchStorage(pipeBindGroup, batch, list);
      batcher.draw(renderer, list, batch, cullFrustum, cameraData, pipeBindGroup);
    }
  }

  public destroy(): void {
    this.bindGroup.destroy();
  }
}

/** Binds a batch's store textures before its draws, so no draw reads another batch's stores */
function bindBatchStorage(pipeBindGroup: BindGroup, batch: Mesh3DBatch, list: DrawList): void {
  const store = batch.storeBuffer;

  pipeBindGroup.setResource(store.texture.source, 'uMeshStoreTexture');
  pipeBindGroup.setResource((store.previous ?? store).texture.source, 'uPreviousMeshStoreTexture');
  if (list.glData.indexTexture) {
    pipeBindGroup.setResource(list.glData.indexTexture.texture.source, 'uRenderInstanceTexture');
  }
  pipeBindGroup.setResource(batch.instanceStoreBuffer?.texture.source ?? UINT_EMPTY.source, 'uInstanceStoreTexture');
}
