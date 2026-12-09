import { uid } from 'pixi.js';

import { DrawModeBit } from '../DrawPipe';
import type { PassBuilder } from '../render-graph/PassBuilder';
import type { RenderForwardDescriptor } from './RenderForwardDescriptor';
import { RenderPass } from './RenderPass';
import type { RenderPassOptions } from './RenderPass';
import type { RenderSession } from './RenderSession';

/**
 * Options for constructing a {@link ForwardRenderPass}
 * @category rendering
 * @advanced
 */
export interface ForwardRenderPassOptions extends RenderPassOptions {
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
 * The default graph's opaque, transparent and glass passes are forward passes, and a
 * {@link MeshPass} builds one. It draws every mesh whose material belongs to its `name`, a
 * built-in membership such as `'opaque'` or a name materials join through their `passes` option.
 *
 * Construct one in a {@link Pass3D#build} to draw a membership again from another camera, as
 * {@link PortalPass} does for `'opaque'` and `'transparent'`. It writes colour and depth on its
 * camera's target, or the scene's when it has no camera.
 * @category rendering
 * @advanced
 */
export class ForwardRenderPass extends RenderPass {
  /**
   * Unique among passes and shadow cascades, assigned at construction; pipes receive it as
   * {@link PipeDrawOptions#passUid | passUid}
   */
  public readonly uid: number = uid('passUid');

  /** Declarative draw description handed to the pipe every frame */
  protected readonly _forward: RenderForwardDescriptor;

  constructor(options: ForwardRenderPassOptions) {
    super(options);
    this._forward = {
      bit: this.bit,
      passUid: this.uid,
      camera: this.camera,
      sort: options.sort,
      cache: options.cache,
    };
    this._updatesViewKey = options.sort === 'key';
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
   * Skips the frame when no mesh in the view's scene belongs to this pass
   *
   * Membership decides, not visibility: a pass whose meshes are all hidden still runs and draws
   * nothing.
   * @param session - The current frame's render session
   * @returns Whether the pass should run this frame
   */
  public override condition(session: RenderSession): boolean {
    const pipes = session.view3d._pipes;
    for (let i = 0; i < pipes.length; i++) {
      if (pipes[i].modes & DrawModeBit.SHADED && pipes[i].hasDraws(this.bit)) return true;
    }
    return false;
  }

  /**
   * Builds and culls this pass's draws before any render target is bound, on WebGPU with `cache: 'auto'`
   * @param session - The current frame's render session
   */
  public override prepare(session: RenderSession): void {
    this.pipe.prepareForward(this._forward, session);
  }

  /**
   * Draws this pass's meshes from its camera
   * @param session - The current frame's render session
   */
  public override render(session: RenderSession): void {
    this.pipe.renderForward(this._forward, session);
  }
}
