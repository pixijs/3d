import { RendererType } from 'pixi.js';
import type { BindOptions, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import type { Camera3D } from '../../../scene/cameras/Camera3D';
import { DrawModeBit } from '../../DrawPipe';
import type { DepthPyramid, DrawPipe } from '../../DrawPipe';
import type { SceneOutput } from '../../render-graph/SceneOutput';
import { RenderPassBit } from '../RenderPass';
import type { RenderSession } from '../RenderSession';
import { ShadedRenderPass } from '../ShadedRenderPass';

interface OpaqueRenderPassOptions {
  renderer: WebGLRenderer | WebGPURenderer;
  camera?: Camera3D;
  attachedOutputs?: readonly SceneOutput[];
}

/** @internal */
export class OpaqueRenderPass extends ShadedRenderPass {
  /** Refilled per frame with the pipes that opted into two-phase occlusion culling */
  private readonly _twoPhasePipes: DrawPipe[] = [];
  private _previousPyramid: DepthPyramid | null = null;
  /** Reused across frames so rebinding after the depth-pyramid build allocates nothing */
  private _savedBind: BindOptions | null = null;

  constructor(options: OpaqueRenderPassOptions) {
    super({
      renderer: options.renderer,
      name: 'opaque',
      description: 'Draws opaque scene geometry into scene color and depth.',
      bit: RenderPassBit.OPAQUE,
      sort: 'key',
      camera: options.camera,
      attachedOutputs: options.attachedOutputs,
    });
  }

  public override prepare(session: RenderSession): void {
    const options = this._fillDrawOptions(session);
    const twoPhasePipes = this._twoPhasePipes;

    twoPhasePipes.length = 0;
    this._previousPyramid = null;

    if (session.renderer.type === RendererType.WEBGPU) {
      const pipes = session.view3d._pipesByMode[DrawModeBit.SHADED];

      for (let i = 0; i < pipes.length; i++) {
        if (pipes[i].usesDepthPyramid?.(options, session)) twoPhasePipes.push(pipes[i]);
      }
    }

    if (twoPhasePipes.length > 0) {
      const frame = options.cameraData.frame;

      this._previousPyramid = this.pipe.getDepthPyramid(this.uid, frame.width, frame.height);
      options.phase = 'early';
      options.depthPyramid = this._previousPyramid;
    } else {
      this.pipe.invalidateDepthPyramid(this.uid);
      options.phase = undefined;
      options.depthPyramid = null;
    }

    super.prepare(session);
  }

  public override render(session: RenderSession): void {
    const twoPhasePipes = this._twoPhasePipes;

    if (twoPhasePipes.length === 0) {
      super.render(session);
      return;
    }

    const options = this._drawOptions;
    const previous = this._previousPyramid;

    try {
      options.phase = 'early';
      options.depthPyramid = previous;
      super.render(session);

      const activeTarget = session.activeTarget;
      const depthSource = activeTarget?.depthStencilAttachment?.texture;

      if (depthSource && !depthSource.transient) {
        const renderer = session.renderer;
        const activeViewport = session.activeViewport;
        const savedBind = (this._savedBind = renderer.renderTarget.getBindState(this._savedBind ?? undefined));

        try {
          renderer.renderTarget.finishRenderPass();
          session.activeTarget = null;

          const camera = this.camera ?? session.view3d.camera;
          const frame = options.cameraData.frame;
          const freshPyramid = this.pipe.buildDepthPyramid(
            this.uid,
            depthSource,
            activeViewport,
            options.cameraData,
            camera.near,
            frame.width,
            frame.height,
          );

          if (previous && freshPyramid) {
            options.phase = 'late';
            options.depthPyramid = freshPyramid;

            for (let i = 0; i < twoPhasePipes.length; i++) twoPhasePipes[i].prepare?.(options, session);

            renderer.renderTarget.bind(savedBind);
            this.pipe.setViewport(activeViewport);
            session.activeTarget = activeTarget;

            for (let i = 0; i < twoPhasePipes.length; i++) twoPhasePipes[i].draw(options, session);
          }
        } finally {
          savedBind.target = null!;
        }
      }
    } finally {
      options.phase = undefined;
      options.depthPyramid = null;
      twoPhasePipes.length = 0;
      this._previousPyramid = null;
    }
  }

  public unload(): void {
    this.pipe.releaseDepthPyramid(this.uid);
    this._previousPyramid = null;
    this._twoPhasePipes.length = 0;
  }

  public override destroy(): void {
    this.unload();
    this._savedBind = null;
    super.destroy();
  }
}
