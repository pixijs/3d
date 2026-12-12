/**
 * The meshlet draw's vertex fetch, which the engine's vertex stage runs first in place of reading a vertex buffer
 *
 * There is no vertex buffer. Each instance is one visible meshlet and each vertex one of its 192 corners: the fetch
 * reads the meshlet from the visible list by `instanceIndex`, the corner's vertex number by `vertexIndex`, and the
 * vertex itself from a storage buffer. `compilePassShader` wraps it in a material's whole shader, so the stones are lit,
 * shadowed, fogged and tone mapped like any mesh.
 */

import type { ShaderBit } from '@pixi/3d';

import { MESHLET_CORNERS, MESHLET_STRIDE, MESHLET_VERTICES } from './buildMeshlets';

/** An item packs a mesh's row and a meshlet's number into one `u32`: the row takes the high 14 bits */
export const MESH_ROW_SHIFT = 18;
/** The low 18 bits of an item: the meshlet's number in the pipe's buffers */
export const MESHLET_MASK = (1 << MESH_ROW_SHIFT) - 1;

/** Undoes the octahedral packing `buildMeshlets` writes into each vertex's fourth float */
const MESHLET_WGSL = /* wgsl */ `
const MESH_ROW_SHIFT: u32 = ${MESH_ROW_SHIFT}u;
const MESHLET_MASK: u32 = ${MESHLET_MASK}u;
const MESHLET_CORNERS: u32 = ${MESHLET_CORNERS}u;
const MESHLET_STRIDE: u32 = ${MESHLET_STRIDE}u;
const MESHLET_VERTICES: u32 = ${MESHLET_VERTICES}u;

fn meshletNormal(packed: u32) -> vec3<f32> {
  let folded = unpack2x16snorm(packed);
  var normal = vec3<f32>(folded.x, folded.y, 1.0 - abs(folded.x) - abs(folded.y));
  let fold = max(-normal.z, 0.0);

  normal.x += select(fold, -fold, normal.x >= 0.0);
  normal.y += select(fold, -fold, normal.y >= 0.0);
  return normalize(normal);
}
`;

/**
 * Each fetch's last lines, after its first ones find the corner's mesh row and stored vertex: the engine's vertex stage
 * then moves the vertex into the world, as it does a mesh's
 */
const FETCH_END = /* wgsl */ `
  position = vec4<f32>(stored.xyz, 1.0);
  normal = meshletNormal(bitcast<u32>(stored.w));
  modelMatrix = meshRow.world;`;

/**
 * The pipe's group holds four storage buffers, all read here: the camera's visible list, a row a mesh, the corners of
 * every meshlet and the vertices of every geometry
 */
export const meshletVertexBit: ShaderBit = {
  name: 'meshletPipeVertex',
  structs: { MeshletMesh: { world: 'mat4x4<f32>', info: 'vec4<f32>' } },
  bindings: {
    pipe: {
      uMeshletVisible: { type: 'storage<u32>', visibility: 'vertex' },
      uMeshletMeshes: { type: 'storage<MeshletMesh>', visibility: 'vertex' },
      uMeshletData: { type: 'storage<u32>', visibility: 'vertex' },
      uMeshletVertices: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      header: MESHLET_WGSL,
      fetch: /* wgsl */ `let item = uMeshletVisible[instanceIndex];
  let meshRow = uMeshletMeshes[item >> MESH_ROW_SHIFT];
  let base = (item & MESHLET_MASK) * MESHLET_STRIDE;
  let tri = uMeshletData[base + MESHLET_VERTICES + vertexIndex / 3u];
  let local = (tri >> ((vertexIndex % 3u) * 8u)) & 0xffu;
  let stored = uMeshletVertices[uMeshletData[base + local]];${FETCH_END}`,
    },
  },
};

/**
 * The vertex stage that reads each corner's own copy of its vertex, which `MeshletGeometries.cornerVertices` lays out
 * in corner order: one read fewer than {@link meshletVertexBit}, for 3 KB a meshlet
 */
export const meshletCornerVertexBit: ShaderBit = {
  name: 'meshletPipeCornerVertex',
  structs: meshletVertexBit.structs,
  bindings: {
    pipe: {
      uMeshletVisible: { type: 'storage<u32>', visibility: 'vertex' },
      uMeshletMeshes: { type: 'storage<MeshletMesh>', visibility: 'vertex' },
      uMeshletCornerVertices: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      header: MESHLET_WGSL,
      fetch: /* wgsl */ `let item = uMeshletVisible[instanceIndex];
  let meshRow = uMeshletMeshes[item >> MESH_ROW_SHIFT];
  let stored = uMeshletCornerVertices[(item & MESHLET_MASK) * MESHLET_CORNERS + vertexIndex];${FETCH_END}`,
    },
  },
};

/**
 * The indexed draw's vertex stage: the index is the mesh's row over the vertex's number, as `indexShader.ts` writes
 * it, so the stage reads the two straight from it, with no list and no corners between
 */
export const meshletIndexedVertexBit: ShaderBit = {
  name: 'meshletPipeIndexedVertex',
  structs: meshletVertexBit.structs,
  bindings: {
    pipe: {
      uMeshletMeshes: { type: 'storage<MeshletMesh>', visibility: 'vertex' },
      uMeshletVertices: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      header: MESHLET_WGSL,
      fetch: /* wgsl */ `let meshRow = uMeshletMeshes[vertexIndex >> MESH_ROW_SHIFT];
  // The low 18 bits, here a vertex's number rather than a meshlet's.
  let stored = uMeshletVertices[vertexIndex & MESHLET_MASK];${FETCH_END}`,
    },
  },
};

/**
 * Each meshlet in its own colour, from a hash of its item, so two stones sharing a geometry differ too. A pipe's bits
 * run before the material's, and the material multiplies `albedo` by its base colour, so the meshlet's colour shows
 * under the stone's and is lit, shadowed and fogged like it
 */
export const meshletColorBit: ShaderBit = {
  name: 'meshletPipeColor',
  interStage: { vMeshletItem: 'u32' },
  gpu: {
    header: /* wgsl */ `
// The darkest a channel goes, so every colour stays bright enough to read under the stone's own.
const MESHLET_COLOR_FLOOR: f32 = 0.25;

fn meshletColor(item: u32) -> vec3<f32> {
  var hash = item * 747796405u + 2891336453u;
  hash = ((hash >> ((hash >> 28u) + 4u)) ^ hash) * 277803737u;
  let hue = f32((hash >> 22u) ^ hash) / 4294967295.0;
  let rgb = clamp(abs(fract(hue + vec3<f32>(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, vec3<f32>(0.0), vec3<f32>(1.0));

  return mix(vec3<f32>(MESHLET_COLOR_FLOOR), vec3<f32>(1.0), rgb);
}`,
    vertex: { end: 'output.vMeshletItem = item;' },
    fragment: { material: 'albedo = meshletColor(input.vMeshletItem);' },
  },
};

/** What `compilePassShader` takes as the pipe's bits */
export const meshletBits: readonly ShaderBit[] = [meshletVertexBit];
/** The same, with each meshlet in its own colour */
export const meshletColorBits: readonly ShaderBit[] = [meshletVertexBit, meshletColorBit];
/** The same two, reading each corner's own copy of its vertex */
export const meshletCornerBits: readonly ShaderBit[] = [meshletCornerVertexBit];
export const meshletCornerColorBits: readonly ShaderBit[] = [meshletCornerVertexBit, meshletColorBit];
/** What the indexed draw compiles with */
export const meshletIndexedBits: readonly ShaderBit[] = [meshletIndexedVertexBit];
