/**
 * One pass's cull: its inputs, its work list, its draw args, its visible list, what it counted, and the bind groups
 * over them, three for the compute pass and one for the draw. With room for an index buffer, also that buffer, its
 * split args, the geometry that carries it to the draw, the groups `indexShader.ts` lays out, and the occluders that
 * buffer makes
 *
 * Every pass has its own, each shadow cascade included. Pixi submits a frame's draws after every cull has run, so two
 * passes sharing one visible list would both draw the last one's.
 */

import { BindGroup, Buffer, BufferUsage, Geometry } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { CullCounts } from './CullCounts';
import { LAST_INPUT_WORDS } from './CullInputs';
import type { CullPipelines } from './cullPipelines';
import { CULL_BYTES, STATS_BYTES, WORK_ARGS_BYTES } from './cullShader';
import { createIndexGroups } from './indexPipelines';
import type { IndexPipelines } from './indexPipelines';
import { EXPAND_ARGS_BYTES, SPLIT_TAIL_WORDS, SPLIT_WORDS } from './indexShader';
import { MESHLET_CORNERS } from './meshletLayout';
import { MeshletOccluders } from './MeshletOccluders';
import type { OccluderBuffers } from './MeshletOccluders';
import type { MeshletStore } from './MeshletStore';

/** Bytes of an item of the work list or the visible list: a mesh's row, then a cluster's number */
const ITEM_BYTES = 8;

export class MeshletCullState {
  public readonly cullInputs: Buffer;
  /** The clusters of each mesh that passed that could show from the camera; as long as every cluster there is */
  public readonly work: Buffer;
  /** What the cull counted, read back every few frames */
  public readonly counts = new CullCounts();
  /** Reads of `counts` the occlusion test has taken */
  public testedReads = 0;
  /** The frame of the pass's last cull, and what it culled with, as `CullInputs.sameAs` keeps it */
  public culledAt = 0;
  public readonly lastInputs = new Uint32Array(LAST_INPUT_WORDS);
  /** Whether the lists and the index buffer hold those inputs' result, so the next cull with them is left out */
  public settled = false;
  /** `dispatchWorkgroupsIndirect`'s three numbers, then the work count, which starts at 0 */
  public readonly workArgs: Buffer;
  /** What the cull counts for the pane, which the pipe zeroes first: the triangles of the clusters kept */
  public readonly stats: Buffer;
  /** `drawIndirect`'s four numbers per material; the pipe zeroes each count before the cull adds to it */
  public readonly drawArgs: Buffer;
  /** The items that passed, each material's in its own range */
  public readonly visible: Buffer;
  /** Both draws' `pipe` group: this pass's visible list beside the store's static buffers */
  public readonly bindGroup: BindGroup;
  /** The same with the UVs, for a material that reads them */
  public readonly uvBindGroup: BindGroup;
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
  /** The depth of what this pass showed last frame, made with the index buffer, and what its draw reads */
  public readonly occluders: MeshletOccluders | null = null;
  public occluderBuffers: OccluderBuffers | null = null;
  /** The compute pass's groups, as `CullPipelines` lays them out; current after `bindCompute` */
  public sharedGroup: GPUBindGroup | null = null;
  public selectGroup: GPUBindGroup | null = null;
  public cullGroup: GPUBindGroup | null = null;
  public sizeGroup: GPUBindGroup | null = null;
  public expandGroup: GPUBindGroup | null = null;

  /** What the compute groups hold; pixi gives a buffer a new GPU copy when it collects or grows it */
  private readonly _bound: (GPUBuffer | null)[] = [];
  private _boundPyramid: GPUTextureView | null = null;
  /** Refilled per check, so a frame allocates no array */
  private readonly _current: GPUBuffer[] = [];

  /** Bound as the index buffer's second half when one binding holds all of it, as a binding can't be empty */
  private _unusedHalf: GPUBuffer | null = null;

  /**
   * @param store - The meshes and meshlets the pass culls.
   * @param indexRoom - Meshlets the index buffer holds; 0 for none.
   * @param listBytes - The most bytes a list may take, which is what one storage binding holds.
   */
  constructor(store: MeshletStore, indexRoom: number, listBytes: number) {
    const lists = BufferUsage.STORAGE | BufferUsage.COPY_DST;
    // Both lists hold every item the scene could ever give them, unless that is more than a binding takes: then the
    // cull leaves out what doesn't fit and counts it.
    const room = (items: number) => Math.min(items * ITEM_BYTES, Math.floor(listBytes / ITEM_BYTES) * ITEM_BYTES);

    this.cullInputs = new Buffer({
      size: CULL_BYTES,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
      label: 'meshlet_cull',
    });
    this.work = new Buffer({ size: room(store.workRoom), usage: lists, label: 'meshlet_work' });
    this.workArgs = new Buffer({
      size: WORK_ARGS_BYTES,
      usage: lists | BufferUsage.INDIRECT | BufferUsage.COPY_SRC,
      label: 'meshlet_work_args',
    });
    this.stats = new Buffer({ size: STATS_BYTES, usage: lists | BufferUsage.COPY_SRC, label: 'meshlet_stats' });
    this.drawArgs = new Buffer({
      size: store.materials.length * 16,
      usage: lists | BufferUsage.INDIRECT | BufferUsage.COPY_SRC,
      label: 'meshlet_draw_args',
    });
    this.visible = new Buffer({ size: room(store.visibleRoom), usage: lists, label: 'meshlet_visible' });

    const resources = {
      uMeshletVisible: this.visible,
      uMeshletMeshes: store.meshRows!,
      uMeshletData: store.geometries.clusterData!,
      uMeshletVertices: store.geometries.vertices!,
    };

    this.bindGroup = new BindGroup(resources);
    this.uvBindGroup = new BindGroup({ ...resources, uMeshletUvs: store.geometries.uvs! });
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
    this.occluders = new MeshletOccluders();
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
  }

  /**
   * Makes the compute groups again when pixi gave one of their buffers a new GPU copy, or `pyramid`, the depth
   * pyramid the cull tests against, is another; null keeps the one bound. Asking keeps pixi from collecting the
   * buffers, whose GPU copies hold what the cull wrote
   * @returns Whether it made them.
   */
  public bindCompute(
    renderer: WebGPURenderer,
    pipelines: CullPipelines,
    indexPipelines: IndexPipelines | null,
    store: MeshletStore,
    pyramid: GPUTextureView | null,
  ): boolean {
    const current = this._current;
    const buffers = renderer.buffer;

    current[0] = buffers.getGPUBuffer(this.cullInputs);
    current[1] = buffers.getGPUBuffer(store.meshRows!);
    current[2] = buffers.getGPUBuffer(store.meshGeometry!);
    current[3] = buffers.getGPUBuffer(store.geometries.clusters!);
    current[4] = buffers.getGPUBuffer(this.work);
    current[5] = buffers.getGPUBuffer(this.workArgs);
    current[6] = buffers.getGPUBuffer(this.drawArgs);
    current[7] = buffers.getGPUBuffer(this.visible);
    current[8] = buffers.getGPUBuffer(this.stats);
    if (indexPipelines) {
      current[9] = buffers.getGPUBuffer(this.splits!);
      current[10] = buffers.getGPUBuffer(store.geometries.clusterData!);
      current[11] = buffers.getGPUBuffer(this.indexGeometry!.indexBuffer);
      current[12] = buffers.getGPUBuffer(this.expandArgs!);
      current[13] = buffers.getGPUBuffer(store.geometries.vertices!);
    }

    pyramid ??= this._boundPyramid!;

    let stale = !this.sharedGroup || pyramid !== this._boundPyramid;

    for (let i = 0; i < current.length; i++) {
      stale ||= current[i] !== this._bound[i];
      this._bound[i] = current[i];
    }
    if (!stale) return false;

    const device = renderer.gpu.device;
    // The buffers `current[from]` up to `current[to]` at bindings from `first`, then the stats at binding 6.
    const group = (layout: GPUBindGroupLayout, first: number, from: number, to: number) =>
      device.createBindGroup({
        layout,
        entries: [
          ...current.slice(from, to).map((buffer, i) => ({ binding: first + i, resource: { buffer } })),
          { binding: 6, resource: { buffer: current[8] } },
        ],
      });

    this._boundPyramid = pyramid;
    this.sharedGroup = device.createBindGroup({
      layout: pipelines.shared,
      entries: [
        ...current.slice(0, 4).map((buffer, binding) => ({ binding, resource: { buffer } })),
        { binding: 4, resource: pyramid },
      ],
    });
    this.selectGroup = group(pipelines.select, 0, 4, 6);
    this.cullGroup = group(pipelines.cull, 2, 4, 8);
    if (!indexPipelines) return true;

    const [cullInputs, meshRows, , , , , drawArgs, visible, , splits, clusterData, indices, expandArgs, vertices] =
      current;

    this._unusedHalf ??= device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE, label: 'meshlet_unused' });
    this.occluderBuffers = { cullInputs, visible, meshRows, clusterData, vertices, indices, splits };
    this.occluders!.rebind();
    [this.sizeGroup, this.expandGroup] = createIndexGroups(
      device,
      indexPipelines,
      { ...this.occluderBuffers, drawArgs, expandArgs },
      this._unusedHalf,
    );

    return true;
  }

  public destroy(): void {
    // The groups first: pixi warns about a buffer destroyed while a live group holds it.
    this.bindGroup.destroy();
    this.uvBindGroup.destroy();
    this.indexGeometry?.destroy(true);
    this.occluders?.destroy();
    this.occluderBuffers = null;
    this.splits?.destroy();
    this.expandArgs?.destroy();
    this._unusedHalf?.destroy();
    this._unusedHalf = null;
    this.counts.destroy();
    for (const buffer of [this.cullInputs, this.work, this.workArgs, this.stats, this.drawArgs, this.visible]) {
      buffer.destroy();
    }
    this.sharedGroup = this.selectGroup = this.cullGroup = this.sizeGroup = this.expandGroup = null;
    this._bound.length = 0;
    this._boundPyramid = null;
  }
}
