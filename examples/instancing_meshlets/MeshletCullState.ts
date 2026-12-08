/**
 * One camera's cull: its inputs, its draw args, its visible list, and the two bind groups over them, one for the
 * compute pass and one for the draw
 *
 * Every camera has its own, a shadow cascade included. Pixi submits a frame's draws after every cull has run, so two
 * cameras sharing one visible list would both draw the last one's.
 */

import { BindGroup, Buffer, BufferUsage } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import type { MeshletStore } from './MeshletStore';

/** Bytes of the cull's inputs: six planes, the eye, then the counts and flags, a `vec4` each */
export const CULL_BYTES = 128;

export class MeshletCullState {
  /** The pipe's frame number of the last cull, so a second pass from the same camera doesn't cull again */
  public culledFrame = -1;
  /** The frame of the last prepare or draw, which `IdleFreeMap` frees states by */
  public usedFrame = 0;

  public readonly cullInputs: Buffer;
  /** `drawIndirect`'s four numbers per material; the pipe zeroes each count before the cull adds to it */
  public readonly drawArgs: Buffer;
  /** The items that passed, each material's in its own range */
  public readonly visible: Buffer;
  /** The draw's `pipe` group: this camera's visible list beside the store's static buffers */
  public readonly bindGroup: BindGroup;

  private _computeBindGroup: GPUBindGroup | null = null;
  /** The GPU buffers `_computeBindGroup` holds; pixi gives a buffer a new one when it collects or grows it */
  private readonly _bound: (GPUBuffer | null)[] = [];
  /** Refilled per check, so a frame allocates no array */
  private readonly _current: GPUBuffer[] = [];

  constructor(store: MeshletStore) {
    this.cullInputs = new Buffer({
      size: CULL_BYTES,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
      label: 'meshlet_cull',
    });
    this.drawArgs = new Buffer({
      size: store.materials.length * 16,
      usage: BufferUsage.STORAGE | BufferUsage.INDIRECT | BufferUsage.COPY_DST | BufferUsage.COPY_SRC,
      label: 'meshlet_draw_args',
    });
    this.visible = new Buffer({
      size: store.itemCount * 4,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'meshlet_visible',
    });
    this.bindGroup = new BindGroup({
      uMeshletVisible: this.visible,
      uMeshletMeshes: store.meshRows!,
      uMeshletCorners: store.geometries.corners!,
      uMeshletVertices: store.geometries.vertices!,
    });
  }

  /**
   * The compute pass's group, made again only when pixi gave one of its buffers a new GPU copy. The binding order is
   * `MeshletCull`'s WGSL
   */
  public computeBindGroup(renderer: WebGPURenderer, layout: GPUBindGroupLayout, store: MeshletStore): GPUBindGroup {
    const current = this._current;
    const buffers = renderer.buffer;

    current[0] = buffers.getGPUBuffer(this.cullInputs);
    current[1] = buffers.getGPUBuffer(store.items!);
    current[2] = buffers.getGPUBuffer(store.meshRows!);
    current[3] = buffers.getGPUBuffer(store.geometries.bounds!);
    current[4] = buffers.getGPUBuffer(this.drawArgs);
    current[5] = buffers.getGPUBuffer(this.visible);

    let stale = !this._computeBindGroup;

    for (let i = 0; i < current.length; i++) {
      stale ||= current[i] !== this._bound[i];
      this._bound[i] = current[i];
    }
    if (stale) {
      this._computeBindGroup = renderer.gpu.device.createBindGroup({
        layout,
        entries: current.map((buffer, binding) => ({ binding, resource: { buffer } })),
        label: 'meshlet_cull',
      });
    }

    return this._computeBindGroup!;
  }

  public destroy(): void {
    // The group first: pixi warns about a buffer destroyed while a live group holds it.
    this.bindGroup.destroy();
    this.cullInputs.destroy();
    this.drawArgs.destroy();
    this.visible.destroy();
    this._computeBindGroup = null;
    this._bound.length = 0;
  }
}
