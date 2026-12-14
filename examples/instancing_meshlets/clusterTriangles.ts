/**
 * Triangles in, clusters out: groups triangles into patches of at most 64 triangles and 64 unique vertices, scored by
 * vertex reuse, normal-cone alignment and distance, so every patch culls tightly and fits one vertex per thread in a
 * 64-lane compute workgroup
 *
 * A patch grows through the triangles that touch it. When none is left and it still has room, it carries on with the
 * nearest triangle that touches nothing, so a mesh of separate parts, as a building's windows are, fills its clusters
 * too: a cluster a quarter full costs the cull and the index buffer as much as a full one.
 */

import { MESHLET_BOUNDS_FLOATS, MESHLET_STRIDE, MESHLET_TRIANGLES, MESHLET_VERTICES } from './meshletLayout';
import { measureTriangles, writeMeshletBounds } from './meshletPack';
import { PointGrid } from './PointGrid';

/** Weight on normal alignment when choosing the next triangle, so patches follow smooth faces, not sharp ridges */
const CONE_WEIGHT = 3;
/** Weight on normalised distance from the patch centre, keeping bounding spheres tight */
const DIST_WEIGHT = 10;
/** Bit set in a packed triangle word to mark a live triangle; padded slots hold 0 */
const LIVE_TRIANGLE_BIT = 0x01000000;

/** Triangles cut into clusters */
export interface Clustered {
  /**
   * `MESHLET_STRIDE` `u32` words per cluster: 64 vertex numbers (unused slots repeat the last vertex), then 64 packed
   * triangles `(a | (b << 8) | (c << 16) | 0x01000000)` with 0 for padded slots
   */
  data: Uint32Array;
  /** `MESHLET_BOUNDS_FLOATS` a cluster: the sphere's centre and radius, then the cone's axis and cutoff */
  bounds: Float32Array;
  count: number;
}

/**
 * Grows cone-aligned clusters over the triangles and writes each one's sphere and cone
 * @param pos - Three floats a vertex.
 * @param idx - Three vertex numbers a triangle.
 * @param vc - How many vertices `pos` holds.
 * @param tc - How many triangles `idx` holds.
 * @param weld - Each vertex's first vertex at the same position: a cluster grows across a UV seam, where two vertices
 * share a position, as it does across any edge.
 */
export function clusterTriangles(
  pos: Float32Array,
  idx: ArrayLike<number>,
  vc: number,
  tc: number,
  weld: ArrayLike<number>,
): Clustered {
  const { triC, triN, invDiag } = measureTriangles(pos, idx, tc);
  const { adjOff, adjTris } = buildAdjacency(idx, weld, vc, tc);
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
  /** The triangles by where they are, made when a patch first runs out of neighbours */
  let loose: PointGrid | null = null;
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
          for (let p = adjOff[weld[v]]; p < adjOff[weld[v] + 1]; p++) {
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

      const al = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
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
          const dx = triC[t * 3] - mcx;
          const dy = triC[t * 3 + 1] - mcy;
          const dz = triC[t * 3 + 2] - mcz;
          // Not `Math.hypot`, which is several times slower: this runs for every candidate of every triangle.
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const score = sh + CONE_WEIGHT * ndot - dist * DIST_WEIGHT * invDiag;

          if (score > bestScore) {
            bestScore = score;
            best = t;
            bestIdx = j;
          }
        }
        j++;
      }
      if (best >= 0) {
        cand[bestIdx] = cand[cand.length - 1];
        cand.pop();
      } else if (vCount + 3 <= MESHLET_VERTICES) {
        loose ??= new PointGrid(triC, tc, used);
        best = loose.nearest(mcx, mcy, mcz);
      }
      if (best < 0) break;
      cur = best;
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

/** For each position, the triangles round it, as one list with where each position's run starts */
function buildAdjacency(idx: ArrayLike<number>, weld: ArrayLike<number>, vc: number, tc: number) {
  const adjOff = new Uint32Array(vc + 1);

  for (let i = 0; i < tc * 3; i++) adjOff[weld[idx[i]] + 1]++;
  for (let v = 0; v < vc; v++) adjOff[v + 1] += adjOff[v];

  const adjTris = new Uint32Array(tc * 3);
  const cur = adjOff.slice(0, vc);

  for (let i = 0; i < tc * 3; i++) adjTris[cur[weld[idx[i]]]++] = Math.floor(i / 3);

  return { adjOff, adjTris };
}
