/**
 * The pipe this example teaches: a `DrawPipe` that draws every `Mesh3D` whose `renderPipeId` is `'meshlets'` as
 * meshlets of 64 triangles, culled on the GPU per camera and pulled from storage buffers with no vertex buffer
 *
 * Each frame the view calls `update` once, then `prepare` and `draw` for each pass: the forward pass and each shadow
 * map. `prepare` picks each mesh's level and culls its meshlets against the pass's camera in a compute pass, and
 * `draw` draws what survived with one indexed draw per material, from the index buffer the cull fills. WebGPU only:
 * the view takes this pipe only there.
 * At most 16,384 meshes and 262,144 meshlets over every geometry and level.
 */

import { DrawModeBit, Mesh3D, RenderPassBit } from '@pixi/3d';
import type { Box, CameraData, Container3D, DrawPipe, PipeDraw, RenderSession } from '@pixi/3d';
import type { WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { IdleFreeMap } from './IdleFreeMap';
import { meshletBits, meshletColorBits, meshletCornerBits, meshletCornerColorBits } from './meshletBits';
import { CullFlag, MeshletCull } from './MeshletCull';
import { indexRoom, MeshletCullState } from './MeshletCullState';
import { MeshletDraws } from './MeshletDraws';
import type { PassDraws } from './MeshletDraws';
import { MeshletStore } from './MeshletStore';
import type { MeshLevels } from './MeshletStore';

/** The main camera's draw args are copied out for the pane once every this many frames */
const READ_BACK_EVERY = 10;

export interface MeshletPipeOptions {
  /** Each geometry's coarser levels; a mesh keeps its finest geometry, and the cull picks the level it draws */
  levels?: MeshLevels;
}

export class MeshletPipe implements DrawPipe {
  public readonly id = 'meshlets';
  public readonly modes = DrawModeBit.SHADED | DrawModeBit.DEPTH;

  /** The meshes, their geometries and their materials, as the GPU reads them */
  public readonly store: MeshletStore;
  /** Drops meshlets whose every triangle faces away from the eye; shadow maps take it only with `shadowCone` */
  public coneCull = true;
  /**
   * Runs the facing test in shadow maps too, along the sun's direction for a sun's map. It drops only what the
   * rasterizer would, as the shadow map draws front faces only, but before the vertex stage
   */
  public shadowCone = true;
  /**
   * With `indexed`, leaves out of the index buffer each triangle that faces away from the camera, or the sun, as the
   * rasterizer would drop it: fewer indices to write and read, and fewer triangles to set up. A camera whose draws
   * show back faces, as a two-sided material's do, keeps every triangle
   */
  public triangleCull = false;
  /**
   * A mesh's radius on screen, in pixels, under which it drops to its next level; each level after takes over at
   * half the size of the one before. 0 draws every mesh at its finest
   */
  public detail = 0;

  private readonly _draws = new MeshletDraws();
  /** Refilled per draw from the pipe's settings */
  private readonly _pass: PassDraws = {
    materials: [],
    shadowDraws: 0,
    bits: meshletBits,
    shadowBits: meshletBits,
    pullAll: false,
    canOverflow: false,
  };
  private readonly _states = new IdleFreeMap<CameraData, MeshletCullState>(
    () =>
      new MeshletCullState(
        this.store,
        this._indexed ? indexRoom(this._renderer!.gpu.device.limits, this.store) : 0,
        this._cornerVertices,
      ),
    (state) => state.destroy(),
  );
  private readonly _cull = new MeshletCull();
  private _renderer: WebGPURenderer | null = null;
  private _indexed = true;
  private _showMeshlets = false;
  private _cornerVertices = false;

  constructor({ levels }: MeshletPipeOptions = {}) {
    this.store = new MeshletStore(levels);
  }

  /** Each meshlet in its own colour under its material's, still lit, shadowed and fogged */
  public get showMeshlets(): boolean {
    return this._showMeshlets;
  }

  public set showMeshlets(value: boolean) {
    this._showMeshlets = value;
    this._pickBits();
  }

  /**
   * Gives each meshlet's corners their own copies of their vertices, in corner order, so the instance draw reads a
   * corner's vertex with no corner list between: one read fewer a corner, for 3 KB a meshlet
   */
  public get cornerVertices(): boolean {
    return this._cornerVertices;
  }

  public set cornerVertices(value: boolean) {
    this._cornerVertices = value;
    this._pickBits();
    this._states.freeAll();
  }

  /**
   * Draws each material's meshlets as one indexed draw, as a mesh draws, from an index buffer the cull fills per
   * camera, rather than an instance per meshlet. On by default. The buffer costs 768 bytes for each meshlet the camera
   * could see, up to 256 MiB; what doesn't fit draws the old way. The colours of `showMeshlets` draw the old way too
   */
  public get indexed(): boolean {
    return this._indexed;
  }

  public set indexed(value: boolean) {
    this._indexed = value;
    this._states.freeAll();
  }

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
    this._draws.drawCount = 0;
    if (!this._renderer) return;
    // Every cull state binds the store's buffers, so they go before the store frees them.
    if (this.store.isStale()) {
      this._states.freeAll();
      this._pass.shadowDraws = 0;
    }
    this.store.update();
    this._states.tick();
  }

  public hasDraws(passBit: number): boolean {
    return drawsIn(passBit) && this.store.meshCount > 0;
  }

  /** Culls once per camera per frame; a later pass from the same camera reuses the result */
  public prepare(draw: PipeDraw, session: RenderSession): void {
    if (!drawsIn(draw.passBit) || !this.store.meshRows) return;

    const states = this._states;
    const state = states.use(draw.cameraData);

    if (state.culledFrame === states.frame) return;
    state.culledFrame = states.frame;

    const shadow = draw.passBit === RenderPassBit.SHADOW;
    // The forward pass hands every pipe the camera's own cullFrustum, so the same object means the view's camera.
    const main = draw.cullFrustum === session.view3d.camera.cullFrustum;

    const pass = this._pass;

    if (shadow && pass.shadowDraws === 0) {
      pass.shadowDraws = this._draws.shadowDrawCount(this._renderer!, session, this.store.materials);
    }
    this._cull.run(
      this._renderer!,
      state,
      this.store,
      draw,
      session,
      (this.coneCull && (!shadow || this.shadowCone) ? CullFlag.FACING : 0) |
        (shadow && pass.shadowDraws === 1 ? CullFlag.ONE_DRAW : 0) |
        (main && states.frame % READ_BACK_EVERY === 0 ? CullFlag.READ_BACK : 0) |
        (!shadow && this.showMeshlets ? CullFlag.NO_INDEX : 0) |
        (this.triangleCull && this._draws.frontOnly(shadow, this.store.materials) ? CullFlag.TRIANGLES : 0),
      this.detail,
    );
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (!drawsIn(draw.passBit)) return;

    const cull = this._states.get(draw.cameraData);
    if (!cull) return;

    const pass = this._pass;

    cull.usedFrame = this._states.frame;
    pass.materials = this.store.materials;
    pass.pullAll = this.showMeshlets;
    pass.canOverflow = cull.indexRoom < this.store.itemCount;
    this._draws.encode(this._renderer!, draw, session, cull, pass);
  }

  public drawCallCount(): number {
    return this._draws.drawCount;
  }

  public renderableCount(passBit: number): number {
    return passBit === RenderPassBit.SHADOW ? this.store.casterCount : 0;
  }

  public renderableBounds(passBit: number, out: Box): void {
    if (passBit === RenderPassBit.SHADOW && this.store.casterCount > 0) out.union(this.store.casterBounds);
  }

  public onShaderSettingsChanged(): void {
    this._draws.clearShaders();
    this._pass.shadowDraws = 0;
  }

  public unload(): void {
    this.onShaderSettingsChanged();
    this._states.freeAll();
    this._cull.destroy();
    this.store.unload();
    this._renderer = null;
  }

  /** The instance draw's bits for the forward pass and the shadow map */
  private _pickBits(): void {
    const pass = this._pass;

    pass.shadowBits = this._cornerVertices ? meshletCornerBits : meshletBits;
    if (this._showMeshlets) pass.bits = this._cornerVertices ? meshletCornerColorBits : meshletColorBits;
    else pass.bits = pass.shadowBits;
  }
}

/** The passes the pipe draws in: the forward pass and the shadow maps */
function drawsIn(passBit: number): boolean {
  return passBit === RenderPassBit.OPAQUE || passBit === RenderPassBit.SHADOW;
}
