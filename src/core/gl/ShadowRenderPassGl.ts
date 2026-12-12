import type { WebGLRenderer } from 'pixi.js';

import { stateFor3D } from '../../materials/BaseMaterial3D';
import type { DepthHandle } from '../render-graph/ResourceHandle';
import { RenderPassBit } from '../render-passes/RenderPass';
import type { RenderSession } from '../render-passes/RenderSession';
import { cascadeCountFor, castsShadowThisFrame } from '../render-passes/shadow/shadowPassUtils';
import { ShadowRenderPassBase } from '../render-passes/shadow/ShadowRenderPassBase';
import { shadowDepthClampBit } from '../shader/bits/shadowDepthClampBit';
import type { View3DPipeGl } from './View3DPipeGl';

interface ShadowRenderPassGlOptions {
  renderer: WebGLRenderer;
  shadowMapHandle: DepthHandle;
}

/**
 * WebGL drops the shader's unread `uShadowMap` sampler and pixi binds only active uniforms, so the
 * live map is never bound for sampling while the pass renders into it; WebGPU swaps in `DEPTH_EMPTY`
 * @internal
 */
export class ShadowRenderPassGl extends ShadowRenderPassBase<View3DPipeGl> {
  constructor(options: ShadowRenderPassGlOptions) {
    const shadowState = stateFor3D();
    shadowState.depthTest = true;
    shadowState.culling = true;
    shadowState.clockwiseFrontFace = true;
    shadowState.blend = false;

    super({
      renderer: options.renderer,
      name: 'shadow',
      description: 'Renders shadow-casting scene geometry into each light shadow map.',
      bit: RenderPassBit.SHADOW,
      shadowMapHandle: options.shadowMapHandle,
      level: 'cutout',
      descriptor: {
        state: shadowState,
        shaderDescriptor: { bitsGl: [shadowDepthClampBit] },
      },
    });
  }

  /** WebGL keeps the native [-1, 1] depth range, which `shadowBitsGl` maps to [0, 1] when it samples */
  protected override readonly _applyZRangeFix = false;

  /** Asks each pipe to prepare each cascade it will draw, before any layer is bound */
  public override prepare(session: RenderSession): void {
    const { view3d, lights } = session;
    const pipes = view3d._pipesByMode[this._drawOptions.mode];
    const options = this._drawOptions;

    for (const light of lights) {
      if (!castsShadowThisFrame(light)) continue;

      const cascadeCount = cascadeCountFor(light);

      for (let c = 0; c < cascadeCount; c++) {
        const slot = this._cascadeSlot(light, c);
        if (!slot.needsRender) continue;

        options.passUid = slot.uid;
        options.cameraData = slot.cameraData;
        options.cullFrustum = slot.cameraData.frustum;

        for (let p = 0; p < pipes.length; p++) pipes[p].prepare?.(options, session);
      }
    }
  }

  /** Layers are bound, not pushed, so `session.activeTarget` is reset */
  public override render(session: RenderSession): void {
    const { view3d, lights } = session;

    this._bindShadowSource(view3d, this.renderTarget.depthStencilTexture!);

    const renderer = this.pipe.renderer;
    const pipes = view3d._pipesByMode[this._drawOptions.mode];
    const options = this._drawOptions;

    renderer.colorMask.setMask(0);

    for (const light of lights) {
      if (!castsShadowThisFrame(light)) continue;

      const cascadeCount = cascadeCountFor(light);

      for (let c = 0; c < cascadeCount; c++) {
        const slot = this._cascadeSlot(light, c);
        if (!slot.needsRender) continue;

        renderer.renderTarget.bind({ target: this.renderTarget, clear: true, layer: light._shadowDataIndex + c });

        options.passUid = slot.uid;
        options.cameraData = slot.cameraData;
        options.cullFrustum = slot.cameraData.frustum;

        for (let p = 0; p < pipes.length; p++) pipes[p].draw(options, session);
      }

      this._completeShadowUpdate(light);
    }

    renderer.colorMask.setMask(0b1111);

    session.activeTarget = null;
  }
}
