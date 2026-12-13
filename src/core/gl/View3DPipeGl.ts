import { CLEAR, Color, ExtensionType, Rectangle, State } from 'pixi.js';
import type { InstructionPipe, InstructionSet, Texture, WebGLRenderer } from 'pixi.js';

import { writeLinearRgb } from '../../materials/BaseMaterial3D';
import { updateView3DScene } from '../../scene/utils/updateView3DScene';
import type { ToneMapping, View3D } from '../../scene/View3D';
import { prepareLights } from '../prepareLights';
import type { DrawTarget } from '../render-graph/RenderGraph';
import type { ColorHandle, DepthHandle } from '../render-graph/ResourceHandle';
import { ColorOutputDraw } from '../render-passes/output/ColorOutputDraw';
import type { ReadonlyRect, RenderSession } from '../render-passes/RenderSession';
import { View3DGCRegistry } from '../View3DGCRegistry';
import type { View3DPipe } from '../View3DPipe';
import { getGlobalGlData } from './shader/globalBitGl';
import { ShadowRenderPassGl } from './ShadowRenderPassGl';

/** Default `Fog.color`, which `Fog` in `View3D.ts` states */
const DEFAULT_FOG_COLOR = 0xcccccc;
const scratchFogColor = new Color();
/** Refilled per copy, since pixi clamps the rect in place */
const scratchCopyRegion = new Rectangle();
const scratchCopyDest = { x: 0, y: 0 };

/** @internal */
export class View3DPipeGl implements View3DPipe, InstructionPipe<View3D> {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGLPipes],
    name: 'view3d',
  } as const;

  public renderer: WebGLRenderer;

  private readonly _viewport = new Rectangle();

  private readonly _managedViews: View3DGCRegistry;

  private _destroyed = false;
  private _colorOutputDraw: ColorOutputDraw | null = null;

  constructor(renderer: WebGLRenderer) {
    this.renderer = renderer;
    this._managedViews = new View3DGCRegistry(renderer);
  }

  public createShadowPass(options: { shadowMapHandle: DepthHandle }): ShadowRenderPassGl {
    return new ShadowRenderPassGl({ renderer: this.renderer, shadowMapHandle: options.shadowMapHandle });
  }

  /** Sets `gl.viewport` directly: pixi sets it only when a target binds, and rebinding would restart the pass */
  public setViewport(viewport: ReadonlyRect): void {
    this.renderer.gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
  }

  /**
   * Depth-writable state, applied through pixi's state system so its cache stays in step and 2D's
   * `depthMask: false` doesn't mask the clear
   */
  private _depthClearState: State | null = null;

  public clearDepth(session: RenderSession): void {
    if (!this._depthClearState) {
      const state = new State();
      state.depthMask = true;
      state.depthTest = false;
      state.culling = false;
      state.blend = false;
      this._depthClearState = state;
    }
    const gl = this.renderer.gl;
    const vp = session.activeViewport;
    this.renderer.state.set(this._depthClearState);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(vp.x, vp.y, vp.width, vp.height);
    this.renderer.renderTarget.clear(this.renderer.renderTarget.renderTarget, CLEAR.DEPTH);
    gl.disable(gl.SCISSOR_TEST);
  }

  public copyColor(source: DrawTarget, dest: Texture, session: RenderSession): void {
    const { target, viewport } = source;
    if (!target.colorTexture) return;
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

  /** `finishRenderPass` resolves an antialiased `dest` before anything reads it or builds its mips */
  public outputColor(source: DrawTarget, dest: Texture, session: RenderSession, toneMapping: ToneMapping | null): void {
    const { target } = source;
    if (!target.colorTexture) return;
    const renderTargets = this.renderer.renderTarget;
    (this._colorOutputDraw ??= new ColorOutputDraw(this.renderer)).draw(this, source, dest, toneMapping);
    renderTargets.finishRenderPass();
    session.activeTarget = null;
  }

  /** Binds the view's own target first, so the texture isn't the bound colour attachment while its mips regenerate */
  public generateMips(handle: ColorHandle, session: RenderSession): void {
    const source = session.view3d._graph.getTexture(handle, session).source;
    this.renderer.renderTarget.bind({ target: session.defaultTarget, clear: CLEAR.NONE });
    session.activeTarget = null;
    source.updateMipmaps();
  }

  /** See `View3DPipe.resolveColor`: pixi's `finishRenderPass` is the blit, and it rebinds the target's framebuffer after */
  public resolveColor(): void {
    this.renderer.renderTarget.finishRenderPass();
  }

  public copyDepth(source: DrawTarget, dest: Texture, session: RenderSession): void {
    const { target, viewport } = source;
    if (!target.depthStencilTexture) return;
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
   * Rebinds the material store every frame once something has made it, after the pipes' update, to pick up a texture
   * that growth replaced; its reallocation rebuilds every pipe's draw data
   */
  public execute(view3d: View3D) {
    if (!view3d.isRenderable) return;

    const glData = getGlobalGlData(view3d, this.renderer);

    const defaultTarget = this.renderer.renderTarget.renderTarget;

    view3d._ensureInitialized(this.renderer, glData, defaultTarget.colorTexture.source.resolution);

    this._managedViews.track(view3d);

    const env = view3d.environment;

    if (env) glData.globalBindGroup.setResource(this.renderer.environment3d.getBrdfLut().source, 'uBrdfLutTexture');

    const environmentSource = this.renderer.environment3d.getPrefilteredEnvironment(env);
    glData.globalBindGroup.setResource(environmentSource, 'uEnvironmentTexture');
    glData.globalUniformGroup.uniforms.uEnvironmentMaxMipLevel = environmentSource.mipLevelCount - 1;

    const lights = view3d.lights;
    const renderSession: RenderSession = {
      view3d: view3d,
      lights,
      defaultTarget,
      defaultFrontFaceInverted: false,
      activeTarget: null,
      needsDepthClear: true,
      viewport: this._viewport,
      activeViewport: this._viewport,
      globalBindGroup: glData.globalBindGroup,
      renderer: this.renderer,
    };

    if (!updateView3DScene(view3d, renderSession)) return;

    const pipes = view3d._pipes;
    for (let i = 0; i < pipes.length; i++) pipes[i].update?.(renderSession);

    const materialStore = this.renderer.material3d._materialStoreBuffer;

    if (materialStore) {
      materialStore.update();

      if (glData.lastMaterialStoreBufferVersion !== materialStore.bufferVersion) {
        glData.lastMaterialStoreBufferVersion = materialStore.bufferVersion;
        view3d._invalidateDrawCaches();
      }

      glData.globalBindGroup.setResource(materialStore.texture.source, 'uMaterialStorage');
    }

    this.prepareView(renderSession);
    view3d._graph.run(renderSession);
  }

  /** WebGL has no pre-pass compute encoder or GPU depth pyramid */
  public flushCompute(): void {}

  public getDepthPyramid(): null {
    return null;
  }

  public buildDepthPyramid(): null {
    return null;
  }

  public invalidateDepthPyramid(): void {}

  public releaseDepthPyramid(): void {}

  /** Unloads every enrolled view first, so its global bind group goes before the textures it binds */
  public destroy() {
    if (this._destroyed) return;
    this._destroyed = true;

    this._managedViews.destroy();
    this._colorOutputDraw?.destroy();
    this._colorOutputDraw = null;

    this._depthClearState = null;
  }

  public prepareView(session: RenderSession): void {
    const { view3d, lights } = session;

    prepareLights(view3d, lights, getGlobalGlData(view3d, this.renderer));
    this._updateGlobalUniforms(view3d);
  }

  private _updateGlobalUniforms(view3d: View3D): void {
    const { fog } = view3d;
    const glData = getGlobalGlData(view3d, this.renderer);

    const globalUniforms = glData.globalUniformGroup.uniforms;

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

    glData.globalUniformGroup.update();
  }
}

declare global {
  namespace PixiMixins {
    interface WebGLPipes {
      /** The 3D scene pipe; types `renderer.renderPipes.view3d` on WebGL renderers */
      view3d: View3DPipeGl;
    }
  }
}
