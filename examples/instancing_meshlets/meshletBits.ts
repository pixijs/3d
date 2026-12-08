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
 * The pipe's group holds four storage buffers, all read here: the camera's visible list, a row a mesh, the corners of
 * every meshlet and the vertices of every geometry. The `normalScale` lines are the mesh pipe's, so a stone scaled
 * more one way than another is lit the same on both pipes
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
      source: /* wgsl */ `@vertex
fn mainVertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) slot: u32) -> VertexOutput {
  var output: VertexOutput;

  let item = uMeshletVisible[slot];
  let meshRow = uMeshletMeshes[item >> MESH_ROW_SHIFT];
  let stored = uMeshletVertices[uMeshletCorners[(item & MESHLET_MASK) * MESHLET_CORNERS + corner]];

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
}`,
    },
  },
};

/** What `compileMaterialShader` takes as the pipe's bits */
export const meshletBits: readonly ShaderBit[] = [meshletVertexBit];
