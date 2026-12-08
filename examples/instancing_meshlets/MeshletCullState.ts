/**
 * One camera's cull: its inputs, its work list, its draw args, its visible list, and the bind groups over them, three
 * for the compute pass and one for the draw. With room for an index buffer, also that buffer, its split args, the
 * geometry that carries it to the draw, and the groups `indexShader.ts` lays out
 *
 * Every camera has its own, a shadow cascade included. Pixi submits a frame's draws after every cull has run, so two
 * cameras sharing one visible list would both draw the last one's.
 */

import { BindGroup, Buffer, BufferUsage, Geometry } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { MESHLET_CORNERS } from './buildMeshlets';
import { CULL_BYTES } from './cullShader';
import type { CullPipelines } from './cullShader';
import { EXPAND_ARGS_BYTES, SPLIT_TAIL_WORDS, SPLIT_WORDS } from './indexShader';
import type { IndexPipelines } from './indexShader';
import { MESH_ROW_SHIFT } from './meshletBits';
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
  /** Meshlets the index buffer holds; 0 for no index buffer, so every meshlet draws from the visible list */
  public readonly indexRoom: number;
  /** Per material, the indexed draw's args, then the visible list's for what didn't fit; then the expand's */
  public readonly splits: Buffer | null = null;
  /** Byte offset in `splits` of the index buffer's room, then the meshlets that claimed it */
  public readonly splitTail: number = 0;
  /** The expand's three workgroup counts, which `sizeIndices` writes */
  public readonly expandArgs: Buffer | null = null;
  /** What the indexed draw passes as its geometry: the index buffer, and the unread attribute every draw carries */
  public readonly indexGeometry: Geometry | null = null;
  /** The indexed draw's `pipe` group: the rows and the vertices, all the index doesn't hold */
  public readonly indexBindGroup: BindGroup | null = null;

  /** The compute pass's groups, as `CullPipelines` lays them out; current after `bindCompute` */
  public sharedGroup: GPUBindGroup | null = null;
  public selectGroup: GPUBindGroup | null = null;
  public cullGroup: GPUBindGroup | null = null;
  public sizeGroup: GPUBindGroup | null = null;
  public expandGroup: GPUBindGroup | null = null;

  /** The GPU buffers the compute groups hold; pixi gives a buffer a new one when it collects or grows it */
  private readonly _bound: (GPUBuffer | null)[] = [];
  /** Refilled per check, so a frame allocates no array */
  private readonly _current: GPUBuffer[] = [];

  /** Bound as the index buffer's second half when one binding holds all of it, as a binding can't be empty */
  private _unusedHalf: GPUBuffer | null = null;

  /**
   * @param store - The meshes and meshlets the camera culls.
   * @param indexRoom - Meshlets the index buffer holds; 0 for none.
   * @param cornerVertices - Whether the instance draw reads each corner's own copy of its vertex.
   */
  constructor(store: MeshletStore, indexRoom: number, cornerVertices: boolean) {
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
    this.bindGroup = new BindGroup(
      cornerVertices
        ? {
            uMeshletVisible: this.visible,
            uMeshletMeshes: store.meshRows!,
            uMeshletCornerVertices: store.geometries.cornerVertices,
          }
        : {
            uMeshletVisible: this.visible,
            uMeshletMeshes: store.meshRows!,
            uMeshletCorners: store.geometries.corners!,
            uMeshletVertices: store.geometries.vertices!,
          },
    );
    this.indexRoom = indexRoom;
    if (indexRoom === 0) return;

    this.splitTail = store.materials.length * SPLIT_WORDS * 4;
    this.splits = new Buffer({
      size: this.splitTail + SPLIT_TAIL_WORDS * 4,
      usage: lists | BufferUsage.INDIRECT,
      label: 'meshlet_splits',
    });
    this.expandArgs = new Buffer({
      size: EXPAND_ARGS_BYTES,
      usage: BufferUsage.STORAGE | BufferUsage.INDIRECT,
      label: 'meshlet_expand_args',
    });
    this.indexGeometry = new Geometry({
      attributes: { aMeshletUnread: { buffer: new Uint32Array(1), format: 'uint32' } },
      // A word of data tells pixi the format, `uint32`; the size makes the room, which nothing uploads.
      indexBuffer: new Buffer({
        data: new Uint32Array(1),
        size: indexRoom * MESHLET_CORNERS * 4,
        usage: BufferUsage.INDEX | BufferUsage.STORAGE,
        label: 'meshlet_indices',
      }),
    });
    this.indexBindGroup = new BindGroup({
      uMeshletMeshes: store.meshRows!,
      uMeshletVertices: store.geometries.vertices!,
    });
  }

  /** Makes the compute groups again when pixi gave one of their buffers a new GPU copy */
  public bindCompute(
    renderer: WebGPURenderer,
    pipelines: CullPipelines,
    indexPipelines: IndexPipelines | null,
    store: MeshletStore,
  ): void {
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
    if (indexPipelines) {
      current[8] = buffers.getGPUBuffer(this.splits!);
      current[9] = buffers.getGPUBuffer(store.geometries.corners!);
      current[10] = buffers.getGPUBuffer(this.indexGeometry!.indexBuffer);
      current[11] = buffers.getGPUBuffer(this.expandArgs!);
      current[12] = buffers.getGPUBuffer(store.geometries.vertices!);
    }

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
    if (indexPipelines) this._bindIndex(renderer.gpu.device, indexPipelines);
  }

  public destroy(): void {
    // The groups first: pixi warns about a buffer destroyed while a live group holds it.
    this.bindGroup.destroy();
    this.indexBindGroup?.destroy();
    this.indexGeometry?.destroy(true);
    this.splits?.destroy();
    this.expandArgs?.destroy();
    this._unusedHalf?.destroy();
    this._unusedHalf = null;
    this.cullInputs.destroy();
    this.work.destroy();
    this.workArgs.destroy();
    this.drawArgs.destroy();
    this.visible.destroy();
    this.sharedGroup = this.selectGroup = this.cullGroup = this.sizeGroup = this.expandGroup = null;
    this._bound.length = 0;
  }

  /** The index dispatches' groups: the index buffer as two bindings, as one binding holds at most 128 MiB */
  private _bindIndex(device: GPUDevice, pipelines: IndexPipelines): void {
    const [inputs, meshes, , , , , drawArgs, visible, splits, corners, indices, expandArgs, vertices] = this._current;
    const low = Math.min(indices.size, device.limits.maxStorageBufferBindingSize);
    const entries = (buffers: [number, GPUBuffer, number?, number?][]) =>
      buffers.map(([binding, buffer, offset, size]) => ({ binding, resource: { buffer, offset, size } }));

    this._unusedHalf ??= device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE, label: 'meshlet_unused' });
    this.sizeGroup = device.createBindGroup({
      layout: pipelines.size,
      entries: entries([
        [0, drawArgs],
        [1, splits],
        [2, expandArgs],
      ]),
    });
    this.expandGroup = device.createBindGroup({
      layout: pipelines.expand,
      entries: entries([
        [0, drawArgs],
        [3, inputs],
        [4, splits],
        [5, visible],
        [6, corners],
        [7, meshes],
        [8, vertices],
        [9, indices, 0, low],
        low < indices.size ? [10, indices, low] : [10, this._unusedHalf],
      ]),
    });
  }
}

/**
 * Meshlets a camera's index buffer holds: every meshlet the store could draw, up to what one buffer takes, which is
 * twice what one binding takes, as the cull writes it through two
 */
export function indexRoom(limits: GPUSupportedLimits, store: MeshletStore): number {
  if (store.geometries.vertices!.data.length / 4 > 1 << MESH_ROW_SHIFT) {
    throw new Error(`[MeshletPipe] An indexed draw names at most ${1 << MESH_ROW_SHIFT} vertices`);
  }

  const bytes = Math.min(limits.maxBufferSize, 2 * limits.maxStorageBufferBindingSize);

  return Math.min(store.itemCount, Math.floor(bytes / (MESHLET_CORNERS * 4)));
}
