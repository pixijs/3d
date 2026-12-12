/**
 * Packs a geometry's vertices into four floats each (position plus octahedral normal) and writes each meshlet's
 * bounding sphere and normal cone
 */

import { MESHLET_BOUNDS_FLOATS } from './buildMeshlets';

/** Under this, the triangles of a meshlet face too many ways for a cone to cull anything */
const MIN_CONE_SPREAD = 0.1;

/** Writes one meshlet's bounding sphere and normal cone into `bounds` */
export function writeMeshletBounds(
  bounds: Float32Array,
  meshletIndex: number,
  positions: Float32Array,
  data: Uint32Array,
  base: number,
  vertexCount: number,
  mTris: Uint32Array,
  triCount: number,
  triNormals: Float32Array,
  ax: number,
  ay: number,
  az: number,
): void {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let v = 0; v < vertexCount; v++) {
    const p = data[base + v] * 3;

    minX = Math.min(minX, positions[p]);
    minY = Math.min(minY, positions[p + 1]);
    minZ = Math.min(minZ, positions[p + 2]);
    maxX = Math.max(maxX, positions[p]);
    maxY = Math.max(maxY, positions[p + 1]);
    maxZ = Math.max(maxZ, positions[p + 2]);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  let radius = 0;

  for (let v = 0; v < vertexCount; v++) {
    const p = data[base + v] * 3;

    radius = Math.max(radius, Math.hypot(positions[p] - cx, positions[p + 1] - cy, positions[p + 2] - cz));
  }
  const axisLen = Math.hypot(ax, ay, az) || 1;
  const nax = ax / axisLen;
  const nay = ay / axisLen;
  const naz = az / axisLen;
  let spread = 1;

  for (let t = 0; t < triCount; t++) {
    const o = mTris[t] * 3;
    const nx = triNormals[o];
    const ny = triNormals[o + 1];
    const nz = triNormals[o + 2];

    if (nx !== 0 || ny !== 0 || nz !== 0) spread = Math.min(spread, nax * nx + nay * ny + naz * nz);
  }
  const o = meshletIndex * MESHLET_BOUNDS_FLOATS;

  bounds[o] = cx;
  bounds[o + 1] = cy;
  bounds[o + 2] = cz;
  bounds[o + 3] = radius;
  bounds[o + 4] = nax;
  bounds[o + 5] = nay;
  bounds[o + 6] = naz;
  bounds[o + 7] = spread < MIN_CONE_SPREAD ? 1 : Math.sqrt(1 - spread * spread);
}

/**
 * Four floats a vertex. The normal is octahedral-encoded into two signed 16-bit numbers, written through a `u32` view
 * of the same memory so no float conversion touches the bits; `meshletNormal` in the vertex stage undoes it
 */
export function packVertices(positions: Float32Array, normals: Float32Array, vertexCount: number): Float32Array {
  const vertices = new Float32Array(vertexCount * 4);
  const words = new Uint32Array(vertices.buffer);

  for (let v = 0; v < vertexCount; v++) {
    const x = normals[v * 3];
    const y = normals[v * 3 + 1];
    const z = normals[v * 3 + 2];
    const sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    let u = x / sum;
    let w = y / sum;

    if (z < 0) {
      const foldedU = (1 - Math.abs(w)) * (u >= 0 ? 1 : -1);

      w = (1 - Math.abs(u)) * (w >= 0 ? 1 : -1);
      u = foldedU;
    }
    vertices[v * 4] = positions[v * 3];
    vertices[v * 4 + 1] = positions[v * 3 + 1];
    vertices[v * 4 + 2] = positions[v * 3 + 2];
    words[v * 4 + 3] = ((toSnorm16(w) << 16) | toSnorm16(u)) >>> 0;
  }

  return vertices;
}

/** -1 to 1 as WGSL's `unpack2x16snorm` reads it back */
function toSnorm16(value: number): number {
  return Math.round(Math.max(-1, Math.min(1, value)) * 32767) & 0xffff;
}

/** Per-triangle centroids, unit face normals and the geometry's inverse bounding-box diagonal */
export function measureTriangles(pos: Float32Array, idx: ArrayLike<number>, tc: number) {
  const triC = new Float32Array(tc * 3);
  const triN = new Float32Array(tc * 3);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  for (let i = 0; i < pos.length; i++) {
    min[i % 3] = Math.min(min[i % 3], pos[i]);
    max[i % 3] = Math.max(max[i % 3], pos[i]);
  }
  for (let t = 0; t < tc; t++) {
    const a = idx[t * 3] * 3;
    const b = idx[t * 3 + 1] * 3;
    const c = idx[t * 3 + 2] * 3;

    triC[t * 3] = (pos[a] + pos[b] + pos[c]) / 3;
    triC[t * 3 + 1] = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3;
    triC[t * 3 + 2] = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
    const abX = pos[b] - pos[a];
    const abY = pos[b + 1] - pos[a + 1];
    const abZ = pos[b + 2] - pos[a + 2];
    const acX = pos[c] - pos[a];
    const acY = pos[c + 1] - pos[a + 1];
    const acZ = pos[c + 2] - pos[a + 2];
    const nX = abY * acZ - abZ * acY;
    const nY = abZ * acX - abX * acZ;
    const nZ = abX * acY - abY * acX;
    const len = Math.hypot(nX, nY, nZ);

    if (len >= 1e-12) {
      triN[t * 3] = nX / len;
      triN[t * 3 + 1] = nY / len;
      triN[t * 3 + 2] = nZ / len;
    }
  }

  return {
    triC,
    triN,
    invDiag: 1 / Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]), 1e-6),
  };
}

/** Compressed vertex-to-triangle adjacency lists */
export function buildAdjacency(idx: ArrayLike<number>, vc: number, tc: number) {
  const counts = new Uint32Array(vc);

  for (let i = 0; i < tc * 3; i++) counts[idx[i]]++;
  const adjOff = new Uint32Array(vc + 1);

  for (let v = 0; v < vc; v++) adjOff[v + 1] = adjOff[v] + counts[v];
  const adjTris = new Uint32Array(tc * 3);
  const cur = new Uint32Array(adjOff);

  for (let t = 0; t < tc; t++) {
    adjTris[cur[idx[t * 3]]++] = t;
    adjTris[cur[idx[t * 3 + 1]]++] = t;
    adjTris[cur[idx[t * 3 + 2]]++] = t;
  }

  return { adjOff, adjTris };
}
