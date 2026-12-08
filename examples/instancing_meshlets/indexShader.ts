/**
 * The indexed draw's two extra dispatches, which run after the cull in its compute pass and turn each camera's
 * visible list into an index buffer, so each material draws its meshlets as one indexed draw, as a mesh draws
 *
 * 1. `sizeIndices`, one thread. Each material's meshlets claim the next run of the index buffer while it has room;
 *    the rest stay in the visible list and draw the old way, so a camera that sees more than the buffer holds still
 *    draws everything. It writes both draws' args and the expand's workgroup count.
 * 2. `expandMeshlets`, a workgroup per meshlet in the index buffer, 64 threads writing its 192 corners side by side.
 *    Each corner becomes the mesh's row in the high 14 bits and the vertex's number in the low 18, so the vertex
 *    stage reads the row and the vertex straight from the index, and a vertex shared by two corners is one index.
 *
 * WebGPU binds at most 128 MiB of storage at once on pixi's device, so the buffer is written through two bindings,
 * the first 128 MiB and the rest, which holds 349,525 meshlets in the 256 MiB a buffer can take.
 */

import { MESHLET_CORNERS } from './buildMeshlets';
import { MESH_ROW_SHIFT, MESHLET_MASK } from './meshletBits';

/** Words a material's args take: `drawIndexedIndirect`'s five, then `drawIndirect`'s four for what didn't fit */
export const SPLIT_WORDS = 9;
/** Byte offset of the second draw's args within a material's */
export const OVERFLOW_OFFSET = 20;
/** Words after the materials' args: the expand's three workgroup counts, then the buffer's room in meshlets */
export const SPLIT_TAIL_WORDS = 4;
/** Workgroups a dispatch can take along one axis; the expand's workgroups loop over the rest */
const MAX_WORKGROUPS = 65535;

const INDEX_WGSL = /* wgsl */ `
const MESH_ROW_SHIFT: u32 = ${MESH_ROW_SHIFT}u;
const MESHLET_MASK: u32 = ${MESHLET_MASK}u;
const CORNERS: u32 = ${MESHLET_CORNERS}u;
const SPLIT_WORDS: u32 = ${SPLIT_WORDS}u;
const MAX_WORKGROUPS: u32 = ${MAX_WORKGROUPS}u;

/** The cull's draw args: vertex count, instance count, first vertex, first instance, a vec4 per material */
@group(0) @binding(0) var<storage, read> drawArgs: array<vec4<u32>>;
@group(0) @binding(1) var<storage, read_write> splitsOut: array<u32>;

@group(0) @binding(2) var<storage, read> splits: array<u32>;
@group(0) @binding(3) var<storage, read> visible: array<u32>;
@group(0) @binding(4) var<storage, read> corners: array<u32>;
@group(0) @binding(5) var<storage, read_write> indicesLow: array<u32>;
@group(0) @binding(6) var<storage, read_write> indicesHigh: array<u32>;

@compute @workgroup_size(1)
fn sizeIndices() {
  let materials = arrayLength(&drawArgs);
  let tail = materials * SPLIT_WORDS;
  let room = splitsOut[tail + 3u];
  var claimed = 0u;

  for (var d = 0u; d < materials; d = d + 1u) {
    let args = drawArgs[d];
    let kept = min(args.y, room - claimed);
    let at = d * SPLIT_WORDS;

    splitsOut[at] = kept * CORNERS;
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
  splitsOut[tail] = min(claimed, MAX_WORKGROUPS);
  splitsOut[tail + 1u] = 1u;
  splitsOut[tail + 2u] = 1u;
}

fn writeIndex(at: u32, index: u32) {
  let low = arrayLength(&indicesLow);
  if (at < low) { indicesLow[at] = index; } else { indicesHigh[at - low] = index; }
}

@compute @workgroup_size(64)
fn expandMeshlets(@builtin(workgroup_id) group: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>,
                  @builtin(local_invocation_index) lane: u32) {
  let materials = arrayLength(&drawArgs);
  let total = splits[(materials - 1u) * SPLIT_WORDS + 2u] / CORNERS + splits[(materials - 1u) * SPLIT_WORDS] / CORNERS;

  for (var k = group.x; k < total; k = k + groups.x) {
    // The material whose run holds k: the last whose run starts at or before it.
    var d = 0u;
    while (d + 1u < materials && splits[(d + 1u) * SPLIT_WORDS + 2u] / CORNERS <= k) { d = d + 1u; }

    let item = visible[drawArgs[d].w + k - splits[d * SPLIT_WORDS + 2u] / CORNERS];
    let row = (item >> MESH_ROW_SHIFT) << MESH_ROW_SHIFT;
    let first = (item & MESHLET_MASK) * CORNERS;

    for (var c = lane; c < CORNERS; c = c + 64u) {
      writeIndex(k * CORNERS + c, row | corners[first + c]);
    }
  }
}
`;

/** The two pipelines, each with its own layout: the second reads as indirect args what the first writes */
export interface IndexPipelines {
  sizeIndices: GPUComputePipeline;
  expandMeshlets: GPUComputePipeline;
  /** Group 0 of `sizeIndices`: the draw args, read, and the split args, written */
  size: GPUBindGroupLayout;
  /**
   * Group 0 of `expandMeshlets`: the draw args, the split args, the visible list and the corners, read, then the
   * index buffer's two halves, written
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
  ]);
  const expand = layout([
    [0, 'read-only-storage'],
    [2, 'read-only-storage'],
    [3, 'read-only-storage'],
    [4, 'read-only-storage'],
    [5, 'storage'],
    [6, 'storage'],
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
