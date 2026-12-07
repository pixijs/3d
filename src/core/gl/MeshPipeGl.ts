import type { BindGroup } from 'pixi.js';

import type { View3D } from '../../scene/View3D';
import type { Mesh3DBatch } from '../batcher/Mesh3DBatch';
import { MeshPassCache } from '../batcher/Mesh3DData';
import type { Mesh3DData } from '../batcher/Mesh3DData';
import type { PipeDraw } from '../DrawPipe';
import { meshShaderInputs } from '../MeshPipe';
import type { MeshPipe, MeshPipeBackend } from '../MeshPipe';
import type { DrawList } from '../render-passes/DrawList';
import { RenderPassBit } from '../render-passes/RenderPass';
import type { RenderPass } from '../render-passes/RenderPass';
import type { RenderSession } from '../render-passes/RenderSession';
import {
  calculateDistancesFromStore,
  calculateDistancesFromWorldMatrix,
} from '../render-passes/transparent/transparentSortUtils';
import { instanceFetchMaterialBitGl } from '../shader/bits/instanceFetchBitGl';
import { UINT_EMPTY } from '../textures/DefaultTextures';
import type { MeshPipeSharedGl } from './MeshPipeSharedGl';
import {
  createMeshPipeBindGroupGl,
  meshPipeBitsGl,
  meshPipePluginsGl,
  meshPipeTrailingBitsGl,
} from './shader/meshPipeBitGl';
import { packGlBatchKey } from './shader/packGlBatchKey';
import type { View3DPipeGl } from './View3DPipeGl';

/**
 * The WebGL half of a view's mesh pipe, which draws its batches; `MeshPipe.update` makes it
 * @internal
 */
export class MeshPipeGl implements MeshPipeBackend {
  public readonly bindGroup: BindGroup;

  public readonly shared: MeshPipeSharedGl;

  private readonly _meshPipe: MeshPipe;
  private readonly _view3d: View3D;
  private readonly _viewPipe: View3DPipeGl;

  /** Last-seen `bufferVersion` of the atlas pool and the morph store; `-1` makes the first update rebuild the draw data */
  private _lastAtlasBufferVersion = -1;
  private _lastMorphStoreBufferVersion = -1;

  constructor(meshPipe: MeshPipe, viewPipe: View3DPipeGl, shared: MeshPipeSharedGl) {
    this._meshPipe = meshPipe;
    this._view3d = meshPipe.view3d;
    this._viewPipe = viewPipe;
    this.shared = shared;
    this.bindGroup = createMeshPipeBindGroupGl(shared.batcher);
  }

  /** The shader, state and topology of the mesh's entry for the pass, packed: the batcher splits its runs on it */
  public computeBatchKey(item: Mesh3DData, bit: number): number {
    const cache = item._passCache[bit];

    return packGlBatchKey(cache.shader.uid, cache.state, cache.topology);
  }

  /**
   * Writes the mesh's shader, state and topology for `pass` into its pass entry, in place, since
   * other code holds the entry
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
        `[MaterialSystemGl] The '${pass.name}' pass draws ${material.constructor.name} with a shader that has no ` +
          "template. Give the pass a `level`, such as 'shape', to draw it with the material's own bits, or " +
          'give the shader a template of its own.',
      );
    }

    const descriptor =
      ownDescriptor && ownDescriptor.template
        ? ownDescriptor
        : material3d._passShaderDescriptor(
            material,
            pass,
            view3d,
            instanceFetchMaterialBitGl,
            ownDescriptor,
            meshShaderInputs(mesh),
          );
    const { shader, bindsMaterial } = material3d.compileShader(
      meshPipeBitsGl,
      descriptor,
      material,
      meshPipeTrailingBitsGl(mesh),
      meshPipePluginsGl,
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

  /**
   * A reallocated atlas or morph store rebuilds the draw data; a grown geometry store needs no rebuild, since this
   * re-binds its texture every frame, as it does the bone pit's
   */
  public update(): void {
    const { atlasPool, geometryDataStoreBuffer: geometryStore, _morphStoreBuffer: morphStore } = this.shared;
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
  public draw(draw: PipeDraw, session: RenderSession): void {
    const view3d = this._view3d;
    const renderer = this._viewPipe.renderer;
    const batcher = this.shared.batcher;
    const { passBit, cameraData, cullFrustum } = draw;
    const sortByDistance = draw.sort === 'distance';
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

  public destroy(): void {
    this.bindGroup.destroy();
  }
}

/** Binds a batch's store textures before its draws, so no draw reads another batch's stores */
function bindBatchStorage(pipeBindGroup: BindGroup, batch: Mesh3DBatch, list: DrawList): void {
  pipeBindGroup.setResource(batch.storeBuffer.texture.source, 'uMeshStoreTexture');
  if (list.glData.indexTexture) {
    pipeBindGroup.setResource(list.glData.indexTexture.texture.source, 'uRenderInstanceTexture');
  }
  pipeBindGroup.setResource(batch.instanceStoreBuffer?.texture.source ?? UINT_EMPTY.source, 'uInstanceStoreTexture');
}
