import type { Frustum } from '../math/misc/Frustum';
import type { Box } from '../math/shapes/Box';
import type { CameraData } from './CameraData';
import type { CullResults } from './render-passes/CullResults';
import type { RenderSession } from './render-passes/RenderSession';

/**
 * One bit per mode, as `RenderPassBit` has one per pass
 * @internal
 */
export const DrawModeBit = { DEPTH: 1 << 0, SHADED: 1 << 1 } as const;

/**
 * What one draw of one pass from one camera needs; the caller makes one and refills it per call
 * @internal
 */
export interface PipeDraw {
  /** Picks each pipe's draw data for the pass */
  passBit: number;
  /** One `DrawModeBit`: `DEPTH` for a shadow map, `SHADED` for a forward pass */
  mode: number;
  /** A camera's or a shadow cascade's; its bind group goes at group 1 */
  cameraData: CameraData;
  /** The camera's `cullFrustum`, which a user may have replaced, or the cascade's own */
  cullFrustum: Frustum;
  /** The caller's cull state, kept across frames: a forward pass's or a light's. WebGL ignores it */
  cullResults: CullResults;
  /** Which of the caller's results this draw uses: the cascade, else 0 */
  cullIndex: number;
  /** `'distance'` sorts back to front from `cameraData.position` every frame */
  sort: 'key' | 'distance';
  /** Whether the pipe may keep draw work between frames */
  cache: boolean;
}

/**
 * Drops what `draw` holds of the frame, so a view pipe, which outlives its views, pins no camera or pass
 * @internal
 */
export function releasePipeDraw(draw: PipeDraw): void {
  draw.cameraData = null!;
  draw.cullFrustum = null!;
  draw.cullResults = null!;
}

/**
 * One source of draws in a view
 * @internal
 */
export interface DrawPipe {
  /** The `DrawModeBit`s the pipe draws, ORed; a pass skips a pipe that lacks its mode */
  readonly modes: number;

  /** Uploads and rebuilds what changed since last frame; nothing is bound yet */
  update(session: RenderSession): void;

  /** Whether anything is in the pass, hidden or not; cheap, since every pass asks every frame */
  hasDraws(passBit: number): boolean;

  /** Work that must finish before a target is bound, such as a cull compute; may do nothing */
  prepare(draw: PipeDraw, session: RenderSession): void;

  /** Draws into the bound target; must not bind a target or end the GPU pass */
  draw(draw: PipeDraw, session: RenderSession): void;

  /**
   * How many renderables the pipe draws in the pass, among what is visible
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   */
  renderableCount(passBit: number): number;

  /**
   * Grows `out` to hold what the pipe draws in the pass, in world space; may walk every renderable
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   */
  renderableBounds(passBit: number, out: Box): void;

  /** Rebuilds every pass's draw data next frame, since something it bakes was reallocated */
  invalidateDrawCaches(): void;

  /** Re-records what replays and keeps the draw data; one pass's, or every pass's with no bit */
  invalidateBundleCaches(passBit?: number): void;

  /** Frees GPU memory and recorded draws, keeps CPU data; the next `update` rebuilds */
  unload(): void;

  destroy(): void;
}
