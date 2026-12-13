/**
 * The mesh path's levels of detail: one geometry simplified whole, to half its triangles again and again, each level
 * with the error meshoptimizer measured for it
 *
 * The meshlet pipe builds its detail per cluster, so each part of a mesh picks its own level. A plain mesh can only
 * swap its whole geometry, which is what these are for: the `drawn by: meshes` row and WebGL. They come from the same
 * simplifier with the same weights as the pipe's clusters, so the two paths differ only in that.
 */

import { Geometry3D, getAttributeData } from '@pixi/3d';
import { MeshoptSimplifier } from 'meshoptimizer';

/** A level under this many triangles isn't worth a swap */
const MIN_TRIANGLES = 32;
/** A level that keeps more than this share of the last one's triangles ends the list: the simplifier is stuck */
const STUCK_SHARE = 0.85;
/** How much a normal's or a UV's change counts against a move in position, as in `GroupSimplifier.ts` */
const ATTRIBUTE_WEIGHT = 0.5;

/** A geometry at one level of detail */
export interface DetailLevel {
  geometry: Geometry3D;
  /** How far the level's surface sits from the full-detail one at most, in the geometry's units; 0 for the finest */
  error: number;
}

/**
 * Simplifies a geometry into levels, finest first, starting with the geometry itself; await `MeshletPipe.ready`
 * first, which loads the simplifier
 * @param geometry - A geometry with positions, normals and indices, and UVs or none.
 */
export function simplifyLevels(geometry: Geometry3D): DetailLevel[] {
  const positions = getAttributeData(geometry, 'aPosition', 3);
  const normals = getAttributeData(geometry, 'aNormal', 3);
  const uvs = geometry.getAttribute('aUV') ? getAttributeData(geometry, 'aUV', 2) : null;
  const indices = new Uint32Array(geometry.indexBuffer.data);
  const vertexCount = positions.length / 3;
  const floats = uvs ? 5 : 3;
  const attributes = new Float32Array(vertexCount * floats);
  const levels: DetailLevel[] = [{ geometry, error: 0 }];
  let last = indices.length;

  for (let v = 0; v < vertexCount; v++) {
    attributes.set(normals.subarray(v * 3, v * 3 + 3), v * floats);
    if (uvs) attributes.set(uvs.subarray(v * 2, v * 2 + 2), v * floats + 3);
  }
  // Each level is simplified from the geometry itself, so its error is measured against the real surface.
  for (let target = half(last); target >= MIN_TRIANGLES * 3; target = half(target)) {
    const [simplified, error] = MeshoptSimplifier.simplifyWithAttributes(
      indices,
      positions,
      3,
      attributes,
      floats,
      Array.from({ length: floats }, () => ATTRIBUTE_WEIGHT),
      null,
      target,
      1e9,
      ['ErrorAbsolute'],
    );

    if (simplified.length > last * STUCK_SHARE) break;
    last = simplified.length;
    levels.push({ geometry: compact(simplified, positions, normals, uvs), error });
  }

  return levels;
}

/** Half as many indices, in whole triangles */
function half(indexCount: number): number {
  return Math.floor(indexCount / 6) * 3;
}

/** A geometry of its own for a level: the vertices its triangles still use, and no others */
function compact(
  indices: Uint32Array,
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array | null,
): Geometry3D {
  // Renumbers `indices` in place, and says where each old vertex went.
  const [remap, count] = MeshoptSimplifier.compactMesh(indices);
  const kept = {
    positions: new Float32Array(count * 3),
    normals: new Float32Array(count * 3),
    uvs: uvs ? new Float32Array(count * 2) : undefined,
  };

  for (let v = 0; v < remap.length; v++) {
    const to = remap[v];

    // A vertex no triangle uses any more maps to no place.
    if (to >= count) continue;
    kept.positions.set(positions.subarray(v * 3, v * 3 + 3), to * 3);
    kept.normals.set(normals.subarray(v * 3, v * 3 + 3), to * 3);
    if (uvs) kept.uvs!.set(uvs.subarray(v * 2, v * 2 + 2), to * 2);
  }

  return new Geometry3D({ ...kept, indices });
}
