/**
 * The cluster cull for one camera: Phase 1 (`run`) records onto the frame's shared pre-pass compute encoder
 * (`session.acquireComputeEncoder`), picking clusters per mesh and culling against frustum, cone and (when two-phase
 * occlusion is active) last frame's `DepthPyramid`. Phase 2 (`runLate`) records onto `renderer.encoder.commandEncoder`
 * right after the engine builds this frame's `DepthPyramid`, re-testing occluded clusters so nothing pops.
 *
 * A cull's result stays on the GPU, so a camera that hasn't moved over meshes that haven't changed settles onto its
 * occluded index buffer and skips culling until something moves.
 */

import type { PipeDrawOptions, RenderSession } from '@pixi/3d';
import type { WebGPURenderer } from 'pixi.js';

import { CullFlag, CullInputs } from './CullInputs';
import { createCullPipelines } from './cullPipelines';
import type { CullPipelines } from './cullPipelines';
import { MAX_WORKGROUPS, STATS_BYTES, WORKGROUP_SIZE } from './cullShader';
import { createIndexPipelines } from './indexPipelines';
import type { IndexPipelines } from './indexPipelines';
import type { MeshletCullState } from './MeshletCullState';
import type { MeshletStore } from './MeshletStore';

/** The work/retest list's counter as each cull starts it: no workgroups yet, one deep and one high, no items */
const WORK_ZERO = new Uint32Array([0, 1, 1, 0]);
const STATS_ZERO = new Uint32Array(STATS_BYTES / 4);
const READ_BACK_EVERY = 10;

export class MeshletCull {
  private _pipelines: CullPipelines | null = null;
  private _indexPipelines: IndexPipelines | null = null;
  /** One texel bound when a pass has no depth pyramid, since a binding can't be empty; nothing reads it */
  private _noPyramid: GPUTexture | null = null;
  private _noPyramidView: GPUTextureView | null = null;
  private readonly _room = new Uint32Array(1);
  private readonly _inputs = new CullInputs();

  /** Phase 1 or single-phase cull; records onto `session.acquireComputeEncoder` */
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

    state.phase2Active = false;
    inputs.fill(options, session, flags, error);

    const still = inputs.sameAs(state.lastInputs, flags, store.version);

    state.stillCulls = still ? state.stillCulls + 1 : 0;
    state.settled &&= still && !state.bindCompute(renderer, pipelines, indexPipelines, store, null, null);
    if (state.settled) return;

    const pyramid = options.phase === 'early' && indexPipelines ? (options.depthPyramid ?? null) : null;
    const occluders = state.occluders;
    const probing = !!occluders?.probing;
    const occluding = pyramid !== null;
    const twoPhase = occluding && !still;
    const due = still || counts.drawn < 0 || frame % READ_BACK_EVERY === 0 || frame > state.culledAt + 1;
    // On a resting probe's warm-up frame (`probing && !occluding`), keep `reading` free for the counted next frame.
    const reading = !counts.reading && (probing ? occluding : due);
    const meshCount = store.meshes.length;

    state.culledAt = frame;
    if (probing && reading) occluders!.finishProbe();
    // A pass that wants occlusion settles only onto a cull that tested against a pyramid, since it draws what it
    // settles onto for as long as nothing moves. A resting test has no pyramid when the camera stops, so the pipe
    // asks for one (`MeshletPipe.usesDepthPyramid`) and the pass settles a few frames later.
    const waitingPyramid = !!indexPipelines && (flags & CullFlag.OCCLUSION) !== 0 && !occluding;

    state.settled = still && reading && !probing && !waitingPyramid;
    inputs.fillPyramid(pyramid);
    inputs.mark(occluding, reading, twoPhase);

    const drawArgs = renderer.buffer.getGPUBuffer(state.drawArgs);
    const workArgs = renderer.buffer.getGPUBuffer(state.workArgs);
    const stats = renderer.buffer.getGPUBuffer(state.stats);
    const ranges = renderer.buffer.getGPUBuffer(state.ranges);

    queue.writeBuffer(renderer.buffer.getGPUBuffer(state.cullInputs), 0, inputs.bytes);
    queue.writeBuffer(drawArgs, 0, store.zeroArgs);
    queue.writeBuffer(workArgs, 0, WORK_ZERO);
    queue.writeBuffer(ranges, 0, WORK_ZERO);
    queue.writeBuffer(stats, 0, STATS_ZERO);
    if (twoPhase) queue.writeBuffer(renderer.buffer.getGPUBuffer(state.retest), 0, WORK_ZERO);
    if (indexPipelines) {
      this._room[0] = state.indexRoom;
      queue.writeBuffer(renderer.buffer.getGPUBuffer(state.splits!), state.splitTail, this._room);
    }

    state.bindCompute(renderer, pipelines, indexPipelines, store, pyramid?.view ?? this._emptyPyramid(device), null);

    const encoder = session.acquireComputeEncoder!();
    const pass = encoder.beginComputePass({ label: 'meshlet_cull' });

    const groups = state.groups!;
    const selectGroups = Math.ceil(meshCount / WORKGROUP_SIZE);

    pass.setBindGroup(0, state.sharedGroup);
    pass.setBindGroup(1, groups.select);
    pass.setPipeline(pipelines.selectClusters);
    pass.dispatchWorkgroups(Math.min(selectGroups, MAX_WORKGROUPS), Math.ceil(selectGroups / MAX_WORKGROUPS));
    pass.setPipeline(pipelines.sizeWork);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(pipelines.emitRanges);
    pass.setBindGroup(1, groups.emit);
    pass.dispatchWorkgroupsIndirect(ranges, 0);
    pass.setPipeline(pipelines.cullClusters);
    pass.setBindGroup(1, groups.cull);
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

    if (twoPhase) {
      state.phase2Active = true;
      state.lateFlags = flags;
      state.lateError = error;
      state.lateReading = reading;
      state.lateProbe = probing;
    } else if (reading) {
      counts.copy(device, encoder, stats, probing ? 'probe' : occluding ? 'tested' : 'none');
      void renderer.encoder.commandFinished.then(state.readCounts);
    }
  }

  /** Phase 2 late cull; records onto `renderer.encoder.commandEncoder` after the engine builds this frame's pyramid */
  public runLate(
    renderer: WebGPURenderer,
    state: MeshletCullState,
    store: MeshletStore,
    options: PipeDrawOptions,
    session: RenderSession,
  ): void {
    const pyramid = options.depthPyramid;
    const pipelines = this._pipelines;
    const indexPipelines = this._indexPipelines;

    if (!pyramid || !pipelines || !indexPipelines || !state.phase2Active) return;

    const device = renderer.gpu.device;
    const inputs = this._inputs;

    inputs.fill(options, session, state.lateFlags, state.lateError);
    inputs.fillPyramid(pyramid);
    inputs.mark(true, state.lateReading, false);
    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(state.lateInputs), 0, inputs.bytes);
    state.bindCompute(renderer, pipelines, indexPipelines, store, null, pyramid.view);

    const encoder = renderer.encoder.commandEncoder;
    const drawArgs = renderer.buffer.getGPUBuffer(state.drawArgs);
    const retest = renderer.buffer.getGPUBuffer(state.retest);
    const zeroArgs = renderer.buffer.getGPUBuffer(store.zeroArgsBuffer!);

    // Reset `drawArgs` in command-encoder order, after Phase 1's render pass finished reading them.
    encoder.copyBufferToBuffer(zeroArgs, 0, drawArgs, 0, drawArgs.size);

    const pass = encoder.beginComputePass({ label: 'meshlet_cull_late' });

    const groups = state.groups!;

    pass.setBindGroup(0, state.lateSharedGroup);
    pass.setBindGroup(1, groups.sizeRetest);
    pass.setPipeline(pipelines.sizeRetest);
    pass.dispatchWorkgroups(1);
    pass.setBindGroup(1, groups.late);
    pass.setPipeline(pipelines.cullLate);
    pass.dispatchWorkgroupsIndirect(retest, 0);
    pass.setBindGroup(0, state.lateSizeGroup);
    pass.setPipeline(indexPipelines.sizeIndices);
    pass.dispatchWorkgroups(1);
    pass.setBindGroup(0, state.lateExpandGroup);
    pass.setPipeline(state.lateFlags & CullFlag.TRIANGLES ? indexPipelines.expandCulled : indexPipelines.expandFast);
    pass.dispatchWorkgroupsIndirect(renderer.buffer.getGPUBuffer(state.expandArgs!), 0);
    pass.end();

    if (state.lateReading) {
      state.counts.copy(
        device,
        encoder,
        renderer.buffer.getGPUBuffer(state.stats),
        state.lateProbe ? 'probe' : 'tested',
      );
      void renderer.encoder.commandFinished.then(state.readCounts);
    }
  }

  public destroy(): void {
    this._noPyramid?.destroy();
    this._noPyramid = this._noPyramidView = null;
    this._pipelines = null;
    this._indexPipelines = null;
  }

  private _emptyPyramid(device: GPUDevice): GPUTextureView {
    if (!this._noPyramidView) {
      this._noPyramid = device.createTexture({
        size: [1, 1],
        format: 'r32float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
        label: 'meshlet_no_pyramid',
      });
      this._noPyramidView = this._noPyramid.createView();
    }

    return this._noPyramidView;
  }
}
