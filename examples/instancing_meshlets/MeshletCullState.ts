/**
 * One camera's cull: its inputs, its work list, its draw args, its visible list, and the bind groups over them, three
 * for the compute pass and one for the draw
 *
 * Every camera has its own, a shadow cascade included. Pixi submits a frame's draws after every cull has run, so two
 * cameras sharing one visible list would both draw the last one's.
 */

import { BindGroup, Buffer, BufferUsage } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { CULL_BYTES } from './cullShader';
import type { CullPipelines } from './cullShader';
import type { MeshletStore } from './MeshletStore';

/** Bytes of the work list's counter: a dispatch's three workgroup counts, then the items claimed */
const WORK_ARGS_BYTES = 16;

export class MeshletCullState {
  /** The pipe's frame number of the last cull, so a second pass from the same camera doesn't cull again */
  public culledFrame = -1;
  /** The frame of the last prepare or draw, which `IdleFreeMap` frees states by */
  public usedFrame = 0;

  public readonly cullInputs: Buffer;
  /** The meshlets of the level each mesh that passed picked; as long as every meshlet at level 0 */
  public readonly work: Buffer;
  /** `dispatchWorkgroupsIndirect`'s three numbers, then the work count, which the cull starts at 0 */
  public readonly workArgs: Buffer;
  /** `drawIndirect`'s four numbers per material; the pipe zeroes each count before the cull adds to it */
  public readonly drawArgs: Buffer;
  /** The items that passed, each material's in its own range */
  public readonly visible: Buffer;
  /** The draw's `pipe` group: this camera's visible list beside the store's static buffers */
  public readonly bindGroup: BindGroup;

  /** The compute pass's groups, as `CullPipelines` lays them out; current after `bindCompute` */
  public sharedGroup: GPUBindGroup | null = null;
  public selectGroup: GPUBindGroup | null = null;
  public cullGroup: GPUBindGroup | null = null;

  /** The GPU buffers the compute groups hold; pixi gives a buffer a new one when it collects or grows it */
  private readonly _bound: (GPUBuffer | null)[] = [];
  /** Refilled per check, so a frame allocates no array */
  private readonly _current: GPUBuffer[] = [];

  constructor(store: MeshletStore) {
    const lists = BufferUsage.STORAGE | BufferUsage.COPY_DST;

    this.cullInputs = new Buffer({
      size: CULL_BYTES,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
      label: 'meshlet_cull',
    });
    this.work = new Buffer({ size: store.itemCount * 4, usage: lists, label: 'meshlet_work' });
    this.workArgs = new Buffer({
      size: WORK_ARGS_BYTES,
      usage: lists | BufferUsage.INDIRECT,
      label: 'meshlet_work_args',
    });
    this.drawArgs = new Buffer({
      size: store.materials.length * 16,
      usage: lists | BufferUsage.INDIRECT | BufferUsage.COPY_SRC,
      label: 'meshlet_draw_args',
    });
    this.visible = new Buffer({ size: store.itemCount * 4, usage: lists, label: 'meshlet_visible' });
    this.bindGroup = new BindGroup({
      uMeshletVisible: this.visible,
      uMeshletMeshes: store.meshRows!,
      uMeshletCorners: store.geometries.corners!,
      uMeshletVertices: store.geometries.vertices!,
    });
  }

  /** Makes the compute groups again when pixi gave one of their buffers a new GPU copy */
  public bindCompute(renderer: WebGPURenderer, pipelines: CullPipelines, store: MeshletStore): void {
    const current = this._current;
    const buffers = renderer.buffer;

    current[0] = buffers.getGPUBuffer(this.cullInputs);
    current[1] = buffers.getGPUBuffer(store.meshRows!);
    current[2] = buffers.getGPUBuffer(store.meshLevels!);
    current[3] = buffers.getGPUBuffer(store.geometries.bounds!);
    current[4] = buffers.getGPUBuffer(this.work);
    current[5] = buffers.getGPUBuffer(this.workArgs);
    current[6] = buffers.getGPUBuffer(this.drawArgs);
    current[7] = buffers.getGPUBuffer(this.visible);

    let stale = !this.sharedGroup;

    for (let i = 0; i < current.length; i++) {
      stale ||= current[i] !== this._bound[i];
      this._bound[i] = current[i];
    }
    if (!stale) return;

    const group = (layout: GPUBindGroupLayout, first: number, from: number, to: number) =>
      renderer.gpu.device.createBindGroup({
        layout,
        entries: current.slice(from, to).map((buffer, i) => ({ binding: first + i, resource: { buffer } })),
      });

    this.sharedGroup = group(pipelines.shared, 0, 0, 4);
    this.selectGroup = group(pipelines.select, 0, 4, 6);
    this.cullGroup = group(pipelines.cull, 2, 4, 8);
  }

  public destroy(): void {
    // The group first: pixi warns about a buffer destroyed while a live group holds it.
    this.bindGroup.destroy();
    this.cullInputs.destroy();
    this.work.destroy();
    this.workArgs.destroy();
    this.drawArgs.destroy();
    this.visible.destroy();
    this.sharedGroup = this.selectGroup = this.cullGroup = null;
    this._bound.length = 0;
  }
}
