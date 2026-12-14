/**
 * The pipe this example teaches: a `DrawPipe` that draws every `Mesh3D` whose `renderPipeId` is `'meshlets'` as
 * clusters of 64 triangles, picked for detail and culled on the GPU per pass, and pulled from storage buffers with no
 * vertex buffer. Uses the engine's shared pre-pass compute encoder (`RenderSession.acquireComputeEncoder`) and opts
 * into two-phase occlusion culling (`DrawPipe.usesDepthPyramid`) against the engine's `DepthPyramid`
 */

import { DrawModeBit, Mesh3D, RenderPassBit } from '@pixi/3d';
import type { Box, Container3D, DrawPipe, Geometry3D, PipeDrawOptions, RenderSession } from '@pixi/3d';
import type { Geometry, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { clusterDagReady } from './clusterDag';
import { CullFlag } from './CullInputs';
import { indexRoom } from './indexPipelines';
import { MeshletCull } from './MeshletCull';
import { MeshletCullState } from './MeshletCullState';
import { MeshletDraws } from './MeshletDraws';
import type { PassDraws } from './MeshletDraws';
import { frontOnly, MeshletStore } from './MeshletStore';

/** Clusters a pass's index buffer has room for at first and at least; it follows what the pass turns out to draw */
const FIRST_INDEX_ROOM = 16384;
/**
 * Culls in a row with nothing moved before a resting occlusion test runs for the pass to settle onto. Two, so a
 * camera that moves every other frame, as one stepped at 60 Hz on a 120 Hz screen does, never asks
 */
const STILL_TO_TEST = 2;

export class MeshletPipe implements DrawPipe {
  /** Resolves once the pipe can build a geometry's clusters; await it before the first frame draws a mesh */
  public static readonly ready: Promise<void> = clusterDagReady;

  public readonly id = 'meshlets';
  public readonly modes = DrawModeBit.SHADED | DrawModeBit.DEPTH;

  /** The meshes, their geometries and their materials, as the GPU reads them */
  public readonly store = new MeshletStore();
  /** Largest surface error in canvas pixels; 0 draws every mesh at full detail */
  public pixelError = 1;
  /** Same for a shadow map in its own texels */
  public shadowError = 1;
  /**
   * Drops clusters whose every triangle faces away from the eye; shadow maps take it only with `shadowCone`. A mesh
   * whose material shows both faces keeps them
   */
  public coneCull = true;
  /** Runs the facing test in shadow maps too, along the light's direction for orthographic maps */
  public shadowCone = true;
  /**
   * Leaves out of the index buffer each triangle the rasterizer would drop: off screen, between samples, or facing
   * away on a mesh whose material shows front faces only
   */
  public triangleCull = true;
  /**
   * With `indexed`, opts into the opaque pass's two-phase `DepthPyramid` occlusion culling. Phase 1 tests against
   * last frame's real scene depth (meshes included); Phase 2 re-tests hidden clusters against this frame's Phase 1
   * depth so nothing pops. Rests when little is hidden and probes every 120 frames
   */
  public occlusion = true;
  /** Each cluster in its own colour under its material's, still lit, shadowed and fogged */
  public showMeshlets = false;
  /** Clusters the main camera drew, read back a few frames late; -1 until the first read lands */
  public drawnClusters = -1;
  /** The triangles of those clusters, before `triangleCull` leaves any out */
  public drawnTriangles = -1;
  /** Clusters left undrawn because a list had no room */
  public droppedClusters = 0;

  private readonly _draws = new MeshletDraws();
  private readonly _pass: PassDraws = { materials: [], uvs: [], colors: false, canOverflow: false };
  private readonly _states = new Map<number, MeshletCullState>();
  private readonly _rooms = new Map<number, number>();
  /** The index buffers of the passes whose culls a change to the meshes freed, each for its pass's next cull */
  private readonly _spares = new Map<number, Geometry>();
  private readonly _cull = new MeshletCull();
  private _renderer: WebGPURenderer | null = null;
  private _frame = 0;
  private _indexed = true;
  private _warned = false;

  /** Draws each material's clusters as one indexed draw from a dynamically sized index buffer */
  public get indexed(): boolean {
    return this._indexed;
  }

  public set indexed(value: boolean) {
    this._indexed = value;
    this._freeStates();
  }

  public attach(node: Container3D): void {
    if (node instanceof Mesh3D) this.store.add(node);
  }

  public detach(node: Container3D): void {
    if (node instanceof Mesh3D) this.store.remove(node);
  }

  /**
   * Builds these geometries' clusters on worker threads, ahead of the frame that first draws them. That frame
   * otherwise builds them itself, and the page waits for it. Resolves when they are all in
   */
  public prebuild(geometries: Iterable<Geometry3D>): Promise<void> {
    return this.store.geometries.prebuild(geometries);
  }

  /** A mesh the pipe holds moved, was shown or hidden, or changed what it draws: its row is written this frame */
  public onNodeChanged(node: Container3D): void {
    if (node instanceof Mesh3D) this.store.touch(node);
  }

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._renderer = renderer as WebGPURenderer;
  }

  public update(): void {
    this._draws.drawCount = 0;
    this.droppedClusters = 0;
    this._frame++;
    if (!this._renderer) return;
    const stale = this.store.isStale();

    if (stale) this._freeStates(true);
    this.store.update(this._renderer);
    if (stale) this._draws.followMaterials(this._renderer, this.store.materials);
    else this._draws.watch(this._renderer, this.store.materials);
  }

  public hasDraws(passBit: number): boolean {
    return drawsIn(passBit) && this.store.meshCount > 0;
  }

  public usesDepthPyramid(options: PipeDrawOptions): boolean {
    if (options.passBit !== RenderPassBit.OPAQUE || !this.occlusion || !this._indexed || !this.store.meshRows) {
      return false;
    }

    const state = this._states.get(options.passUid);

    if (!state) return true;
    const occluders = state.occluders;

    if (!occluders) return false;
    if (state.counts.testedReads !== state.testedReads) {
      state.testedReads = state.counts.testedReads;
      occluders.measured(state.counts.hiddenShare);
    }
    if (state.settled) return false;
    if (state.stillCulls >= STILL_TO_TEST) return true;

    return occluders.wantPyramid(this._frame, state.counts.reading);
  }

  /** Culls for the pass: Phase 1 / shadow on the shared pre-pass compute encoder, or Phase 2 on the frame encoder */
  public prepare(options: PipeDrawOptions, session: RenderSession): void {
    if (!drawsIn(options.passBit) || !this.store.meshRows) return;

    if (options.phase === 'late') {
      const state = this._states.get(options.passUid);

      if (state) this._cull.runLate(this._renderer!, state, this.store, options, session);
      return;
    }

    const limits = this._renderer!.gpu.device.limits;
    const most = this._indexed ? indexRoom(limits, this.store.visibleRoom) : 0;
    let state = this._states.get(options.passUid);

    const room = state?.indexRoom ?? 0;
    const wanted = state?.counts.unhidden ?? -1;

    if ((wanted > room && room < most) || (wanted >= 0 && wanted * 8 < room && room > FIRST_INDEX_ROOM)) {
      this._rooms.set(options.passUid, Math.max(2 ** Math.ceil(Math.log2(wanted * 1.5)), FIRST_INDEX_ROOM));
      state!.destroy();
      state = undefined;
    }
    if (!state) {
      const first = Math.min(this._rooms.get(options.passUid) ?? FIRST_INDEX_ROOM, most);

      state = new MeshletCullState(
        this.store,
        first,
        limits.maxStorageBufferBindingSize,
        this._spares.get(options.passUid),
      );
      this._spares.delete(options.passUid);
      this._states.set(options.passUid, state);
    }

    const shadow = options.passBit === RenderPassBit.SHADOW;
    // A pass with a state of its own draws every mesh with it; with none, each mesh shows its own material's faces.
    const passState = session.view3d.passByBit[options.passBit].descriptor?.state;
    const fronts = !passState || frontOnly(passState);
    const shadowDraws = shadow ? this._draws.shadowDrawCount(session, this.store.materials) : 0;
    const counts = state.counts;

    if (options.cullFrustum === session.view3d.camera.cullFrustum && counts.drawn >= 0) {
      this.drawnClusters = counts.drawn;
      this.drawnTriangles = counts.triangles;
    }
    this.droppedClusters += counts.dropped;
    if (counts.dropped > 0 && !this._warned) {
      this._warned = true;
      console.warn(`MeshletPipe: ${counts.dropped} clusters had no room in a pass's lists and were not drawn`);
    }

    this._cull.run(
      this._renderer!,
      state,
      this.store,
      options,
      session,
      (this.coneCull && fronts && (!shadow || this.shadowCone) ? CullFlag.FACING : 0) |
        (passState ? 0 : CullFlag.OWN_FACES) |
        (shadowDraws === 1 ? CullFlag.ONE_DRAW : 0) |
        (this.occlusion && !shadow ? CullFlag.OCCLUSION : 0) |
        (this.triangleCull && fronts ? CullFlag.TRIANGLES : 0),
      shadow ? this.shadowError : this.pixelError,
      this._frame,
    );
  }

  public draw(options: PipeDrawOptions, session: RenderSession): void {
    if (!drawsIn(options.passBit)) return;

    const cull = this._states.get(options.passUid);

    if (!cull || (options.phase === 'late' && !cull.phase2Active)) return;

    const pass = this._pass;
    const fit = cull.settled && cull.counts.drawn >= 0 && cull.counts.drawn <= cull.indexRoom;

    pass.materials = this.store.materials;
    pass.uvs = this.store.materialUvs;
    pass.colors = this.showMeshlets;
    pass.canOverflow = cull.indexRoom < this.store.visibleRoom && !fit;
    this._draws.encode(this._renderer!, options, session, cull, pass);
  }

  public releasePass(passUid: number): void {
    this._states.get(passUid)?.destroy();
    this._states.delete(passUid);
    this._rooms.delete(passUid);
    this._spares.get(passUid)?.destroy(true);
    this._spares.delete(passUid);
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
  }

  /** A store every draw binds was made again, so the recorded draws bind the old one */
  public invalidateDrawCaches(): void {
    this._draws.forgetRecorded();
  }

  /** Something a pass binds changed, such as a shadow map or the environment */
  public invalidateBundleCaches(): void {
    this._draws.forgetRecorded();
  }

  public unload(): void {
    this._draws.clearShaders();
    this._draws.leaveMaterials();
    this._freeStates();
    this._cull.destroy();
    this.store.unload();
    this._renderer = null;
  }

  /** Frees every pass's cull. With `spare`, each pass's index buffer stays for the cull that follows */
  private _freeStates(spare = false): void {
    for (const [passUid, state] of this._states) {
      const indices = spare && state.releaseIndices();

      if (indices) this._spares.set(passUid, indices);
      state.destroy();
    }
    this._states.clear();
    if (spare) return;
    for (const indices of this._spares.values()) indices.destroy(true);
    this._spares.clear();
  }
}

/** The passes the pipe draws in: the forward pass and the shadow maps */
function drawsIn(passBit: number): boolean {
  return passBit === RenderPassBit.OPAQUE || passBit === RenderPassBit.SHADOW;
}
