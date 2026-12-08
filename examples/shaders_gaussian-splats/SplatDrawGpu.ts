/**
 * One cloud on WebGPU: its splats in a storage buffer, a sort per camera in `prepare`, and one indirect draw per camera
 *
 * The sort's three scratch buffers are shared by every camera: each sort is submitted on its own, and WebGPU runs
 * submitted work in order, so one camera's sort has finished with them before the next one's starts. What a sort
 * writes, the order and the draw's instance count, is per camera, since every draw of the frame runs after the last
 * sort.
 */

import type { CameraData, PipeDraw } from '@pixi/3d';
import { Buffer, BufferUsage, UniformGroup } from 'pixi.js';
import type { Geometry, GpuEncoderSystem, Shader, State, WebGPURenderer } from 'pixi.js';

import type { GaussianSplats3D } from './GaussianSplats3D';
import { fillSortParams, needsSort } from './sortInputs';
import { encodeSort, SORT_BLOCK } from './splatSort';
import type { SplatSortPipelines } from './splatSort';
import { SplatSortStateGpu } from './SplatSortStateGpu';
import type { SplatSortShared } from './SplatSortStateGpu';

/** Frames a camera can go without drawing before its state is freed, as the engine's own per-camera state does */
const IDLE_FRAMES = 120;
/** Every this many sorts, a camera's sort also reads its kept count back, for the pane */
const COUNT_EVERY = 30;
const RADIX = 256;
const ZERO = new Uint32Array(1);

/** Refilled per submit and per draw and emptied after, so a frame allocates nothing and pins nothing */
const submitList: GPUCommandBuffer[] = [];
const drawOptions: Parameters<GpuEncoderSystem['drawIndirect']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  indirectBuffer: null!,
  indirectOffset: 0,
};

export class SplatDrawGpu {
  /** Splats the last read-back counted, for any camera */
  public drawnCount = 0;

  private readonly _renderer: WebGPURenderer;
  private readonly _shared: SplatSortShared;
  /** One state per camera that draws the cloud, keyed by `PipeDraw.cameraData`, the same object every frame */
  private readonly _states = new Map<CameraData, SplatSortStateGpu>();
  /** The splats in whole blocks, which every buffer of the sort is sized to */
  private readonly _slots: number;
  private _frame = 0;
  private readonly _onCount = (count: number): void => {
    this.drawnCount = count;
  };

  /** `DrawPipe` says nothing when a camera goes away, so a camera that stops drawing the cloud is freed in a while */
  private readonly _freeIdle = (state: SplatSortStateGpu, camera: CameraData): void => {
    if (this._frame - state.usedFrame < IDLE_FRAMES) return;
    state.destroy();
    this._states.delete(camera);
  };

  constructor(renderer: WebGPURenderer, cloud: GaussianSplats3D) {
    const device = renderer.gpu.device;
    const slots = Math.ceil(cloud.data.count / SORT_BLOCK) * SORT_BLOCK;
    const scratch = (size: number, label: string): GPUBuffer =>
      device.createBuffer({ size, usage: GPUBufferUsage.STORAGE, label });
    const splats = new Buffer({
      data: cloud.data.words,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'splats',
    });

    // The sort's raw bind groups hold this buffer's GPU copy, so pixi must never collect it and make another.
    splats.autoGarbageCollect = false;
    this._renderer = renderer;
    this._slots = slots;
    this._shared = {
      uniforms: new UniformGroup({
        uModel: { value: new Float32Array(16), type: 'mat4x4<f32>' },
        uSplatScale: { value: 1, type: 'f32' },
      }),
      splats,
      sortKeys: scratch(slots * 4, 'splat_sort_keys'),
      halfSorted: scratch(slots * 4, 'splat_half_sorted'),
      // A row of counters per block, then the row of digit starts.
      digitCounts: scratch((slots / SORT_BLOCK + 1) * RADIX * 4, 'splat_digit_counts'),
    };
  }

  /** Once a frame: the cloud's place in the world and its splat scale, the same for every camera; frees idle cameras */
  public update(cloud: GaussianSplats3D): void {
    const shared = this._shared.uniforms;

    (shared.uniforms.uModel as Float32Array).set(cloud.worldTransform.elements);
    shared.uniforms.uSplatScale = cloud.splatScale;
    shared.update();
    this._frame++;
    this._states.forEach(this._freeIdle);
  }

  /**
   * Culls and sorts for this camera, in a compute pass of its own, submitted before the frame's render passes. A camera
   * whose view and cloud haven't changed since its last sort keeps that sort's order and count
   */
  public prepare(draw: PipeDraw, cloud: GaussianSplats3D, pipelines: SplatSortPipelines, follow: boolean): void {
    const state = this._state(draw.cameraData, pipelines);

    state.usedFrame = this._frame;
    if (!needsSort(state.lastSort, draw, cloud, follow)) return;

    const device = this._renderer.gpu.device;
    const params = fillSortParams(draw, cloud);
    const encoder = device.createCommandEncoder({ label: 'splat_sort' });
    const pass = encoder.beginComputePass();

    device.queue.writeBuffer(state.params, 0, params);
    device.queue.writeBuffer(state.drawArgs, 4, ZERO);
    encodeSort(pass, pipelines, state.sortGroup, Math.ceil(Math.min(cloud.budget, cloud.data.count) / SORT_BLOCK));
    pass.end();

    const counting = state.sortCount++ % COUNT_EVERY === 0 && state.copyCount(encoder);

    submitList[0] = encoder.finish();
    device.queue.submit(submitList);
    submitList[0] = null!;
    if (counting) state.readCount(this._onCount);
  }

  /** Draws what this camera's last sort kept; a camera that was never prepared draws nothing */
  public draw(draw: PipeDraw, shader: Shader, geometry: Geometry, state: State): void {
    const sortState = this._states.get(draw.cameraData);

    if (!sortState) return;
    shader.groups[2] = sortState.drawGroup;
    drawOptions.geometry = geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.indirectBuffer = sortState.drawArgs;
    this._renderer.encoder.drawIndirect(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;
  }

  public destroy(): void {
    this._states.forEach((state) => state.destroy());
    this._states.clear();
    this._shared.splats.destroy();
    this._shared.uniforms.buffer?.destroy();
    this._shared.sortKeys.destroy();
    this._shared.halfSorted.destroy();
    this._shared.digitCounts.destroy();
  }

  private _state(camera: CameraData, pipelines: SplatSortPipelines): SplatSortStateGpu {
    let state = this._states.get(camera);

    if (!state) {
      state = new SplatSortStateGpu(this._renderer, pipelines.layout, this._shared, this._slots);
      this._states.set(camera, state);
    }

    return state;
  }
}
