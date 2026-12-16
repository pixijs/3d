import { RendererType, uid } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { getCameraData } from '../CameraData';
import { DrawModeBit } from '../DrawPipe';
import type { DrawPipe, PipeDrawOptions } from '../DrawPipe';
import type { PassBuilder } from '../render-graph/PassBuilder';
import { RenderPass } from './RenderPass';
import type { RenderPassOptions } from './RenderPass';
import type { RenderSession } from './RenderSession';

/**
 * Options for constructing a {@link ShadedRenderPass}
 * @category rendering
 * @advanced
 */
export interface ShadedRenderPassOptions extends RenderPassOptions {
  /**
   * Draw order
   *
   * - `'key'`: stable batch and pipeline order, so the draw work can be cached between frames.
   *   Right for opaque surfaces.
   * - `'distance'`: back to front by distance from the camera, re-sorted every frame. Right for
   *   alpha blending.
   */
  sort: 'key' | 'distance';
  /**
   * Whether the pass may reuse its draws across frames where nothing changed
   *
   * Defaults to `'auto'` on a `'key'` pass, where `'never'` makes it rebuild its draws every frame,
   * and to `'never'` on a `'distance'` pass. Leave it out there: `'auto'` makes WebGPU draw a
   * `'distance'` pass in key order, not back to front.
   */
  cache?: 'auto' | 'never';
}

/**
 * Draws the scene meshes in one pass membership from one camera
 *
 * The default graph's opaque, transparent and glass passes are shaded passes, and a
 * {@link MeshPass} builds one. It draws every mesh whose material belongs to its `name`, a
 * built-in membership such as `'opaque'` or a name materials join through their `passes` option.
 * Each frame it calls {@link DrawPipe#prepare | prepare} and then {@link DrawPipe#draw | draw} on
 * every pipe of the view with {@link DrawModeBit.SHADED} in its {@link DrawPipe#modes | modes}.
 *
 * Construct one in a {@link Pass3D#build} to draw a membership again from another camera, as
 * {@link PortalPass} does for `'opaque'` and `'transparent'`. It writes colour and depth on its
 * camera's target, or the scene's when it has no camera.
 * @category rendering
 * @advanced
 */
export class ShadedRenderPass extends RenderPass {
  /**
   * Shares its counter with `CascadeSlot.uid`, so no pass and cascade get the same `passUid`
   * @internal
   */
  public readonly uid: number = uid('passUid');

  /** Refilled every frame, so a frame allocates none */
  protected readonly _drawOptions: PipeDrawOptions;

  /** The view's shaded pipes, kept at the first `prepare` so `destroy`, which runs outside a frame, can reach them */
  private _shadedPipes: readonly DrawPipe[] | null = null;

  constructor(options: ShadedRenderPassOptions) {
    super(options);

    const { sort, cache = sort === 'key' ? 'auto' : 'never' } = options;

    this._drawOptions = {
      passBit: this.bit,
      mode: DrawModeBit.SHADED,
      cameraData: null!,
      cullFrustum: null!,
      passUid: this.uid,
      sort,
      cacheable: cache === 'auto',
    };
    this._updatesViewKey = sort === 'key';
  }

  /**
   * Declares writes of its camera's target colour, attached outputs and depth; a subclass that also
   * samples a texture, such as an opaque copy, overrides it
   * @param b - The builder recording this pass's resource accesses
   */
  public override setup(b: PassBuilder): void {
    this._writeTarget(b);
  }

  /**
   * Skips the frame when no pipe of the view has draws in this pass, as each one's
   * {@link DrawPipe#hasDraws | hasDraws} answers
   *
   * For the view's meshes, membership decides, not visibility: a pass whose meshes are all hidden
   * still runs and draws nothing.
   * @param session - The current frame's render session
   * @returns Whether the pass should run this frame
   */
  public override condition(session: RenderSession): boolean {
    const pipes = session.view3d._pipesByMode[DrawModeBit.SHADED];
    for (let i = 0; i < pipes.length; i++) {
      if (pipes[i].hasDraws(this.bit)) return true;
    }
    return false;
  }

  /**
   * Lets each pipe build and cull this pass's draws before any render target is bound
   * @param session - The current frame's render session
   */
  public override prepare(session: RenderSession): void {
    const options = this._fillDrawOptions(session);
    const pipes = (this._shadedPipes ??= session.view3d._pipesByMode[DrawModeBit.SHADED]);

    for (let i = 0; i < pipes.length; i++) pipes[i].prepare?.(options, session);
  }

  /**
   * Calls {@link DrawPipe#draw | draw} on every pipe whose modes include `SHADED`, with this pass's camera
   *
   * Points the camera's light tiles at the viewport this pass draws, which can be a target of a
   * subclass's own rather than the camera's. On WebGPU every draw of a frame reads the camera's
   * last value, so a camera drawn at two sizes in one frame gets the last one; the camera's uniforms
   * upload again here, since `uploadCamera` ran before the viewport was set and bundles don't sync them.
   * @param session - The current frame's render session
   */
  public override render(session: RenderSession): void {
    const options = this._fillDrawOptions(session);
    const pipes = session.view3d._pipesByMode[DrawModeBit.SHADED];
    const { renderer } = session;
    const { cameraData } = options;

    if (renderer.type === RendererType.WEBGPU) {
      cameraData.setViewport(session.activeViewport, true);
      (renderer as WebGPURenderer).ubo.updateUniformGroup(cameraData.uniformGroup);
    } else {
      cameraData.setViewport(session.activeViewport);
    }

    for (let i = 0; i < pipes.length; i++) pipes[i].draw(options, session);
  }

  /**
   * Calls {@link DrawPipe#releasePass | releasePass} on each pipe this pass prepared, so the pipe drops what it keeps
   * for this pass, such as the mesh pipe's culls
   */
  public override destroy(): void {
    this._shadedPipes?.forEach((pipe) => pipe.releasePass?.(this.uid));
    this._shadedPipes = null;
  }

  /** Points the draw at this frame's camera, its own or the view's */
  private _fillDrawOptions(session: RenderSession): PipeDrawOptions {
    const camera = this.camera ?? session.view3d.camera;
    const options = this._drawOptions;

    options.cameraData = getCameraData(camera);
    options.cullFrustum = camera.cullFrustum;

    return options;
  }
}
