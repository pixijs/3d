/**
 * The pipe this example teaches: it draws every `GaussianSplats3D` in the view's scene, sorted back to front
 *
 * The view hands it each cloud through `attach`, because the cloud's `renderPipeId` is this pipe's `id`. Each cloud
 * gets an adaptor, the pipe's half for the renderer: `SplatAdaptorGpu` on WebGPU, `SplatAdaptorGl` on WebGL. Once a
 * frame, `update` copies each cloud's place in the world into its adaptor. Before the transparent pass binds its
 * target, `prepare` culls and sorts each cloud for the pass's camera in a compute pass, and keeps the result by the
 * pass's `passUid` until `releasePass` says the pass went. Then `draw` draws each cloud with one indirect draw, as many
 * splats as the cull kept.
 *
 * The splats blend, so they draw in the transparent pass, after the opaque meshes: they test the depth the meshes
 * wrote, so a mesh in front hides them, and write none, so they never hide each other.
 *
 * WebGL has no compute, so there each cloud sorts on the CPU inside `draw`, with the same keys.
 */

import { DrawModeBit, RenderPassBit, stateFor3D } from '@pixi/3d';
import type { Container3D, DrawPipe, PipeDrawOptions, RenderSession } from '@pixi/3d';
import { Geometry, RendererType } from 'pixi.js';
import type { Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { SPLAT_PIPE_ID } from './GaussianSplats3D';
import type { GaussianSplats3D } from './GaussianSplats3D';
import { SplatAdaptorGl } from './SplatAdaptorGl';
import { SplatAdaptorGpu } from './SplatAdaptorGpu';
import { splatBitGl, splatBitGpu, splatTemplate } from './splatBits';
import { buildSortPipelines } from './splatSort';
import type { SplatSortPipelines } from './splatSort';

/** Draws Gaussian splat clouds in the view's transparent pass */
export class GaussianSplatPipe implements DrawPipe {
  public readonly id = SPLAT_PIPE_ID;
  /** `SHADED` is the forward passes' mode; without `DEPTH`, no shadow map calls this pipe */
  public readonly modes = DrawModeBit.SHADED;
  /** `false` keeps each camera's last order as the camera and the cloud move, which shows what the sort is for */
  public sort = true;

  private readonly _clouds: GaussianSplats3D[] = [];
  /** Each cloud's adaptor for the renderer, made on its first frame and freed when it leaves or the view unloads */
  private readonly _adaptors = new Map<GaussianSplats3D, SplatAdaptorGpu | SplatAdaptorGl>();
  /**
   * One square, its corners at plus and minus 2, drawn once per splat. The corner is named `aPosition` because pixi's
   * WebGPU renderer remembers which attribute to bind by the geometry's layout, not its names: a lone `float32x2`
   * named anything else is bound by the name of the first such geometry drawn, which here is an `aPosition`.
   */
  private readonly _geometry = new Geometry({
    attributes: { aPosition: { buffer: new Float32Array([-2, -2, 2, -2, 2, 2, -2, 2]), format: 'float32x2' } },
    indexBuffer: [0, 1, 2, 0, 2, 3],
  });
  /** Tests the meshes' depth and writes none; pixi's `'normal'` blend takes premultiplied colour */
  private readonly _state = stateFor3D();
  private _renderer: WebGLRenderer | WebGPURenderer | null = null;
  /** The sort, on WebGPU only */
  private _pipelines: SplatSortPipelines | null = null;
  /** Compiled on the first draw, for the renderer that draws it */
  private _shader: Shader | null = null;
  private _drawCalls = 0;

  constructor() {
    this._state.culling = false;
    this._state.depthMask = false;
    this._state.blend = true;
    this._state.blendMode = 'normal';
  }

  /** Splats the last cull kept, the first cloud's; on WebGPU, read back from the GPU every thirtieth sort */
  public get drawnCount(): number {
    const first = this._clouds[0];

    return (first && this._adaptors.get(first)?.drawnCount) ?? 0;
  }

  /** The view calls it when a cloud joins its scene, which can be before `init` */
  public attach(node: Container3D): void {
    // Only clouds carry this pipe's id, so the node is one.
    this._clouds.push(node as GaussianSplats3D);
  }

  public detach(node: Container3D): void {
    const cloud = node as GaussianSplats3D;

    this._clouds.splice(this._clouds.indexOf(cloud), 1);
    this._adaptors.get(cloud)?.destroy();
    this._adaptors.delete(cloud);
  }

  /** The view calls it on its first render, and again after it unloads, maybe with another renderer */
  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._renderer = renderer;
    if (renderer.type === RendererType.WEBGPU) {
      this._pipelines = buildSortPipelines((renderer as WebGPURenderer).gpu.device);
    }
  }

  /** Once a frame, before any pass: makes a new cloud's adaptor, and copies each cloud's place in the world */
  public update(): void {
    this._drawCalls = 0;

    for (const cloud of this._clouds) {
      let adaptor = this._adaptors.get(cloud);

      if (!adaptor) {
        adaptor = this._pipelines
          ? new SplatAdaptorGpu(this._renderer as WebGPURenderer, cloud)
          : new SplatAdaptorGl(this._renderer as WebGLRenderer, cloud);
        this._adaptors.set(cloud, adaptor);
      }
      adaptor.update(cloud);
    }
  }

  /** The splats blend, so they are in the transparent pass, and bring it into the frame while a cloud is attached */
  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.TRANSPARENT && this._clouds.length > 0;
  }

  /** Before the pass binds its target, where a compute pass can run: sorts each cloud for this pass, on WebGPU */
  public prepare(options: PipeDrawOptions): void {
    if (options.passBit !== RenderPassBit.TRANSPARENT || !this._pipelines) return;

    for (const cloud of this._clouds) {
      if (!cloud.worldVisible) continue;
      (this._adaptors.get(cloud) as SplatAdaptorGpu).prepare(options, cloud, this._pipelines, this.sort);
    }
  }

  /** Every forward pass calls this, whatever `hasDraws` answered, so it checks the pass again */
  public draw(options: PipeDrawOptions, session: RenderSession): void {
    if (options.passBit !== RenderPassBit.TRANSPARENT) return;

    const bit = this._pipelines ? splatBitGpu : splatBitGl;
    const shader = (this._shader ??= session.renderer.material3d.compileViewShader([bit], splatTemplate));

    // The first two groups are the engine's: the view's values, then this pass's camera. The third is each cloud's.
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = options.cameraData.bindGroup;

    for (const cloud of this._clouds) {
      if (!cloud.worldVisible) continue;

      const adaptor = this._adaptors.get(cloud)!;

      if (adaptor instanceof SplatAdaptorGpu) adaptor.draw(options, shader, this._geometry, this._state);
      else adaptor.draw(options, cloud, shader, this._geometry, this._state, this.sort);
      this._drawCalls++;
    }
  }

  /** A pass went, such as when the view rebuilds its graph: frees each cloud's sort for it */
  public releasePass(passUid: number): void {
    for (const adaptor of this._adaptors.values()) {
      if (adaptor instanceof SplatAdaptorGpu) adaptor.releasePass(passUid);
    }
  }

  public drawCallCount(): number {
    return this._drawCalls;
  }

  /** Frees every cloud's adaptor, the sort and the shader; the clouds stay, and the next frame builds them again */
  public unload(): void {
    for (const adaptor of this._adaptors.values()) adaptor.destroy();
    this._adaptors.clear();
    this._pipelines = null;
    this._shader = null;
    this._geometry.unload();
  }
}
