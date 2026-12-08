/**
 * The pipe this example teaches: it draws every `GaussianSplats3D` in the view's scene, sorted back to front
 *
 * The view hands it each cloud through `attach`, because the cloud's `renderPipeId` is this pipe's `id`. Once a frame,
 * `update` copies each cloud's place in the world into its draw. The splats blend, so they draw in the transparent
 * pass, after the opaque meshes: they test the depth the meshes wrote, so a mesh in front hides them, and write none,
 * so they never hide each other.
 */

import { DrawModeBit, RenderPassBit, stateFor3D } from '@pixi/3d';
import type { Container3D, DrawPipe, PipeDraw, RenderSession } from '@pixi/3d';
import { Geometry } from 'pixi.js';
import type { Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { SPLAT_PIPE_ID } from './GaussianSplats3D';
import type { GaussianSplats3D } from './GaussianSplats3D';
import { splatBitGpu, splatTemplate } from './splatBits';
import { SplatDrawGpu } from './SplatDrawGpu';

/** Draws Gaussian splat clouds in the view's transparent pass */
export class GaussianSplatPipe implements DrawPipe {
  public readonly id = SPLAT_PIPE_ID;
  /** `SHADED` is the forward passes' mode; without `DEPTH`, no shadow map calls this pipe */
  public readonly modes = DrawModeBit.SHADED;

  private readonly _clouds: GaussianSplats3D[] = [];
  /** Each cloud's GPU half, made on its first frame and freed when it leaves */
  private readonly _draws = new Map<GaussianSplats3D, SplatDrawGpu>();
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
  private _renderer: WebGPURenderer | null = null;
  /** Compiled on the first draw, for the renderer that draws it */
  private _shader: Shader | null = null;
  private _drawCalls = 0;

  constructor() {
    this._state.culling = false;
    this._state.depthMask = false;
    this._state.blend = true;
    this._state.blendMode = 'normal';
  }

  /** The view calls it when a cloud joins its scene, which can be before `init` */
  public attach(node: Container3D): void {
    // Only clouds carry this pipe's id, so the node is one.
    this._clouds.push(node as GaussianSplats3D);
  }

  public detach(node: Container3D): void {
    const cloud = node as GaussianSplats3D;

    this._clouds.splice(this._clouds.indexOf(cloud), 1);
    this._draws.get(cloud)?.destroy();
    this._draws.delete(cloud);
  }

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._renderer = renderer as WebGPURenderer;
  }

  /** Once a frame, before any pass: makes a new cloud's GPU half, and copies each cloud's place in the world */
  public update(): void {
    this._drawCalls = 0;

    for (const cloud of this._clouds) {
      let draw = this._draws.get(cloud);

      if (!draw) {
        draw = new SplatDrawGpu(this._renderer!, cloud);
        this._draws.set(cloud, draw);
      }
      draw.update(cloud);
    }
  }

  /** The splats blend, so they are in the transparent pass, and bring it into the frame while a cloud is attached */
  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.TRANSPARENT && this._clouds.length > 0;
  }

  /** Every forward pass calls this, whatever `hasDraws` answered, so it checks the pass again */
  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.TRANSPARENT) return;

    const shader = (this._shader ??= session.renderer.material3d.compileViewShader([splatBitGpu], splatTemplate));

    // The first two groups are the engine's: the view's values, then this pass's camera. The third is each cloud's.
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;

    for (const cloud of this._clouds) {
      if (!cloud.worldVisible) continue;

      this._draws.get(cloud)!.draw(draw, cloud, shader, this._geometry, this._state);
      this._drawCalls++;
    }
  }

  public drawCallCount(): number {
    return this._drawCalls;
  }

  /** Frees every cloud's GPU half and the shader; the clouds stay attached, and the next frame builds them again */
  public unload(): void {
    for (const draw of this._draws.values()) draw.destroy();
    this._draws.clear();
    this._shader = null;
    this._geometry.unload();
  }
}
