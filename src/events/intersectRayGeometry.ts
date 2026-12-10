import type { Attribute } from 'pixi.js';

import type { Geometry3D } from '../geometry/Geometry3D';
import type { RayTriangleHits } from '../geometry/RayTriangleHits';
import type { Ray } from '../math/shapes/Ray';
import type { HitResult3D } from './HitResult3D';

/**
 * Below this, a hierarchy saves too little per pick to repay its build and memory. `HitVolume3DInput`'s
 * `'geometry'` bullet quotes the count
 */
const BVH_MIN_TRIANGLES = 64;
/** This file inlines its triangle test for speed, as does `TriangleBvh#raycast`; keep the two copies in step */
const EPSILON = 1e-7;

/**
 * Whether the attribute's values sit one vertex after another, as the triangle loops read them, not interleaved; a
 * stride of 0 means packed, as it does to the GPU
 */
function isPacked(attribute: Attribute, bytesPerVertex: number): boolean {
  return (!attribute.stride || attribute.stride === bytesPerVertex) && !attribute.offset;
}

/**
 * The nearest bvh hit's distance, triangle, u and v, laid out as one `RayTriangleHits` entry; numbers handed to a
 * function that isn't inlined get boxed, one allocation each, so `fillHit` reads them from here
 */
const nearestHit = new Float64Array(4);

/**
 * Back faces hit too, so meshes with inverted winding still pick. A ray starting inside the bounds
 * always runs the triangle loop, since `intersectBoxT` then gives the exit distance, not the entry.
 * @returns The `t` of the closest hit, or `-1` for a miss.
 * @internal
 */
export function intersectRayGeometry(localRay: Ray, geom: Geometry3D, out: HitResult3D, maxT = Infinity): number {
  return findTriangles(localRay, geom, maxT, null, out);
}

/**
 * As {@link intersectRayGeometry}, but finds every triangle the ray crosses before `maxT`, in no order;
 * {@link writeTriangleHit} turns each into a hit
 * @returns How many hits `hits` holds.
 * @internal
 */
export function intersectRayGeometryAll(localRay: Ray, geom: Geometry3D, hits: RayTriangleHits, maxT: number): number {
  hits.count = 0;
  findTriangles(localRay, geom, maxT, hits, null);
  return hits.count;
}

/**
 * Fills `out`, in the geometry's space, with hit `index` of the hits {@link intersectRayGeometryAll} found
 * @internal
 */
export function writeTriangleHit(
  localRay: Ray,
  geom: Geometry3D,
  hits: RayTriangleHits,
  index: number,
  out: HitResult3D,
): void {
  const indexBuffer = geom.indexBuffer;
  fillHit(
    localRay,
    geom.attributes.aPosition.buffer.data as Float32Array,
    indexBuffer ? (indexBuffer.data as Uint16Array | Uint32Array) : null,
    geom,
    hits.data,
    index * 4,
    out,
  );
}

/**
 * Reads the hit at `offset` in `hit`, laid out as a `RayTriangleHits` entry, and takes the arrays `findTriangles` has
 * already read, so the nearest hit costs no second lookup
 */
function fillHit(
  localRay: Ray,
  positions: Float32Array,
  indices: Uint16Array | Uint32Array | null,
  geom: Geometry3D,
  hit: Float64Array,
  offset: number,
  out: HitResult3D,
): void {
  const t = hit[offset];
  const triangle = hit[offset + 1];
  const u = hit[offset + 2];
  const v = hit[offset + 3];
  const i0 = indices ? indices[triangle * 3] : triangle * 3;
  const i1 = indices ? indices[triangle * 3 + 1] : triangle * 3 + 1;
  const i2 = indices ? indices[triangle * 3 + 2] : triangle * 3 + 2;

  const ax = positions[i0 * 3];
  const ay = positions[i0 * 3 + 1];
  const az = positions[i0 * 3 + 2];
  const e1x = positions[i1 * 3] - ax;
  const e1y = positions[i1 * 3 + 1] - ay;
  const e1z = positions[i1 * 3 + 2] - az;
  const e2x = positions[i2 * 3] - ax;
  const e2y = positions[i2 * 3 + 1] - ay;
  const e2z = positions[i2 * 3 + 2] - az;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;

  const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (nLen > 0) {
    out.normal.set(nx / nLen, ny / nLen, nz / nLen);
  } else {
    out.normal.set(0, 0, 0);
  }

  const origin = localRay.origin;
  const direction = localRay.direction;
  out.point.set(origin.x + direction.x * t, origin.y + direction.y * t, origin.z + direction.z * t);
  out.distance = t;
  out.triangleIndex = triangle;

  const uvAttr = geom.attributes.aUV;
  const uvData = uvAttr && isPacked(uvAttr, 8) ? uvAttr.buffer.data : null;
  if (uvData instanceof Float32Array) {
    const w = 1 - u - v;
    out.uv.x = uvData[i0 * 2] * w + uvData[i1 * 2] * u + uvData[i2 * 2] * v;
    out.uv.y = uvData[i0 * 2 + 1] * w + uvData[i1 * 2 + 1] * u + uvData[i2 * 2 + 1] * v;
  } else {
    out.uv.x = u;
    out.uv.y = v;
  }
}

/**
 * With `out`, fills it with the nearest hit; with `hits`, records every hit there instead
 * @returns The nearest `t` with `out`, else `-1`; `-1` for a miss either way.
 */
function findTriangles(
  localRay: Ray,
  geom: Geometry3D,
  maxT: number,
  hits: RayTriangleHits | null,
  out: HitResult3D | null,
): number {
  if (geom.topology !== 'triangle-list') return -1;

  const bounds = geom.bounds3D;
  const boundsT = localRay.intersectBoxT(bounds);
  if (boundsT === -1) return -1;
  if (boundsT >= maxT && !bounds.containsPoint(localRay.origin)) return -1;

  const positionAttr = geom.attributes.aPosition;
  if (!positionAttr || !isPacked(positionAttr, 12)) return -1;

  const positions = positionAttr.buffer.data;
  if (!(positions instanceof Float32Array)) return -1;

  const indexBuffer = geom.indexBuffer;
  const indices = indexBuffer ? (indexBuffer.data as Uint16Array | Uint32Array) : null;
  const drawnIndices = geom.dynamic && geom.indexCount > 0 ? geom.indexCount : Infinity;
  const triangleCount = Math.floor(indices ? Math.min(indices.length, drawnIndices) / 3 : positions.length / 9);

  const bvh = !geom.dynamic && triangleCount >= BVH_MIN_TRIANGLES ? geom.bvh : null;
  if (bvh) {
    if (hits !== null) {
      bvh._raycastAll(localRay, maxT, hits);
      return -1;
    }
    const t = bvh.raycast(localRay, maxT);
    if (t < 0) return -1;
    nearestHit[0] = t;
    nearestHit[1] = bvh.triangle;
    nearestHit[2] = bvh.u;
    nearestHit[3] = bvh.v;
    fillHit(localRay, positions, indices, geom, nearestHit, 0, out!);
    return t;
  }

  const ox = localRay.origin.x;
  const oy = localRay.origin.y;
  const oz = localRay.origin.z;
  const dx = localRay.direction.x;
  const dy = localRay.direction.y;
  const dz = localRay.direction.z;

  let bestT = maxT;
  let bestTri = -1;
  let bestU = 0;
  let bestV = 0;
  let bestNx = 0;
  let bestNy = 0;
  let bestNz = 0;

  for (let i = 0; i < triangleCount; i++) {
    const i0 = indices ? indices[i * 3] : i * 3;
    const i1 = indices ? indices[i * 3 + 1] : i * 3 + 1;
    const i2 = indices ? indices[i * 3 + 2] : i * 3 + 2;

    const ax = positions[i0 * 3];
    const ay = positions[i0 * 3 + 1];
    const az = positions[i0 * 3 + 2];

    const bx = positions[i1 * 3];
    const by = positions[i1 * 3 + 1];
    const bz = positions[i1 * 3 + 2];

    const cx = positions[i2 * 3];
    const cy = positions[i2 * 3 + 1];
    const cz = positions[i2 * 3 + 2];

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;

    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;

    const a = e1x * hx + e1y * hy + e1z * hz;
    if (a > -EPSILON && a < EPSILON) continue;

    const f = 1 / a;
    const sx = ox - ax;
    const sy = oy - ay;
    const sz = oz - az;

    const u = f * (sx * hx + sy * hy + sz * hz);
    if (!(u >= 0 && u <= 1)) continue;

    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;

    const v = f * (dx * qx + dy * qy + dz * qz);
    if (!(v >= 0 && u + v <= 1)) continue;

    const t = f * (e2x * qx + e2y * qy + e2z * qz);
    if (!(t >= EPSILON && t < bestT)) continue;

    if (hits !== null) {
      hits.push(t, i, u, v);
      continue;
    }
    bestT = t;
    bestTri = i;
    bestU = u;
    bestV = v;
    bestNx = e1y * e2z - e1z * e2y;
    bestNy = e1z * e2x - e1x * e2z;
    bestNz = e1x * e2y - e1y * e2x;
  }

  if (bestTri < 0) return -1;
  const hit = out!;

  const nLen = Math.sqrt(bestNx * bestNx + bestNy * bestNy + bestNz * bestNz);
  if (nLen > 0) {
    hit.normal.set(bestNx / nLen, bestNy / nLen, bestNz / nLen);
  } else {
    hit.normal.set(0, 0, 0);
  }

  hit.point.set(ox + dx * bestT, oy + dy * bestT, oz + dz * bestT);
  hit.distance = bestT;
  hit.triangleIndex = bestTri;

  const uvAttr = geom.attributes.aUV;
  const uvData = uvAttr && isPacked(uvAttr, 8) ? uvAttr.buffer.data : null;
  if (uvData instanceof Float32Array) {
    const i0 = indices ? indices[bestTri * 3] : bestTri * 3;
    const i1 = indices ? indices[bestTri * 3 + 1] : bestTri * 3 + 1;
    const i2 = indices ? indices[bestTri * 3 + 2] : bestTri * 3 + 2;
    const w = 1 - bestU - bestV;
    hit.uv.x = uvData[i0 * 2] * w + uvData[i1 * 2] * bestU + uvData[i2 * 2] * bestV;
    hit.uv.y = uvData[i0 * 2 + 1] * w + uvData[i1 * 2 + 1] * bestU + uvData[i2 * 2 + 1] * bestV;
  } else {
    hit.uv.x = bestU;
    hit.uv.y = bestV;
  }
  return bestT;
}
