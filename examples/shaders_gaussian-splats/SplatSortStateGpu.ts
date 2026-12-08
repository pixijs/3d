/**
 * One camera's sort of one cloud on WebGPU: the order it wrote, the draw arguments it counted into, and the two bind
 * groups, the sort's and the draw's
 *
 * Each camera has its own, since every draw of a WebGPU frame runs after the frame's last sort: two cameras sharing an
 * order would both draw the second one's.
 */

import { BindGroup, Buffer, BufferUsage } from 'pixi.js';
import type { UniformGroup, WebGPURenderer } from 'pixi.js';

import { SORT_PARAMS_BYTES } from './splatSort';

/** The buffers every camera's sort of one cloud shares, which `SplatDrawGpu` owns */
export interface SplatSortShared {
  /** The draw's model matrix and splat scale */
  uniforms: UniformGroup;
  splats: Buffer;
  sortKeys: GPUBuffer;
  halfSorted: GPUBuffer;
  digitCounts: GPUBuffer;
}

/** The six indices of the square, then the instance count the sort fills, and three zeros */
const DRAW_ARGS = new Uint32Array([6, 0, 0, 0, 0]);

export class SplatSortStateGpu {
  /** The frame this camera last sorted or drew in, which `SplatDrawGpu` frees idle states by */
  public usedFrame = 0;
  /** What the last sort saw: the view-projection, the cloud's world matrix, the budget and the splat scale */
  public readonly lastSort = new Float64Array(34).fill(Number.NaN);
  /** Sorts since this camera's state was made; every thirtieth also reads the kept count back */
  public sortCount = 0;

  public readonly params: GPUBuffer;
  /** `drawIndexedIndirect`'s five `u32`; the sort zeroes and fills the instance count */
  public readonly drawArgs: GPUBuffer;
  /** The splats' indices, back to front, then the culled ones; a pixi `Buffer`, since the draw's group holds it */
  public readonly order: Buffer;
  /** The draw's `splats` group */
  public readonly drawGroup: BindGroup;
  public readonly sortGroup: GPUBindGroup;

  /** The kept count, copied out of `drawArgs` and mapped; null while a read is on its way */
  private _readback: GPUBuffer | null;

  constructor(renderer: WebGPURenderer, layout: GPUBindGroupLayout, shared: SplatSortShared, slots: number) {
    const device = renderer.gpu.device;

    this.params = device.createBuffer({
      size: SORT_PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      label: 'splat_sort_params',
    });
    this.drawArgs = device.createBuffer({
      size: DRAW_ARGS.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      label: 'splat_draw_args',
    });
    device.queue.writeBuffer(this.drawArgs, 0, DRAW_ARGS);
    this._readback = device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      label: 'splat_drawn_count',
    });
    this.order = new Buffer({
      data: Uint32Array.from({ length: slots }, (_, i) => i),
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'splat_order',
    });
    // The sort's raw bind group holds this buffer's GPU copy, so pixi must never collect it and make another.
    this.order.autoGarbageCollect = false;
    this.drawGroup = new BindGroup({ splats: shared.uniforms, uSplats: shared.splats, uSplatOrder: this.order });

    const buffers = [
      this.params,
      renderer.buffer.getGPUBuffer(shared.splats),
      shared.sortKeys,
      shared.halfSorted,
      shared.digitCounts,
      renderer.buffer.getGPUBuffer(this.order),
      this.drawArgs,
    ];

    this.sortGroup = device.createBindGroup({
      layout,
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
      label: 'splat_sort',
    });
  }

  /** Copies the kept count out, when no read is on its way; call it after the sort, on the same encoder */
  public copyCount(encoder: GPUCommandEncoder): boolean {
    if (!this._readback || this._readback.mapState !== 'unmapped') return false;
    encoder.copyBufferToBuffer(this.drawArgs, 4, this._readback, 0, 4);

    return true;
  }

  /** Maps the copied count once the GPU has done, and hands it to `onCount`; a state freed meanwhile never calls it */
  public readCount(onCount: (count: number) => void): void {
    const readback = this._readback!;

    readback
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        if (this._readback !== readback) return;
        onCount(new Uint32Array(readback.getMappedRange())[0]);
        readback.unmap();
      })
      .catch(() => undefined);
  }

  public destroy(): void {
    this.params.destroy();
    this.drawArgs.destroy();
    this._readback?.destroy();
    this._readback = null;
    this.drawGroup.destroy();
    this.order.destroy();
  }
}
