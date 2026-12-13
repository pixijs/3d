/**
 * The pipe this example teaches: a `DrawPipe` that draws every `Mesh3D` whose `renderPipeId` is `'meshlets'` as
 * clusters of 64 triangles, picked for detail and culled on the GPU per pass, and pulled from storage buffers with no
 * vertex buffer
 *
 * A mesh brings one geometry, with UVs or without, and any material. The pipe builds every level of detail for it
 * (`clusterDag.ts`), and each frame the view calls `update` once, then `prepare` and `draw` for each pass: the
 * forward pass and each shadow map. `prepare` picks each cluster's level by its error on the pass's own target and
 * culls it against the pass's camera in a compute pass, unless the camera and the meshes are as the pass's last cull
 * left them. `draw` draws what survived with one indexed draw per material, from the index buffer the cull fills.
 * WebGPU only: the view takes this pipe only there.
 */

import { DrawModeBit, Mesh3D, RenderPassBit } from '@pixi/3d';
import type { Box, Container3D, DrawPipe, PipeDrawOptions, RenderSession } from '@pixi/3d';
import type { WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { clusterDagReady } from './clusterDag';
import { CullFlag } from './CullInputs';
import { indexRoom } from './indexPipelines';
import { MeshletCull } from './MeshletCull';
import { MeshletCullState } from './MeshletCullState';
import { MeshletDraws } from './MeshletDraws';
import type { PassDraws } from './MeshletDraws';
import { MeshletStore } from './MeshletStore';

/** Clusters a pass's index buffer has room for at first and at least; it follows what the pass turns out to draw */
const FIRST_INDEX_ROOM = 16384;

export class MeshletPipe implements DrawPipe {
  /** Resolves once the pipe can build a geometry's clusters; await it before the first frame draws a mesh */
  public static readonly ready: Promise<void> = clusterDagReady;

  public readonly id = 'meshlets';
  public readonly modes = DrawModeBit.SHADED | DrawModeBit.DEPTH;

  /** The meshes, their geometries and their materials, as the GPU reads them */
  public readonly store = new MeshletStore();
  /**
   * The largest error a cluster may show, in pixels of the canvas: how far its surface sits from the full-detail
   * one, as seen from the camera. Each part of each mesh draws the coarsest clusters that stay under it. 0 draws
   * everything at its finest
   */
  public pixelError = 1;
  /** The same for a shadow map, in its own texels, so the map stays right while the view's camera moves */
  public shadowError = 1;
  /** Drops clusters whose every triangle faces away from the eye; shadow maps take it only with `shadowCone` */
  public coneCull = true;
  /**
   * Runs the facing test in shadow maps too, along the sun's direction for a sun's map. It drops only what the
   * rasterizer would, as the shadow map draws front faces only, but before the vertex stage
   */
  public shadowCone = true;
  /**
   * With `indexed`, leaves out of the index buffer each triangle the rasterizer would drop: one that faces away from
   * the camera, or the sun, sits off screen, or covers no sample. Fewer indices to write and fewer vertices to shade.
   * A camera whose draws show back faces, as a two-sided material's do, keeps every triangle
   */
  public triangleCull = true;
  /**
   * With `indexed`, drops what the camera's own triangles hide. Before the cull, the pipe draws what the camera
   * showed last frame again, depth only, from where the camera and the meshes are now, and the cull drops each mesh
   * and cluster wholly behind that depth. The depth costs the same whatever it hides, so the test rests while it
   * drops under half the clusters, and runs one frame in 120 to see whether it still does. Shadow maps take none:
   * nothing stands between a light and its casters
   */
  public occlusion = true;
  /** Each cluster in its own colour under its material's, still lit, shadowed and fogged */
  public showMeshlets = false;
  /** Clusters the main camera drew, read back a few frames late; -1 until the first read lands */
  public drawnClusters = -1;
  /** The triangles of those clusters, before `triangleCull` leaves any out */
  public drawnTriangles = -1;
  /**
   * Clusters the frame's passes left undrawn, as last read back, because a list had no room for them: 0 unless the
   * scene holds more clusters than one of the device's storage bindings can list
   */
  public droppedClusters = 0;

  private readonly _draws = new MeshletDraws();
  /** Refilled per draw from the pipe's settings */
  private readonly _pass: PassDraws = { materials: [], uvs: [], colors: false, canOverflow: false };
  /** Each pass's cull, by its `passUid`, made on its first `prepare` and freed in `releasePass` */
  private readonly _states = new Map<number, MeshletCullState>();
  /** Each pass's index room once it has grown, which outlives the states a change to the store frees */
  private readonly _rooms = new Map<number, number>();
  private readonly _cull = new MeshletCull();
  private _renderer: WebGPURenderer | null = null;
  private _frame = 0;
  private _indexed = true;
  private _warned = false;

  /**
   * Draws each material's clusters as one indexed draw, as a mesh draws, from an index buffer the cull fills per
   * pass, rather than an instance per cluster. On by default. The buffer costs 768 bytes a cluster and is made again
   * to follow what the pass draws, with room to spare, up to 256 MiB; what doesn't fit draws an instance each
   */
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

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._renderer = renderer as WebGPURenderer;
  }

  public update(): void {
    this._draws.drawCount = 0;
    this.droppedClusters = 0;
    this._frame++;
    if (!this._renderer) return;
    const stale = this.store.isStale();

    // Every cull state binds the store's buffers, so they go before the store frees them.
    if (stale) this._freeStates();
    this.store.update();
    if (stale) this._draws.followMaterials(this._renderer, this.store.materials);
  }

  public hasDraws(passBit: number): boolean {
    return drawsIn(passBit) && this.store.meshCount > 0;
  }

  /** Culls for the pass: the view's camera, or one shadow cascade */
  public prepare(options: PipeDrawOptions, session: RenderSession): void {
    if (!drawsIn(options.passBit) || !this.store.meshRows) return;

    const limits = this._renderer!.gpu.device.limits;
    const most = this._indexed ? indexRoom(limits, this.store.visibleRoom) : 0;
    let state = this._states.get(options.passUid);

    const room = state?.indexRoom ?? 0;
    // Sized by what the pass would draw with nothing hidden, as on its first frame.
    const wanted = state?.counts.unhidden ?? -1;

    // The pass draws more than its index buffer holds, or under an eighth of it: another, half as big again as what
    // it draws, made before the cull that fills it.
    if ((wanted > room && room < most) || (wanted >= 0 && wanted * 8 < room && room > FIRST_INDEX_ROOM)) {
      this._rooms.set(options.passUid, Math.max(2 ** Math.ceil(Math.log2(wanted * 1.5)), FIRST_INDEX_ROOM));
      state!.destroy();
      state = undefined;
    }
    if (!state) {
      const first = Math.min(this._rooms.get(options.passUid) ?? FIRST_INDEX_ROOM, most);

      state = new MeshletCullState(this.store, first, limits.maxStorageBufferBindingSize);
      this._states.set(options.passUid, state);
    }

    const shadow = options.passBit === RenderPassBit.SHADOW;
    const shadowDraws = shadow ? this._draws.shadowDrawCount(session, this.store.materials) : 0;
    const counts = state.counts;

    // The forward pass hands every pipe the camera's own cullFrustum, so the same object means the view's camera.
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
      (this.coneCull && (!shadow || this.shadowCone) ? CullFlag.FACING : 0) |
        (shadowDraws === 1 ? CullFlag.ONE_DRAW : 0) |
        (this.occlusion && !shadow ? CullFlag.OCCLUSION : 0) |
        (this.triangleCull && this._draws.frontOnly(options.passBit, session, this.store.materials)
          ? CullFlag.TRIANGLES
          : 0),
      shadow ? this.shadowError : this.pixelError,
      this._frame,
    );
  }

  public draw(options: PipeDrawOptions, session: RenderSession): void {
    if (!drawsIn(options.passBit)) return;

    const cull = this._states.get(options.passUid);

    if (!cull) return;

    const pass = this._pass;

    pass.materials = this.store.materials;
    pass.uvs = this.store.materialUvs;
    pass.colors = this.showMeshlets;
    pass.canOverflow = cull.indexRoom < this.store.visibleRoom;
    this._draws.encode(this._renderer!, options, session, cull, pass);
  }

  public releasePass(passUid: number): void {
    this._states.get(passUid)?.destroy();
    this._states.delete(passUid);
    this._rooms.delete(passUid);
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

  public unload(): void {
    this._draws.clearShaders();
    this._draws.leaveMaterials();
    this._freeStates();
    this._cull.destroy();
    this.store.unload();
    this._renderer = null;
  }

  private _freeStates(): void {
    for (const state of this._states.values()) state.destroy();
    this._states.clear();
  }
}

/** The passes the pipe draws in: the forward pass and the shadow maps */
function drawsIn(passBit: number): boolean {
  return passBit === RenderPassBit.OPAQUE || passBit === RenderPassBit.SHADOW;
}
