import type { BindGroup } from 'pixi.js';

import { Box } from '../math/shapes/Box';
import { Sphere } from '../math/shapes/Sphere';
import type { View3D } from '../scene/View3D';
import type { Mesh3DData } from './batcher/Mesh3DData';
import { DrawModeBit } from './DrawPipe';
import type { DrawPipe, PipeDraw } from './DrawPipe';
import type { RenderSession } from './render-passes/RenderSession';
import type { MaterialShaderInputs } from './shader/MaterialShaderInputs';

const scratchSphere = new Sphere();
const scratchBox = new Box();
const scratchInputs: MaterialShaderInputs = {
  normal: false,
  uv: undefined,
  tangent: false,
  color: false,
  billboard: 'none',
  receiveShadow: true,
};

/**
 * What a mesh gives its material's shader: the attributes its geometry has, and how it draws
 * @returns A scratch object, which the next call overwrites
 * @internal
 */
export function meshShaderInputs(mesh: Mesh3DData): MaterialShaderInputs {
  const attributes = mesh.geometry.attributes;

  scratchInputs.normal = !!attributes.aNormal;
  scratchInputs.uv = attributes.aUV?.format;
  scratchInputs.tangent = !!attributes.aTangent;
  scratchInputs.color = !!attributes.aColor;
  scratchInputs.billboard = mesh.billboardMode;
  scratchInputs.receiveShadow = mesh.receiveShadow;

  return scratchInputs;
}

/**
 * What the WebGPU and WebGL mesh pipes share: what they answer about a view's mesh batches
 * @internal
 */
export abstract class MeshPipeBase implements DrawPipe {
  public readonly modes = DrawModeBit.DEPTH | DrawModeBit.SHADED;

  /** The mesh stores, bound at `PIPE_GROUP`; `bindBatchStorage` points three of its slots at each batch */
  public readonly bindGroup: BindGroup;

  protected readonly _view3d: View3D;

  constructor(view3d: View3D, bindGroup: BindGroup) {
    this._view3d = view3d;
    this.bindGroup = bindGroup;
  }

  public abstract update(session: RenderSession): void;

  public abstract draw(draw: PipeDraw, session: RenderSession): void;

  public hasDraws(passBit: number): boolean {
    const batches = this._view3d._meshBatches;

    for (let i = 0; i < batches.length; i++) {
      const list = batches[i].drawLists[passBit];
      if (list && list.view.count > 0) return true;
    }

    return false;
  }

  public renderableCount(passBit: number): number {
    const batches = this._view3d._meshBatches;
    let count = 0;

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (list) count += list.view.count;
    }

    return count;
  }

  /** The scene batch, always first, holds world-space spheres, and a `BatchedMesh3D`'s are batch-local */
  public renderableBounds(passBit: number, out: Box): void {
    const batches = this._view3d._meshBatches;

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list || list.view.count === 0) continue;

      const batchMatrix = b === 0 ? null : batch.renderData.worldTransform;
      const items = list.view.items;
      const renderableIndices = list.view.renderableIndices;

      for (let i = 0; i < list.view.count; i++) {
        const item = items[renderableIndices[i]];
        if (item._worldVisible === 0) continue;
        const sphere = item.boundingSphere;
        if (sphere.radius < 0) continue;

        const world = batchMatrix ? sphere.applyMatrix4(batchMatrix, scratchSphere) : sphere;
        out.union(world.getBounds(scratchBox));
      }
    }
  }

  public invalidateDrawCaches(): void {
    const batches = this._view3d._meshBatches;

    for (let b = 0; b < batches.length; b++) batches[b].invalidateDrawCaches();
  }

  public invalidateBundleCaches(passBit?: number): void {
    const batches = this._view3d._meshBatches;

    for (let b = 0; b < batches.length; b++) {
      if (passBit === undefined) {
        batches[b].invalidateBundleCaches();
        continue;
      }
      const list = batches[b].drawLists[passBit];
      if (list) list.gpuData.bundleDirtyId++;
    }
  }

  public unload(): void {
    const batches = this._view3d._meshBatches;

    for (let b = 0; b < batches.length; b++) batches[b].unload();
  }

  public destroy(): void {
    this.bindGroup.destroy();
  }
}
