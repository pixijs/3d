import type { WebGPURenderer } from 'pixi.js';

import { stateFor3D } from '../../materials/BaseMaterial3D';
import type { ShadowData } from '../../scene/lights/Light';
import type { DepthHandle } from '../render-graph/ResourceHandle';
import { CullResults } from '../render-passes/CullResults';
import { RenderPassBit } from '../render-passes/RenderPass';
import type { RenderSession } from '../render-passes/RenderSession';
import { cascadeCountFor, castsShadowThisFrame } from '../render-passes/shadow/shadowPassUtils';
import { ShadowRenderPassBase } from '../render-passes/shadow/ShadowRenderPassBase';
import { DEPTH_EMPTY } from '../textures/DefaultTextures';
import type { View3DPipeGpu } from './View3DPipeGpu';

interface ShadowRenderPassGpuOptions {
  renderer: WebGPURenderer;
  shadowMapHandle: DepthHandle;
}

/** @internal */
export interface ShadowDataGpu extends ShadowData {
  /** One per batch per cascade, owned by the light and released with it by `releaseShadowCascades` */
  cullResults?: CullResults;
}

/** @internal */
export class ShadowRenderPassGpu extends ShadowRenderPassBase<View3DPipeGpu, ShadowDataGpu> {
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
      },
    });
  }

  protected override readonly _applyZRangeFix = true;

  /**
   * Binds the shadow map before anything claims a bundle version, since binding a new map re-records
   * every bundle, and drops detached batches' results for every light, casting this frame or not
   */
  public override prepare(session: RenderSession): void {
    const { view3d, lights } = session;
    const pipes = view3d._pipes;
    const draw = this._draw;

    this._bindShadowSource(view3d, this.renderTarget.depthStencilTexture!);

    for (let i = 0; i < lights.length; i++) {
      const light = lights[i];
      const data: ShadowDataGpu | null = light._gpuShadowData;
      if (!data) continue;

      data.cullResults?.removeDetached(view3d._meshPipe);

      if (!castsShadowThisFrame(light)) continue;

      const cascadeCount = cascadeCountFor(light);
      const cascades = data.cascades;

      draw.cullResults = data.cullResults ??= new CullResults();
      draw.cullResults.trim(cascadeCount);

      for (let c = 0; c < cascadeCount; c++) {
        const slot = cascades?.[c];
        if (!slot || !slot.needsRender) continue;

        draw.cameraData = slot.cameraData;
        draw.cullFrustum = slot.cameraData.frustum;
        draw.cullIndex = c;

        for (let p = 0; p < pipes.length; p++) {
          if (pipes[p].modes & draw.mode) pipes[p].prepare?.(draw, session);
        }
      }
    }
  }

  /**
   * Binds each layer rather than pushing it, and resets `activeTarget`, as the next pass binds its own;
   * cascade camera buffers opt out of pixi's GC, which can't see bundles use them, and
   * `releaseShadowCascades` frees them. `uShadowMap` holds `DEPTH_EMPTY` while the cascades draw, as
   * WebGPU rejects sampling a depth attachment; both swaps are unwatched, so they move no listener
   */
  public override render(session: RenderSession): void {
    const { view3d, lights } = session;

    const renderer = this.pipe.renderer;
    const pipeline = renderer.pipeline;
    const pipes = view3d._pipes;
    const draw = this._draw;
    const { group, slot } = view3d._graph.globalTextureBindings.shadowMap;
    const shadowMapIndex = group.layout![slot];

    group.setResourceUnwatched(DEPTH_EMPTY.source, shadowMapIndex);
    pipeline.setColorMask(0b0000);

    for (const light of lights) {
      if (!castsShadowThisFrame(light)) continue;
      const data = this.getShadowGPUData(light);
      const results = data.cullResults;
      if (!results) continue;

      const cascadeCount = cascadeCountFor(light);

      draw.cullResults = results;

      for (let c = 0; c < cascadeCount; c++) {
        const cascade = this._cascadeSlot(light, c);

        if (!cascade.needsRender) continue;

        renderer.renderTarget.bind({ target: this.renderTarget, clear: true, layer: light._shadowDataIndex + c });

        renderer.ubo.updateUniformGroup(cascade.cameraData.uniformGroup);
        cascade.cameraData.uniformGroup.buffer!.autoGarbageCollect = false;

        draw.cameraData = cascade.cameraData;
        draw.cullFrustum = cascade.cameraData.frustum;
        draw.cullIndex = c;

        for (let p = 0; p < pipes.length; p++) {
          if (pipes[p].modes & draw.mode) pipes[p].draw(draw, session);
        }
      }

      this._completeShadowUpdate(light);
    }

    pipeline.setColorMask(0b1111);
    group.setResourceUnwatched(this.renderTarget.depthStencilTexture!, shadowMapIndex);

    session.activeTarget = null;
  }
}
