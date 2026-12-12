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
      fetch: /* glsl */ `int voxelPage = int(texelFetch(uVoxelVisible, voxelTexel(gl_InstanceID / VOXEL_PAGE_QUADS), 0).r);
  uvec2 voxelHeader = texelFetch(uVoxelHeaders, voxelTexel(voxelPage), 0).rg;
  int voxelQuadInPage = gl_InstanceID % VOXEL_PAGE_QUADS;
  uvec2 voxelQuad = texelFetch(uVoxelQuads, voxelTexel(voxelPage * VOXEL_PAGE_QUADS + voxelQuadInPage), 0).rg;
  int voxelFace = int((voxelHeader.x >> 26u) & 7u);
  uvec3 voxelChunk = uvec3(voxelHeader.x & 1023u, (voxelHeader.x >> 10u) & 63u, (voxelHeader.x >> 16u) & 1023u);
  int voxelRow = int(voxelHeader.y & 255u) * VOXEL_ROW_VEC4S;
  float voxelLive = voxelQuadInPage < int((voxelHeader.y >> 8u) & 255u) ? 1.0 : 0.0;
  uvec3 voxelInChunk = uvec3(voxelQuad.x & 31u, (voxelQuad.x >> 5u) & 31u, (voxelQuad.x >> 10u) & 31u);
  vec3 voxelCell = vec3(voxelChunk * uint(VOXEL_CHUNK) + voxelInChunk);
  vec2 voxelSize = vec2(float(((voxelQuad.x >> 15u) & 31u) + 1u), float(((voxelQuad.x >> 20u) & 31u) + 1u));
  uint voxelCorner = (uint(aCorner) + ((voxelQuad.x >> 25u) & 1u)) & 3u;
  vec2 voxelAcross = vec2(voxelCorner == 1u || voxelCorner == 2u ? 1.0 : 0.0, voxelCorner >= 2u ? 1.0 : 0.0);
  vec3 voxelNormal = VOXEL_NORMAL[voxelFace];
  vec3 voxelCornerInBlocks = voxelCell + max(voxelNormal, vec3(0.0))
    + VOXEL_FIRST[voxelFace] * (voxelAcross.x * voxelSize.x) + VOXEL_SECOND[voxelFace] * (voxelAcross.y * voxelSize.y);
  float voxelOcclusion = mix(1.0, VOXEL_OCCLUSION[int((voxelQuad.y >> (24u + voxelCorner * 2u)) & 3u)], uVoxelParams.x);
  vec3 voxelRgb = vec3(
    float((voxelQuad.y >> 16u) & 255u),
    float((voxelQuad.y >> 8u) & 255u),
    float(voxelQuad.y & 255u)
  ) / 255.0;
  vec3 voxelTintOfChunk = mix(vec3(1.0), voxelChunkTint(voxelChunk), uVoxelParams.y);
  vec3 voxelTint = voxelLinear(voxelRgb) * voxelOcclusion * voxelTintOfChunk;
  vec3 voxelBlock = voxelCornerInBlocks - voxelNormal * 0.5;

  position = vec4(voxelCornerInBlocks * voxelLive, 1.0);
  normal = voxelNormal;
  modelMatrix = mat4(
    texelFetch(uVoxelVolumes, ivec2(voxelRow, 0), 0),
    texelFetch(uVoxelVolumes, ivec2(voxelRow + 1, 0), 0),
    texelFetch(uVoxelVolumes, ivec2(voxelRow + 2, 0), 0),
    texelFetch(uVoxelVolumes, ivec2(voxelRow + 3, 0), 0)
  );`,
      // As on WebGPU: normals turn by the inverse's transpose, whose columns are the inverse's rows.
      afterTransform: /* glsl */ `worldNormal = normalize(mat3(
    texelFetch(uVoxelVolumes, ivec2(voxelRow + 5, 0), 0).xyz,
    texelFetch(uVoxelVolumes, ivec2(voxelRow + 6, 0), 0).xyz,
    texelFetch(uVoxelVolumes, ivec2(voxelRow + 7, 0), 0).xyz
  ) * normal);`,
    },
  },
};
