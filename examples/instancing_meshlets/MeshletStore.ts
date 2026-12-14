/**
 * The meshlet pipe's static buffers: every geometry's vertices and clusters once, then a row per mesh and where its
 * geometry's clusters are, grouped by material so each material draws its own range of the visible list
 *
 * The pipe's meshes are plain `Mesh3D`s that the mesh pipe doesn't hold, so nothing tells the store when one moves,
 * hides or swaps its geometry or material. `update` walks them every frame and compares (ENGINE-LOG.md, entry 3).
 */

import { Box } from '@pixi/3d';
import type { BaseMaterial3D, Geometry3D, Mesh3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';
import type { State } from 'pixi.js';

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
  /** The shown meshes that cast a shadow, and a world box round them, for the light's shadow fit */
  public casterCount = 0;
  public readonly casterBounds = new Box();

  /** The geometries the meshes use and their levels, each stored once */
  public readonly geometries = new MeshletGeometries();
  public meshRows: Buffer | null = null;
  /** Each mesh's spheres and its geometry's clusters, which the cull picks from */
  public meshGeometry: Buffer | null = null;

  /** What each mesh had when its row was written, to see a swap */
  private _rowGeometries: Geometry3D[] = [];
  private _rowMaterials: BaseMaterial3D[] = [];
  private readonly _added: Mesh3D[] = [];
  /** What each material's meshes show: 1 for front faces only, 2 for both */
  private readonly _faces: number[] = [];
  private _dirty = false;

  public add(mesh: Mesh3D): void {
    this._added.push(mesh);
    this._dirty = true;
  }

  public remove(mesh: Mesh3D): void {
    const index = this._added.indexOf(mesh);

    if (index < 0) return;
    this._added.splice(index, 1);
    this._dirty = true;
  }

  public get meshCount(): number {
    return this._added.length;
  }

  /**
   * Whether the next `update` makes the buffers again: a mesh joined or left, or swapped its geometry or material.
   * Ask first and drop every bind group over the buffers, or pixi warns that they were destroyed while bound
   */
  public isStale(): boolean {
    const meshes = this.meshes;

    for (let m = 0; m < meshes.length && !this._dirty; m++) {
      this._dirty = meshes[m].geometry !== this._rowGeometries[m] || meshes[m].material !== this._rowMaterials[m];
    }

    return this._dirty;
  }

  /**
   * Makes the buffers again if stale, then copies each mesh's world matrix, visibility and `castShadow` into its row,
   * uploading and refitting the casters' box only when one changed
   */
  public update(): void {
    const meshes = this.meshes;

    if (this._dirty) this._build();
    if (!this.meshRows) return;

    const rows = this.meshRows.data as Float32Array;
    const faces = this._faces;
    let changed = false;

    for (let d = 0; d < this.materials.length; d++) faces[d] = frontOnly(this.materials[d].state) ? 1 : 2;

    for (let m = 0; m < meshes.length; m++) {
      const world = meshes[m].worldTransform.elements;
      const row = m * MESH_ROW_FLOATS;
      const shown = meshes[m].worldVisible ? faces[rows[row + 17]] : 0;
      const casts = meshes[m].castShadow ? 1 : 0;
      let moved = false;

      for (let i = 0; i < 16; i++) {
        if (rows[row + i] === world[i]) continue;
        rows[row + i] = world[i];
        moved = true;
      }
      if (moved) rows[row + 16] = largestScale(world);
      changed ||= moved || rows[row + 18] !== shown || rows[row + 19] !== casts;
      rows[row + 18] = shown;
      rows[row + 19] = casts;
    }
    if (!changed) return;
    this.version++;
    this.meshRows.update();
    this._fitCasters(rows);
  }

  /** Frees the GPU buffers and keeps every geometry's meshlets; the next `update` makes them again */
  public unload(): void {
    this._freeBuffers();
    this._dirty = this._added.length > 0;
  }

  private _build(): void {
    this._dirty = false;
    this._freeBuffers();
    this._groupByMaterial();
    this.visibleRoom = 0;
    this.workRoom = 0;
    this.triangleCount = 0;
    this.casterCount = 0;
    this.casterBounds.makeEmpty();
    if (this.meshes.length === 0) return;
    this.geometries.build(this._rowGeometries);
    this._writeRows();
  }

  /** Orders the meshes by material, numbers the draws, and writes each row's draw */
  private _groupByMaterial(): void {
    const materials = this.materials;
    const meshes = this.meshes;

    materials.length = 0;
    for (const mesh of this._added) {
      if (!materials.includes(mesh.material)) materials.push(mesh.material);
    }
    meshes.length = 0;
    for (const material of materials) {
      for (const mesh of this._added) if (mesh.material === material) meshes.push(mesh);
    }
    this._rowGeometries = meshes.map((mesh) => mesh.geometry);
    this._rowMaterials = meshes.map((mesh) => mesh.material);
    this.materialUvs.length = 0;
    for (const material of materials) {
      this.materialUvs.push(meshes.some((mesh) => mesh.material === material && !!mesh.geometry.getAttribute('aUV')));
    }
  }

  /** Each mesh's row and geometry, and each draw's range of the visible list, as long as its meshes' finest clusters */
  private _writeRows(): void {
    const meshes = this.meshes;
    const rows = new Float32Array(meshes.length * MESH_ROW_FLOATS);
    const spheres = new Float32Array(meshes.length * MESH_GEOMETRY_WORDS);
    const ranges = new Uint32Array(spheres.buffer);

    this.zeroArgs = new Uint32Array(this.materials.length * 4);
    for (let m = 0; m < meshes.length; m++) {
      const { geometry, material } = meshes[m];
      const { center, radius } = geometry.boundsSphere;
      const draw = this.materials.indexOf(material);
      const at = m * MESH_GEOMETRY_WORDS;
      const { dag, firstCluster } = this.geometries.get(geometry);

      if (this.zeroArgs[draw * 4] === 0) this.zeroArgs.set([MESHLET_CORNERS, 0, 0, this.visibleRoom], draw * 4);
      this.visibleRoom += dag.leafCount;
      this.workRoom += dag.count;
      this.triangleCount += dag.triangleCount;
      spheres.set([center.x, center.y, center.z, radius], at);
      spheres.set(dag.detailSphere, at + 4);
      ranges.set([firstCluster, dag.count], at + 8);
      // A NaN never equals the matrix, so `update` writes every row and its scale on the first frame.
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

  private _fitCasters(rows: Float32Array): void {
    const meshes = this.meshes;

    this.casterBounds.makeEmpty();
    this.casterCount = 0;
    for (let m = 0; m < meshes.length; m++) {
      if (rows[m * MESH_ROW_FLOATS + 18] === 0 || rows[m * MESH_ROW_FLOATS + 19] === 0) continue;
      this.casterBounds.union(meshes[m].geometry.bounds3D.applyMatrix4(meshes[m].worldTransform, meshBox));
      this.casterCount++;
    }
  }

  private _freeBuffers(): void {
    this.geometries.free();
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
