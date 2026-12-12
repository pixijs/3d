import type { WebGPURenderer } from 'pixi.js';

import { stateFor3D } from '../../materials/BaseMaterial3D';
import type { DepthHandle } from '../render-graph/ResourceHandle';
import { RenderPassBit } from '../render-passes/RenderPass';
import type { RenderSession } from '../render-passes/RenderSession';
import { cascadeCountFor, castsShadowThisFrame } from '../render-passes/shadow/shadowPassUtils';
import { ShadowRenderPassBase } from '../render-passes/shadow/ShadowRenderPassBase';
import { shadowDepthClampBit } from '../shader/bits/shadowDepthClampBit';
import { DEPTH_EMPTY } from '../textures/DefaultTextures';
import type { View3DPipeGpu } from './View3DPipeGpu';

interface ShadowRenderPassGpuOptions {
  renderer: WebGPURenderer;
  shadowMapHandle: DepthHandle;
}

/** @internal */
export class ShadowRenderPassGpu extends ShadowRenderPassBase<View3DPipeGpu> {
  constructor(options: ShadowRenderPassGpuOptions) {
    const shadowState = stateFor3D();
    shadowState.depthTest = true;
    shadowState.depthMask = true;
    shadowState.culling = true;
    shadowState.clockwiseFrontFace = false;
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
        shaderDescriptor: { bitsGpu: [shadowDepthClampBit] },
      },
    });
  }

  protected override readonly _applyZRangeFix = true;

  /**
   * Binds the shadow map before anything claims a bundle version, since binding a new map re-records
   * every bundle. Each cascade's `uid` is the draw's `passUid`, so the mesh pipe keeps a cull per cascade
   */
  public override prepare(session: RenderSession): void {
    const { view3d, lights } = session;
    const pipes = view3d._pipesByMode[this._drawOptions.mode];
    const options = this._drawOptions;

    this._bindShadowSource(view3d, this.renderTarget.depthStencilTexture!);

    for (let i = 0; i < lights.length; i++) {
      const light = lights[i];
      if (!castsShadowThisFrame(light)) continue;

      const cascadeCount = cascadeCountFor(light);
      const cascades = light._gpuShadowData!.cascades;

      for (let c = 0; c < cascadeCount; c++) {
        const slot = cascades?.[c];
        if (!slot || !slot.needsRender) continue;

        options.passUid = slot.uid;
        options.cameraData = slot.cameraData;
        options.cullFrustum = slot.cameraData.frustum;

        for (let p = 0; p < pipes.length; p++) pipes[p].prepare?.(options, session);
      }
    }
  }

  /**
   * Binds each layer rather than pushing it, and resets `activeTarget`, as the next pass binds its own;
   * cascade camera buffers opt out of pixi's GC, which can't see bundles use them, and
   * `releaseShadow` frees them. `uShadowMap` holds `DEPTH_EMPTY` while the cascades draw, as
   * WebGPU rejects sampling a depth attachment; both swaps are unwatched, so they move no listener
   */
  public override render(session: RenderSession): void {
    const { view3d, lights } = session;

    const renderer = this.pipe.renderer;
    const pipeline = renderer.pipeline;
    const pipes = view3d._pipesByMode[this._drawOptions.mode];
    const options = this._drawOptions;
    const { group, slot } = this._shadowMapBinding;
    const shadowMapIndex = group.layout![slot];

    group.setResourceUnwatched(DEPTH_EMPTY.source, shadowMapIndex);
    pipeline.setColorMask(0b0000);

    for (const light of lights) {
      if (!castsShadowThisFrame(light)) continue;

      const cascadeCount = cascadeCountFor(light);

      for (let c = 0; c < cascadeCount; c++) {
        const cascade = this._cascadeSlot(light, c);

        if (!cascade.needsRender) continue;

        renderer.renderTarget.bind({ target: this.renderTarget, clear: true, layer: light._shadowDataIndex + c });

        renderer.ubo.updateUniformGroup(cascade.cameraData.uniformGroup);
        cascade.cameraData.uniformGroup.buffer!.autoGarbageCollect = false;

        options.passUid = cascade.uid;
        options.cameraData = cascade.cameraData;
        options.cullFrustum = cascade.cameraData.frustum;

        for (let p = 0; p < pipes.length; p++) pipes[p].draw(options, session);
      }

      this._completeShadowUpdate(light);
    }

    pipeline.setColorMask(0b1111);
    group.setResourceUnwatched(this.renderTarget.depthStencilTexture!, shadowMapIndex);

    session.activeTarget = null;
  }
}
