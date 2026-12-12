/**
 * The indexed draw's extra dispatches, which run after the cull in its compute pass and turn each pass's visible
 * list into an index buffer, so each material draws its meshlets as one indexed draw, as a mesh draws
 *
 * 1. `sizeIndices`, one thread. Each material's meshlets claim the next run of the index buffer while it has room;
 *    the rest stay in the visible list and draw the old way, so a camera that sees more than the buffer holds still
 *    draws everything. It writes both draws' args and the expand's workgroup count.
 * 2. One of two expands, a workgroup per meshlet in the index buffer. Each index is the mesh's row in the high 14
 *    bits and the vertex's number in the low 18, so the vertex stage reads both straight from it.
 *    - `expandFast` copies every triangle, a thread each, with no atomics: a meshlet's place is its number.
 *    - `expandCulled`, when `cull.flags.w` is set, first moves the meshlet's 64 vertices to the screen, a thread
 *      each, into memory the workgroup shares, so a vertex six triangles use is moved once. Then a thread per
 *      triangle drops what the rasterizer would: a triangle that faces away, sits off screen or covers no sample.
 *      The survivors keep their order and claim their place in the material's run with one `atomicAdd`.
 *
 * WebGPU binds at most 128 MiB of storage at once on pixi's device, so the buffer is written through two bindings,
 * the first 128 MiB and the rest, which holds 349,525 meshlets in the 256 MiB a buffer can take.
 */

import { MESHLET_CORNERS, MESHLET_STRIDE, MESHLET_TRIANGLES, MESHLET_VERTICES } from './buildMeshlets';
import { CULL_STRUCT } from './cullShader';
import { EXPAND_CULLED_WGSL } from './expandCulled';
import { MESH_ROW_SHIFT, MESHLET_MASK } from './meshletBits';

/**
 * Words a material's args take: `drawIndexedIndirect`'s five, whose index count the culled expand adds to, then
 * `drawIndirect`'s four for what didn't fit
 */
export const SPLIT_WORDS = 9;
/** Byte offset of the second draw's args within a material's */
export const OVERFLOW_OFFSET = 20;
/** Words after the materials' args: the buffer's room in meshlets, the meshlets that claimed it, its room in indices */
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
/** The meshlet's world to clip matrix, then each of its vertices in clip space and its number in the geometry */
var<workgroup> sharedMvp: mat4x4<f32>;
var<workgroup> sharedClip: array<vec4<f32>, ${MESHLET_VERTICES}>;
var<workgroup> sharedVert: array<u32, ${MESHLET_VERTICES}>;
/** A bit per triangle kept, then the two masks, the count kept and where the meshlet's indices start */
var<workgroup> maskLo: atomic<u32>;
var<workgroup> maskHi: atomic<u32>;
var<workgroup> keptInfo: vec4<u32>;
/** The meshlet's indices, gathered here so each thread writes the buffer side by side with the next */
var<workgroup> outIdx: array<u32, ${MESHLET_CORNERS}>;

@compute @workgroup_size(1)
fn sizeIndices() {
  let materials = arrayLength(&drawArgs);
  let tail = materials * SPLIT_WORDS;
  let room = splitsOut[tail];
  let cullTris = cull.flags.w != 0u;
  // A culled shadow map that draws every material at once claims every meshlet, past the room too: what the cull
  // leaves of them is far fewer indices. A meshlet whose survivors still find no room is left out.
  let oneDrawCull = cullTris && cull.flags.y == 1u;
  var claimed = 0u;
  for (var d = 0u; d < materials; d = d + 1u) {
    let args = drawArgs[d];
    let left = select(0u, room - claimed, claimed < room);
    let kept = select(min(args.y, left), args.y, oneDrawCull);
    let at = d * SPLIT_WORDS;
    splitsOut[at] = select(kept * CORNERS, 0u, cullTris);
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
  splitsOut[tail + 2u] = room * CORNERS;
  expandArgs = vec4<u32>(min(claimed, MAX_WORKGROUPS), 1u, 1u, 0u);
}

fn writeIndex(at: u32, index: u32) {
  let low = arrayLength(&indicesLow);
  if (at < low) { indicesLow[at] = index; } else { indicesHigh[at - low] = index; }
}

/** The run in the index buffer of a material's meshlets starts at its first index, in meshlets */
fn runStart(d: u32) -> u32 { return atomicLoad(&splits[d * SPLIT_WORDS + 2u]) / CORNERS; }

/** Meshlet k's material, the last whose run starts at or before k, that run's start, and its item */
fn findMeshlet(k: u32, materials: u32) -> vec3<u32> {
  if (cull.flags.y == 1u) { return vec3<u32>(0u, 0u, visible[drawArgs[0u].w + k]); }
  var d = 0u;
  while (d + 1u < materials && runStart(d + 1u) <= k) { d = d + 1u; }
  let start = runStart(d);
  return vec3<u32>(d, start, visible[drawArgs[d].w + k - start]);
}

@compute @workgroup_size(${MESHLET_TRIANGLES})
fn expandFast(@builtin(workgroup_id) group: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>,
              @builtin(local_invocation_index) lane: u32) {
  let materials = arrayLength(&drawArgs);
  if (lane == 0u) { claimedTotal = atomicLoad(&splits[materials * SPLIT_WORDS + 1u]); }
  let total = workgroupUniformLoad(&claimedTotal);
  for (var k = group.x; k < total; k = k + groups.x) {
    workgroupBarrier();
    // Lane 0 finds the meshlet for every lane: the run starts sit among atomics, a trip past the cache each.
    if (lane == 0u) { meshlet = findMeshlet(k, materials); }
    let found = workgroupUniformLoad(&meshlet);
    let high = (found.z >> MESH_ROW_SHIFT) << MESH_ROW_SHIFT;
    let base = (found.z & MESHLET_MASK) * MESHLET_STRIDE;
    let tri = meshletData[base + MESHLET_VERTICES + lane];
    let o = lane * 3u;
    outIdx[o] = high | meshletData[base + (tri & 0xffu)];
    outIdx[o + 1u] = high | meshletData[base + ((tri >> 8u) & 0xffu)];
    outIdx[o + 2u] = high | meshletData[base + ((tri >> 16u) & 0xffu)];
    workgroupBarrier();
    let baseOut = k * CORNERS;
    writeIndex(baseOut + lane, outIdx[lane]);
    writeIndex(baseOut + 64u + lane, outIdx[64u + lane]);
    writeIndex(baseOut + 128u + lane, outIdx[128u + lane]);
  }
}

${EXPAND_CULLED_WGSL}
`;

/** The three pipelines, of which a cull runs the first and one expand, and their two layouts */
export interface IndexPipelines {
  sizeIndices: GPUComputePipeline;
  expandFast: GPUComputePipeline;
  expandCulled: GPUComputePipeline;
  /** Group 0 of `sizeIndices`: the draw args, read; the split args and the expand's args, written; the cull's inputs */
  size: GPUBindGroupLayout;
  /**
   * Group 0 of both expands: the draw args; the cull's inputs; the split args, whose index counts the culled expand
   * adds to; the visible list, the meshlets, the mesh rows and the vertices; then the index buffer's two halves
   */
  expand: GPUBindGroupLayout;
}

export function createIndexPipelines(device: GPUDevice): IndexPipelines {
  const module = device.createShaderModule({ code: INDEX_WGSL, label: 'meshlet_index' });
  const read: GPUBufferBindingType = 'read-only-storage';
  const layout = (bindings: number[], types: GPUBufferBindingType[]) =>
    device.createBindGroupLayout({
      entries: types.map((type, i) => ({ binding: bindings[i], visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
    });
  const size = layout([0, 1, 2, 3], [read, 'storage', 'storage', 'uniform']);
  const expand = layout(
    [0, 3, 4, 5, 6, 7, 8, 9, 10],
    [read, 'uniform', 'storage', read, read, read, read, 'storage', 'storage'],
  );
  const pipeline = (group: GPUBindGroupLayout, entryPoint: string) =>
    device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [group] }),
      compute: { module, entryPoint },
      label: `meshlet_${entryPoint}`,
    });

  return {
    sizeIndices: pipeline(size, 'sizeIndices'),
    expandFast: pipeline(expand, 'expandFast'),
    expandCulled: pipeline(expand, 'expandCulled'),
    size,
    expand,
  };
}
