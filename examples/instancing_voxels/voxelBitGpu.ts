/**
 * The WGSL vertex fetch: one instance per quad of a visible page, four corners built from the quad's two words
 *
 * The pipe owns no vertices. Instance `i` is quad `i % 32` of the `i / 32`th page in the pass's visible list; the
 * page's header names its chunk, face direction and volume, and the quad its block, size, colour and corner shading.
 * The fetch sets the locals the engine's vertex stage goes on from (`position` in blocks, `normal`, `modelMatrix` from
 * the volume's row) and two of its own, `voxelTint` and `voxelBlock`, which `voxelColorBit` passes on to the fragment.
 * After the transform, it turns the normal by the volume's inverse.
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
      fetch: /* wgsl */ `let voxelPage = uVoxelVisible[instanceIndex / VOXEL_PAGE_QUADS];
  let voxelHeader = uVoxelHeaders[voxelPage];
  let voxelQuadInPage = instanceIndex % VOXEL_PAGE_QUADS;
  let voxelQuad = uVoxelQuads[voxelPage * VOXEL_PAGE_QUADS + voxelQuadInPage];
  let voxelFace = (voxelHeader.x >> 26u) & 7u;
  let voxelChunk = vec3<u32>(voxelHeader.x & 1023u, (voxelHeader.x >> 10u) & 63u, (voxelHeader.x >> 16u) & 1023u);
  let voxelRow = (voxelHeader.y & 255u) * VOXEL_ROW_VEC4S;
  // An instance past the page's quads in use collapses to a point, which draws nothing.
  let voxelLive = select(0.0, 1.0, voxelQuadInPage < ((voxelHeader.y >> 8u) & 255u));
  let voxelInChunk = vec3<u32>(voxelQuad.x & 31u, (voxelQuad.x >> 5u) & 31u, (voxelQuad.x >> 10u) & 31u);
  let voxelCell = vec3<f32>(voxelChunk * VOXEL_CHUNK + voxelInChunk);
  let voxelSize = vec2<f32>(f32(((voxelQuad.x >> 15u) & 31u) + 1u), f32(((voxelQuad.x >> 20u) & 31u) + 1u));
  // The flip bit turns the corner order one step, which moves the quad's diagonal and keeps its winding.
  let voxelCorner = (u32(input.aCorner) + ((voxelQuad.x >> 25u) & 1u)) & 3u;
  let voxelAcross = vec2<f32>(
    select(0.0, 1.0, voxelCorner == 1u || voxelCorner == 2u),
    select(0.0, 1.0, voxelCorner >= 2u)
  );
  let voxelNormal = VOXEL_NORMAL[voxelFace];
  let voxelCornerInBlocks = voxelCell + max(voxelNormal, vec3<f32>(0.0))
    + VOXEL_FIRST[voxelFace] * (voxelAcross.x * voxelSize.x) + VOXEL_SECOND[voxelFace] * (voxelAcross.y * voxelSize.y);
  let voxelOcclusion = mix(1.0, VOXEL_OCCLUSION[(voxelQuad.y >> (24u + voxelCorner * 2u)) & 3u], pipe.uVoxelParams.x);
  let voxelRgb = vec3<f32>(
    f32((voxelQuad.y >> 16u) & 255u),
    f32((voxelQuad.y >> 8u) & 255u),
    f32(voxelQuad.y & 255u)
  ) / 255.0;
  let voxelTintOfChunk = mix(vec3<f32>(1.0), voxelChunkTint(voxelChunk), pipe.uVoxelParams.y);
  let voxelTint = voxelLinear(voxelRgb) * voxelOcclusion * voxelTintOfChunk;
  let voxelBlock = voxelCornerInBlocks - voxelNormal * 0.5;

  position = vec4<f32>(voxelCornerInBlocks * voxelLive, 1.0);
  normal = voxelNormal;
  modelMatrix = mat4x4<f32>(
    uVoxelVolumes[voxelRow],
    uVoxelVolumes[voxelRow + 1u],
    uVoxelVolumes[voxelRow + 2u],
    uVoxelVolumes[voxelRow + 3u]
  );`,
      // Normals turn by the inverse's transpose, whose columns are the inverse's rows. The engine's own normal is
      // right for a turn and a scale along the volume's axes, but not for a volume whose scaled parent turns it.
      afterTransform: /* wgsl */ `worldNormal = normalize(mat3x3<f32>(
    uVoxelVolumes[voxelRow + 5u].xyz,
    uVoxelVolumes[voxelRow + 6u].xyz,
    uVoxelVolumes[voxelRow + 7u].xyz
  ) * normal);`,
    },
  },
};
