/** One cloud on WebGPU: its splats in a storage buffer, and the draw that reads them through an order */

import type { PipeDraw } from '@pixi/3d';
import { BindGroup, Buffer, BufferUsage, UniformGroup } from 'pixi.js';
import type { Geometry, GpuEncoderSystem, Shader, State, WebGPURenderer } from 'pixi.js';

import type { GaussianSplats3D } from './GaussianSplats3D';

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GpuEncoderSystem['draw']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  instanceCount: 0,
};

export class SplatDrawGpu {
  private readonly _renderer: WebGPURenderer;
  private readonly _splats: Buffer;
  private readonly _order: Buffer;
  /** The draw's `splats` group: the cloud's model matrix and splat scale, then the two storage buffers */
  private readonly _uniforms = new UniformGroup({
    uModel: { value: new Float32Array(16), type: 'mat4x4<f32>' },
    uSplatScale: { value: 1, type: 'f32' },
  });
  private readonly _bindGroup: BindGroup;

  constructor(renderer: WebGPURenderer, cloud: GaussianSplats3D) {
    const { words, count } = cloud.data;

    this._renderer = renderer;
    this._splats = new Buffer({ data: words, usage: BufferUsage.STORAGE | BufferUsage.COPY_DST, label: 'splats' });
    this._order = new Buffer({
      data: Uint32Array.from({ length: count }, (_, i) => i),
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'splat_order',
    });
    this._bindGroup = new BindGroup({ splats: this._uniforms, uSplats: this._splats, uSplatOrder: this._order });
  }

  /** Once a frame: the cloud's place in the world and its splat scale, the same for every camera */
  public update(cloud: GaussianSplats3D): void {
    const uniforms = this._uniforms.uniforms;

    (uniforms.uModel as Float32Array).set(cloud.worldTransform.elements);
    uniforms.uSplatScale = cloud.splatScale;
    this._uniforms.update();
  }

  public draw(_draw: PipeDraw, cloud: GaussianSplats3D, shader: Shader, geometry: Geometry, state: State): void {
    shader.groups[2] = this._bindGroup;
    drawOptions.geometry = geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.instanceCount = cloud.budget;
    this._renderer.encoder.draw(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
  }

  public destroy(): void {
    this._bindGroup.destroy();
    this._splats.destroy();
    this._order.destroy();
    this._uniforms.buffer?.destroy();
  }
}
