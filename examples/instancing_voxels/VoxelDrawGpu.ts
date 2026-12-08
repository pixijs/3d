/**
 * The voxel pipe on WebGPU: the quads, page headers and volume rows as storage buffers, uploaded in the ranges that
 * changed, and a cull per camera in a compute pass that feeds one indirect draw
 *
 * Each cull submits its own command encoder in `prepare`, before the pass binds its target. WebGPU runs submitted
 * work in order, so the cull is done before the frame's draws, which pixi submits at the end of the frame.
 *
 * How many pages the cull kept exists only on the GPU. For the pane, the main camera's cull copies its instance count
 * into a small buffer the CPU maps a few frames later, kept with the pages in use at that cull; while that buffer is
 * mapping, no new copy is made.
 */

import type { CameraData, PipeDraw } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';
import type { Geometry, GpuEncoderSystem, Shader, State, UniformGroup, WebGPURenderer } from 'pixi.js';

import { voxelBitGpu } from './voxelBitGpu';
import { VoxelCullStateGpu } from './VoxelCullStateGpu';
import { CULL_UNIFORM_BYTES, CULL_WORKGROUP, VOXEL_CULL_WGSL } from './voxelCullWgsl';
import { PAGE_QUADS, VOLUME_ROW_VEC4S } from './voxelFaces';
import type { VoxelPages } from './VoxelPages';
import type { VoxelBackend, VoxelCull } from './VoxelPipe';

const ROW_BYTES = VOLUME_ROW_VEC4S * 16;
const PAGE_BYTES = PAGE_QUADS * 8;
/** Frames a camera's cull state lives unused before it's freed, as the engine's own per-camera state does */
const IDLE_FRAMES = 120;
const ZERO_COUNT = new Uint32Array(1);

/** Refilled per submit and per draw and emptied after, so neither allocates nor pins anything */
const submitList: GPUCommandBuffer[] = [];
const drawOptions: Parameters<GpuEncoderSystem['drawIndirect']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  indirectBuffer: null!,
  indirectOffset: 0,
};

export class VoxelDrawGpu implements VoxelBackend {
  public readonly vertexBits = [voxelBitGpu];
  /** -1 until the first read-back lands */
  public drawnShare = -1;

  private readonly _renderer: WebGPURenderer;
  private readonly _uniforms: UniformGroup;
  private readonly _geometry: Geometry;
  private readonly _volumes: Buffer;
  private readonly _cullData = new Float32Array(CULL_UNIFORM_BYTES / 4);
  private readonly _cullPages = new Uint32Array(this._cullData.buffer, 112, 4);
  /** Keyed by `PipeDraw.cameraData`, which stays the same object for one camera or one cascade */
  private readonly _states = new Map<CameraData, VoxelCullStateGpu>();
  private readonly _freeIdle = (state: VoxelCullStateGpu, camera: CameraData): void => {
    if (this._frame - state.usedFrame < IDLE_FRAMES) return;
    state.destroy();
    this._states.delete(camera);
  };
  private _frame = 0;
  private _quads: Buffer | null = null;
  private _headers: Buffer | null = null;
  private _pageCapacity = 0;
  /** Pages in use at this frame's upload, which a read-back is counted against */
  private _pagesUsed = 0;
  private _version = -1;
  private _pipeline: GPUComputePipeline | null = null;
  private _layout: GPUBindGroupLayout | null = null;
  /** Four bytes the main camera's instance count is copied into, and whether a map of it is under way */
  private _readback: GPUBuffer | null = null;
  private _reading = false;
  /** The device the pipeline, layout, read-back buffer and cull states were made on */
  private _device: GPUDevice | null = null;

  constructor(renderer: WebGPURenderer, uniforms: UniformGroup, rows: Float32Array, geometry: Geometry) {
    this._renderer = renderer;
    this._uniforms = uniforms;
    this._geometry = geometry;
    this._volumes = new Buffer({
      data: rows,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'voxel_volumes',
    });
  }

  /** Uploads the dirty page ranges, or makes every buffer again when the store grew; frees idle cameras' states */
  public upload(pages: VoxelPages, rowCount: number): void {
    this._frame++;
    if (this._renderer.gpu.device !== this._device) this._changeDevice();
    this._states.forEach(this._freeIdle);
    this._pagesUsed = pages.used;

    if (pages.version !== this._version) this._rebuild(pages);
    else {
      for (let i = 0; i < pages.rangeCount; i++) {
        const start = pages.rangeStarts[i];
        const end = pages.rangeEnds[i];

        this._quads!.update((end - start) * PAGE_BYTES, start * PAGE_BYTES);
        this._headers!.update((end - start) * 8, start * 8);
      }
    }

    if (rowCount > 0) this._volumes.update(rowCount * ROW_BYTES);
  }

  /** Culls once per camera per frame; a later pass from the same camera reuses the result */
  public prepare(draw: PipeDraw, cull: VoxelCull): void {
    let state = this._states.get(draw.cameraData);

    if (!state) {
      state = new VoxelCullStateGpu(this._uniforms, this._quads!, this._headers!, this._volumes, this._pageCapacity);
      this._states.set(draw.cameraData, state);
    }
    state.usedFrame = this._frame;
    if (state.culledFrame === this._frame) return;
    state.culledFrame = this._frame;

    const renderer = this._renderer;
    const device = renderer.gpu.device;
    const data = this._cullData;

    data.set(cull.planes);
    data.set(cull.eye, 24);
    this._cullPages[0] = this._pageCapacity;
    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(state.uniforms), 0, data);
    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(state.args), 4, ZERO_COUNT);

    if (!this._pipeline) this._buildPipeline(device);

    const encoder = device.createCommandEncoder({ label: 'voxel_cull' });
    const pass = encoder.beginComputePass();

    pass.setPipeline(this._pipeline!);
    pass.setBindGroup(0, state.computeBindGroup(renderer, this._layout!, this._headers!, this._volumes));
    pass.dispatchWorkgroups(Math.ceil(this._pageCapacity / CULL_WORKGROUP));
    pass.end();

    const read = cull.main && !this._reading;

    if (read) {
      this._readback ??= device.createBuffer({
        size: 4,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        label: 'voxel_drawn',
      });
      encoder.copyBufferToBuffer(renderer.buffer.getGPUBuffer(state.args), 4, this._readback, 0, 4);
    }
    submitList[0] = encoder.finish();
    device.queue.submit(submitList);
    submitList[0] = null!;
    if (read) this._readDrawn(this._readback!, this._pagesUsed);
  }

  /** Draws what this camera's last cull kept; a camera that was never prepared draws nothing */
  public draw(draw: PipeDraw, _cull: VoxelCull, shader: Shader, state: State): boolean {
    const cullState = this._states.get(draw.cameraData);
    if (!cullState) return false;

    shader.groups[2] = cullState.bindGroup;
    drawOptions.geometry = this._geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.indirectBuffer = this._renderer.buffer.getGPUBuffer(cullState.args);
    this._renderer.encoder.drawIndirect(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;

    return true;
  }

  public gpuBytes(): number {
    const pages = (this._quads?.data.byteLength ?? 0) + (this._headers?.data.byteLength ?? 0);

    return (
      pages + this._volumes.data.byteLength + this._states.size * (this._pageCapacity * 4 + CULL_UNIFORM_BYTES + 20)
    );
  }

  public destroy(): void {
    this._dropStates();
    this._quads?.destroy();
    this._headers?.destroy();
    this._volumes.destroy();
    this._readback?.destroy();
    this._readback = null;
    this._pipeline = null;
    this._layout = null;
  }

  /** Maps the copied count and keeps it as a share of `used`; a buffer destroyed meanwhile rejects the map, which is fine */
  private _readDrawn(buffer: GPUBuffer, used: number): void {
    this._reading = true;
    buffer
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        this.drawnShare = new Uint32Array(buffer.getMappedRange())[0] / PAGE_QUADS / Math.max(1, used);
        buffer.unmap();
      })
      .catch(() => undefined)
      .finally(() => (this._reading = false));
  }

  /**
   * Pixi replaces a lost device on the same renderer and makes its own buffers' GPU copies again from their data, so
   * the page buffers come back by themselves. What this class made on the old device can't be used on the new one.
   */
  private _changeDevice(): void {
    this._dropStates();
    this._readback?.destroy();
    this._readback = null;
    this._reading = false;
    this._pipeline = null;
    this._layout = null;
    this._device = this._renderer.gpu.device;
  }

  private _dropStates(): void {
    this._states.forEach((state) => state.destroy());
    this._states.clear();
  }

  /** New buffers at the store's new size; every camera's state bound the old ones, so they all go */
  private _rebuild(pages: VoxelPages): void {
    this._dropStates();
    this._quads?.destroy();
    this._headers?.destroy();

    const usage = BufferUsage.STORAGE | BufferUsage.COPY_DST;

    this._quads = new Buffer({ data: pages.quads, usage, label: 'voxel_quads' });
    this._headers = new Buffer({ data: pages.headers, usage, label: 'voxel_headers' });
    this._pageCapacity = pages.capacity;
    this._version = pages.version;
  }

  private _buildPipeline(device: GPUDevice): void {
    this._pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: {
        module: device.createShaderModule({ code: VOXEL_CULL_WGSL, label: 'voxel_cull' }),
        entryPoint: 'main',
      },
      label: 'voxel_cull',
    });
    this._layout = this._pipeline.getBindGroupLayout(0);
  }
}
