/**
 * Simplifies one group of clusters to half its triangles with meshoptimizer and cuts the result into clusters again
 *
 * The simplifier may collapse across a hard edge, where one position holds a vertex per face (`Permissive`), and may
 * drop a separate part smaller than the error it has reached (`Prune`). Without the first a faceted shape never loses
 * a triangle, and without the second a wall of small parts never loses a part; buildings are both. It may not collapse
 * across a seam of the texture, where one position holds more than one UV: a triangle left with corners from both
 * sides would stretch whatever lies between them in the texture over itself, and on an atlas of flat colours that is
 * another face's colour.
 *
 * The group's vertices are copied into small arrays of their own first, since the simplifier copies every vertex it
 * is handed on each call. It only ever picks from the vertices it is given, so the coarser clusters name vertices the
 * geometry already has, and no level adds any.
 */

import { MeshoptSimplifier } from 'meshoptimizer';

import type { GroupedCluster } from './clusterGroups';
import { clusterTriangles } from './clusterTriangles';
import type { Clustered } from './clusterTriangles';
import { MESHLET_STRIDE, MESHLET_TRIANGLES, MESHLET_VERTICES } from './meshletLayout';

/** A group that keeps more than this share of its triangles has not been simplified: its border holds it */
const STUCK_SHARE = 0.85;
/** A group with fewer triangles than this is left as it is */
const MIN_TRIANGLES = 8;
/** How much a normal's change counts against a move in position, as meshoptimizer weighs them */
const NORMAL_WEIGHT = 0.5;
/** The same for a UV's change, so a collapse that would smear the texture waits */
const UV_WEIGHT = 0.5;
/** meshoptimizer's lock bit that keeps each face at a vertex on its own side of a seam; it needs `Permissive` */
const PROTECT = 2;
/** The simplifier stops at an error over this, in the geometry's units: past any mesh, so only the count stops it */
const NO_ERROR_LIMIT = 1e9;

/** A group simplified: its coarser clusters, naming the geometry's vertices, and how far the surface moved */
export interface SimplifiedGroup {
  clusters: Clustered;
  /** The largest distance the simplifier moved the surface, in the geometry's units */
  error: number;
}

export class GroupSimplifier {
  /** Floats of attributes a vertex has: its normal, then its UV if the geometry has one */
  private readonly _attributeFloats: number;
  private readonly _weights: number[];
  /** Each vertex's number in the group being simplified, -1 outside one */
  private readonly _toLocal: Int32Array;
  /** Each position's first vertex in the group, -1 outside one */
  private readonly _positionLocal: Int32Array;
  /** `PROTECT` at each position whose vertices have more than one UV, 0 at the others */
  private readonly _seams: Uint8Array;
  /** The group's vertices, as numbers in the geometry */
  private readonly _local: number[] = [];
  private readonly _indices: number[] = [];

  /**
   * @param _positions - Three floats a vertex.
   * @param _normals - Three floats a vertex.
   * @param _uvs - Two floats a vertex, or null.
   * @param _weld - Each vertex's first vertex at the same position.
   */
  constructor(
    private readonly _positions: Float32Array,
    private readonly _normals: Float32Array,
    private readonly _uvs: Float32Array | null,
    private readonly _weld: Uint32Array,
  ) {
    const vertexCount = _positions.length / 3;

    this._attributeFloats = _uvs ? 5 : 3;
    this._weights = _uvs
      ? [NORMAL_WEIGHT, NORMAL_WEIGHT, NORMAL_WEIGHT, UV_WEIGHT, UV_WEIGHT]
      : [NORMAL_WEIGHT, NORMAL_WEIGHT, NORMAL_WEIGHT];
    this._toLocal = new Int32Array(vertexCount).fill(-1);
    this._positionLocal = new Int32Array(vertexCount).fill(-1);
    this._seams = new Uint8Array(vertexCount);
    if (!_uvs) return;
    for (let v = 0; v < vertexCount; v++) {
      const first = _weld[v];

      if (_uvs[v * 2] !== _uvs[first * 2] || _uvs[v * 2 + 1] !== _uvs[first * 2 + 1]) this._seams[first] = PROTECT;
    }
  }

  /**
   * Simplifies the group
   * @param members - The group's clusters.
   * @param locked - A byte per vertex, 1 for each position on a border with another group.
   * @returns The coarser clusters, none when every part of the group is smaller than the error, or null when the
   * group can't lose enough triangles to be worth a level.
   */
  public simplify(members: readonly GroupedCluster[], locked: Uint8Array): SimplifiedGroup | null {
    const local = this._local;
    const indices = this._indices;
    const toLocal = this._toLocal;

    local.length = 0;
    indices.length = 0;
    for (const { data } of members) {
      for (let v = 0; v < MESHLET_VERTICES; v++) {
        if (toLocal[data[v]] >= 0) continue;
        toLocal[data[v]] = local.length;
        local.push(data[v]);
      }
      for (let t = 0; t < MESHLET_TRIANGLES; t++) {
        const triangle = data[MESHLET_VERTICES + t];

        // An unused slot holds 0.
        if (triangle === 0) continue;
        indices.push(
          toLocal[data[triangle & 0xff]],
          toLocal[data[(triangle >> 8) & 0xff]],
          toLocal[data[(triangle >> 16) & 0xff]],
        );
      }
    }

    const result = indices.length >= MIN_TRIANGLES * 3 ? this._simplifyLocal(members.length, locked) : null;

    for (const vertex of local) {
      toLocal[vertex] = -1;
      this._positionLocal[this._weld[vertex]] = -1;
    }

    return result;
  }

  /** Simplifies `_indices` over `_local`, and cuts what is left into at most `maxClusters` clusters */
  private _simplifyLocal(maxClusters: number, locked: Uint8Array): SimplifiedGroup | null {
    const local = this._local;
    const count = local.length;
    const floats = this._attributeFloats;
    const positions = new Float32Array(count * 3);
    const attributes = new Float32Array(count * floats);
    const lock = new Uint8Array(count);
    const weld = new Uint32Array(count);

    for (let l = 0; l < count; l++) {
      const vertex = local[l];
      const position = this._weld[vertex];

      positions.set(this._positions.subarray(vertex * 3, vertex * 3 + 3), l * 3);
      attributes.set(this._normals.subarray(vertex * 3, vertex * 3 + 3), l * floats);
      if (this._uvs) attributes.set(this._uvs.subarray(vertex * 2, vertex * 2 + 2), l * floats + 3);
      lock[l] = locked[position] | this._seams[position];
      if (this._positionLocal[position] < 0) this._positionLocal[position] = l;
      weld[l] = this._positionLocal[position];
    }

    const before = new Uint32Array(this._indices);
    const [after, error] = MeshoptSimplifier.simplifyWithAttributes(
      before,
      positions,
      3,
      attributes,
      floats,
      this._weights,
      lock,
      Math.floor(before.length / 6) * 3,
      NO_ERROR_LIMIT,
      ['ErrorAbsolute', 'Permissive', 'Prune'],
    );

    if (after.length > before.length * STUCK_SHARE) return null;

    const clusters = clusterTriangles(positions, after, count, after.length / 3, weld);

    // A cut of the DAG then never holds more clusters than the finest level does, which sizes the visible list.
    if (clusters.count > maxClusters) return null;
    for (let c = 0; c < clusters.count; c++) {
      const base = c * MESHLET_STRIDE;

      for (let v = 0; v < MESHLET_VERTICES; v++) clusters.data[base + v] = local[clusters.data[base + v]];
    }

    return { clusters, error };
  }
}
