/**
 * The meshlet pipe's static buffers: every geometry's vertices and clusters once, then a row per mesh and where its
 * geometry's clusters are, grouped by material so each material draws its own range of the visible list
 *
 * A mesh's row is written when the mesh says it changed, which the pipe's `onNodeChanged` hears and passes to
 * `touch`. A frame then costs what moved in it, not what the scene holds: 50,000 still meshes cost nothing.
 */

import { Box } from '@pixi/3d';
import type { BaseMaterial3D, Geometry3D, Mesh3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';
import type { State, WebGPURenderer } from 'pixi.js';

import { MeshletGeometries } from './MeshletGeometries';
import { MESHLET_CORNERS } from './meshletLayout';

/**
 * Floats a mesh's row takes: its world matrix, then its largest scale, its draw, how it shows (0 hidden, 1 its front
 * faces, 2 both faces) and 1 if it casts
 */
export const MESH_ROW_FLOATS = 20;

/**
 * Words a mesh's geometry takes: its sphere in its own space, the sphere round all its clusters' detail spheres, then
 * its first cluster and its cluster count
 */
const MESH_GEOMETRY_WORDS = 12;

/** Floats of a mesh's world box: its least corner, then its greatest */
const BOX_FLOATS = 6;

const STORAGE = BufferUsage.STORAGE | BufferUsage.COPY_DST;

/** Scratch for one mesh's world box */
const meshBox = new Box();

export class MeshletStore {
  /** The meshes, in row order: grouped by material, each material's meshes in the order they were added */
  public readonly meshes: Mesh3D[] = [];
  /** One draw each, in draw order */
  public readonly materials: BaseMaterial3D[] = [];
  /** Whether a material's meshes carry UVs, so its shader reads them: one per material */
  public readonly materialUvs: boolean[] = [];
  /**
   * Each draw's `drawIndirect` args with the count at 0, which every cull starts from: 192 corners, and where the
   * draw's range of the visible list starts as `firstInstance`
   */
  public zeroArgs = new Uint32Array(0);
  /** GPU copy of `zeroArgs`, so a late two-phase cull can zero `drawArgs` on the frame encoder */
  public zeroArgsBuffer: Buffer | null = null;
  /**
   * Every mesh's finest clusters, and their triangles: what a frame would draw with nothing culled, and the most
   * clusters a pass can show, as no coarser cut of a mesh has more
   */
  public visibleRoom = 0;
  public triangleCount = 0;
  /** Every cluster of every mesh at every level: the most the cull's first step can pass on to its second */
  public workRoom = 0;
  /** Steps whenever a mesh's row changes, so a cull can tell that the meshes are as its last run left them */
  public version = 0;

  /** The geometries the meshes use and their levels, each stored once */
  public readonly geometries = new MeshletGeometries();
  public meshRows: Buffer | null = null;
  /** Each mesh's spheres and its geometry's clusters, which the cull picks from */
  public meshGeometry: Buffer | null = null;

  /** What each mesh had when its row was written, to see a swap */
  private _rowGeometries: Geometry3D[] = [];
  private _rowMaterials: BaseMaterial3D[] = [];
  /** Every mesh the pipe holds, in the order they joined */
  private readonly _added = new Set<Mesh3D>();
  private readonly _rowOf = new Map<Mesh3D, number>();
  /** The meshes that said they changed since the last `update` */
  private readonly _touched = new Set<Mesh3D>();
  /** What each material's meshes show: 1 for front faces only, 2 for both */
  private readonly _faces: number[] = [];
  /** Each mesh's world box, `BOX_FLOATS` a row, so a mesh that moves refits the casters' box without the others' */
  private _boxes = new Float32Array(0);
  private readonly _casterBounds = new Box();
  private _casterCount = 0;
  private _castersStale = false;
  private _dirty = false;

  public add(mesh: Mesh3D): void {
    this._added.add(mesh);
    this._dirty = true;
  }

  public remove(mesh: Mesh3D): void {
    if (this._added.delete(mesh)) this._dirty = true;
  }

  /** Marks a mesh that moved, was shown or hidden, or changed what it draws or casts; the next `update` reads it */
  public touch(mesh: Mesh3D): void {
    this._touched.add(mesh);
  }

  public get meshCount(): number {
    return this._added.size;
  }

  /** The shown meshes that cast a shadow, for the light's shadow fit */
  public get casterCount(): number {
    this._fitCasters();

    return this._casterCount;
  }

  /** A world box round those meshes */
  public get casterBounds(): Box {
    this._fitCasters();

    return this._casterBounds;
  }

  /**
   * Whether the next `update` makes the buffers again: a mesh joined or left, or swapped its geometry or material.
   * Ask first and drop every bind group over the buffers, or pixi warns that they were destroyed while bound
   */
  public isStale(): boolean {
    if (this._dirty) return true;
    for (const mesh of this._touched) {
      const row = this._rowOf.get(mesh);

      if (row === undefined) continue;
      if (mesh.geometry === this._rowGeometries[row] && mesh.material === this._rowMaterials[row]) continue;
      this._dirty = true;
      break;
    }

    return this._dirty;
  }

  /**
   * Makes the buffers again if stale, then copies the world matrix, visibility and `castShadow` of each mesh that
   * changed into its row, and uploads the rows from the first that changed to the last
   */
  public update(renderer: WebGPURenderer): void {
    const built = this._dirty;

    if (built) this._build(renderer);
    if (!this.meshRows) {
      this._touched.clear();

      return;
    }

    const rows = this.meshRows.data as Float32Array;
    const faces = this._faces;
    const count = this.meshes.length;
    // A material that starts or stops showing both faces changes the row of each of its meshes, and no mesh says so.
    let all = built;
    let first = count;
    let last = -1;

    for (let d = 0; d < this.materials.length; d++) {
      const shows = frontOnly(this.materials[d].state) ? 1 : 2;

      all ||= faces[d] !== shows;
      faces[d] = shows;
    }
    if (all) {
      for (let m = 0; m < count; m++) {
        if (!this._writeRow(rows, m)) continue;
        first = Math.min(first, m);
        last = m;
      }
    } else {
      for (const mesh of this._touched) {
        const m = this._rowOf.get(mesh);

        if (m === undefined || !this._writeRow(rows, m)) continue;
        first = Math.min(first, m);
        last = Math.max(last, m);
      }
    }
    this._touched.clear();
    if (last < 0) return;
    this.version++;
    this._castersStale = true;
    // The buffer's GPU copy is made from `rows` as they are when it is first asked for, so this covers a new one too.
    renderer.gpu.device.queue.writeBuffer(
      renderer.buffer.getGPUBuffer(this.meshRows),
      first * MESH_ROW_FLOATS * 4,
      rows,
      first * MESH_ROW_FLOATS,
      (last - first + 1) * MESH_ROW_FLOATS,
    );
  }

  /** Frees the GPU buffers and keeps every geometry's meshlets; the next `update` makes them again */
  public unload(): void {
    this._freeRows();
    this.geometries.free();
    this._dirty = this._added.size > 0;
  }

  /** Makes the meshes' rows again, and adds to the geometries' buffers any geometry a mesh brought */
  private _build(renderer: WebGPURenderer): void {
    this._dirty = false;
    this._freeRows();
    this._groupByMaterial();
    this.visibleRoom = 0;
    this.workRoom = 0;
    this.triangleCount = 0;
    this._casterCount = 0;
    this._casterBounds.makeEmpty();
    this._castersStale = false;
    this._faces.length = 0;
    if (this.meshes.length === 0) {
      this.geometries.free();

      return;
    }
    this.geometries.build(renderer, this._rowGeometries);
    this._writeRows();
  }

  /** Orders the meshes by material, and numbers the draws and the rows */
  private _groupByMaterial(): void {
    const groups = new Map<BaseMaterial3D, Mesh3D[]>();
    const meshes = this.meshes;

    for (const mesh of this._added) {
      const group = groups.get(mesh.material);

      if (group) group.push(mesh);
      else groups.set(mesh.material, [mesh]);
    }
    this.materials.length = 0;
    this.materialUvs.length = 0;
    meshes.length = 0;
    this._rowOf.clear();
    for (const [material, group] of groups) {
      this.materials.push(material);
      this.materialUvs.push(group.some((mesh) => !!mesh.geometry.getAttribute('aUV')));
      for (const mesh of group) {
        this._rowOf.set(mesh, meshes.length);
        meshes.push(mesh);
      }
    }
    this._rowGeometries = meshes.map((mesh) => mesh.geometry);
    this._rowMaterials = meshes.map((mesh) => mesh.material);
  }

  /** Each mesh's row and geometry, and each draw's range of the visible list, as long as its meshes' finest clusters */
  private _writeRows(): void {
    const meshes = this.meshes;
    const rows = new Float32Array(meshes.length * MESH_ROW_FLOATS);
    const spheres = new Float32Array(meshes.length * MESH_GEOMETRY_WORDS);
    const ranges = new Uint32Array(spheres.buffer);
    let draw = -1;

    this.zeroArgs = new Uint32Array(this.materials.length * 4);
    this._boxes = new Float32Array(meshes.length * BOX_FLOATS);
    for (let m = 0; m < meshes.length; m++) {
      const { geometry, material } = meshes[m];
      const { center, radius } = geometry.boundsSphere;
      const at = m * MESH_GEOMETRY_WORDS;
      const { dag, firstCluster } = this.geometries.get(geometry);

      // The rows are in material order, so a new material is the next draw.
      if (material !== this.materials[draw]) this.zeroArgs.set([MESHLET_CORNERS, 0, 0, this.visibleRoom], ++draw * 4);
      this.visibleRoom += dag.leafCount;
      this.workRoom += dag.count;
      this.triangleCount += dag.triangleCount;
      spheres.set([center.x, center.y, center.z, radius], at);
      spheres.set(dag.detailSphere, at + 4);
      ranges.set([firstCluster, dag.count], at + 8);
      // A NaN never equals the matrix, so the next `update` writes every row and its scale.
      rows.fill(NaN, m * MESH_ROW_FLOATS, m * MESH_ROW_FLOATS + 16);
      rows[m * MESH_ROW_FLOATS + 17] = draw;
      rows[m * MESH_ROW_FLOATS + 18] = -1;
    }

    this.meshRows = new Buffer({ data: rows, usage: STORAGE, label: 'meshlet_meshes' });
    this.meshGeometry = new Buffer({ data: spheres, usage: STORAGE, label: 'meshlet_mesh_geometry' });
    this.zeroArgsBuffer = new Buffer({
      data: this.zeroArgs,
      usage: BufferUsage.COPY_SRC | BufferUsage.COPY_DST,
      label: 'meshlet_zero_args',
    });
  }

  /** Copies one mesh into its row, and its world box if it moved; says whether the row changed */
  private _writeRow(rows: Float32Array, m: number): boolean {
    const mesh = this.meshes[m];
    const world = mesh.worldTransform.elements;
    const row = m * MESH_ROW_FLOATS;
    const shown = mesh.worldVisible ? this._faces[rows[row + 17]] : 0;
    const casts = mesh.castShadow ? 1 : 0;
    let moved = false;

    for (let i = 0; i < 16; i++) {
      if (rows[row + i] === world[i]) continue;
      rows[row + i] = world[i];
      moved = true;
    }
    if (moved) {
      const { min, max } = mesh.geometry.bounds3D.applyMatrix4(mesh.worldTransform, meshBox);

      rows[row + 16] = largestScale(world);
      this._boxes.set([min.x, min.y, min.z, max.x, max.y, max.z], m * BOX_FLOATS);
    }
    if (!moved && rows[row + 18] === shown && rows[row + 19] === casts) return false;
    rows[row + 18] = shown;
    rows[row + 19] = casts;

    return true;
  }

  /** Fits the casters' box again, from each mesh's kept box, if a row changed since it was last asked for */
  private _fitCasters(): void {
    if (!this._castersStale || !this.meshRows) return;
    this._castersStale = false;

    const rows = this.meshRows.data as Float32Array;
    const boxes = this._boxes;
    const { min, max } = this._casterBounds.makeEmpty();
    let count = 0;

    for (let m = 0, row = 0, b = 0; m < this.meshes.length; m++, row += MESH_ROW_FLOATS, b += BOX_FLOATS) {
      if (rows[row + 18] === 0 || rows[row + 19] === 0) continue;
      min.x = Math.min(min.x, boxes[b]);
      min.y = Math.min(min.y, boxes[b + 1]);
      min.z = Math.min(min.z, boxes[b + 2]);
      max.x = Math.max(max.x, boxes[b + 3]);
      max.y = Math.max(max.y, boxes[b + 4]);
      max.z = Math.max(max.z, boxes[b + 5]);
      count++;
    }
    this._casterCount = count;
  }

  private _freeRows(): void {
    this.meshRows?.destroy();
    this.meshGeometry?.destroy();
    this.zeroArgsBuffer?.destroy();
    this.meshRows = null;
    this.meshGeometry = null;
    this.zeroArgsBuffer = null;
  }
}

/** Whether a draw with this state shows counter-clockwise front faces only, so what faces away can be left out */
export function frontOnly(state: State): boolean {
  return state.culling && !state.clockwiseFrontFace;
}

/** How much the matrix stretches the longest way, so a meshlet's sphere grows with its mesh */
function largestScale(m: Float32Array | number[]): number {
  return Math.sqrt(
    Math.max(
      m[0] * m[0] + m[1] * m[1] + m[2] * m[2],
      m[4] * m[4] + m[5] * m[5] + m[6] * m[6],
      m[8] * m[8] + m[9] * m[9] + m[10] * m[10],
    ),
  );
}
