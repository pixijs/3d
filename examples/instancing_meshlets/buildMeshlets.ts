/**
 * Geometry in, meshlets out: cuts a geometry into meshlets of 64 triangles on the CPU, once per geometry, with no GPU
 *
 * Each triangle gets the Morton code of its centre in the geometry's box, and the triangles sort by it. Neighbours in
 * Morton order are neighbours in space, so every 64 triangles in that order make a compact patch of the surface.
 * meshoptimizer builds tighter meshlets, but an example imports only the public API, and this is good enough to cull.
 */

/** Triangles a meshlet holds. Fixed, so every meshlet draws as one instance of the same vertex count */
export const MESHLET_TRIANGLES = 64;
/** Corners a meshlet draws: three a triangle, with no index buffer */
export const MESHLET_CORNERS = MESHLET_TRIANGLES * 3;
/** Floats a meshlet's bounds take: a sphere, then a cone axis and cutoff */
export const MESHLET_BOUNDS_FLOATS = 8;

/** Under this, the triangles of a meshlet face too many ways for a cone to cull anything */
const MIN_CONE_SPREAD = 0.1;
/** Morton codes interleave 10 bits an axis */
const MORTON_STEPS = 1023;

/** A geometry cut into meshlets, ready to append to the pipe's buffers */
export interface Meshlets {
  /** Four floats a vertex: the position, then the normal packed as two signed 16-bit numbers in the fourth's bits */
  vertices: Float32Array;
  /** {@link MESHLET_CORNERS} vertex numbers a meshlet, into `vertices`; a short meshlet repeats its last corner */
  corners: Uint32Array;
  /** {@link MESHLET_BOUNDS_FLOATS} a meshlet: the sphere's centre and radius, then the cone's axis and cutoff */
  bounds: Float32Array;
  /** How many meshlets */
  count: number;
  /** How many triangles the geometry has, so the pane can count what was drawn */
  triangleCount: number;
}

/**
 * Cuts one geometry into meshlets
 * @param positions - Three floats a vertex.
 * @param normals - Three floats a vertex, unit length.
 * @param indices - Three vertex numbers a triangle.
 */
export function buildMeshlets(positions: Float32Array, normals: Float32Array, indices: ArrayLike<number>): Meshlets {
  const vertexCount = positions.length / 3;
  const triangleCount = indices.length / 3;
  const count = Math.ceil(triangleCount / MESHLET_TRIANGLES);
  const order = sortByMorton(positions, indices, triangleCount);
  const corners = new Uint32Array(count * MESHLET_CORNERS);

  for (let i = 0; i < count * MESHLET_TRIANGLES; i++) {
    // Past the last triangle, the meshlet repeats its last corner: a triangle with no area draws nothing.
    const triangle = order[Math.min(i, triangleCount - 1)];

    for (let c = 0; c < 3; c++) {
      corners[i * 3 + c] = indices[triangle * 3 + (i < triangleCount ? c : 2)];
    }
  }

  return {
    vertices: packVertices(positions, normals, vertexCount),
    corners,
    bounds: measureMeshlets(positions, corners, count),
    count,
    triangleCount,
  };
}

/** The triangle numbers, in the Morton order of their centres */
function sortByMorton(positions: Float32Array, indices: ArrayLike<number>, triangleCount: number): Uint32Array {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }

  const codes = new Uint32Array(triangleCount);
  const order = new Uint32Array(triangleCount);
  const cell = [0, 0, 0];

  for (let t = 0; t < triangleCount; t++) {
    for (let axis = 0; axis < 3; axis++) {
      const centre =
        (positions[indices[t * 3] * 3 + axis] +
          positions[indices[t * 3 + 1] * 3 + axis] +
          positions[indices[t * 3 + 2] * 3 + axis]) /
        3;

      cell[axis] = Math.round(((centre - min[axis]) / Math.max(max[axis] - min[axis], 1e-6)) * MORTON_STEPS);
    }
    codes[t] = (spreadBits(cell[0]) | (spreadBits(cell[1]) << 1) | (spreadBits(cell[2]) << 2)) >>> 0;
    order[t] = t;
  }

  return order.sort((a, b) => codes[a] - codes[b]);
}

/** Puts two zero bits after each of a 10-bit number's bits, so three of them interleave into one Morton code */
function spreadBits(value: number): number {
  let x = value & 0x3ff;

  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;

  return x;
}

/**
 * Four floats a vertex. The normal is octahedral-encoded into two signed 16-bit numbers, written through a `u32` view
 * of the same memory so no float conversion touches the bits; `meshletNormal` in the vertex stage undoes it
 */
function packVertices(positions: Float32Array, normals: Float32Array, vertexCount: number): Float32Array {
  const vertices = new Float32Array(vertexCount * 4);
  const words = new Uint32Array(vertices.buffer);

  for (let v = 0; v < vertexCount; v++) {
    const x = normals[v * 3];
    const y = normals[v * 3 + 1];
    const z = normals[v * 3 + 2];
    const sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    let u = x / sum;
    let w = y / sum;

    // The lower half folds out over the corners of the square.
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

/**
 * Each meshlet's sphere and cone, as meshoptimizer names them. The sphere is the centre of the corners' box and the
 * furthest corner from it. The cone's axis is the normalised sum of the triangles' facing; with `d` the smallest dot of
 * the axis with any of them, the cutoff is `sqrt(1 - d * d)`, or 1, which never culls, when they spread too wide
 */
function measureMeshlets(positions: Float32Array, corners: Uint32Array, count: number): Float32Array {
  const bounds = new Float32Array(count * MESHLET_BOUNDS_FLOATS);
  const facings = new Float32Array(MESHLET_TRIANGLES * 3);

  for (let m = 0; m < count; m++) {
    const first = m * MESHLET_CORNERS;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let c = 0; c < MESHLET_CORNERS; c++) {
      const p = corners[first + c] * 3;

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

    for (let c = 0; c < MESHLET_CORNERS; c++) {
      const p = corners[first + c] * 3;

      radius = Math.max(radius, Math.hypot(positions[p] - cx, positions[p + 1] - cy, positions[p + 2] - cz));
    }

    let axisX = 0;
    let axisY = 0;
    let axisZ = 0;
    let faced = 0;

    for (let t = 0; t < MESHLET_TRIANGLES; t++) {
      const a = corners[first + t * 3] * 3;
      const b = corners[first + t * 3 + 1] * 3;
      const c = corners[first + t * 3 + 2] * 3;
      const abX = positions[b] - positions[a];
      const abY = positions[b + 1] - positions[a + 1];
      const abZ = positions[b + 2] - positions[a + 2];
      const acX = positions[c] - positions[a];
      const acY = positions[c + 1] - positions[a + 1];
      const acZ = positions[c + 2] - positions[a + 2];
      const nX = abY * acZ - abZ * acY;
      const nY = abZ * acX - abX * acZ;
      const nZ = abX * acY - abY * acX;
      const length = Math.hypot(nX, nY, nZ);

      // A repeated corner, or a sliver, faces no way.
      if (length < 1e-12) continue;
      facings[faced * 3] = nX / length;
      facings[faced * 3 + 1] = nY / length;
      facings[faced * 3 + 2] = nZ / length;
      axisX += facings[faced * 3];
      axisY += facings[faced * 3 + 1];
      axisZ += facings[faced * 3 + 2];
      faced++;
    }

    const axisLength = Math.hypot(axisX, axisY, axisZ) || 1;
    let spread = 1;

    axisX /= axisLength;
    axisY /= axisLength;
    axisZ /= axisLength;
    for (let t = 0; t < faced; t++) {
      spread = Math.min(spread, axisX * facings[t * 3] + axisY * facings[t * 3 + 1] + axisZ * facings[t * 3 + 2]);
    }

    const o = m * MESHLET_BOUNDS_FLOATS;

    bounds[o] = cx;
    bounds[o + 1] = cy;
    bounds[o + 2] = cz;
    bounds[o + 3] = radius;
    bounds[o + 4] = axisX;
    bounds[o + 5] = axisY;
    bounds[o + 6] = axisZ;
    bounds[o + 7] = spread < MIN_CONE_SPREAD ? 1 : Math.sqrt(1 - spread * spread);
  }

  return bounds;
}
