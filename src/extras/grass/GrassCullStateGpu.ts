import { BindGroup, Buffer, BufferUsage } from 'pixi.js';
import type { UniformGroup, WebGPURenderer } from 'pixi.js';

/**
 * Bytes of the cull's uniform block: six planes, then the eye, the first patch, the patch radius and the grid, a
 * `vec4` each, as `GrassDrawGpu`'s compute shader declares them
 * @internal
 */
export const GRASS_CULL_BYTES = 160;

/**
 * One camera's cull of a grass field on WebGPU: the visible patches, the indirect draw args and the bind group that
 * draws them. Each camera has its own, since every draw of a WebGPU frame reads its buffers after the frame's last write
 * @internal
 */
export class GrassCullStateGpu {
  /** The pipe's frame number of the last cull, so a second pass from the same camera doesn't cull again */
  public culledFrame = -1;
  /** The pipe's frame number of the last prepare or draw, which `GrassDrawGpu` ages states out by */
  public usedFrame = 0;

  /** `drawIndexedIndirect`'s five `u32`s; the cull adds to the instance count after the pipe zeroes it */
  public readonly args: Buffer;
  public readonly visiblePatches: Buffer;
  public readonly cullUniforms: GPUBuffer;
  /** The draw's `pipe` group */
  public readonly bindGroup: BindGroup;

  private _computeBindGroup: GPUBindGroup | null = null;
  /** The GPU buffers `_computeBindGroup` holds; pixi makes new ones when it collects or reallocates the pixi buffer */
  private _computeArgs: GPUBuffer | null = null;
  private _computeVisible: GPUBuffer | null = null;

  constructor(
    renderer: WebGPURenderer,
    uniforms: UniformGroup,
    blades: Buffer,
    patchCount: number,
    indexCount: number,
  ) {
    this.args = new Buffer({
      data: new Uint32Array([indexCount, 0, 0, 0, 0]),
      usage: BufferUsage.STORAGE | BufferUsage.INDIRECT | BufferUsage.COPY_DST,
      label: 'grass_draw_args',
    });
    this.visiblePatches = new Buffer({
      size: patchCount * 4,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'grass_visible_patches',
    });
    this.cullUniforms = renderer.gpu.device.createBuffer({
      size: GRASS_CULL_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      label: 'grass_cull',
    });
    this.bindGroup = new BindGroup({ pipe: uniforms, uGrassBlades: blades, uGrassVisiblePatches: this.visiblePatches });
  }

  /** The compute pass's group, made again only when pixi gave either buffer a new GPU copy */
  public computeBindGroup(renderer: WebGPURenderer, layout: GPUBindGroupLayout): GPUBindGroup {
    const args = renderer.buffer.getGPUBuffer(this.args);
    const visible = renderer.buffer.getGPUBuffer(this.visiblePatches);

    if (!this._computeBindGroup || args !== this._computeArgs || visible !== this._computeVisible) {
      this._computeArgs = args;
      this._computeVisible = visible;
      this._computeBindGroup = renderer.gpu.device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.cullUniforms } },
          { binding: 1, resource: { buffer: args } },
          { binding: 2, resource: { buffer: visible } },
        ],
        label: 'grass_cull',
      });
    }

    return this._computeBindGroup;
  }

  public destroy(): void {
    this.bindGroup.destroy();
    this.args.destroy();
    this.visiblePatches.destroy();
    this.cullUniforms.destroy();
    this._computeBindGroup = null;
    this._computeArgs = null;
    this._computeVisible = null;
  }
}
