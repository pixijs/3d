/**
 * The WebGPU cull: one thread per page, which keeps the page when its chunk is in the frustum and its face direction
 * can face the camera
 *
 * A survivor claims 32 instances of the camera's indirect draw with `atomicAdd` and writes its page number at the
 * slot it claimed, so the vertex stage finds page `i / 32` at slot `i / 32`. `VoxelDrawGl` runs the same test on the
 * CPU.
 */

import { VOXEL_FACES_WGSL } from './voxelFaces';

/** Threads per workgroup */
export const CULL_WORKGROUP = 64;
/** Bytes of the cull's uniforms: six planes, the eye and the page count, a `vec4` each */
export const CULL_UNIFORM_BYTES = 128;

export const VOXEL_CULL_WGSL = /* wgsl */ `
${VOXEL_FACES_WGSL}

struct VoxelDrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
};

struct VoxelCull {
  planes: array<vec4<f32>, 6>,
  eye: vec4<f32>,
  pages: vec4<u32>,
};

@group(0) @binding(0) var<uniform> cull: VoxelCull;
@group(0) @binding(1) var<storage, read> headers: array<vec2<u32>>;
@group(0) @binding(2) var<storage, read> volumes: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> drawArgs: VoxelDrawArgs;
@group(0) @binding(4) var<storage, read_write> visiblePages: array<u32>;

@compute @workgroup_size(${CULL_WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let page = id.x;
  if (page >= cull.pages.x) { return; }

  let header = headers[page];
  if (((header.y >> 8u) & 255u) == 0u) { return; }

  let row = (header.y & 255u) * VOXEL_ROW_VEC4S;
  // x: a chunk's bounding radius, y: the volume's visibility, z: half a chunk's side, all in world units.
  let extent = volumes[row + 4u];
  if (extent.y == 0.0) { return; }

  let m = mat4x4<f32>(volumes[row], volumes[row + 1u], volumes[row + 2u], volumes[row + 3u]);
  let chunk = vec3<f32>(f32(header.x & 1023u), f32((header.x >> 10u) & 63u), f32((header.x >> 16u) & 1023u));
  let centre = (m * vec4<f32>((chunk + 0.5) * f32(VOXEL_CHUNK), 1.0)).xyz;

  for (var p = 0u; p < 6u; p = p + 1u) {
    let plane = cull.planes[p];
    if (dot(plane.xyz, centre) + plane.w < -extent.x) { return; }
  }

  // Every face of this page points one way. When even the nearest of them faces away from the eye, none can show.
  let face = (header.x >> 26u) & 7u;
  let normal = normalize(mat3x3<f32>(m[0].xyz, m[1].xyz, m[2].xyz) * VOXEL_NORMAL[face]);
  let toEye = cull.eye.xyz - centre * cull.eye.w;
  if (dot(normal, toEye) < -extent.z * cull.eye.w) { return; }

  let slot = atomicAdd(&drawArgs.instanceCount, VOXEL_PAGE_QUADS) / VOXEL_PAGE_QUADS;
  visiblePages[slot] = page;
}
`;
