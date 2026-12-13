/**
 * The cluster cull for one camera: three dispatches in one compute pass that pick the clusters of each mesh that
 * could show, then keep the ones at the right detail that the camera can see and write them into its visible list,
 * each material's into its own range. The WGSL and what each dispatch drops are in `cullShader.ts`. A camera with an
 * index buffer takes two more, which copy what fits of the visible list into it, as `indexShader.ts` says. With
 * occlusion on, the camera's occluders are drawn and their depth pyramid built first, as `occluderShader.ts` says
 *
 * A cull's result stays on the GPU, so a camera that hasn't moved over meshes that haven't changed culls twice and
 * then not at all, until something does.
 */

import type { PipeDrawOptions, RenderSession } from '@pixi/3d';
import type { WebGPURenderer } from 'pixi.js';

import { CullFlag, CullInputs } from './CullInputs';
import { createCullPipelines } from './cullPipelines';
import type { CullPipelines } from './cullPipelines';
import { STATS_BYTES } from './cullShader';
import { createIndexPipelines } from './indexPipelines';
import type { IndexPipelines } from './indexPipelines';
import type { MeshletCullState } from './MeshletCullState';
import type { MeshletStore } from './MeshletStore';
import { createOccluderPipelines, PYRAMID_FORMAT } from './occluderShader';
import type { OccluderPipelines } from './occluderShader';

/** The work list's counter as each cull starts it: no workgroups yet, one deep and one high, no items */
const WORK_ZERO = new Uint32Array([0, 1, 1, 0]);
const STATS_ZERO = new Uint32Array(STATS_BYTES / 4);
/** Workgroups a dispatch can take along one axis; more meshes than that wrap onto the second */
const MAX_WORKGROUPS = 65535;
/** Frames between a pass's read-backs of what its cull counted */
const READ_BACK_EVERY = 10;
/** Refilled per submit, so a cull allocates no array */
const submitList: GPUCommandBuffer[] = [];

export class MeshletCull {
  private _pipelines: CullPipelines | null = null;
  private _indexPipelines: IndexPipelines | null = null;
  private _occluderPipelines: OccluderPipelines | null = null;
  /** One texel a cull with no occluders binds as its pyramid, since a binding can't be empty; nothing reads it */
  private _noPyramid: GPUTexture | null = null;
  private _noPyramidView: GPUTextureView | null = null;
  /** The index buffer's room as the split args' last word takes it */
  private readonly _room = new Uint32Array(1);
  private readonly _inputs = new CullInputs();

  /**
   * Culls for one camera: writes its inputs and zeroed counters, then dispatches and submits at once, so the cull
   * runs before every draw of the frame. Does nothing when the pass's last result still holds
   * @param renderer - The renderer drawing the view.
   * @param state - The camera's buffers.
   * @param store - The meshes and clusters to cull.
   * @param options - The pass: its camera, its frustum, and whether it is a shadow map.
   * @param session - The frame, for the view's camera and size.
   * @param flags - `CullFlag` bits the pipe asks for.
   * @param error - The largest error a cluster may show, in pixels of the pass's target; 0 draws the finest.
   * @param frame - The frame's number, which times the read-backs and a resting occlusion test's probes.
   */
  public run(
    renderer: WebGPURenderer,
    state: MeshletCullState,
    store: MeshletStore,
    options: PipeDrawOptions,
    session: RenderSession,
    flags: number,
    error: number,
    frame: number,
  ): void {
    const device = renderer.gpu.device;
    const queue = device.queue;
    const inputs = this._inputs;
    const counts = state.counts;
    const pipelines = (this._pipelines ??= createCullPipelines(device));
    const indexPipelines = state.splits ? (this._indexPipelines ??= createIndexPipelines(device)) : null;

    inputs.fill(options, session, flags, error);

    // The same camera over the same meshes as the last cull: the lists and the index buffer hold what this one would
    // write. Once a second cull has had the first's triangles as its occluders and its counts are read, the pass's
    // culls are left out until something changes.
    const still = inputs.sameAs(state.lastInputs, flags, store.version);

    state.settled &&= still && !state.bindCompute(renderer, pipelines, indexPipelines, store, null);
    if (state.settled) return;

    // The occluders are last frame's index buffer, so a camera without one has none.
    let occluders = flags & CullFlag.OCCLUSION && indexPipelines ? state.occluders : null;
    let probe = false;

    if (occluders && counts.testedReads !== state.testedReads) {
      state.testedReads = counts.testedReads;
      occluders.measured(counts.hiddenShare);
    }
    if (occluders?.resting) {
      // A resting test runs only a frame whose counts can be read, to measure itself again.
      probe = !counts.reading && occluders.probeDue(frame);
      if (!probe) occluders = null;
    }

    const occluderPipelines = occluders ? (this._occluderPipelines ??= createOccluderPipelines(device)) : null;
    // A pass that skipped frames, as a kept shadow map's does, may not cull again soon: its counts are read now.
    const due = still || counts.drawn < 0 || frame % READ_BACK_EVERY === 0 || frame > state.culledAt + 1;
    const reading = !counts.reading && (probe || due);
    const meshCount = store.meshes.length;

    state.culledAt = frame;
    // A probe's result holds too, but its counts aren't the ones the pane shows, so the cull after it settles.
    state.settled = still && reading && !probe;
    inputs.mark(!!occluders, reading);

    const drawArgs = renderer.buffer.getGPUBuffer(state.drawArgs);
    const workArgs = renderer.buffer.getGPUBuffer(state.workArgs);
    const stats = renderer.buffer.getGPUBuffer(state.stats);

    queue.writeBuffer(renderer.buffer.getGPUBuffer(state.cullInputs), 0, inputs.bytes);
    queue.writeBuffer(drawArgs, 0, store.zeroArgs);
    queue.writeBuffer(workArgs, 0, WORK_ZERO);
    queue.writeBuffer(stats, 0, STATS_ZERO);
    if (indexPipelines) {
      this._room[0] = state.indexRoom;
      queue.writeBuffer(renderer.buffer.getGPUBuffer(state.splits!), state.splitTail, this._room);
    }
    occluders?.resize(device, occluderPipelines!, inputs.width, inputs.height);
    state.bindCompute(renderer, pipelines, indexPipelines, store, occluders?.pyramidView ?? this._emptyPyramid(device));

    const encoder = device.createCommandEncoder({ label: 'meshlet_cull' });

    occluders?.encode(device, encoder, occluderPipelines!, state.occluderBuffers!, store.materialOpaque);

    const pass = encoder.beginComputePass();

    pass.setBindGroup(0, state.sharedGroup);
    pass.setBindGroup(1, state.selectGroup);
    pass.setPipeline(pipelines.selectClusters);
    pass.dispatchWorkgroups(Math.min(meshCount, MAX_WORKGROUPS), Math.ceil(meshCount / MAX_WORKGROUPS));
    pass.setPipeline(pipelines.sizeWork);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(pipelines.cullClusters);
    pass.setBindGroup(1, state.cullGroup);
    pass.dispatchWorkgroupsIndirect(workArgs, 0);
    if (indexPipelines) {
      pass.setBindGroup(0, state.sizeGroup);
      pass.setPipeline(indexPipelines.sizeIndices);
      pass.dispatchWorkgroups(1);
      pass.setBindGroup(0, state.expandGroup);
      pass.setPipeline(flags & CullFlag.TRIANGLES ? indexPipelines.expandCulled : indexPipelines.expandFast);
      pass.dispatchWorkgroupsIndirect(renderer.buffer.getGPUBuffer(state.expandArgs!), 0);
    }
    pass.end();
    if (reading) {
      counts.copy(device, encoder, workArgs, stats, drawArgs, probe ? 'probe' : occluders ? 'tested' : 'none');
    }
    submitList[0] = encoder.finish();
    queue.submit(submitList);
    submitList[0] = null!;
    if (reading) counts.read();
  }

  /** Frees the pipelines; the next cull builds them again */
  public destroy(): void {
    this._noPyramid?.destroy();
    this._noPyramid = this._noPyramidView = null;
    this._pipelines = null;
    this._indexPipelines = null;
    this._occluderPipelines = null;
  }

  private _emptyPyramid(device: GPUDevice): GPUTextureView {
    if (!this._noPyramidView) {
      this._noPyramid = device.createTexture({
        size: [1, 1],
        format: PYRAMID_FORMAT,
        usage: GPUTextureUsage.TEXTURE_BINDING,
        label: 'meshlet_no_pyramid',
      });
      this._noPyramidView = this._noPyramid.createView();
    }

    return this._noPyramidView;
  }
}
