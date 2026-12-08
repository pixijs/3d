/**
 * The voxel pipe on WebGPU: the quads, page headers and volume rows as storage buffers, uploaded in the ranges that
 * changed
 */

import type { PipeDraw } from '@pixi/3d';
import { BindGroup, Buffer, BufferUsage } from 'pixi.js';
import type { Geometry, GpuEncoderSystem, Shader, State, UniformGroup, WebGPURenderer } from 'pixi.js';

import { voxelBitGpu } from './voxelBitGpu';
import { PAGE_QUADS, VOLUME_ROW_VEC4S } from './voxelFaces';
import type { VoxelPages } from './VoxelPages';
import type { VoxelBackend, VoxelCull } from './VoxelPipe';

const ROW_BYTES = VOLUME_ROW_VEC4S * 16;

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GpuEncoderSystem['draw']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  instanceCount: 0,
};

export class VoxelDrawGpu implements VoxelBackend {
  public readonly vertexBits = [voxelBitGpu];

  private readonly _renderer: WebGPURenderer;
  private readonly _uniforms: UniformGroup;
  private readonly _geometry: Geometry;
  private readonly _volumes: Buffer;
  private _quads: Buffer | null = null;
  private _headers: Buffer | null = null;
  private _visible: Buffer | null = null;
  private _visibleData = new Uint32Array(0);
  private _visibleCount = 0;
  private _bindGroup: BindGroup | null = null;
  private _version = -1;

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

  /** Uploads the dirty page ranges, or makes every buffer again when the store grew */
  public upload(pages: VoxelPages, rowCount: number): void {
    if (pages.version !== this._version) this._rebuild(pages);
    else {
      for (let i = 0; i < pages.rangeCount; i++) {
        const start = pages.rangeStarts[i];
        const end = pages.rangeEnds[i];

        this._quads!.update((end - start) * PAGE_QUADS * 8, start * PAGE_QUADS * 8);
        this._headers!.update((end - start) * 8, start * 8);
      }
    }

    if (rowCount > 0) this._volumes.update(rowCount * ROW_BYTES);

    // Step 2 draws every page in use; the cull per camera comes later.
    const headers = pages.headers;
    let count = 0;

    for (let page = 0; page < pages.capacity; page++) {
      if (headers[page * 2 + 1] >> 8) this._visibleData[count++] = page;
    }
    this._visibleCount = count;
    this._visible!.update(count * 4);
  }

  public draw(_draw: PipeDraw, _cull: VoxelCull, shader: Shader, state: State): void {
    if (this._visibleCount === 0) return;

    shader.groups[2] = this._bindGroup!;
    drawOptions.geometry = this._geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.instanceCount = this._visibleCount * PAGE_QUADS;
    this._renderer.encoder.draw(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
  }

  public gpuBytes(): number {
    return (this._quads?.data.byteLength ?? 0) + (this._headers?.data.byteLength ?? 0) + this._volumes.data.byteLength;
  }

  public destroy(): void {
    this._bindGroup?.destroy();
    this._quads?.destroy();
    this._headers?.destroy();
    this._visible?.destroy();
    this._volumes.destroy();
  }

  private _rebuild(pages: VoxelPages): void {
    this._bindGroup?.destroy();
    this._quads?.destroy();
    this._headers?.destroy();
    this._visible?.destroy();

    const usage = BufferUsage.STORAGE | BufferUsage.COPY_DST;

    this._quads = new Buffer({ data: pages.quads, usage, label: 'voxel_quads' });
    this._headers = new Buffer({ data: pages.headers, usage, label: 'voxel_headers' });
    this._visibleData = new Uint32Array(pages.capacity);
    this._visible = new Buffer({ data: this._visibleData, usage, label: 'voxel_visible' });
    this._bindGroup = new BindGroup({
      pipe: this._uniforms,
      uVoxelQuads: this._quads,
      uVoxelHeaders: this._headers,
      uVoxelVolumes: this._volumes,
      uVoxelVisible: this._visible,
    });
    this._version = pages.version;
  }
}
