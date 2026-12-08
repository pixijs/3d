/**
 * The pipe this example teaches: a `DrawPipe` that draws every `Mesh3D` whose `renderPipeId` is `'meshlets'` as
 * meshlets of 64 triangles, culled on the GPU per camera and pulled from storage buffers with no vertex buffer
 *
 * Each frame the view calls `update` once, then `prepare` and `draw` for each pass. `prepare` culls the meshlets
 * against the pass's camera in a compute pass, and `draw` draws what survived with one indirect draw per material.
 * WebGPU only: the view takes this pipe only there.
 */

import { DrawModeBit, Mesh3D, RenderPassBit } from '@pixi/3d';
import type { BaseMaterial3D, CameraData, Container3D, DrawPipe, PipeDraw, RenderSession } from '@pixi/3d';
import { Geometry } from 'pixi.js';
import type { GpuEncoderSystem, Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { MESHLET_CORNERS } from './buildMeshlets';
import { IdleFreeMap } from './IdleFreeMap';
import { meshletBits } from './meshletBits';
import { MeshletCull } from './MeshletCull';
import { CULL_BYTES, MeshletCullState } from './MeshletCullState';
import { MeshletStore } from './MeshletStore';

/** Bytes of one `drawIndirect`'s four numbers */
const DRAW_ARGS_BYTES = 16;
/** The main camera's draw args are copied out for the pane once every this many frames */
const READ_BACK_EVERY = 10;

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
  public readonly modes = DrawModeBit.SHADED;

  /** The meshes, their geometries and their materials, as the GPU reads them */
  public readonly store = new MeshletStore();
  /** Keeps culling against the main camera's planes and eye from the moment it was set, while the camera moves on */
  public freezeCull = false;
  /** Drops meshlets whose every triangle faces away from the eye */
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
  /** Compiled per material on its first draw; materials of one kind share a shader, which `bindMaterial` switches */
  private readonly _shaders = new Map<BaseMaterial3D, Shader>();
  private readonly _states = new IdleFreeMap<CameraData, MeshletCullState>(
    () => new MeshletCullState(this.store),
    (state) => state.destroy(),
  );
  private readonly _cull = new MeshletCull();
  /** One cull's inputs, refilled per camera: the planes and eye as floats, the counts and flags as `u32`s */
  private readonly _inputs = new ArrayBuffer(CULL_BYTES);
  private readonly _inputFloats = new Float32Array(this._inputs);
  private readonly _inputCounts = new Uint32Array(this._inputs, CULL_BYTES - 16, 4);
  /** The main camera's planes and eye when `freezeCull` was set; `_frozen` says whether they are filled */
  private readonly _frozenInputs = new Float32Array(28);
  private _frozen = false;
  /** Each draw's args with its count at 0, written before every cull */
  private _zeroArgs = new Uint32Array(0);
  private _renderer: WebGPURenderer | null = null;
  /** The store's buffers the cull states were made for; a new version frees them all */
  private _buffersVersion = -1;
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
    if (this.store.isStale()) this._states.freeAll();
    this.store.update();
    if (this.store.buffersVersion !== this._buffersVersion) this._rebuildArgs();
    this._states.tick();
    if (!this.freezeCull) this._frozen = false;
  }

  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE && this.store.meshCount > 0;
  }

  /** Culls once per camera per frame; a later pass from the same camera reuses the result */
  public prepare(draw: PipeDraw): void {
    if (draw.passBit !== RenderPassBit.OPAQUE || !this.store.items) return;

    const states = this._states;
    const state = states.use(draw.cameraData);

    if (state.culledFrame === states.frame) return;
    state.culledFrame = states.frame;

    // A forward pass here is the view's own camera: the example has no other. PipeDraw can't say so (ENGINE-LOG 14).
    const main = draw.mode === DrawModeBit.SHADED;

    this._fillInputs(draw, main);
    this._cull.run(
      this._renderer!,
      state,
      this.store,
      this._inputs,
      this._zeroArgs,
      main && states.frame % READ_BACK_EVERY === 0,
    );
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.OPAQUE) return;

    const cullState = this._states.get(draw.cameraData);
    if (!cullState) return;

    const renderer = this._renderer!;
    const material3d = renderer.material3d;
    const materials = this.store.materials;

    cullState.usedFrame = this._states.frame;
    drawOptions.geometry = this._emptyGeometry;
    drawOptions.indirectBuffer = renderer.buffer.getGPUBuffer(cullState.drawArgs);
    for (let d = 0; d < materials.length; d++) {
      const material = materials[d];
      let shader = this._shaders.get(material);

      if (!shader) {
        shader = material3d.compileMaterialShader(material, draw.passBit, session, meshletBits);
        this._shaders.set(material, shader);
      }
      material3d.bindMaterial(shader, material);
      shader.groups[0] = session.globalBindGroup;
      shader.groups[1] = draw.cameraData.bindGroup;
      shader.groups[2] = cullState.bindGroup;

      drawOptions.shader = shader;
      drawOptions.state = material.state;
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

  public onShaderSettingsChanged(): void {
    this._shaders.clear();
  }

  public unload(): void {
    this._shaders.clear();
    this._states.freeAll();
    this._cull.destroy();
    this.store.unload();
    this._renderer = null;
  }

  /** Each draw's args with a zero count: 192 corners, and the start of its range of the visible list */
  private _rebuildArgs(): void {
    const store = this.store;

    this._buffersVersion = store.buffersVersion;
    this._zeroArgs = new Uint32Array(store.materials.length * 4);
    for (let d = 0; d < store.materials.length; d++) {
      this._zeroArgs[d * 4] = MESHLET_CORNERS;
      this._zeroArgs[d * 4 + 3] = store.drawFirst[d];
    }
  }

  /** The camera's planes and eye, or the ones frozen with the main camera, then the item count and the flags */
  private _fillInputs(draw: PipeDraw, main: boolean): void {
    const floats = this._inputFloats;
    const eye = draw.cameraData.position;

    floats.set(draw.cullFrustum.planesData);
    floats[24] = eye.x;
    floats[25] = eye.y;
    floats[26] = eye.z;
    if (main && this.freezeCull) {
      if (!this._frozen) this._frozenInputs.set(floats.subarray(0, 28));
      this._frozen = true;
      floats.set(this._frozenInputs);
    }
    floats[27] = this.coneCull ? 1 : 0;
    this._inputCounts[0] = this.store.itemCount;
    this._inputCounts[1] = 0;
  }
}
