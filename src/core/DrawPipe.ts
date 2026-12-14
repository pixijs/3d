import type { WebGLRenderer, WebGPURenderer } from 'pixi.js';

import type { Matrix4 } from '../math/matrix/Matrix4';
import type { Frustum } from '../math/misc/Frustum';
import type { Box } from '../math/shapes/Box';
import type { Pass3D } from '../post-processing/Pass3D';
import type { Container3D } from '../scene/Container3D';
import type { View3D } from '../scene/View3D';
import type { CameraData } from './CameraData';
import type { RenderSession } from './render-passes/RenderSession';

/**
 * What a pass draws into, as bit flags
 *
 * A {@link DrawPipe} ORs the ones it draws into its {@link DrawPipe#modes | modes}, and each
 * {@link PipeDrawOptions} carries the one its pass wants.
 * @category rendering
 * @advanced
 */
export const DrawModeBit = {
  /** Depth only, as a shadow map takes */
  DEPTH: 1 << 0,
  /** Colour and depth, as a shaded pass such as the opaque or the transparent one takes */
  SHADED: 1 << 1,
} as const;

/**
 * A mip chain of farthest-depth values built from a pass's depth attachment on WebGPU, for occlusion culling
 *
 * Each texel holds the farthest depth of the depth pixels it covers, in the pass's 0 to 1 clip space. The
 * engine owns the texture and rewrites it every frame the pass builds it, so bind `view` for the current
 * cull and copy any matrices you keep past the call.
 * @category rendering
 * @advanced
 */
export interface DepthPyramid {
  /** Every mip level of the `r32float` pyramid, starting at level 0 */
  readonly view: GPUTextureView;
  /** Width of mip level 0, in texels */
  readonly width: number;
  /** Height of mip level 0, in texels */
  readonly height: number;
  /** Number of mip levels in `view` */
  readonly mipLevelCount: number;
  /** World-to-clip matrix the depth was drawn with */
  readonly viewProjection: Matrix4;
  /** World-to-view matrix the depth was drawn with */
  readonly viewMatrix: Matrix4;
  /** View-to-clip projection matrix the depth was drawn with */
  readonly projection: Matrix4;
  /** Near plane distance of the camera that drew the depth */
  readonly near: number;
  /** Whether the camera that drew the depth was orthographic */
  readonly isOrthographic: boolean;
}

/**
 * One draw of one pass from one camera, as a {@link DrawPipe} receives it
 *
 * The pass keeps one object and refills it for every call, so read it during the call and keep
 * nothing from it.
 * @category rendering
 * @advanced
 */
export interface PipeDrawOptions {
  /** The pass's bit, such as {@link RenderPassBit.OPAQUE} */
  passBit: number;
  /** One {@link DrawModeBit}: `DEPTH` for a shadow map, `SHADED` for a shaded pass */
  mode: number;
  /**
   * The camera to draw from; for a shadow map, one cascade of the light
   *
   * Every pipe gets it, in every pass. Its {@link CameraData#bindGroup | bindGroup} is the same
   * camera as a shader binds it.
   */
  cameraData: CameraData;
  /** What to cull against: the camera's {@link Camera3D#cullFrustum | cullFrustum}, or the cascade's own */
  cullFrustum: Frustum;
  /**
   * A unique id for this pass, the same every frame, that you can cache work against
   *
   * Each shadow cascade counts as a pass of its own. Two passes can draw from one camera, so
   * `cameraData` can't tell them apart. A pass that goes calls
   * {@link DrawPipe#releasePass | releasePass} with it, so free what you keep for it there.
   */
  passUid: number;
  /** `'distance'` asks for back to front from the camera, as a blended pass needs; `'key'` leaves the order to the pipe */
  sort: 'key' | 'distance';
  /** Whether the pass redraws the same things most frames, so the pipe may keep draw work between them */
  cacheable: boolean;
  /**
   * Which half of a two-phase opaque pass is running when a pipe opts in through
   * {@link DrawPipe#usesDepthPyramid | usesDepthPyramid}: `'early'` draws occluders (culling against
   * last frame's depth pyramid when present), and `'late'` re-culls and draws what was hidden
   *
   * Undefined on every single-phase pass.
   */
  phase?: 'early' | 'late';
  /**
   * The pass's farthest-depth pyramid on WebGPU while {@link PipeDrawOptions#phase | phase} is set:
   * last frame's during `'early'` (or `null` before the first build or after a resize), and this
   * frame's Phase 1 depth during `'late'`
   */
  depthPyramid?: DepthPyramid | null;
}

/**
 * One source of draws in a {@link View3D}, beside its meshes
 *
 * Pass one to a view through its {@link View3DOptions#pipes | pipes} option. It draws in the
 * view's own passes, into the targets they bind: each shaded pass and each shadow cascade calls
 * {@link DrawPipe#prepare | prepare} and then {@link DrawPipe#draw | draw} on every pipe whose
 * {@link DrawPipe#modes | modes} has the pass's mode. The view's meshes draw first, through a pipe
 * of the engine's own.
 *
 * A pipe brings its own geometry and shaders, and draws with pixi's `renderer.encoder`. Only
 * `modes`, `hasDraws` and `draw` are required.
 *
 * Every call brings the pass's camera, as {@link PipeDrawOptions#cameraData}. Bind its
 * {@link CameraData#bindGroup | bindGroup} in your shader rather than copying a matrix into
 * uniforms of your own. On WebGPU a frame's draws all run after its last uniform write, so a
 * copied matrix draws every camera, and every shadow cascade, from the last one written.
 * `renderer.material3d`'s `compileViewShader` compiles a
 * shader that reads the camera without declaring it, and its
 * `compilePassShader` draws a material on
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
 *   public draw(options: PipeDrawOptions, session: RenderSession): void {
 *     if (options.passBit !== RenderPassBit.OPAQUE) return;
 *
 *     myShader.groups[0] = options.cameraData.bindGroup;
 *     session.renderer.encoder.draw({ geometry: myGeometry, shader: myShader, state: myState });
 *   }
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
   * Passes the pipe brings, such as one that samples scene outputs or draws into a target of its
   * own, which the view adds to its graph before its {@link View3D#passes | passes}
   *
   * The view reads the list once, when it is made, and adds an instance two pipes share once. The
   * graph builds them as it builds the view's own, and they stay out of `view.passes`, so
   * replacing that list keeps them.
   */
  readonly passes?: readonly Pass3D[];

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
   * Called when a node this pipe took moves, is shown or hidden or, for a {@link Mesh3D}, changes what it draws,
   * such as its geometry, material or passes
   *
   * A move or a visibility change comes during the frame, before {@link DrawPipe#update | update}, once the node's
   * {@link Container3D#worldTransform | worldTransform} and {@link Container3D#worldVisible | worldVisible} are
   * settled, and a mesh's own change comes as it is set. A node that joins brings a call on its next frame and a
   * still one brings none, so the pipe needs no walk over its nodes each frame. One change can bring more than one
   * call, so read the node again rather than count them.
   * @param {Container3D} node - The node that changed.
   */
  onNodeChanged?(node: Container3D): void;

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
   * Whether the pipe wants this pass to run two-phase occlusion culling on WebGPU, building a
   * {@link DepthPyramid} after Phase 1 and calling `prepare` and `draw` again for Phase 2
   *
   * Asked once a frame in `prepare` on WebGPU opaque passes; ignored on WebGL. When no pipe answers
   * `true`, the pass runs single-phase with no depth pyramid and no render-pass split.
   * @param {PipeDrawOptions} options - What the pass is about to draw.
   * @param {RenderSession} session - The frame being drawn.
   */
  usesDepthPyramid?(options: PipeDrawOptions, session: RenderSession): boolean;

  /**
   * Called before the pass's target is bound, for work that can't run inside a render pass, such
   * as a compute pass
   * @param {PipeDrawOptions} options - What the pass is about to draw.
   * @param {RenderSession} session - The frame being drawn.
   */
  prepare?(options: PipeDrawOptions, session: RenderSession): void;

  /**
   * Draws into the target the pass has bound
   *
   * Every pass of a mode the pipe has calls it, whatever {@link DrawPipe#hasDraws | hasDraws}
   * answered, so check `options.passBit`. It must not bind another target or end the GPU pass.
   * @param {PipeDrawOptions} options - The pass, its camera and how to draw.
   * @param {RenderSession} session - The frame being drawn.
   */
  draw(options: PipeDrawOptions, session: RenderSession): void;

  /**
   * How many things the pipe draws in a pass, among what is visible
   *
   * Only a directional light's shadow fit asks, with {@link RenderPassBit.SHADOW}. A pipe that
   * casts no shadows leaves it out.
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   * @param {number} passBit - The pass's bit.
   */
  renderableCount?(passBit: number): number;

  /**
   * Grows a box to hold what the pipe draws in a pass, in world space
   *
   * Only a directional light's shadow fit asks, with {@link RenderPassBit.SHADOW}, so its shadow
   * map covers the pipe's casters. A pipe that casts no shadows leaves it out.
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   * @param {number} passBit - The pass's bit.
   * @param {Box} out - The box to grow.
   */
  renderableBounds?(passBit: number, out: Box): void;

  /**
   * Called when something the engine shares with every draw was re-created, such as a store
   * that grew; a pipe that bakes engine resources into draw data it keeps rebuilds that data
   */
  invalidateDrawCaches?(): void;

  /**
   * Called when what a pass binds changed, such as the environment's cube map or a texture the pass samples;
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

  /**
   * Called when a pass or a shadow cascade goes, with its {@link PipeDrawOptions#passUid | passUid},
   * so the pipe frees what it kept for it, such as a cull's buffers
   *
   * The pass calls it. A pass goes when the view rebuilds its graph, and a cascade when its light
   * leaves the view, is destroyed or asks for fewer cascades. The view's
   * {@link View3D#unload | unload} takes every pass down too, so the pipe gets this call for each
   * of them before its own {@link DrawPipe#unload | unload}.
   * @param {number} passUid - The pass that went.
   */
  releasePass?(passUid: number): void;

  /** How many draw calls the pipe made in the view's last frame, for debug tools that total a frame's draws */
  drawCallCount?(): number;

  /**
   * Frees the pipe's GPU memory and keeps its CPU data, so the next frame rebuilds; the view
   * calls it from its own {@link View3D#unload | unload}, and {@link DrawPipe#init | init} again
   * on its next render
   */
  unload?(): void;
}
