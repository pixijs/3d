/**
 * One pass's cull: its inputs, work list, retest list, draw args, visible list, counts and compute/draw bind groups.
 * With an index buffer, also that buffer, its split args, geometry and expand groups, plus the occlusion rest tracker.
 *
 * Every pass has its own, each shadow cascade included. Pixi submits a frame's draws after every cull has run, so two
 * passes sharing one visible list would both draw the last one's.
 */

import { BindGroup, Buffer, BufferUsage, Geometry } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { CullCounts } from './CullCounts';
import { LAST_INPUT_WORDS } from './CullInputs';
import { createCullGroups, createSharedCullGroup } from './cullPipelines';
import type { CullGroups, CullPipelines } from './cullPipelines';
import { CULL_BYTES, MAX_WORKGROUPS, RANGE_BYTES, STATS_BYTES, WORK_ARGS_BYTES } from './cullShader';
import { createIndexGroups } from './indexPipelines';
import type { IndexPipelines } from './indexPipelines';
import { EXPAND_ARGS_BYTES, SPLIT_TAIL_WORDS, SPLIT_WORDS } from './indexShader';
import type { RecordedDraws } from './MeshletDraws';
import { MESHLET_CORNERS } from './meshletLayout';
import { MeshletOccluders } from './MeshletOccluders';
import type { MeshletStore } from './MeshletStore';

/** Bytes of an item of the work, visible or retest list: a mesh's row, then a cluster's number */
const ITEM_BYTES = 8;

export class MeshletCullState {
  public readonly cullInputs: Buffer;
  /** Phase 2 uniform inputs, kept separate from `cullInputs` so Phase 2 writes never clobber Phase 1 */
  public readonly lateInputs: Buffer;
  public readonly work: Buffer;
  /** Phase 1 occluded clusters re-tested in Phase 2: 16-byte indirect dispatch header followed by `vec2<u32>` items */
  public readonly retest: Buffer;
  public readonly counts = new CullCounts();
  /** Bound once so `commandFinished.then(state.readCounts)` allocates no per-frame closure */
  public readonly readCounts: () => void;
  public testedReads = 0;
  public culledAt = 0;
  public readonly lastInputs = new Uint32Array(LAST_INPUT_WORDS);
  /** Whether the lists and the index buffer hold those inputs' result, so the next cull with them is left out */
  public settled = false;
  /** Culls in a row that found the camera and the meshes as the one before left them */
  public stillCulls = 0;
  /** State carried from Phase 1 (`early`) to Phase 2 (`late`) within the same frame */
  public phase2Active = false;
  public lateFlags = 0;
  public lateError = 0;
  public lateReading = false;
  public lateProbe = false;
  public readonly workArgs: Buffer;
  /** The meshes' long runs of clusters, which `emitRanges` writes to the work: an indirect dispatch, then the runs */
  public readonly ranges: Buffer;
  public readonly stats: Buffer;
  public readonly drawArgs: Buffer;
  public readonly visible: Buffer;
  public readonly bindGroup: BindGroup;
  public readonly uvBindGroup: BindGroup;
  public readonly indexRoom: number;
  public readonly splits: Buffer | null = null;
  public readonly splitTail: number = 0;
  public readonly expandArgs: Buffer | null = null;
  public indexGeometry: Geometry | null = null;
  public readonly occluders: MeshletOccluders | null = null;
  /** Compute groups for Phase 1 and Phase 2; current after `bindCompute` */
  public sharedGroup: GPUBindGroup | null = null;
  public lateSharedGroup: GPUBindGroup | null = null;
  public groups: CullGroups | null = null;
  /** The pass's draws as `MeshletDraws` recorded them: for a single-phase or early pass, then for a late one */
  public readonly recorded: (RecordedDraws | null)[] = [null, null];
  public sizeGroup: GPUBindGroup | null = null;
  public expandGroup: GPUBindGroup | null = null;
  public lateSizeGroup: GPUBindGroup | null = null;
  public lateExpandGroup: GPUBindGroup | null = null;

  private readonly _bound: (GPUBuffer | null)[] = [];
  private _boundEarlyPyramid: GPUTextureView | null = null;
  private _boundLatePyramid: GPUTextureView | null = null;
  private readonly _current: GPUBuffer[] = [];
  private _unusedHalf: GPUBuffer | null = null;

  /**
   * @param store - The meshes the pass culls
   * @param indexRoom - Clusters the index buffer has room for, or 0 to draw an instance a cluster
   * @param listBytes - The most bytes one list may take
   * @param spare - The index buffer of the pass's last cull, from `releaseIndices`; taken if it is the right size
   */
  constructor(store: MeshletStore, indexRoom: number, listBytes: number, spare?: Geometry) {
    const lists = BufferUsage.STORAGE | BufferUsage.COPY_DST;
    const room = (items: number) => Math.min(items * ITEM_BYTES, Math.floor(listBytes / ITEM_BYTES) * ITEM_BYTES);
    const retestItems = Math.max(room(store.visibleRoom) - WORK_ARGS_BYTES, ITEM_BYTES);
    const uniform = BufferUsage.UNIFORM | BufferUsage.COPY_DST;
    const make = (size: number, usage: number, label: string) => new Buffer({ size, usage, label });

    this.readCounts = () => this.counts.read();
    this.cullInputs = make(CULL_BYTES, uniform, 'meshlet_cull');
    this.lateInputs = make(CULL_BYTES, uniform, 'meshlet_cull_late');
    this.work = make(room(store.workRoom), lists, 'meshlet_work');
    this.retest = make(WORK_ARGS_BYTES + retestItems, lists | BufferUsage.INDIRECT, 'meshlet_retest');
    this.workArgs = make(WORK_ARGS_BYTES, lists | BufferUsage.INDIRECT, 'meshlet_work_args');
    this.ranges = make(
      WORK_ARGS_BYTES + Math.min(store.meshes.length, MAX_WORKGROUPS) * RANGE_BYTES,
      lists | BufferUsage.INDIRECT,
      'meshlet_ranges',
    );
    this.stats = make(STATS_BYTES, lists | BufferUsage.COPY_SRC, 'meshlet_stats');
    this.drawArgs = make(store.materials.length * 16, lists | BufferUsage.INDIRECT, 'meshlet_draw_args');
    this.visible = make(room(store.visibleRoom), lists, 'meshlet_visible');

    const resources = {
      uMeshletVisible: this.visible,
      uMeshletMeshes: store.meshRows!,
      uMeshletData: store.geometries.clusterData!,
      uMeshletVertices: store.geometries.vertices!,
    };

    this.bindGroup = new BindGroup(resources);
    this.uvBindGroup = new BindGroup({ ...resources, uMeshletUvs: store.geometries.uvs! });
    this.indexRoom = indexRoom;

    const indexBytes = indexRoom * MESHLET_CORNERS * 4;

    if (spare?.indexBuffer.descriptor.size === indexBytes) this.indexGeometry = spare;
    else spare?.destroy(true);
    if (indexRoom === 0) return;

    this.splitTail = store.materials.length * SPLIT_WORDS * 4;
    this.splits = make(this.splitTail + SPLIT_TAIL_WORDS * 4, lists | BufferUsage.INDIRECT, 'meshlet_splits');
    this.expandArgs = make(EXPAND_ARGS_BYTES, BufferUsage.STORAGE | BufferUsage.INDIRECT, 'meshlet_expand_args');
    this.occluders = new MeshletOccluders();
    // pixi reads an index buffer's data for the size of an index, and maps a buffer that has data as it makes it:
    // 0.3 ms a MiB. So a pass keeps its index buffer for as long as it is the right size.
    this.indexGeometry ??= new Geometry({
      attributes: { aMeshletUnread: { buffer: new Uint32Array(1), format: 'uint32' } },
      indexBuffer: new Buffer({
        data: new Uint32Array(1),
        size: indexBytes,
        usage: BufferUsage.INDEX | BufferUsage.STORAGE,
        label: 'meshlet_indices',
      }),
    });
  }

  /** Hands over the index buffer, which `destroy` then leaves alone, for the pass's next cull to take as its `spare` */
  public releaseIndices(): Geometry | null {
    const indices = this.indexGeometry;

    this.indexGeometry = null;

    return indices;
  }

  /**
   * Keeps every compute buffer alive with pixi's GC and rebuilds any bind group whose buffer or pyramid view changed.
   * Returns whether a buffer changed (not just a pyramid swap)
   */
  public bindCompute(
    renderer: WebGPURenderer,
    pipelines: CullPipelines,
    indexPipelines: IndexPipelines | null,
    store: MeshletStore,
    earlyPyramid: GPUTextureView | null,
    latePyramid: GPUTextureView | null,
  ): boolean {
    const c = this._current;
    const buffers = renderer.buffer;

    c[0] = buffers.getGPUBuffer(this.cullInputs);
    c[1] = buffers.getGPUBuffer(store.meshRows!);
    c[2] = buffers.getGPUBuffer(store.geometries.clusters!);
    c[3] = buffers.getGPUBuffer(store.meshGeometry!);
    c[4] = buffers.getGPUBuffer(this.work);
    c[5] = buffers.getGPUBuffer(this.workArgs);
    c[6] = buffers.getGPUBuffer(this.drawArgs);
    c[7] = buffers.getGPUBuffer(this.visible);
    c[8] = buffers.getGPUBuffer(this.stats);
    c[9] = buffers.getGPUBuffer(this.retest);
    c[10] = buffers.getGPUBuffer(this.lateInputs);
    c[11] = buffers.getGPUBuffer(store.zeroArgsBuffer!);
    c[12] = buffers.getGPUBuffer(this.ranges);
    if (indexPipelines) {
      c[13] = buffers.getGPUBuffer(this.splits!);
      c[14] = buffers.getGPUBuffer(store.geometries.clusterData!);
      c[15] = buffers.getGPUBuffer(this.indexGeometry!.indexBuffer);
      c[16] = buffers.getGPUBuffer(this.expandArgs!);
      c[17] = buffers.getGPUBuffer(store.geometries.vertices!);
    }

    let buffersChanged = !this.groups;

    for (let i = 0; i < c.length; i++) {
      buffersChanged ||= c[i] !== this._bound[i];
      this._bound[i] = c[i];
    }

    const device = renderer.gpu.device;

    if (earlyPyramid && (buffersChanged || earlyPyramid !== this._boundEarlyPyramid || !this.sharedGroup)) {
      this._boundEarlyPyramid = earlyPyramid;
      this.sharedGroup = createSharedCullGroup(device, pipelines, c[0], c[1], c[2], earlyPyramid);
    }
    if (latePyramid && (buffersChanged || latePyramid !== this._boundLatePyramid || !this.lateSharedGroup)) {
      this._boundLatePyramid = latePyramid;
      this.lateSharedGroup = createSharedCullGroup(device, pipelines, c[10], c[1], c[2], latePyramid);
    }
    if (!buffersChanged) return false;

    this.groups = createCullGroups(device, pipelines, {
      meshGeometry: c[3],
      work: c[4],
      workArgs: c[5],
      ranges: c[12],
      drawArgs: c[6],
      visible: c[7],
      stats: c[8],
      retest: c[9],
    });
    if (!indexPipelines) return true;

    this._unusedHalf ??= device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE, label: 'meshlet_unused' });
    const idx = {
      drawArgs: c[6],
      visible: c[7],
      meshRows: c[1],
      clusterData: c[14],
      vertices: c[17],
      indices: c[15],
      splits: c[13],
      expandArgs: c[16],
    };

    [this.sizeGroup, this.expandGroup] = createIndexGroups(
      device,
      indexPipelines,
      { ...idx, cullInputs: c[0] },
      this._unusedHalf,
    );
    [this.lateSizeGroup, this.lateExpandGroup] = createIndexGroups(
      device,
      indexPipelines,
      { ...idx, cullInputs: c[10] },
      this._unusedHalf,
    );

    return true;
  }

  public destroy(): void {
    this.bindGroup.destroy();
    this.uvBindGroup.destroy();
    this.indexGeometry?.destroy(true);
    this.splits?.destroy();
    this.expandArgs?.destroy();
    this._unusedHalf?.destroy();
    this._unusedHalf = null;
    this.counts.destroy();
    for (const buf of [
      this.cullInputs,
      this.lateInputs,
      this.work,
      this.retest,
      this.workArgs,
      this.ranges,
      this.stats,
      this.drawArgs,
      this.visible,
    ]) {
      buf.destroy();
    }
    this.recorded[0] = this.recorded[1] = null;
    this.sharedGroup = this.lateSharedGroup = null;
    this.groups = null;
    this.sizeGroup = this.expandGroup = this.lateSizeGroup = this.lateExpandGroup = null;
    this._bound.length = 0;
    this._boundEarlyPyramid = this._boundLatePyramid = null;
  }
}
