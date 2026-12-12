/**
 * Geometry in, meshlets out: groups triangles on the CPU, once per geometry, into patches of at most 64 triangles
 * and 64 unique vertices, scored by vertex reuse, normal-cone alignment and distance so every patch culls tightly
 * and fits one vertex per thread in a 64-lane compute workgroup
 */

import { buildAdjacency, measureTriangles, packVertices, writeMeshletBounds } from './meshletPack';

/** Maximum triangles a meshlet holds */
export const MESHLET_TRIANGLES = 64;
/** Maximum unique vertices a meshlet holds, matching one compute workgroup lane per vertex */
export const MESHLET_VERTICES = 64;
/** Words per meshlet in `Meshlets.data`: 64 global vertex indices followed by 64 packed local triangles */
export const MESHLET_STRIDE = MESHLET_VERTICES + MESHLET_TRIANGLES;
/** Corners a meshlet draws in the non-indexed path: three per triangle slot */
export const MESHLET_CORNERS = MESHLET_TRIANGLES * 3;
/** Floats a meshlet's bounds take: a sphere, then a cone axis and cutoff */
export const MESHLET_BOUNDS_FLOATS = 8;

/** Weight on normal alignment when choosing the next triangle, so patches follow smooth faces instead of sharp ridges */
const CONE_WEIGHT = 3;
/** Weight on normalised distance from the patch centre, keeping bounding spheres tight */
const DIST_WEIGHT = 10;
/** Bit set in a packed triangle word to mark a live triangle; padded slots hold 0 */
const LIVE_TRIANGLE_BIT = 0x01000000;

/** A geometry cut into meshlets, ready to append to the pipe's buffers */
export interface Meshlets {
  /** Four floats a vertex: position, then octahedral normal in two signed 16-bit lanes */
  vertices: Float32Array;
  /**
   * {@link MESHLET_STRIDE} `u32` words per meshlet: 64 geometry vertex numbers (unused slots repeat the last vertex),
   * then 64 packed triangles `(a | (b << 8) | (c << 16) | 0x01000000)` with 0 for padded slots
   */
  data: Uint32Array;
  /** {@link MESHLET_BOUNDS_FLOATS} a meshlet: the sphere's centre and radius, then the cone's axis and cutoff */
  bounds: Float32Array;
  /** How many meshlets */
  count: number;
  /** How many triangles the geometry has, so the pane can count what was drawn */
  triangleCount: number;
}

/**
 * Cuts one geometry into cone-aligned meshlets capped at 64 unique vertices and 64 triangles
 * @param positions - Three floats a vertex.
 * @param normals - Three floats a vertex, unit length.
 * @param indices - Three vertex numbers a triangle.
 */
export function buildMeshlets(positions: Float32Array, normals: Float32Array, indices: ArrayLike<number>): Meshlets {
  const vertexCount = positions.length / 3;
  const triangleCount = indices.length / 3;
  const { data, bounds, count } = clusterTriangles(positions, indices, vertexCount, triangleCount);

  return { vertices: packVertices(positions, normals, vertexCount), data, bounds, count, triangleCount };
}

/** Builds vertex-to-triangle adjacency, grows cone-aligned meshlets and writes each meshlet's sphere and cone */
function clusterTriangles(pos: Float32Array, idx: ArrayLike<number>, vc: number, tc: number) {
  const { triC, triN, invDiag } = measureTriangles(pos, idx, tc);
  const { adjOff, adjTris } = buildAdjacency(idx, vc, tc);
  let cap = Math.max(16, Math.ceil(tc / 48));
  let data = new Uint32Array(cap * MESHLET_STRIDE);
  let bounds = new Float32Array(cap * MESHLET_BOUNDS_FLOATS);
  let count = 0;

  const used = new Uint8Array(tc);
  const vStamp = new Int32Array(vc);
  const localSlot = new Uint8Array(vc);
  const cStamp = new Int32Array(tc);
  const mTris = new Uint32Array(MESHLET_TRIANGLES);
  const cand: number[] = [];
  let nextSeed = 0;
  let usedTotal = 0;

  while (usedTotal < tc) {
    if (count === cap) {
      cap *= 2;
      data = grow(data, new Uint32Array(cap * MESHLET_STRIDE));
      bounds = grow(bounds, new Float32Array(cap * MESHLET_BOUNDS_FLOATS));
    }

    while (nextSeed < tc && used[nextSeed]) nextSeed++;
    let cur = nextSeed;

    const mId = count + 1;
    const base = count * MESHLET_STRIDE;
    let vCount = 0;
    let tCount = 0;
    let ax = 0;
    let ay = 0;
    let az = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;

    cand.length = 0;
    while (tCount < MESHLET_TRIANGLES && usedTotal < tc) {
      used[cur] = 1;
      usedTotal++;
      mTris[tCount] = cur;

      const i0 = idx[cur * 3];
      const i1 = idx[cur * 3 + 1];
      const i2 = idx[cur * 3 + 2];

      for (let c = 0; c < 3; c++) {
        const v = c === 0 ? i0 : c === 1 ? i1 : i2;

        if (vStamp[v] !== mId) {
          vStamp[v] = mId;
          localSlot[v] = vCount;
          data[base + vCount++] = v;
          for (let p = adjOff[v]; p < adjOff[v + 1]; p++) {
            const nt = adjTris[p];

            if (!used[nt] && cStamp[nt] !== mId) {
              cStamp[nt] = mId;
              cand.push(nt);
            }
          }
        }
      }
      data[base + MESHLET_VERTICES + tCount++] =
        (localSlot[i0] | (localSlot[i1] << 8) | (localSlot[i2] << 16) | LIVE_TRIANGLE_BIT) >>> 0;
      ax += triN[cur * 3];
      ay += triN[cur * 3 + 1];
      az += triN[cur * 3 + 2];
      cx += triC[cur * 3];
      cy += triC[cur * 3 + 1];
      cz += triC[cur * 3 + 2];
      if (tCount === MESHLET_TRIANGLES || usedTotal >= tc) break;

      const al = Math.hypot(ax, ay, az) || 1;
      const nax = ax / al;
      const nay = ay / al;
      const naz = az / al;
      const mcx = cx / tCount;
      const mcy = cy / tCount;
      const mcz = cz / tCount;
      let best = -1;
      let bestIdx = -1;
      let bestScore = -Infinity;

      for (let j = 0; j < cand.length;) {
        const t = cand[j];

        if (used[t]) {
          cand[j] = cand[cand.length - 1];
          cand.pop();
          continue;
        }
        const sh =
          (vStamp[idx[t * 3]] === mId ? 1 : 0) +
          (vStamp[idx[t * 3 + 1]] === mId ? 1 : 0) +
          (vStamp[idx[t * 3 + 2]] === mId ? 1 : 0);

        if (vCount + 3 - sh <= MESHLET_VERTICES) {
          const ndot = nax * triN[t * 3] + nay * triN[t * 3 + 1] + naz * triN[t * 3 + 2];
          const dist = Math.hypot(triC[t * 3] - mcx, triC[t * 3 + 1] - mcy, triC[t * 3 + 2] - mcz);
          const score = sh + CONE_WEIGHT * ndot - dist * DIST_WEIGHT * invDiag;

          if (score > bestScore) {
            bestScore = score;
            best = t;
            bestIdx = j;
          }
        }
        j++;
      }
      if (best < 0) break;
      cur = best;
      cand[bestIdx] = cand[cand.length - 1];
      cand.pop();
    }

    const lastVertex = data[base + vCount - 1];

    for (let v = vCount; v < MESHLET_VERTICES; v++) data[base + v] = lastVertex;
    writeMeshletBounds(bounds, count++, pos, data, base, vCount, mTris, tCount, triN, ax, ay, az);
  }

  return { data: data.slice(0, count * MESHLET_STRIDE), bounds: bounds.slice(0, count * MESHLET_BOUNDS_FLOATS), count };
}

function grow<T extends Float32Array | Uint32Array>(source: T, next: T): T {
  next.set(source);

  return next;
}
