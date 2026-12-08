/**
 * The meshlet draw's vertex stage, which fills the hole the engine's material template leaves for a pipe
 *
 * There is no vertex buffer. Each instance is one visible meshlet and each vertex one of its 192 corners: the stage
 * reads the meshlet from the visible list by `instance_index`, the corner's vertex number by `vertex_index`, and the
 * vertex itself from a storage buffer. `compileMaterialShader` wraps it in a material's whole shader, so the stones are
 * lit, shadowed, fogged and tone mapped like any mesh.
 */

import type { ShaderBit } from '@pixi/3d';

import { MESHLET_CORNERS } from './buildMeshlets';

/** An item packs a mesh's row and a meshlet's number into one `u32`: the row takes the high 14 bits */
export const MESH_ROW_SHIFT = 18;
/** The low 18 bits of an item: the meshlet's number in the pipe's buffers */
export const MESHLET_MASK = (1 << MESH_ROW_SHIFT) - 1;

/** Undoes the octahedral packing `buildMeshlets` writes into each vertex's fourth float */
const MESHLET_WGSL = /* wgsl */ `
const MESH_ROW_SHIFT: u32 = ${MESH_ROW_SHIFT}u;
const MESHLET_MASK: u32 = ${MESHLET_MASK}u;
const MESHLET_CORNERS: u32 = ${MESHLET_CORNERS}u;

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
 * The vertex stage both draws share, after its first lines, which find the corner's mesh row and stored vertex. The
 * `normalScale` lines are the mesh pipe's, so a stone scaled more one way than another is lit the same on both pipes
 */
function vertexSource(inputs: string, fetch: string): string {
  return /* wgsl */ `@vertex
fn mainVertex(${inputs}) -> VertexOutput {
  var output: VertexOutput;

${fetch}

  var position = vec4<f32>(stored.xyz, 1.0);
  var normal = meshletNormal(bitcast<u32>(stored.w));
  var tangent = vec3<f32>(0.0);
  var uv = vec2<f32>(0.0);
  var modelMatrix = meshRow.world;

  {{vertexInput}}

  {{vertexBeforeTransform}}

  var worldPosition = modelMatrix * position;
  let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
  let normalScale = 1.0 / vec3<f32>(
    dot(modelMatrix3[0], modelMatrix3[0]),
    dot(modelMatrix3[1], modelMatrix3[1]),
    dot(modelMatrix3[2], modelMatrix3[2])
  );
  var worldNormal = modelMatrix3 * (normal * normalScale);
  var clipPosition = camera.uViewProjectionMatrix * worldPosition;

  {{vertexAfterTransform}}

  {{vertexEnd}}

  output.position = clipPosition;
  output.vPosition = worldPosition.xyz;
  output.vNormal = worldNormal;
  output.vUV = uv;

  return output;
}`;
}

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
      uMeshletCorners: { type: 'storage<u32>', visibility: 'vertex' },
      uMeshletVertices: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      header: MESHLET_WGSL,
      source: vertexSource(
        '@builtin(vertex_index) corner: u32, @builtin(instance_index) slot: u32',
        `  let item = uMeshletVisible[slot];
  let meshRow = uMeshletMeshes[item >> MESH_ROW_SHIFT];
  let stored = uMeshletVertices[uMeshletCorners[(item & MESHLET_MASK) * MESHLET_CORNERS + corner]];`,
      ),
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
      source: vertexSource(
        '@builtin(vertex_index) corner: u32, @builtin(instance_index) slot: u32',
        `  let item = uMeshletVisible[slot];
  let meshRow = uMeshletMeshes[item >> MESH_ROW_SHIFT];
  let stored = uMeshletCornerVertices[(item & MESHLET_MASK) * MESHLET_CORNERS + corner];`,
      ),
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
      source: vertexSource(
        '@builtin(vertex_index) index: u32',
        `  let meshRow = uMeshletMeshes[index >> MESH_ROW_SHIFT];
  // The low 18 bits, here a vertex's number rather than a meshlet's.
  let stored = uMeshletVertices[index & MESHLET_MASK];`,
      ),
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

/** What `compileMaterialShader` takes as the pipe's bits */
export const meshletBits: readonly ShaderBit[] = [meshletVertexBit];
/** The same, with each meshlet in its own colour */
export const meshletColorBits: readonly ShaderBit[] = [meshletVertexBit, meshletColorBit];
/** The same two, reading each corner's own copy of its vertex */
export const meshletCornerBits: readonly ShaderBit[] = [meshletCornerVertexBit];
export const meshletCornerColorBits: readonly ShaderBit[] = [meshletCornerVertexBit, meshletColorBit];
/** What the indexed draw compiles with */
export const meshletIndexedBits: readonly ShaderBit[] = [meshletIndexedVertexBit];
