/**
 * The meshlet pipe's static buffers: every geometry's vertices and clusters once, then a row per mesh and where its
 * geometry's clusters are. Each material is a draw, with its own range of the visible list as long as its meshes'
 * finest clusters.
 *
 * A frame costs what changed in it, not what the scene holds. A mesh's row is written when the mesh says it changed,
 * which the pipe's `onNodeChanged` hears and passes to `touch`: 50,000 still meshes cost nothing. A mesh that joins
 * takes the next row, and one that leaves hands its row to the last mesh, so neither moves the others. Only the rows
 * that changed are uploaded.
 */

import { Box } from '@pixi/3d';
import type { BaseMaterial3D, Geometry3D, Mesh3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';
import type { State, WebGPURenderer } from 'pixi.js';

import { MeshletGeometries } from './MeshletGeometries';
import { MESHLET_CORNERS } from './meshletLayout';

/**
 * Floats a mesh's row takes: its world matrix, then its largest scale, its draw, how it shows (0 hidden, 1 its front
 * faces, 2 both faces) and 1 if it casts. A row no mesh has is all zeros, so the cull reads it as hidden
 */
export const MESH_ROW_FLOATS = 20;

/**
 * Words a mesh's geometry takes: its sphere in its own space, the sphere round all its clusters' detail spheres, then
 * its first cluster and its cluster count
 */
const MESH_GEOMETRY_WORDS = 12;

/** Floats of a mesh's world box: its least corner, then its greatest */
const BOX_FLOATS = 6;

/** How much room the rows get when a mesh that joins outgrows them, against the meshes there then are */
const GROWTH = 1.5;

/** Changed rows this near go up in one write, with the rows between them: a write costs about what this many rows do */
const RUN_GAP = 64;

const STORAGE = BufferUsage.STORAGE | BufferUsage.COPY_DST;

/** Scratch for one mesh's world box */
const meshBox = new Box();

export class MeshletStore {
  /** The meshes, in row order: the order they joined, but that a mesh that left gave its row to the last one */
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
  /** A row per mesh, with room for more: the rows past the last mesh are zeros */
  public meshRows: Buffer | null = null;
  /** Each mesh's spheres and its geometry's clusters, which the cull picks from, in step with `meshRows` */
  public meshGeometry: Buffer | null = null;

  /** What each mesh had when it took its row, to see a swap and to give it back */
  private readonly _rowGeometries: Geometry3D[] = [];
  private readonly _rowMaterials: BaseMaterial3D[] = [];
  private readonly _rowOf = new Map<Mesh3D, number>();
  /** The meshes that joined since the last `update` and have no row yet */
  private readonly _joining = new Set<Mesh3D>();
  /** The meshes that left since the last `update` and still have a row */
  private readonly _leaving = new Set<Mesh3D>();
  /** The meshes that said they changed since the last `update` */
  private readonly _touched = new Set<Mesh3D>();
  /** The rows of `meshRows` and of `meshGeometry` that changed since they were last uploaded */
  private readonly _dirtyRows: number[] = [];
  private readonly _dirtyGeometry: number[] = [];
  /** How many meshes use each geometry, which is what the geometries' buffers have to hold */
  private readonly _geometryUses = new Map<Geometry3D, number>();
  private readonly _drawOf = new Map<BaseMaterial3D, number>();
  /** Per draw: its meshes, those of them with UVs, and their finest clusters, which is its range of the visible list */
  private readonly _drawMeshes: number[] = [];
  private readonly _drawUvMeshes: number[] = [];
  private readonly _drawLeaves: number[] = [];
  /** What each material's meshes show: 1 for front faces only, 2 for both */
  private readonly _faces: number[] = [];
  /** `meshGeometry`'s data, as the floats of its spheres and the words of its cluster ranges */
  private _spheres = new Float32Array(0);
  private _ranges = new Uint32Array(0);
  /** Each mesh's world box, `BOX_FLOATS` a row, so a mesh that moves refits the casters' box without the others' */
  private _boxes = new Float32Array(0);
  private readonly _casterBounds = new Box();
  private _casterCount = 0;
  private _castersStale = false;

  public add(mesh: Mesh3D): void {
    // A mesh that left and came back before an `update` still has its row; if it changed meanwhile, `isStale` sees.
    if (this._leaving.delete(mesh)) this._touched.add(mesh);
    else if (!this._rowOf.has(mesh)) this._joining.add(mesh);
  }

  public remove(mesh: Mesh3D): void {
    if (!this._joining.delete(mesh) && this._rowOf.has(mesh)) this._leaving.add(mesh);
  }

  /** Marks a mesh that moved, was shown or hidden, or changed what it draws or casts; the next `update` reads it */
  public touch(mesh: Mesh3D): void {
    this._touched.add(mesh);
  }

  public get meshCount(): number {
    return this.meshes.length + this._joining.size - this._leaving.size;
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
   * Whether the next `update` changes which meshes have rows: a mesh joined or left, or swapped its geometry or
   * material. Each pass's lists are sized by the meshes, and the rows' buffers may be made again, so ask first and
   * drop every bind group over them, or pixi warns that they were destroyed while bound
   */
  public isStale(): boolean {
    for (const mesh of this._touched) {
      const row = this._rowOf.get(mesh);

      if (row === undefined || this._leaving.has(mesh)) continue;
      if (mesh.geometry === this._rowGeometries[row] && mesh.material === this._rowMaterials[row]) continue;
      // A swap is the mesh leaving with what it had and joining with what it has.
      this._leaving.add(mesh);
      this._joining.add(mesh);
    }

    return this._joining.size > 0 || this._leaving.size > 0;
  }

  /**
   * Takes the rows of the meshes that left and gives rows to those that joined, then copies the world matrix,
   * visibility and `castShadow` of each mesh that changed into its row, and uploads the rows that changed
   */
  public update(renderer: WebGPURenderer): void {
    if (this._joining.size > 0 || this._leaving.size > 0) this._apply(renderer);

    if (!this.meshRows) {
      this._touched.clear();

      return;
    }

    const rows = this.meshRows.data as Float32Array;
    const faces = this._faces;
    const dirty = this._dirtyRows;
    // A material that starts or stops showing both faces changes the row of each of its meshes, and no mesh says so.
    let all = false;

    for (let d = 0; d < this.materials.length; d++) {
      const shows = frontOnly(this.materials[d].state) ? 1 : 2;

      all ||= faces[d] !== shows;
      faces[d] = shows;
    }
    if (all) {
      for (let m = 0; m < this.meshes.length; m++) {
        if (this._writeRow(rows, m)) dirty.push(m);
      }
    } else {
      for (const mesh of this._touched) {
        const m = this._rowOf.get(mesh);

        if (m !== undefined && this._writeRow(rows, m)) dirty.push(m);
      }
    }
    this._touched.clear();
    if (dirty.length === 0) return;
    this.version++;
    this._castersStale = true;

    const queue = renderer.gpu.device.queue;

    // A buffer's GPU copy is made from its data as it is when first asked for, so a new one has these rows already.
    uploadRows(queue, renderer.buffer.getGPUBuffer(this.meshRows), rows, MESH_ROW_FLOATS, dirty);
    uploadRows(
      queue,
      renderer.buffer.getGPUBuffer(this.meshGeometry!),
      this._spheres,
      MESH_GEOMETRY_WORDS,
      this._dirtyGeometry,
    );
  }

  /** Frees the GPU buffers and keeps every geometry's meshlets; the next `update` gives every mesh its row again */
  public unload(): void {
    for (const mesh of this.meshes) {
      if (!this._leaving.has(mesh)) this._joining.add(mesh);
    }
    this._leaving.clear();
    this._empty();
  }

  /** Takes the rows of the meshes that left, gives rows to the ones that joined, and sizes the draws again */
  private _apply(renderer: WebGPURenderer): void {
    for (const mesh of this._leaving) this._freeRow(mesh);
    this._leaving.clear();
    if (this.meshes.length + this._joining.size === 0) {
      this._empty();

      return;
    }
    for (const { geometry } of this._joining) {
      this._geometryUses.set(geometry, (this._geometryUses.get(geometry) ?? 0) + 1);
    }
    // Laid out again, each geometry's clusters start somewhere else: every row is told.
    if (this.geometries.build(renderer, this._geometryUses.keys())) {
      for (let m = 0; m < this.meshes.length; m++) {
        this._ranges[m * MESH_GEOMETRY_WORDS + 8] = this.geometries.get(this._rowGeometries[m]).firstCluster;
        this._dirtyGeometry.push(m);
      }
    }
    this._reserve(this.meshes.length + this._joining.size);
    for (const mesh of this._joining) this._takeRow(mesh);
    this._joining.clear();
    this._dropEmptyDraws();

    this.zeroArgs = new Uint32Array(this.materials.length * 4);
    for (let d = 0, first = 0; d < this.materials.length; first += this._drawLeaves[d++]) {
      this.zeroArgs.set([MESHLET_CORNERS, 0, 0, first], d * 4);
      this.materialUvs[d] = this._drawUvMeshes[d] > 0;
    }
    this.materialUvs.length = this.materials.length;
    this.zeroArgsBuffer?.destroy();
    this.zeroArgsBuffer = new Buffer({
      data: this.zeroArgs,
      usage: BufferUsage.COPY_SRC | BufferUsage.COPY_DST,
      label: 'meshlet_zero_args',
    });
  }

  /** Gives the next row to a mesh that joined, and counts it into its draw; the row itself is written as a touched one */
  private _takeRow(mesh: Mesh3D): void {
    const { geometry, material } = mesh;
    const { center, radius } = geometry.boundsSphere;
    const { dag, firstCluster } = this.geometries.get(geometry);
    const m = this.meshes.length;
    const row = m * MESH_ROW_FLOATS;
    const at = m * MESH_GEOMETRY_WORDS;
    const rows = this.meshRows!.data as Float32Array;
    let draw = this._drawOf.get(material);

    if (draw === undefined) {
      draw = this.materials.length;
      this._drawOf.set(material, draw);
      this.materials.push(material);
      this._drawMeshes.push(0);
      this._drawUvMeshes.push(0);
      this._drawLeaves.push(0);
      this._faces.push(frontOnly(material.state) ? 1 : 2);
    }
    this._drawMeshes[draw]++;
    this._drawLeaves[draw] += dag.leafCount;
    if (geometry.getAttribute('aUV')) this._drawUvMeshes[draw]++;
    this.visibleRoom += dag.leafCount;
    this.workRoom += dag.count;
    this.triangleCount += dag.triangleCount;
    this._spheres.set([center.x, center.y, center.z, radius], at);
    this._spheres.set(dag.detailSphere, at + 4);
    this._ranges.set([firstCluster, dag.count], at + 8);
    // A NaN never equals the matrix, so `_writeRow` writes the whole row and its scale.
    rows.fill(NaN, row, row + 16);
    rows[row + 17] = draw;
    rows[row + 18] = -1;
    this._rowOf.set(mesh, m);
    this.meshes.push(mesh);
    this._rowGeometries.push(geometry);
    this._rowMaterials.push(material);
    this._touched.add(mesh);
    this._dirtyGeometry.push(m);
  }

  /** Takes a mesh that left out of its draw, and hands its row to the last mesh, whose row becomes zeros */
  private _freeRow(mesh: Mesh3D): void {
    const m = this._rowOf.get(mesh)!;
    const last = this.meshes.length - 1;
    const geometry = this._rowGeometries[m];
    const { dag } = this.geometries.get(geometry);
    const draw = this._drawOf.get(this._rowMaterials[m])!;
    const uses = this._geometryUses.get(geometry)! - 1;
    const rows = this.meshRows!.data as Float32Array;

    if (uses > 0) this._geometryUses.set(geometry, uses);
    else this._geometryUses.delete(geometry);
    this._drawMeshes[draw]--;
    this._drawLeaves[draw] -= dag.leafCount;
    if (geometry.getAttribute('aUV')) this._drawUvMeshes[draw]--;
    this.visibleRoom -= dag.leafCount;
    this.workRoom -= dag.count;
    this.triangleCount -= dag.triangleCount;
    this._rowOf.delete(mesh);
    if (m !== last) {
      rows.copyWithin(m * MESH_ROW_FLOATS, last * MESH_ROW_FLOATS, (last + 1) * MESH_ROW_FLOATS);
      this._ranges.copyWithin(m * MESH_GEOMETRY_WORDS, last * MESH_GEOMETRY_WORDS, (last + 1) * MESH_GEOMETRY_WORDS);
      this._boxes.copyWithin(m * BOX_FLOATS, last * BOX_FLOATS, (last + 1) * BOX_FLOATS);
      this.meshes[m] = this.meshes[last];
      this._rowGeometries[m] = this._rowGeometries[last];
      this._rowMaterials[m] = this._rowMaterials[last];
      this._rowOf.set(this.meshes[m], m);
      this._dirtyRows.push(m);
      this._dirtyGeometry.push(m);
    }
    rows.fill(0, last * MESH_ROW_FLOATS, (last + 1) * MESH_ROW_FLOATS);
    this._dirtyRows.push(last);
    this.meshes.pop();
    this._rowGeometries.pop();
    this._rowMaterials.pop();
  }

  /**
   * Makes the rows' buffers hold this many meshes. The first time they fit exactly, so a scene whose meshes never
   * change pays for no spare room; after that they are made again with room for half as many again
   */
  private _reserve(count: number): void {
    const held = this.meshRows ? this.meshRows.data.length / MESH_ROW_FLOATS : 0;

    if (count <= held) return;

    const room = held > 0 ? Math.ceil(count * GROWTH) : count;
    const rows = new Float32Array(room * MESH_ROW_FLOATS);
    const spheres = new Float32Array(room * MESH_GEOMETRY_WORDS);
    const boxes = new Float32Array(room * BOX_FLOATS);

    if (this.meshRows) rows.set(this.meshRows.data as Float32Array);
    spheres.set(this._spheres);
    boxes.set(this._boxes);
    this.meshRows?.destroy();
    this.meshGeometry?.destroy();
    this._spheres = spheres;
    this._ranges = new Uint32Array(spheres.buffer);
    this._boxes = boxes;
    this.meshRows = new Buffer({ data: rows, usage: STORAGE, label: 'meshlet_meshes' });
    this.meshGeometry = new Buffer({ data: spheres, usage: STORAGE, label: 'meshlet_mesh_geometry' });
  }

  /** Takes out the draws whose last mesh left, and gives the draws after them, and their meshes' rows, new numbers */
  private _dropEmptyDraws(): void {
    if (!this._drawMeshes.includes(0)) return;

    const rows = this.meshRows!.data as Float32Array;
    const numbers: number[] = [];
    let kept = 0;

    this._drawOf.clear();
    for (let d = 0; d < this.materials.length; d++) {
      numbers[d] = kept;
      if (this._drawMeshes[d] === 0) continue;
      this._drawOf.set(this.materials[d], kept);
      this.materials[kept] = this.materials[d];
      this._drawMeshes[kept] = this._drawMeshes[d];
      this._drawUvMeshes[kept] = this._drawUvMeshes[d];
      this._drawLeaves[kept] = this._drawLeaves[d];
      this._faces[kept++] = this._faces[d];
    }
    this.materials.length = kept;
    this._drawMeshes.length = this._drawUvMeshes.length = this._drawLeaves.length = this._faces.length = kept;
    for (let m = 0; m < this.meshes.length; m++) {
      rows[m * MESH_ROW_FLOATS + 17] = numbers[rows[m * MESH_ROW_FLOATS + 17]];
      this._dirtyRows.push(m);
    }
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

  /** Frees every buffer and forgets every row and draw, as with no mesh left */
  private _empty(): void {
    this.geometries.free();
    this.meshRows?.destroy();
    this.meshGeometry?.destroy();
    this.zeroArgsBuffer?.destroy();
    this.meshRows = this.meshGeometry = this.zeroArgsBuffer = null;
    this.zeroArgs = new Uint32Array(0);
    this._spheres = new Float32Array(0);
    this._ranges = new Uint32Array(0);
    this._boxes = new Float32Array(0);
    this.meshes.length = this._rowGeometries.length = this._rowMaterials.length = 0;
    this.materials.length = this.materialUvs.length = 0;
    this._drawMeshes.length = this._drawUvMeshes.length = this._drawLeaves.length = this._faces.length = 0;
    this._rowOf.clear();
    this._geometryUses.clear();
    this._drawOf.clear();
    this._dirtyRows.length = this._dirtyGeometry.length = 0;
    this.visibleRoom = this.workRoom = this.triangleCount = 0;
    this._casterCount = 0;
    this._casterBounds.makeEmpty();
    this._castersStale = false;
    this.version++;
  }
}

/**
 * Uploads the rows of `data` that `dirty` lists, `stride` values a row, and empties the list. Rows near each other go
 * up in one write, with the rows between them
 */
function uploadRows(queue: GPUQueue, buffer: GPUBuffer, data: Float32Array, stride: number, dirty: number[]): void {
  if (dirty.length === 0) return;

  let first = dirty[0];
  let last = first;

  for (const row of dirty) {
    first = Math.min(first, row);
    last = Math.max(last, row);
  }
  if (dirty.length * RUN_GAP > last - first) {
    // So many that the runs would join up: one write, and no sort.
    queue.writeBuffer(buffer, first * stride * 4, data, first * stride, (last - first + 1) * stride);
  } else {
    dirty.sort((a, b) => a - b);
    for (let i = 0; i < dirty.length;) {
      const from = dirty[i];
      let to = from;

      while (++i < dirty.length && dirty[i] - to <= RUN_GAP) to = dirty[i];
      queue.writeBuffer(buffer, from * stride * 4, data, from * stride, (to - from + 1) * stride);
    }
  }
  dirty.length = 0;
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
