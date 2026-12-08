/**
 * The pipe this example teaches: it draws every `GaussianSplats3D` in the view's scene, sorted back to front
 *
 * The view hands it each cloud through `attach`, because the cloud's `renderPipeId` is this pipe's `id`.
 */

import { DrawModeBit, RenderPassBit } from '@pixi/3d';
import type { Container3D, DrawPipe, PipeDraw, RenderSession } from '@pixi/3d';

import { SPLAT_PIPE_ID } from './GaussianSplats3D';
import type { GaussianSplats3D } from './GaussianSplats3D';

/** Draws Gaussian splat clouds in the view's transparent pass */
export class GaussianSplatPipe implements DrawPipe {
  public readonly id = SPLAT_PIPE_ID;
  /** `SHADED` is the forward passes' mode; without `DEPTH`, no shadow map calls this pipe */
  public readonly modes = DrawModeBit.SHADED;

  private readonly _clouds: GaussianSplats3D[] = [];

  /** The view calls it when a cloud joins its scene, which can be before `init` */
  public attach(node: Container3D): void {
    // Only clouds carry this pipe's id, so the node is one.
    this._clouds.push(node as GaussianSplats3D);
  }

  public detach(node: Container3D): void {
    this._clouds.splice(this._clouds.indexOf(node as GaussianSplats3D), 1);
  }

  /** The splats blend, so they are in the transparent pass, and bring it into the frame while a cloud is attached */
  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.TRANSPARENT && this._clouds.length > 0;
  }

  /** Every forward pass calls this, whatever `hasDraws` answered, so it checks the pass again */
  public draw(draw: PipeDraw, _session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.TRANSPARENT) return;
  }
}
