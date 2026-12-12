/**
 * The indexed draw's two extra dispatches, which run after the cull in its compute pass and turn each pass's
 * visible list into an index buffer, so each material draws its meshlets as one indexed draw, as a mesh draws
 *
 * 1. `sizeIndices`, one thread. Each material's meshlets claim the next run of the index buffer while it has room;
 *    the rest stay in the visible list and draw the old way, so a camera that sees more than the buffer holds still
 *    draws everything. It writes both draws' args and the expand's workgroup count.
 * 2. `expandMeshlets`, a workgroup per meshlet in the index buffer, a thread per triangle. Each corner becomes the
 *    mesh's row in the high 14 bits and the vertex's number in the low 18, so the vertex stage reads the row and the
 *    vertex straight from the index, and a vertex shared by two corners is one index. With `cull.flags.w` set, a
 *    triangle that faces away from the eye, or along an orthographic camera's way of looking, is left out, as the
 *    rasterizer would drop it; the meshlet's survivors claim their place in its material's run with one `atomicAdd`.
 *
 * WebGPU binds at most 128 MiB of storage at once on pixi's device, so the buffer is written through two bindings,
 * the first 128 MiB and the rest, which holds 349,525 meshlets in the 256 MiB a buffer can take.
 */

import { MESHLET_CORNERS, MESHLET_STRIDE, MESHLET_TRIANGLES, MESHLET_VERTICES } from './buildMeshlets';
import { CULL_STRUCT } from './cullShader';
import { MESH_ROW_SHIFT, MESHLET_MASK } from './meshletBits';

/**
 * Words a material's args take: `drawIndexedIndirect`'s five, whose index count the expand adds to, then
 * `drawIndirect`'s four for what didn't fit
 */
export const SPLIT_WORDS = 9;
/** Byte offset of the second draw's args within a material's */
export const OVERFLOW_OFFSET = 20;
/** Words after the materials' args: the buffer's room in meshlets, then the meshlets that claimed it */
export const SPLIT_TAIL_WORDS = 4;
/** Bytes of the expand's three workgroup counts */
export const EXPAND_ARGS_BYTES = 16;
/** Workgroups a dispatch can take along one axis; the expand's workgroups loop over the rest */
const MAX_WORKGROUPS = 65535;

const INDEX_WGSL = /* wgsl */ `
const MESH_ROW_SHIFT: u32 = ${MESH_ROW_SHIFT}u;
const MESHLET_MASK: u32 = ${MESHLET_MASK}u;
const CORNERS: u32 = ${MESHLET_CORNERS}u;
const MESHLET_STRIDE: u32 = ${MESHLET_STRIDE}u;
const MESHLET_VERTICES: u32 = ${MESHLET_VERTICES}u;
const SPLIT_WORDS: u32 = ${SPLIT_WORDS}u;
const MAX_WORKGROUPS: u32 = ${MAX_WORKGROUPS}u;

${CULL_STRUCT}
struct MeshRow { world: mat4x4<f32>, info: vec4<f32> };

/** The cull's draw args: vertex count, instance count, first vertex, first instance, a vec4 per material */
@group(0) @binding(0) var<storage, read> drawArgs: array<vec4<u32>>;
@group(0) @binding(1) var<storage, read_write> splitsOut: array<u32>;
@group(0) @binding(2) var<storage, read_write> expandArgs: vec4<u32>;

@group(0) @binding(3) var<uniform> cull: Cull;
@group(0) @binding(4) var<storage, read_write> splits: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> visible: array<u32>;
@group(0) @binding(6) var<storage, read> meshletData: array<u32>;
@group(0) @binding(7) var<storage, read> meshes: array<MeshRow>;
@group(0) @binding(8) var<storage, read> vertices: array<vec4<f32>>;
@group(0) @binding(9) var<storage, read_write> indicesLow: array<u32>;
@group(0) @binding(10) var<storage, read_write> indicesHigh: array<u32>;

var<workgroup> claimedTotal: u32;
/** The meshlet's material, the start of that material's run in meshlets, and its item in the visible list */
var<workgroup> meshlet: vec3<u32>;
var<workgroup> keptCount: atomic<u32>;
var<workgroup> keptBase: u32;

@compute @workgroup_size(1)
fn sizeIndices() {
  let materials = arrayLength(&drawArgs);
  let tail = materials * SPLIT_WORDS;
  let room = splitsOut[tail];
  var claimed = 0u;

  for (var d = 0u; d < materials; d = d + 1u) {
    let args = drawArgs[d];
    let kept = min(args.y, room - claimed);
    let at = d * SPLIT_WORDS;

    splitsOut[at] = 0u;
    splitsOut[at + 1u] = 1u;
    splitsOut[at + 2u] = claimed * CORNERS;
    splitsOut[at + 3u] = 0u;
    splitsOut[at + 4u] = 0u;
    splitsOut[at + 5u] = CORNERS;
    splitsOut[at + 6u] = args.y - kept;
    splitsOut[at + 7u] = 0u;
    splitsOut[at + 8u] = args.w + kept;
    claimed += kept;
  }
  splitsOut[tail + 1u] = claimed;
  expandArgs = vec4<u32>(min(claimed, MAX_WORKGROUPS), 1u, 1u, 0u);
}

fn writeIndex(at: u32, index: u32) {
  let low = arrayLength(&indicesLow);
  if (at < low) { indicesLow[at] = index; } else { indicesHigh[at - low] = index; }
}

/** The meshlet's run in the index buffer starts at its material's first index, in meshlets */
fn runStart(d: u32) -> u32 {
  return atomicLoad(&splits[d * SPLIT_WORDS + 2u]) / CORNERS;
}

/** Whether the triangle shows its front to the camera, with the corners moved into the world */
fn facesCamera(world: mat4x4<f32>, a: u32, b: u32, c: u32) -> bool {
  let p0 = (world * vec4<f32>(vertices[a].xyz, 1.0)).xyz;
  let p1 = (world * vec4<f32>(vertices[b].xyz, 1.0)).xyz;
  let p2 = (world * vec4<f32>(vertices[c].xyz, 1.0)).xyz;
  let toCamera = select(cull.eye.xyz - p0, -cull.eye.xyz, cull.flags.w == 2u);
  return dot(cross(p1 - p0, p2 - p0), toCamera) > 0.0;
}

@compute @workgroup_size(${MESHLET_TRIANGLES})
fn expandMeshlets(@builtin(workgroup_id) group: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>,
                  @builtin(local_invocation_index) lane: u32) {
  let materials = arrayLength(&drawArgs);

  // Read through the workgroup, so the loop holding the barriers is uniform.
  if (lane == 0u) { claimedTotal = atomicLoad(&splits[materials * SPLIT_WORDS + 1u]); }
  let total = workgroupUniformLoad(&claimedTotal);

  for (var k = group.x; k < total; k = k + groups.x) {
    // Lane 0 finds the material whose run holds k, the last whose run starts at or before it, for every lane: the
    // run starts sit among atomics, and an atomic load is a trip past the cache.
    if (lane == 0u) {
      var d = 0u;
      while (d + 1u < materials && runStart(d + 1u) <= k) { d = d + 1u; }
      let start = runStart(d);

      meshlet = vec3<u32>(d, start, visible[drawArgs[d].w + k - start]);
      atomicStore(&keptCount, 0u);
    }
    let found = workgroupUniformLoad(&meshlet);
    let row = found.z >> MESH_ROW_SHIFT;
    let base = (found.z & MESHLET_MASK) * MESHLET_STRIDE;
    let tri = meshletData[base + MESHLET_VERTICES + lane];
    let live = (tri >> 24u) != 0u;
    let a = meshletData[base + (tri & 0xffu)];
    let b = meshletData[base + ((tri >> 8u) & 0xffu)];
    let c = meshletData[base + ((tri >> 16u) & 0xffu)];
    let keep = live && (cull.flags.w == 0u || facesCamera(meshes[row].world, a, b, c));

    var slot = 0u;
    if (keep) { slot = atomicAdd(&keptCount, 1u); }
    workgroupBarrier();
    if (lane == 0u) { keptBase = atomicAdd(&splits[found.x * SPLIT_WORDS], atomicLoad(&keptCount) * 3u); }

    let at = found.y * CORNERS + workgroupUniformLoad(&keptBase) + slot * 3u;
    let high = row << MESH_ROW_SHIFT;

    if (keep) {
      writeIndex(at, high | a);
      writeIndex(at + 1u, high | b);
      writeIndex(at + 2u, high | c);
    }
  }
}
`;

/** The two pipelines, each with its own layout: the second's workgroup count is what the first writes */
export interface IndexPipelines {
  sizeIndices: GPUComputePipeline;
  expandMeshlets: GPUComputePipeline;
  /** Group 0 of `sizeIndices`: the draw args, read, then the split args and the expand's args, written */
  size: GPUBindGroupLayout;
  /**
   * Group 0 of `expandMeshlets`: the draw args; the cull's inputs; the split args, whose index counts it adds to; the
   * visible list, the corners, the mesh rows and the vertices; then the index buffer's two halves, written
   */
  expand: GPUBindGroupLayout;
}

export function createIndexPipelines(device: GPUDevice): IndexPipelines {
  const module = device.createShaderModule({ code: INDEX_WGSL, label: 'meshlet_index' });
  const layout = (types: [number, GPUBufferBindingType][]) =>
    device.createBindGroupLayout({
      entries: types.map(([binding, type]) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
    });
  const size = layout([
    [0, 'read-only-storage'],
    [1, 'storage'],
    [2, 'storage'],
  ]);
  const expand = layout([
    [0, 'read-only-storage'],
    [3, 'uniform'],
    [4, 'storage'],
    [5, 'read-only-storage'],
    [6, 'read-only-storage'],
    [7, 'read-only-storage'],
    [8, 'read-only-storage'],
    [9, 'storage'],
    [10, 'storage'],
  ]);
  const pipeline = (group: GPUBindGroupLayout, entryPoint: string) =>
    device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [group] }),
      compute: { module, entryPoint },
      label: `meshlet_${entryPoint}`,
    });

  return {
    sizeIndices: pipeline(size, 'sizeIndices'),
    expandMeshlets: pipeline(expand, 'expandMeshlets'),
    size,
    expand,
  };
}
