/**
 * The indexed draw's WGSL: extra dispatches that run after the cull in its compute pass and turn each pass's visible
 * list into an index buffer, so each material draws its meshlets as one indexed draw, as a mesh draws.
 * `indexPipelines.ts` makes their pipelines and bind groups
 *
 * 1. `sizeIndices`, one thread. Each material's meshlets claim the next run of the index buffer while it has room;
 *    the rest stay in the visible list and draw an instance each, so a camera that sees more than the buffer holds
 *    still draws everything. It writes both draws' args and the expand's workgroup count.
 * 2. One of two expands, a workgroup per meshlet in the index buffer. Each index is the meshlet's place in the
 *    visible list in the high 26 bits and the vertex's slot in the meshlet in the low 6, so the vertex stage finds
 *    the mesh's row and the vertex through the list, however many meshes and vertices there are.
 *    - `expandFast` copies every triangle, a thread each, with no atomics: a meshlet's place is its number.
 *    - `expandCulled`, when `cull.flags.w` is set, first moves the meshlet's 64 vertices to the screen, a thread
 *      each, into memory the workgroup shares, so a vertex six triangles use is moved once. Then a thread per
 *      triangle drops what the rasterizer would: a triangle that faces away, sits off screen or covers no sample.
 *      The survivors keep their order and claim their place in the material's run with one `atomicAdd`.
 *
 * WebGPU binds at most 128 MiB of storage at once on pixi's device, so the buffer is written through two bindings,
 * the first 128 MiB and the rest, which holds 349,525 meshlets in the 256 MiB a buffer can take.
 */

import { CULL_STRUCT } from './cullShader';
import { EXPAND_CULLED_WGSL } from './expandCulled';
import { MESHLET_CORNERS, MESHLET_STRIDE, MESHLET_TRIANGLES, MESHLET_VERTICES, SLOT_SHIFT } from './meshletLayout';

/**
 * Words a material's args take: `drawIndexedIndirect`'s five, whose index count the culled expand adds to, then
 * `drawIndirect`'s four for what didn't fit
 */
export const SPLIT_WORDS = 9;
/** Byte offset of the second draw's args within a material's */
export const OVERFLOW_OFFSET = 20;
/** Words after the materials' args: the buffer's room in meshlets, then the meshlets that claimed it */
export const SPLIT_TAIL_WORDS = 2;
/** Bytes of the expand's three workgroup counts */
export const EXPAND_ARGS_BYTES = 16;
/** Workgroups a dispatch can take along one axis; the expand's workgroups loop over the rest */
const MAX_WORKGROUPS = 65535;

export const INDEX_WGSL = /* wgsl */ `
const SLOT_SHIFT: u32 = ${SLOT_SHIFT}u;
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
@group(0) @binding(5) var<storage, read> visible: array<vec2<u32>>;
@group(0) @binding(6) var<storage, read> meshletData: array<u32>;
@group(0) @binding(7) var<storage, read> meshes: array<MeshRow>;
@group(0) @binding(8) var<storage, read> vertices: array<vec4<f32>>;
@group(0) @binding(9) var<storage, read_write> indicesLow: array<u32>;
@group(0) @binding(10) var<storage, read_write> indicesHigh: array<u32>;

var<workgroup> claimedTotal: u32;
/** The meshlet's material, the start of that material's run in meshlets, and its place in the visible list */
var<workgroup> meshlet: vec3<u32>;
/** The meshlet's world to clip matrix, then each of its vertices in clip space */
var<workgroup> sharedMvp: mat4x4<f32>;
/** 1 when the meshlet's mesh shows both faces, so the expand keeps its triangles that face away */
var<workgroup> sharedBothFaces: u32;
var<workgroup> sharedClip: array<vec4<f32>, ${MESHLET_VERTICES}>;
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
  var claimed = 0u;
  for (var d = 0u; d < materials; d = d + 1u) {
    let args = drawArgs[d];
    // Each claims room for all its triangles, so whatever the culled expand keeps of them fits.
    let kept = min(args.y, room - claimed);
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
  expandArgs = vec4<u32>(min(claimed, MAX_WORKGROUPS), 1u, 1u, 0u);
}

fn writeIndex(at: u32, index: u32) {
  let low = arrayLength(&indicesLow);
  if (at < low) { indicesLow[at] = index; } else { indicesHigh[at - low] = index; }
}

/** The run in the index buffer of a material's meshlets starts at its first index, in meshlets */
fn runStart(d: u32) -> u32 { return atomicLoad(&splits[d * SPLIT_WORDS + 2u]) / CORNERS; }

/**
 * Meshlet k's material, the last whose run starts at or before k, that run's start, and its place in the list. The
 * runs start in order, so halving finds it in a few reads however many materials there are
 */
fn findMeshlet(k: u32, materials: u32) -> vec3<u32> {
  if (cull.flags.y == 1u) { return vec3<u32>(0u, 0u, drawArgs[0u].w + k); }
  var d = 0u;
  var past = materials;
  while (d + 1u < past) {
    let middle = (d + past) / 2u;
    if (runStart(middle) <= k) { d = middle; } else { past = middle; }
  }
  let start = runStart(d);
  return vec3<u32>(d, start, drawArgs[d].w + k - start);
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
    let high = found.z << SLOT_SHIFT;
    let tri = meshletData[visible[found.z].y * MESHLET_STRIDE + MESHLET_VERTICES + lane];
    let o = lane * 3u;
    outIdx[o] = high | (tri & 0xffu);
    outIdx[o + 1u] = high | ((tri >> 8u) & 0xffu);
    outIdx[o + 2u] = high | ((tri >> 16u) & 0xffu);
    workgroupBarrier();
    let baseOut = k * CORNERS;
    writeIndex(baseOut + lane, outIdx[lane]);
    writeIndex(baseOut + 64u + lane, outIdx[64u + lane]);
    writeIndex(baseOut + 128u + lane, outIdx[128u + lane]);
  }
}

${EXPAND_CULLED_WGSL}
`;
