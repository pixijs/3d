/**
 * The pipe this example teaches: a `DrawPipe` that draws every `Mesh3D` whose `renderPipeId` is `'meshlets'` as
 * meshlets of 64 triangles, culled on the GPU per camera and pulled from storage buffers with no vertex buffer
 *
 * Each frame the view calls `update` once, then `prepare` and `draw` for each pass: the forward pass and each shadow
 * map. `prepare` culls the meshlets against the pass's camera in a compute pass, and `draw` draws what survived with
 * one indirect draw per material. WebGPU only: the view takes this pipe only there.
 */

import { DrawModeBit, Mesh3D, RenderPassBit, stateFor3D } from '@pixi/3d';
import type { BaseMaterial3D, Box, CameraData, Container3D, DrawPipe, PipeDraw, RenderSession } from '@pixi/3d';
import { Geometry } from 'pixi.js';
import type { GpuEncoderSystem, Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { IdleFreeMap } from './IdleFreeMap';
import { meshletBits } from './meshletBits';
import { MeshletCull } from './MeshletCull';
import { CULL_BYTES, MeshletCullState } from './MeshletCullState';
import { MeshletStore } from './MeshletStore';

/** Bytes of one `drawIndirect`'s four numbers */
const DRAW_ARGS_BYTES = 16;
/** The main camera's draw args are copied out for the pane once every this many frames */
const READ_BACK_EVERY = 10;
/** The material's bind group; the engine's `MATERIAL_GROUP` is internal (ENGINE-LOG.md, entry 7) */
const MATERIAL_GROUP = 3;

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GpuEncoderSystem['drawIndirect']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  indirectBuffer: null!,
  indirectOffset: 0,
};

export class MeshletPipe implements DrawPipe {
  public readonly id = 'meshlets';
  public readonly modes = DrawModeBit.SHADED | DrawModeBit.DEPTH;

  /** The meshes, their geometries and their materials, as the GPU reads them */
  public readonly store = new MeshletStore();
  /** Drops meshlets whose every triangle faces away from the eye; shadow maps draw both faces and never do */
  public coneCull = true;

  /**
   * What the draw passes as its geometry. The vertex stage reads everything from storage, so no attribute is read and
   * there is no index buffer. It still carries one attribute: pixi keys a vertex layout by an id it makes from a
   * string, in one table for every kind of id, so a geometry with no attributes takes the empty string's id, which a
   * shader with no attributes holds too, and the pair can match the cached layout of an unrelated draw
   */
  private readonly _emptyGeometry = new Geometry({
    attributes: { aMeshletUnread: { buffer: new Uint32Array(1), format: 'uint32' } },
  });
  /** Compiled per pass and material on first use; materials of one kind share a shader, which `bindMaterial` switches */
  private readonly _shaders: Record<number, Map<BaseMaterial3D, Shader>> = {
    [RenderPassBit.OPAQUE]: new Map(),
    [RenderPassBit.SHADOW]: new Map(),
  };
  /** Both faces into the shadow map, as grass does, since a shadow cull skips the facing test */
  private readonly _shadowState = Object.assign(stateFor3D(), { culling: false, depthMask: true });
  /** Draws a shadow map takes: 1 when no material's shadow shader reads its material, else one each; 0 until known */
  private _shadowDraws = 0;
  private readonly _states = new IdleFreeMap<CameraData, MeshletCullState>(
    () => new MeshletCullState(this.store),
    (state) => state.destroy(),
  );
  private readonly _cull = new MeshletCull();
  /** One cull's inputs, refilled per camera: the planes and eye as floats, the counts and flags as `u32`s */
  private readonly _inputs = new ArrayBuffer(CULL_BYTES);
  private readonly _inputFloats = new Float32Array(this._inputs);
  private readonly _inputCounts = new Uint32Array(this._inputs, CULL_BYTES - 16, 4);
  /** The view camera's eye on the last frame it culled against its own frustum, for a frustum swapped in to freeze it */
  private readonly _liveEye = new Float32Array(3);
  private _renderer: WebGPURenderer | null = null;
  private _drawCallCount = 0;

  /** Meshlets the main camera drew, read back a few frames late; -1 until the first read lands */
  public get drawnMeshlets(): number {
    return this._cull.drawnMeshlets;
  }

  public attach(node: Container3D): void {
    if (node instanceof Mesh3D) this.store.add(node);
  }

  public detach(node: Container3D): void {
    if (node instanceof Mesh3D) this.store.remove(node);
  }

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._renderer = renderer as WebGPURenderer;
  }

  public update(): void {
    this._drawCallCount = 0;
    if (!this._renderer) return;
    // Every cull state binds the store's buffers, so they go before the store frees them.
    if (this.store.isStale()) {
      this._states.freeAll();
      this._shadowDraws = 0;
    }
    this.store.update();
    this._states.tick();
  }

  public hasDraws(passBit: number): boolean {
    return drawsIn(passBit) && this.store.meshCount > 0;
  }

  /** Culls once per camera per frame; a later pass from the same camera reuses the result */
  public prepare(draw: PipeDraw, session: RenderSession): void {
    if (!drawsIn(draw.passBit) || !this.store.items) return;

    const states = this._states;
    const state = states.use(draw.cameraData);

    if (state.culledFrame === states.frame) return;
    state.culledFrame = states.frame;

    const shadow = draw.passBit === RenderPassBit.SHADOW;
    // The forward pass hands every pipe the camera's own cullFrustum, so the same object means the view's camera.
    const main = draw.cullFrustum === session.view3d.camera.cullFrustum;

    if (shadow && this._shadowDraws === 0) this._shadowDraws = this._countShadowDraws(session);
    this._fillInputs(draw, session, shadow);
    this._cull.run(
      this._renderer!,
      state,
      this.store,
      this._inputs,
      this.store.zeroArgs,
      main && states.frame % READ_BACK_EVERY === 0,
    );
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (!drawsIn(draw.passBit)) return;

    const cullState = this._states.get(draw.cameraData);
    if (!cullState) return;

    const renderer = this._renderer!;
    const material3d = renderer.material3d;
    const materials = this.store.materials;
    const shadow = draw.passBit === RenderPassBit.SHADOW;
    const drawCount = shadow ? this._shadowDraws : materials.length;

    cullState.usedFrame = this._states.frame;
    drawOptions.geometry = this._emptyGeometry;
    drawOptions.indirectBuffer = renderer.buffer.getGPUBuffer(cullState.drawArgs);
    for (let d = 0; d < drawCount; d++) {
      const shader = this._shader(materials[d], draw.passBit, session);

      material3d.bindMaterial(shader, materials[d]);
      shader.groups[0] = session.globalBindGroup;
      shader.groups[1] = draw.cameraData.bindGroup;
      shader.groups[2] = cullState.bindGroup;

      drawOptions.shader = shader;
      drawOptions.state = shadow ? this._shadowState : materials[d].state;
      drawOptions.indirectOffset = d * DRAW_ARGS_BYTES;
      renderer.encoder.drawIndirect(drawOptions);
      this._drawCallCount++;
    }
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;
  }

  public drawCallCount(): number {
    return this._drawCallCount;
  }

  public renderableCount(passBit: number): number {
    return passBit === RenderPassBit.SHADOW ? this.store.casterCount : 0;
  }

  public renderableBounds(passBit: number, out: Box): void {
    if (passBit === RenderPassBit.SHADOW && this.store.casterCount > 0) out.union(this.store.casterBounds);
  }

  public onShaderSettingsChanged(): void {
    this._shaders[RenderPassBit.OPAQUE].clear();
    this._shaders[RenderPassBit.SHADOW].clear();
    this._shadowDraws = 0;
  }

  public unload(): void {
    this.onShaderSettingsChanged();
    this._states.freeAll();
    this._cull.destroy();
    this.store.unload();
    this._renderer = null;
  }

  private _shader(material: BaseMaterial3D, passBit: number, session: RenderSession): Shader {
    const shaders = this._shaders[passBit];
    let shader = shaders.get(material);

    if (!shader) {
      shader = this._renderer!.material3d.compileMaterialShader(material, passBit, session, meshletBits);
      shaders.set(material, shader);
    }

    return shader;
  }

  /** One draw if no material's shadow shader binds the material group, so depth alone tells them apart, else one each */
  private _countShadowDraws(session: RenderSession): number {
    const materials = this.store.materials;

    for (const material of materials) {
      if (this._shader(material, RenderPassBit.SHADOW, session).groups[MATERIAL_GROUP]) return materials.length;
    }

    return 1;
  }

  /** The camera's planes and eye, then the item count and the flags */
  private _fillInputs(draw: PipeDraw, session: RenderSession, shadow: boolean): void {
    const floats = this._inputFloats;
    const camera = session.view3d.camera;
    const eye = draw.cameraData.position;

    floats.set(draw.cullFrustum.planesData);
    floats[24] = eye.x;
    floats[25] = eye.y;
    floats[26] = eye.z;
    // A frustum swapped in for the camera's own, as `freeze cull` does, carries no eye: the last live one goes with it.
    if (draw.cullFrustum === camera.cullFrustum && camera.cullFrustum !== camera.frustum) {
      floats.set(this._liveEye, 24);
    } else if (draw.cullFrustum === camera.frustum) {
      this._liveEye[0] = eye.x;
      this._liveEye[1] = eye.y;
      this._liveEye[2] = eye.z;
    }
    floats[27] = this.coneCull && !shadow ? 1 : 0;
    this._inputCounts[0] = this.store.itemCount;
    this._inputCounts[1] = shadow && this._shadowDraws === 1 ? 1 : 0;
    this._inputCounts[2] = shadow ? 1 : 0;
  }
}

/** The passes the pipe draws in: the forward pass and the shadow maps */
function drawsIn(passBit: number): boolean {
  return passBit === RenderPassBit.OPAQUE || passBit === RenderPassBit.SHADOW;
}
