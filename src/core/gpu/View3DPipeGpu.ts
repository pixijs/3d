import { Color, ExtensionType, Rectangle, Shader, State } from 'pixi.js';
import type { InstructionPipe, InstructionSet, Texture, TextureSource, WebGPURenderer } from 'pixi.js';

import { writeLinearRgb } from '../../materials/BaseMaterial3D';
import { updateView3DScene } from '../../scene/utils/updateView3DScene';
import type { ToneMapping, View3D } from '../../scene/View3D';
import type { CameraData } from '../CameraData';
import type { DepthPyramid } from '../DrawPipe';
import { fullscreenTriangleGeometry } from '../fullscreenTriangleGeometry';
import { prepareLights } from '../prepareLights';
import type { DrawTarget } from '../render-graph/RenderGraph';
import type { ColorHandle, DepthHandle } from '../render-graph/ResourceHandle';
import { ColorOutputDraw } from '../render-passes/output/ColorOutputDraw';
import type { ReadonlyRect, RenderSession } from '../render-passes/RenderSession';
import { View3DGCRegistry } from '../View3DGCRegistry';
import type { View3DPipe } from '../View3DPipe';
import { getGlobalGpuData } from './shader/globalBitGpu';
import { ShadowRenderPassGpu } from './ShadowRenderPassGpu';

/** Default `Fog.color`, which `Fog.color` in `View3D.ts` states */
const DEFAULT_FOG_COLOR = 0xcccccc;
const scratchFogColor = new Color();
/** Refilled per copy, since pixi clamps the rect in place */
const scratchCopyRegion = new Rectangle();
const scratchCopyDest = { x: 0, y: 0 };
/** Refilled per frame submit, so pre-pass compute allocates no array */
const computeSubmitList: GPUCommandBuffer[] = [];

/** @internal */
export class View3DPipeGpu implements View3DPipe, InstructionPipe<View3D> {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGPUPipes],
    name: 'view3d',
  } as const;

  public renderer: WebGPURenderer;

  /** `RenderSession.viewport` for every view, since views render one at a time */
  private readonly _viewport = new Rectangle();

  private readonly _managedViews: View3DGCRegistry;

  private _destroyed = false;
  private _colorOutputDraw: ColorOutputDraw | null = null;
  private _computeEncoder: GPUCommandEncoder | null = null;

  /** Bound once so each frame's `RenderSession` allocates no closure */
  private readonly _acquireComputeEncoder = (): GPUCommandEncoder =>
    (this._computeEncoder ??= this.renderer.gpu.device.createCommandEncoder({ label: 'view3d_prepare_compute' }));

  constructor(renderer: WebGPURenderer) {
    this.renderer = renderer;
    this._managedViews = new View3DGCRegistry(renderer);
  }

  public createShadowPass(options: { shadowMapHandle: DepthHandle }): ShadowRenderPassGpu {
    return new ShadowRenderPassGpu({ renderer: this.renderer, shadowMapHandle: options.shadowMapHandle });
  }

  /** Casts, since pixi's encoder reads only the rect's four numbers */
  public setViewport(viewport: ReadonlyRect): void {
    this.renderer.encoder.setViewport(viewport as Rectangle);
  }

  private _depthClearShader: Shader | null = null;
  private _depthClearState: State | null = null;

  /** Draws at the far plane with colour masked off, clipped by the viewport the executor already set */
  public clearDepth(_session: RenderSession): void {
    if (!this._depthClearShader) this._buildDepthClear();
    const { encoder, pipeline } = this.renderer;
    pipeline.setColorMask(0);
    encoder.draw({
      geometry: fullscreenTriangleGeometry(),
      shader: this._depthClearShader!,
      state: this._depthClearState!,
    });
    pipeline.setColorMask(0b1111);
  }

  /** `depthTest: false` is pixi's compare `'always'`, so with `depthMask` every pixel takes the far plane */
  private _buildDepthClear(): void {
    const state = new State();
    state.depthTest = false;
    state.depthMask = true;
    state.culling = false;
    state.blend = false;
    this._depthClearState = state;

    this._depthClearShader = Shader.from({
      gpu: {
        vertex: {
          entryPoint: 'mainVertex',
          source: /* wgsl */ `
            struct VertexOutput { @builtin(position) position: vec4<f32> };

            @vertex
            fn mainVertex(@location(0) aPosition: vec2<f32>) -> VertexOutput {
              var output: VertexOutput;
              output.position = vec4<f32>(aPosition, 1.0, 1.0);
              return output;
            }
          `,
        },
        fragment: {
          entryPoint: 'mainFragment',
          source: /* wgsl */ `
            @fragment
            fn mainFragment() -> @location(0) vec4<f32> {
              return vec4<f32>(0.0, 0.0, 0.0, 1.0);
            }
          `,
        },
      },
    });
  }

  /** Closes the open pass, since WebGPU can't copy inside one, and nulls `activeTarget` for the executor to reopen */
  public copyColor(source: DrawTarget, dest: Texture, session: RenderSession): void {
    const { target, viewport } = source;
    if (!target.colorTexture) return;
    this.renderer.renderTarget.finishRenderPass();
    const frame = dest.frame;
    const resolution = dest.source.resolution;
    scratchCopyDest.x = Math.round(frame.x * resolution);
    scratchCopyDest.y = Math.round(frame.y * resolution);
    this.renderer.renderTarget.copyToTexture(
      target,
      dest,
      scratchCopyRegion.copyFrom(viewport),
      scratchCopyRegion,
      scratchCopyDest,
    );
    session.activeTarget = null;
  }

  /** Closes the open pass, as `copyColor` does */
  public outputColor(source: DrawTarget, dest: Texture, session: RenderSession, toneMapping: ToneMapping | null): void {
    if (!source.target.colorTexture) return;
    this.renderer.renderTarget.finishRenderPass();
    (this._colorOutputDraw ??= new ColorOutputDraw(this.renderer)).draw(this, source, dest, toneMapping);
    session.activeTarget = null;
  }

  /** Closes the pass an effect may have left open, as `MipChainSystemGpu` begins passes of its own */
  public generateMips(handle: ColorHandle, session: RenderSession): void {
    const source = session.view3d._graph.getTexture(handle, session).source;
    this.renderer.renderTarget.finishRenderPass();
    session.activeTarget = null;
    this.renderer.mipChain3d.generate(source);
  }

  /** WebGPU resolves into the texture when the render pass ends */
  public resolveColor(): void {}

  /** Closes the open pass, as `copyColor` does */
  public copyDepth(source: DrawTarget, dest: Texture, session: RenderSession): void {
    const { target, viewport } = source;
    if (!target.depthStencilTexture) return;
    this.renderer.renderTarget.finishRenderPass();
    scratchCopyDest.x = 0;
    scratchCopyDest.y = 0;
    this.renderer.renderTarget.copyDepthTexture(
      target,
      dest,
      scratchCopyRegion.copyFrom(viewport),
      scratchCopyRegion,
      scratchCopyDest,
    );
    session.activeTarget = null;
  }

  public validateRenderable(): boolean {
    return false;
  }

  public addRenderable(view3d: View3D, instructionSet: InstructionSet) {
    const batcher = this.renderer.renderPipes.batch;
    batcher.break(instructionSet);

    instructionSet.add(view3d);
  }

  public updateRenderable() {}

  /**
   * Re-records the bundles when the environment cube changes, and re-binds the material store every frame once
   * something has made it, after the pipes' update may have grown it; its reallocation rebuilds every pipe's draw data
   */
  public execute(view3d: View3D) {
    if (!view3d.isRenderable) return;

    const gpuData = getGlobalGpuData(view3d, this.renderer);

    const defaultTarget = this.renderer.renderTarget.renderTarget;

    view3d._ensureInitialized(this.renderer, gpuData, defaultTarget.colorTexture.source.resolution);

    this._managedViews.track(view3d);

    const env = view3d.environment;

    if (env) gpuData.globalBindGroup.setResource(this.renderer.environment3d.getBrdfLut().source, 'uBrdfLutTexture');

    const environmentSource = this.renderer.environment3d.getPrefilteredEnvironment(env);
    if (gpuData.globalBindGroup.getResource('uEnvironmentTexture') !== environmentSource) {
      gpuData.globalBindGroup.setResource(environmentSource, 'uEnvironmentTexture');
      view3d._invalidateBundleCaches();
    }

    const lights = view3d.lights;
    const renderSession: RenderSession = {
      view3d,
      lights,
      defaultTarget,
      defaultFrontFaceInverted: false,
      activeTarget: null,
      needsDepthClear: true,
      viewport: this._viewport,
      activeViewport: this._viewport,
      globalBindGroup: gpuData.globalBindGroup,
      renderer: this.renderer,
      acquireComputeEncoder: this._acquireComputeEncoder,
    };

    if (!updateView3DScene(view3d, renderSession)) return;

    const pipes = view3d._pipes;
    for (let i = 0; i < pipes.length; i++) pipes[i].update?.(renderSession);

    const materialStore = this.renderer.material3d._materialStoreBuffer;

    if (materialStore) {
      materialStore.update();

      if (gpuData.lastMaterialStoreBufferVersion !== materialStore.bufferVersion) {
        gpuData.lastMaterialStoreBufferVersion = materialStore.bufferVersion;
        view3d._invalidateDrawCaches();
      }

      gpuData.globalBindGroup.setResource(materialStore.texture.source, 'uMaterialStorage');
    }

    this.prepareView(renderSession);
    view3d._graph.run(renderSession);
  }

  public flushCompute(submit = true): void {
    const encoder = this._computeEncoder;
    if (!encoder) return;

    this._computeEncoder = null;
    if (!submit) return;

    computeSubmitList[0] = encoder.finish();
    this.renderer.gpu.device.queue.submit(computeSubmitList);
    computeSubmitList[0] = null!;
  }

  public getDepthPyramid(passUid: number, frameWidth: number, frameHeight: number): DepthPyramid | null {
    return this.renderer.depthPyramid3d.getPrevious(passUid, frameWidth, frameHeight);
  }

  public buildDepthPyramid(
    passUid: number,
    depthSource: TextureSource,
    viewport: ReadonlyRect,
    cameraData: CameraData,
    near: number,
    frameWidth: number,
    frameHeight: number,
  ): DepthPyramid | null {
    return this.renderer.depthPyramid3d.build(
      passUid,
      depthSource,
      viewport,
      cameraData,
      near,
      frameWidth,
      frameHeight,
    );
  }

  public invalidateDepthPyramid(passUid: number): void {
    this.renderer.depthPyramid3d.invalidate(passUid);
  }

  public releaseDepthPyramid(passUid: number): void {
    this.renderer.depthPyramid3d.release(passUid);
  }

  /** Unloads the views first, so their bind groups go before what they bind */
  public destroy() {
    if (this._destroyed) return;
    this._destroyed = true;

    this._computeEncoder = null;
    this._managedViews.destroy();
    this._colorOutputDraw?.destroy();
    this._colorOutputDraw = null;

    this._depthClearShader?.destroy();
    this._depthClearShader = null;
    this._depthClearState = null;
  }

  public prepareView(session: RenderSession): void {
    const { view3d, lights } = session;

    prepareLights(view3d, lights, getGlobalGpuData(view3d, this.renderer));
    this._updateGlobalUniforms(view3d);
  }

  /**
   * Uploads the static group itself, since bundles replay without pixi's per-draw sync, and rewrites the
   * fog colour every frame, since it carries `exposure`, which can change alone
   */
  private _updateGlobalUniforms(view3d: View3D): void {
    const { fog } = view3d;

    const gpuData = getGlobalGpuData(view3d, this.renderer);
    const globalUniformGroup = gpuData.globalUniformGroup;
    const globalUniforms = globalUniformGroup.uniforms;

    globalUniforms.uTime = performance.now() / 1000;
    globalUniforms.uExposure = view3d.exposure;
    globalUniforms.uDisplayExposure = Math.pow(view3d.exposure, 1 / 2.2);

    if (fog) {
      scratchFogColor.setValue(fog.color ?? DEFAULT_FOG_COLOR);
      writeLinearRgb(globalUniforms.uFogColor, 0, scratchFogColor, view3d.exposure);
      const fogParams = globalUniforms.uFogParams;
      fogParams[0] = fog.near || 0;
      fogParams[1] = fog.far || 99999999;
      fogParams[2] = fog.density || 0;
    }

    globalUniformGroup.update();
    this.renderer.ubo.updateUniformGroup(globalUniformGroup);
  }
}

declare global {
  namespace PixiMixins {
    interface WebGPUPipes {
      /** The 3D scene pipe; types `renderer.renderPipes.view3d` on WebGPU renderers */
      view3d: View3DPipeGpu;
    }
  }
}
