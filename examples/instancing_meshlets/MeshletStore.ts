/**
 * The meshlet pipe's static buffers: every geometry's vertices, corners and meshlet bounds once, at every level, then
 * a row per mesh and the meshlets of each of its levels, grouped by material so each material draws its own range of
 * the visible list
 *
 * The pipe's meshes are plain `Mesh3D`s that the mesh pipe doesn't hold, so nothing tells the store when one moves,
 * hides or swaps its geometry or material. `update` walks them every frame and compares (ENGINE-LOG.md, entry 3).
 */

import { Box } from '@pixi/3d';
import type { BaseMaterial3D, Geometry3D, Mesh3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';

import { MESHLET_CORNERS } from './buildMeshlets';
import { LEVEL_COUNT } from './cullShader';
import { MESH_ROW_SHIFT } from './meshletBits';
import { MeshletGeometries } from './MeshletGeometries';

/** Floats a mesh's row takes: its world matrix, then its largest scale, its draw, 1 while it shows, 1 if it casts */
export const MESH_ROW_FLOATS = 20;
/** The most meshes an item can name: the high 14 bits of a `u32` */
const MAX_MESHES = 1 << (32 - MESH_ROW_SHIFT);

/** Words a mesh's levels take: its sphere in its own space, then each level's first meshlet and meshlet count */
const MESH_LEVELS_WORDS = 4 + LEVEL_COUNT * 2;

const STORAGE = BufferUsage.STORAGE | BufferUsage.COPY_DST;

/**
 * Each geometry's coarser levels, finest first, up to three, each about a quarter of the triangles of the one before.
 * A geometry not in it draws at full detail only
 */
export type MeshLevels = ReadonlyMap<Geometry3D, readonly Geometry3D[]>;
/** Scratch for one mesh's world box */
const meshBox = new Box();

export class MeshletStore {
  /** The meshes, in row order: grouped by material, each material's meshes in the order they were added */
  public readonly meshes: Mesh3D[] = [];
  /** One draw each, in draw order */
  public readonly materials: BaseMaterial3D[] = [];
  /**
   * Each draw's `drawIndirect` args with the count at 0, which every cull starts from: 192 corners, and where the
   * draw's range of the visible list starts as `firstInstance`
   */
  public zeroArgs = new Uint32Array(0);
  /** Every meshlet of every mesh at level 0, and their triangles: what a frame would draw with nothing culled */
  public itemCount = 0;
  public triangleCount = 0;
  /** The shown meshes that cast a shadow, and a world box round them, for the light's shadow fit */
  public casterCount = 0;
  public readonly casterBounds = new Box();

  /** The geometries the meshes use and their levels, each stored once */
  public readonly geometries = new MeshletGeometries();
  public meshRows: Buffer | null = null;
  /** Each mesh's sphere and its levels' meshlets, which the cull picks from */
  public meshLevels: Buffer | null = null;

  /** What each mesh had when its row was written, to see a swap */
  private _rowGeometries: Geometry3D[] = [];
  private _rowMaterials: BaseMaterial3D[] = [];
  private readonly _added: Mesh3D[] = [];
  private _dirty = false;

  constructor(private readonly _levels: MeshLevels = new Map()) {}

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
    let changed = false;

    for (let m = 0; m < meshes.length; m++) {
      const world = meshes[m].worldTransform.elements;
      const row = m * MESH_ROW_FLOATS;
      const shown = meshes[m].worldVisible ? 1 : 0;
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
    this.itemCount = 0;
    this.triangleCount = 0;
    this.casterCount = 0;
    this.casterBounds.makeEmpty();
    if (this.meshes.length === 0) return;
    if (this.meshes.length > MAX_MESHES) throw new Error(`[MeshletStore] At most ${MAX_MESHES} meshes`);
    this.geometries.build(this._rowGeometries.flatMap((geometry) => this._levelsOf(geometry)));
    this._writeRows();
  }

  /** A geometry and its coarser levels, the coarsest repeated to make up `LEVEL_COUNT` */
  private _levelsOf(geometry: Geometry3D): Geometry3D[] {
    const levels = [geometry, ...(this._levels.get(geometry) ?? [])];

    if (levels.length > LEVEL_COUNT) throw new Error(`[MeshletStore] At most ${LEVEL_COUNT - 1} coarser levels`);
    while (levels.length < LEVEL_COUNT) levels.push(levels[levels.length - 1]);

    return levels;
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
  }

  /** Each mesh's row and levels, and each draw's range of the visible list, as long as its meshes' level-0 meshlets */
  private _writeRows(): void {
    const meshes = this.meshes;
    const rows = new Float32Array(meshes.length * MESH_ROW_FLOATS);
    const spheres = new Float32Array(meshes.length * MESH_LEVELS_WORDS);
    const ranges = new Uint32Array(spheres.buffer);

    this.zeroArgs = new Uint32Array(this.materials.length * 4);
    for (let m = 0; m < meshes.length; m++) {
      const { geometry, material } = meshes[m];
      const { center, radius } = geometry.boundsSphere;
      const levels = this._levelsOf(geometry);
      const draw = this.materials.indexOf(material);
      const at = m * MESH_LEVELS_WORDS;
      const { meshlets } = this.geometries.get(geometry);

      if (this.zeroArgs[draw * 4] === 0) this.zeroArgs.set([MESHLET_CORNERS, 0, 0, this.itemCount], draw * 4);
      this.itemCount += meshlets.count;
      this.triangleCount += meshlets.triangleCount;
      spheres.set([center.x, center.y, center.z, radius], at);
      for (let l = 0; l < LEVEL_COUNT; l++) {
        const level = this.geometries.get(levels[l]);

        ranges.set([level.firstMeshlet, level.meshlets.count], at + 4 + l * 2);
      }
      // A NaN never equals the matrix, so `update` writes every row and its scale on the first frame.
      rows.fill(NaN, m * MESH_ROW_FLOATS, m * MESH_ROW_FLOATS + 16);
      rows[m * MESH_ROW_FLOATS + 17] = draw;
      rows[m * MESH_ROW_FLOATS + 18] = -1;
    }

    this.meshRows = new Buffer({ data: rows, usage: STORAGE, label: 'meshlet_meshes' });
    this.meshLevels = new Buffer({ data: spheres, usage: STORAGE, label: 'meshlet_levels' });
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
    this.meshLevels?.destroy();
    this.meshRows = null;
    this.meshLevels = null;
  }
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
