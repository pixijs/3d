/**
 * The WGSL vertex stage: one instance per quad of a visible page, four corners built from the quad's two words
 *
 * The vertex stage owns no vertices. Instance `i` is quad `i % 32` of the `i / 32`th page in the camera's visible list;
 * the page's header names its chunk, face direction and volume, and the quad its block, size, colour and corner
 * shading. It sets the locals the material's bits read (`position` in blocks, `normal`, `modelMatrix` from the
 * volume's row) and two of its own, `voxelTint` and `voxelBlock`, which `voxelColorBit` passes on to the fragment.
 */

import type { ShaderBit } from '@pixi/3d';

import { VOXEL_FACES_WGSL } from './voxelFaces';

/** Shared with the WebGL bit and the CPU: `x` corner shading 0 to 1, `y` chunk tint 0 or 1 */
export const voxelUniforms = { uVoxelParams: 'vec4<f32>' } as const;

/**
 * How much light each corner shade lets through, 0 a closed corner and 3 an open one. Both shaders index this table,
 * and the bench's mesh variant bakes it into its vertex colours, so the two shade the same.
 */
export const OCCLUSION = [0.42, 0.62, 0.82, 1];

/** The table as shader literals, which both languages want with a decimal point */
export const OCCLUSION_LITERALS = OCCLUSION.map((value) => value.toFixed(2)).join(', ');

const VOXEL_WGSL = /* wgsl */ `
${VOXEL_FACES_WGSL}
var<private> VOXEL_OCCLUSION: array<f32, 4> = array<f32, 4>(${OCCLUSION_LITERALS});

fn voxelLinear(color: vec3<f32>) -> vec3<f32> {
  return select(pow((color + 0.055) / 1.055, vec3<f32>(2.4)), color / 12.92, color <= vec3<f32>(0.04045));
}

fn voxelChunkTint(chunk: vec3<u32>) -> vec3<f32> {
  let h = fract(sin(dot(vec3<f32>(chunk), vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
  return 0.55 + 0.45 * cos(6.2832 * (h + vec3<f32>(0.0, 0.33, 0.67)));
}
`;

export const voxelBitGpu: ShaderBit = {
  name: 'voxelPipe',
  attributes: { aCorner: 'float32' },
  bindings: {
    pipe: {
      ...voxelUniforms,
      uVoxelQuads: { type: 'storage<vec2<u32>>', visibility: 'vertex' },
      uVoxelHeaders: { type: 'storage<vec2<u32>>', visibility: 'vertex' },
      uVoxelVolumes: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
      uVoxelVisible: { type: 'storage<u32>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      header: VOXEL_WGSL,
      source: /* wgsl */ `@vertex
fn mainVertex(input: VertexInput, @builtin(instance_index) slot: u32) -> VertexOutput {
  var output: VertexOutput;

  let page = uVoxelVisible[slot / VOXEL_PAGE_QUADS];
  let header = uVoxelHeaders[page];
  let quadInPage = slot % VOXEL_PAGE_QUADS;
  let quad = uVoxelQuads[page * VOXEL_PAGE_QUADS + quadInPage];
  let face = (header.x >> 26u) & 7u;
  let chunk = vec3<u32>(header.x & 1023u, (header.x >> 10u) & 63u, (header.x >> 16u) & 1023u);
  let row = (header.y & 255u) * VOXEL_ROW_VEC4S;
  // An instance past the page's quads in use collapses to a point, which draws nothing.
  let live = select(0.0, 1.0, quadInPage < ((header.y >> 8u) & 255u));
  let inChunk = vec3<u32>(quad.x & 31u, (quad.x >> 5u) & 31u, (quad.x >> 10u) & 31u);
  let block = vec3<f32>(chunk * VOXEL_CHUNK + inChunk);
  let size = vec2<f32>(f32(((quad.x >> 15u) & 31u) + 1u), f32(((quad.x >> 20u) & 31u) + 1u));
  // The flip bit turns the corner order one step, which moves the quad's diagonal and keeps its winding.
  let corner = (u32(input.aCorner) + ((quad.x >> 25u) & 1u)) & 3u;
  let across = vec2<f32>(select(0.0, 1.0, corner == 1u || corner == 2u), select(0.0, 1.0, corner >= 2u));
  let faceNormal = VOXEL_NORMAL[face];
  let cornerInBlocks = block + max(faceNormal, vec3<f32>(0.0))
    + VOXEL_FIRST[face] * (across.x * size.x) + VOXEL_SECOND[face] * (across.y * size.y);
  let occlusion = mix(1.0, VOXEL_OCCLUSION[(quad.y >> (24u + corner * 2u)) & 3u], pipe.uVoxelParams.x);
  let rgb = vec3<f32>(f32((quad.y >> 16u) & 255u), f32((quad.y >> 8u) & 255u), f32(quad.y & 255u)) / 255.0;
  let chunkTint = mix(vec3<f32>(1.0), voxelChunkTint(chunk), pipe.uVoxelParams.y);
  let voxelTint = voxelLinear(rgb) * occlusion * chunkTint;
  let voxelBlock = cornerInBlocks - faceNormal * 0.5;

  var position = vec4<f32>(cornerInBlocks * live, 1.0);
  var normal = faceNormal;
  var tangent = vec3<f32>(0.0);
  var uv = vec2<f32>(0.0);
  var modelMatrix = mat4x4<f32>(
    uVoxelVolumes[row],
    uVoxelVolumes[row + 1u],
    uVoxelVolumes[row + 2u],
    uVoxelVolumes[row + 3u]
  );

  {{vertexInput}}

  {{vertexBeforeTransform}}

  var worldPosition = modelMatrix * position;
  let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
  // Normals turn by the inverse's transpose, whose columns are the inverse's rows, so a stretched volume still lights
  // right; normalised, as the block size in the matrix leaves them short.
  let normalMatrix = mat3x3<f32>(uVoxelVolumes[row + 5u].xyz, uVoxelVolumes[row + 6u].xyz, uVoxelVolumes[row + 7u].xyz);
  var worldNormal = normalize(normalMatrix * normal);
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
