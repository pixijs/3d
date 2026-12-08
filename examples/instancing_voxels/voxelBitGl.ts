/**
 * The GLSL twin of `voxelBitGpu`: the same vertex stage, reading data textures with `texelFetch` where WebGPU reads
 * storage buffers
 *
 * WebGL has no storage buffers, so the quads, the page headers and the visible list are integer textures, and the
 * volume rows a float one. Each is a flat list laid out in rows of `GL_TEXTURE_WIDTH` texels.
 */

import type { ShaderBit } from '@pixi/3d';

import { OCCLUSION_LITERALS, voxelUniforms } from './voxelBitGpu';
import { VOXEL_FACES_GLSL } from './voxelFaces';

/** Texels per row of the quad, header and visible list textures; the page store's capacity is a multiple of it */
export const GL_TEXTURE_WIDTH = 1024;

const VOXEL_GLSL = /* glsl */ `
${VOXEL_FACES_GLSL}
const float VOXEL_OCCLUSION[4] = float[4](${OCCLUSION_LITERALS});
const int VOXEL_TEXTURE_WIDTH = ${GL_TEXTURE_WIDTH};

ivec2 voxelTexel(int index) {
  return ivec2(index % VOXEL_TEXTURE_WIDTH, index / VOXEL_TEXTURE_WIDTH);
}

vec3 voxelLinear(vec3 color) {
  return mix(pow((color + 0.055) / 1.055, vec3(2.4)), color / 12.92, vec3(lessThanEqual(color, vec3(0.04045))));
}

vec3 voxelChunkTint(uvec3 chunk) {
  float h = fract(sin(dot(vec3(chunk), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  return 0.55 + 0.45 * cos(6.2832 * (h + vec3(0.0, 0.33, 0.67)));
}
`;

export const voxelBitGl: ShaderBit = {
  name: 'voxelPipeGl',
  attributes: { aCorner: 'float32' },
  bindings: {
    pipe: {
      ...voxelUniforms,
      uVoxelQuads: 'texture_2d<u32>',
      uVoxelHeaders: 'texture_2d<u32>',
      uVoxelVolumes: 'texture_2d<f32>',
      uVoxelVisible: 'texture_2d<u32>',
    },
  },
  gl: {
    vertex: {
      header: VOXEL_GLSL,
      source: /* glsl */ `void main() {
  int visibleSlot = gl_InstanceID / VOXEL_PAGE_QUADS;
  int page = int(texelFetch(uVoxelVisible, voxelTexel(visibleSlot), 0).r);
  uvec2 header = texelFetch(uVoxelHeaders, voxelTexel(page), 0).rg;
  int quadInPage = gl_InstanceID % VOXEL_PAGE_QUADS;
  uvec2 quad = texelFetch(uVoxelQuads, voxelTexel(page * VOXEL_PAGE_QUADS + quadInPage), 0).rg;
  int face = int((header.x >> 26u) & 7u);
  uvec3 chunk = uvec3(header.x & 1023u, (header.x >> 10u) & 63u, (header.x >> 16u) & 1023u);
  int row = int(header.y & 255u) * VOXEL_ROW_VEC4S;
  float live = quadInPage < int((header.y >> 8u) & 255u) ? 1.0 : 0.0;
  uvec3 inChunk = uvec3(quad.x & 31u, (quad.x >> 5u) & 31u, (quad.x >> 10u) & 31u);
  vec3 block = vec3(chunk * uint(VOXEL_CHUNK) + inChunk);
  vec2 size = vec2(float(((quad.x >> 15u) & 31u) + 1u), float(((quad.x >> 20u) & 31u) + 1u));
  uint corner = (uint(aCorner) + ((quad.x >> 25u) & 1u)) & 3u;
  vec2 across = vec2(corner == 1u || corner == 2u ? 1.0 : 0.0, corner >= 2u ? 1.0 : 0.0);
  vec3 faceNormal = VOXEL_NORMAL[face];
  vec3 cornerInBlocks = block + max(faceNormal, vec3(0.0))
    + VOXEL_FIRST[face] * (across.x * size.x) + VOXEL_SECOND[face] * (across.y * size.y);
  float occlusion = mix(1.0, VOXEL_OCCLUSION[int((quad.y >> (24u + corner * 2u)) & 3u)], uVoxelParams.x);
  vec3 rgb = vec3(float((quad.y >> 16u) & 255u), float((quad.y >> 8u) & 255u), float(quad.y & 255u)) / 255.0;
  vec3 chunkTint = mix(vec3(1.0), voxelChunkTint(chunk), uVoxelParams.y);
  vec3 voxelTint = voxelLinear(rgb) * occlusion * chunkTint;
  vec3 voxelBlock = cornerInBlocks - faceNormal * 0.5;

  vec4 position = vec4(cornerInBlocks * live, 1.0);
  vec3 normal = faceNormal;
  vec3 tangent = vec3(0.0);
  vec2 uv = vec2(0.0);
  mat4 modelMatrix = mat4(
    texelFetch(uVoxelVolumes, ivec2(row, 0), 0),
    texelFetch(uVoxelVolumes, ivec2(row + 1, 0), 0),
    texelFetch(uVoxelVolumes, ivec2(row + 2, 0), 0),
    texelFetch(uVoxelVolumes, ivec2(row + 3, 0), 0)
  );

  {{input}}

  {{storeAccess}}

  {{beforeTransform}}

  vec4 worldPosition = modelMatrix * position;
  mat3 modelMatrix3 = mat3(modelMatrix);
  // Normals turn by the inverse's transpose, whose columns are the inverse's rows.
  mat3 normalMatrix = mat3(
    texelFetch(uVoxelVolumes, ivec2(row + 5, 0), 0).xyz,
    texelFetch(uVoxelVolumes, ivec2(row + 6, 0), 0).xyz,
    texelFetch(uVoxelVolumes, ivec2(row + 7, 0), 0).xyz
  );
  vec3 worldNormal = normalize(normalMatrix * normal);
  gl_Position = uViewProjectionMatrix * worldPosition;

  {{afterTransform}}

  {{end}}

  vPosition = worldPosition.xyz;
  vNormal = worldNormal;
  vUV = uv;
}`,
    },
  },
};
