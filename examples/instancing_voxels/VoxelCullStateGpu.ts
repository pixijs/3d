/**
 * One camera's cull on WebGPU: its indirect draw args, its list of visible pages, its cull uniforms, and the two bind
 * groups that read them
 *
 * Each camera, and each shadow cascade, has its own. A WebGPU frame runs every draw after its last buffer write, so
 * cameras that shared one list would all draw the last camera's pages.
 */

import { BindGroup, Buffer, BufferUsage } from 'pixi.js';
import type { UniformGroup, WebGPURenderer } from 'pixi.js';

import { CULL_UNIFORM_BYTES } from './voxelCullWgsl';

export class VoxelCullStateGpu {
  /** The frame of the last cull, so a second pass from the same camera reuses it */
  public culledFrame = -1;
  /** The frame of the last prepare or draw; `VoxelDrawGpu` frees a state left unused for long */
  public usedFrame = 0;
  /** `drawIndexedIndirect`'s five words; the cull adds to the instance count after the pipe zeroes it, and the pane reads it back */
  public readonly args: Buffer;
  public readonly visible: Buffer;
  public readonly uniforms: Buffer;
  /** The draw's `pipe` group */
  public readonly bindGroup: BindGroup;

  private _computeBindGroup: GPUBindGroup | null = null;
  /** The GPU buffers `_computeBindGroup` holds; pixi makes new ones when it collects a buffer */
  private readonly _bound: (GPUBuffer | null)[] = [null, null, null, null, null];

  constructor(pipeUniforms: UniformGroup, quads: Buffer, headers: Buffer, volumes: Buffer, pageCapacity: number) {
    this.args = new Buffer({
      data: new Uint32Array([6, 0, 0, 0, 0]),
      usage: BufferUsage.STORAGE | BufferUsage.INDIRECT | BufferUsage.COPY_DST | BufferUsage.COPY_SRC,
      label: 'voxel_draw_args',
    });
    this.visible = new Buffer({
      size: pageCapacity * 4,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'voxel_visible',
    });
    this.uniforms = new Buffer({
      size: CULL_UNIFORM_BYTES,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
      label: 'voxel_cull',
    });
    this.bindGroup = new BindGroup({
      pipe: pipeUniforms,
      uVoxelQuads: quads,
      uVoxelHeaders: headers,
      uVoxelVolumes: volumes,
      uVoxelVisible: this.visible,
    });
  }

  /** The compute pass's group, made again only when pixi gave one of its buffers a new GPU copy */
  public computeBindGroup(
    renderer: WebGPURenderer,
    layout: GPUBindGroupLayout,
    headers: Buffer,
    volumes: Buffer,
  ): GPUBindGroup {
    const buffers = renderer.buffer;
    const bound = this._bound;
    const uniforms = buffers.getGPUBuffer(this.uniforms);
    const headerBuffer = buffers.getGPUBuffer(headers);
    const volumeBuffer = buffers.getGPUBuffer(volumes);
    const args = buffers.getGPUBuffer(this.args);
    const visible = buffers.getGPUBuffer(this.visible);

    if (
      !this._computeBindGroup ||
      bound[0] !== uniforms ||
      bound[1] !== headerBuffer ||
      bound[2] !== volumeBuffer ||
      bound[3] !== args ||
      bound[4] !== visible
    ) {
      bound[0] = uniforms;
      bound[1] = headerBuffer;
      bound[2] = volumeBuffer;
      bound[3] = args;
      bound[4] = visible;
      this._computeBindGroup = renderer.gpu.device.createBindGroup({
        layout,
        entries: bound.map((buffer, binding) => ({ binding, resource: { buffer: buffer! } })),
        label: 'voxel_cull',
      });
    }

    return this._computeBindGroup;
  }

  public destroy(): void {
    this.bindGroup.destroy();
    this.args.destroy();
    this.visible.destroy();
    this.uniforms.destroy();
    this._computeBindGroup = null;
    this._bound.fill(null);
  }
}
