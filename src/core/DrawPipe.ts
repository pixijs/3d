import type { WebGLRenderer, WebGPURenderer } from 'pixi.js';

import type { Frustum } from '../math/misc/Frustum';
import type { Box } from '../math/shapes/Box';
import type { Container3D } from '../scene/Container3D';
import type { View3D } from '../scene/View3D';
import type { CameraData } from './CameraData';
import type { CullResults } from './render-passes/CullResults';
import type { RenderSession } from './render-passes/RenderSession';

/**
 * What a pass draws into, as bit flags
 *
 * A {@link DrawPipe} ORs the ones it draws into its {@link DrawPipe#modes | modes}, and each
 * {@link PipeDraw} carries the one its pass wants.
 * @category rendering
 * @advanced
 */
export const DrawModeBit = {
  /** Depth only, as a shadow map takes */
  DEPTH: 1 << 0,
  /** Colour and depth, as a forward pass such as the opaque or the transparent one takes */
  SHADED: 1 << 1,
} as const;

/**
 * One draw of one pass from one camera, as a {@link DrawPipe} receives it
 *
 * The pass keeps one object and refills it for every call, so read it during the call and keep
 * nothing from it.
 * @category rendering
 * @advanced
 */
export interface PipeDraw {
  /** The pass's bit, such as {@link RenderPassBit.OPAQUE} */
  passBit: number;
  /** One {@link DrawModeBit}: `DEPTH` for a shadow map, `SHADED` for a forward pass */
  mode: number;
  /**
   * The camera to draw from; for a shadow map, one cascade of the light
   *
   * Every pipe gets it, in every pass. Its {@link CameraData#bindGroup | bindGroup} is the same
   * camera as a shader binds it. It is the same object from frame to frame for one camera or one
   * cascade, so a pipe can key state it keeps per camera, such as a cull, by it.
   */
  cameraData: CameraData;
  /** What to cull against: the camera's {@link Camera3D#cullFrustum | cullFrustum}, or the cascade's own */
  cullFrustum: Frustum;
  /**
   * The caller's cull state, kept across frames: a forward pass's or a light's. WebGL ignores it
   * @internal
   */
  cullResults: CullResults;
  /**
   * Which of the caller's results this draw uses: the cascade, else 0
   * @internal
   */
  cullIndex: number;
  /** `'distance'` asks for back to front from the camera, as a blended pass needs; `'key'` leaves the order to the pipe */
  sort: 'key' | 'distance';
  /** Whether the pass redraws the same things most frames, so the pipe may keep draw work between them */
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
 * One source of draws in a {@link View3D}, beside its meshes
 *
 * Pass one to a view through its {@link View3DOptions#pipes | pipes} option. It draws in the
 * view's own passes, into the targets they bind: each forward pass and each shadow cascade calls
 * {@link DrawPipe#prepare | prepare} and then {@link DrawPipe#draw | draw} on every pipe whose
 * {@link DrawPipe#modes | modes} has the pass's mode. The view's meshes draw first, through a pipe
 * of the engine's own.
 *
 * A pipe brings its own geometry and shaders, and draws with pixi's `renderer.encoder`. Only
 * `modes`, `hasDraws`, `draw` and the two `renderable` methods are required.
 *
 * Every call brings the pass's camera, as {@link PipeDraw#cameraData}. Bind its
 * {@link CameraData#bindGroup | bindGroup} in your shader rather than copying a matrix into
 * uniforms of your own. On WebGPU a frame's draws all run after its last uniform write, so a
 * copied matrix draws every camera, and every shadow cascade, from the last one written.
 * `renderer.material3d`'s {@link MaterialSystemGpu#compileViewShader | compileViewShader} compiles a
 * shader that reads the camera without declaring it, and its
 * {@link MaterialSystemGpu#compileMaterialShader | compileMaterialShader} draws a material on
 * vertices of your own.
 * @example
 * ```ts
 * class MyPipe implements DrawPipe {
 *   public readonly modes = DrawModeBit.SHADED;
 *
 *   public hasDraws(passBit: number): boolean {
 *     return passBit === RenderPassBit.OPAQUE;
 *   }
 *
 *   public draw(draw: PipeDraw, session: RenderSession): void {
 *     if (draw.passBit !== RenderPassBit.OPAQUE) return;
 *
 *     myShader.groups[0] = draw.cameraData.bindGroup;
 *     session.renderer.encoder.draw({ geometry: myGeometry, shader: myShader, state: myState });
 *   }
 *
 *   public renderableCount(): number {
 *     return 0;
 *   }
 *
 *   public renderableBounds(): void {}
 * }
 *
 * const view = new View3D({ pipes: [new MyPipe()] });
 * ```
 * @category rendering
 * @advanced
 */
export interface DrawPipe {
  /** The {@link DrawModeBit}s the pipe draws, ORed; a pass skips a pipe that lacks its mode */
  readonly modes: number;

  /**
   * The {@link Container3D#renderPipeId | renderPipeId} this pipe draws scene nodes for
   *
   * The view hands each node with this id to {@link DrawPipe#attach | attach} when it joins the scene, and to
   * {@link DrawPipe#detach | detach} when it leaves. The view's own mesh pipe is `'mesh'`. A pipe that draws no scene
   * nodes, such as grass, leaves it out.
   */
  readonly id?: string;

  /**
   * Called when a node with this pipe's {@link DrawPipe#id | id} joins the view's scene, which can be before
   * {@link DrawPipe#init | init}
   * @param {Container3D} node - The node that joined.
   */
  attach?(node: Container3D): void;

  /**
   * Called when a node this pipe took leaves the view's scene
   * @param {Container3D} node - The node that left.
   */
  detach?(node: Container3D): void;

  /**
   * Makes what needs the renderer. The view calls it on its first render, before
   * {@link DrawPipe#update | update}, and again on the first render after its
   * {@link View3D#unload | unload}, which may be another renderer's.
   *
   * A pipe with `init` draws in one view: a second view that draws it throws. A pipe without it
   * may serve several.
   * @param {WebGLRenderer | WebGPURenderer} renderer - The renderer drawing the view.
   * @param {View3D} view3d - The view the pipe draws in.
   */
  init?(renderer: WebGLRenderer | WebGPURenderer, view3d: View3D): void;

  /**
   * Whether the pipe has nothing to draw in any pass
   *
   * The view asks every frame before {@link DrawPipe#update | update}, so answer from what the pipe holds, not from
   * lists `update` fills. While every pipe answers `true`, the view draws nothing, background included. Left out, the
   * pipe always has something to draw.
   */
  isEmpty?(): boolean;

  /**
   * Called once a frame before any pass runs, to upload or rebuild what changed; nothing is bound yet
   * @param {RenderSession} session - The frame being drawn.
   */
  update?(session: RenderSession): void;

  /**
   * Whether the pipe has anything in a pass, hidden or not
   *
   * A pass that no pipe has anything in doesn't run. Every pass asks every frame, so keep it cheap.
   * @param {number} passBit - The pass's bit, such as {@link RenderPassBit.OPAQUE} or {@link RenderPassBit.SHADOW}.
   */
  hasDraws(passBit: number): boolean;

  /**
   * Called before the pass's target is bound, for work that can't run inside a render pass, such
   * as a compute pass
   * @param {PipeDraw} draw - What the pass is about to draw.
   * @param {RenderSession} session - The frame being drawn.
   */
  prepare?(draw: PipeDraw, session: RenderSession): void;

  /**
   * Draws into the target the pass has bound
   *
   * Every pass of a mode the pipe has calls it, whatever {@link DrawPipe#hasDraws | hasDraws}
   * answered, so check `draw.passBit`. It must not bind another target or end the GPU pass.
   * @param {PipeDraw} draw - The pass, its camera and how to draw.
   * @param {RenderSession} session - The frame being drawn.
   */
  draw(draw: PipeDraw, session: RenderSession): void;

  /**
   * How many things the pipe draws in a pass, among what is visible
   *
   * Only a directional light's shadow fit asks, with {@link RenderPassBit.SHADOW}. A pipe that
   * casts no shadows returns 0.
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   * @param {number} passBit - The pass's bit.
   */
  renderableCount(passBit: number): number;

  /**
   * Grows a box to hold what the pipe draws in a pass, in world space
   *
   * Only a directional light's shadow fit asks, with {@link RenderPassBit.SHADOW}, so its shadow
   * map covers the pipe's casters. A pipe that casts no shadows does nothing.
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   * @param {number} passBit - The pass's bit.
   * @param {Box} out - The box to grow.
   */
  renderableBounds(passBit: number, out: Box): void;

  /**
   * Called when something the engine shares with every draw was re-created, such as a store
   * that grew; a pipe that bakes engine resources into draw data it keeps rebuilds that data
   */
  invalidateDrawCaches?(): void;

  /**
   * Called when what a pass binds changed, such as the environment or a texture the pass samples;
   * a pipe that records draws to replay records them again
   * @param {number} [passBit] - The one pass to record again; every pass when left out.
   */
  invalidateBundleCaches?(passBit?: number): void;

  /**
   * Called when a view setting that picks a shader changed, such as its fog, lights or shadows; a pipe that keeps the
   * shaders it compiled drops them here and compiles again on its next draw. A pipe whose shaders read none of them
   * leaves it out
   */
  onShaderSettingsChanged?(): void;

  /** How many draw calls the pipe made in the view's last frame, for debug tools that total a frame's draws */
  drawCallCount?(): number;

  /**
   * Frees the pipe's GPU memory and keeps its CPU data, so the next frame rebuilds; the view
   * calls it from its own {@link View3D#unload | unload}, and {@link DrawPipe#init | init} again
   * on its next render
   */
  unload?(): void;
}
