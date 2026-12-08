/**
 * The sort, on WebGPU: a cull, then a stable radix sort of 16-bit depth keys, in seven dispatches of one compute pass
 *
 * 1. makeKeys, a thread a splat: tests the centre against the frustum and writes a key, 0 for the farthest splat up to
 *    65534 for the nearest, so ascending order is back to front. A culled splat, and every slot past the budget, gets
 *    0xffff, which sorts to the end, and each kept splat adds one to the draw's instance count.
 * 2. countLow, a thread a block of `SORT_BLOCK` keys: counts the low byte of its keys, in a row of 256 counters.
 * 3. scanDigits, a thread a digit: turns the counts into each block's first slot for that digit, and adds up the
 *    smaller digits' totals into one last row.
 * 4. scatterLow, a thread a block: walks its keys in order and writes each to its slot, as the key's high byte and
 *    the splat's index in one word.
 * 5 to 7. countHigh, scanDigits again and scatterHigh: the same on the high byte, writing only the index, to the order.
 *
 * One thread walks a whole block in order and owns its row of counters, so two keys never race for a slot and equal
 * keys keep their order without atomics. That is what makes it stable: an unstable sort shuffles overlapping splats of
 * equal depth every frame, and they flicker.
 */

/** Keys one thread of the count and scatter walks; the budget is rounded up to whole blocks */
export const SORT_BLOCK = 1024;
/** Bytes of `SortParams`, the uniform block `SplatSortStateGpu` fills per camera */
export const SORT_PARAMS_BYTES = 144;
const RADIX = 256;
const KEY_WORKGROUP = 256;
const BLOCK_WORKGROUP = 64;

/** A count pass: one thread zeroes its block's row of counters, then counts the digit `digitAt` reads for each key */
const countDigits = (name: string, digitAt: (at: string) => string): string => /* wgsl */ `
@compute @workgroup_size(${BLOCK_WORKGROUP})
fn ${name}(@builtin(global_invocation_id) id: vec3<u32>) {
  let block = id.x;
  if (block >= params.blocks) { return; }
  let row = block * RADIX;
  for (var d = 0u; d < RADIX; d++) { digitCounts[row + d] = 0u; }
  for (var j = 0u; j < BLOCK; j++) {
    digitCounts[row + (${digitAt('block * BLOCK + j')})] += 1u;
  }
}`;

const SORT_WGSL = /* wgsl */ `
const BLOCK: u32 = ${SORT_BLOCK}u;
const RADIX: u32 = ${RADIX}u;

// Must match SPLAT_STRUCT in splatBits.ts.
struct Splat {
  centre: vec3<f32>,
  color: u32,
  covariance: vec3<u32>,
  spare: u32,
}

struct SortParams {
  planes: array<vec4<f32>, 6>,
  depthRow: vec4<f32>,
  depthRange: vec2<f32>,
  count: u32,
  blocks: u32,
  cullMargin: f32,
}

struct DrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
}

@group(0) @binding(0) var<uniform> params: SortParams;
@group(0) @binding(1) var<storage, read> splats: array<Splat>;
@group(0) @binding(2) var<storage, read_write> sortKeys: array<u32>;
@group(0) @binding(3) var<storage, read_write> halfSorted: array<u32>;
@group(0) @binding(4) var<storage, read_write> digitCounts: array<u32>;
@group(0) @binding(5) var<storage, read_write> splatOrder: array<u32>;
@group(0) @binding(6) var<storage, read_write> drawArgs: DrawArgs;

var<workgroup> digitTotals: array<u32, ${RADIX}>;

@compute @workgroup_size(${KEY_WORKGROUP})
fn makeKeys(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  var key = 0xffffu;
  if (i < params.count) {
    let centre = splats[i].centre;
    var inside = true;
    for (var p = 0u; p < 6u; p++) {
      inside = inside && dot(params.planes[p].xyz, centre) + params.planes[p].w > -params.cullMargin;
    }
    if (inside) {
      let depth = dot(params.depthRow.xyz, centre) + params.depthRow.w;
      key = u32(clamp((params.depthRange.x - depth) * params.depthRange.y, 0.0, 65534.0));
      atomicAdd(&drawArgs.instanceCount, 1u);
    }
  }
  sortKeys[i] = key;
}

${countDigits('countLow', (at) => `sortKeys[${at}] & 0xffu`)}

${countDigits('countHigh', (at) => `halfSorted[${at}] >> 24u`)}

@compute @workgroup_size(${RADIX})
fn scanDigits(@builtin(local_invocation_index) digit: u32) {
  var running = 0u;
  for (var block = 0u; block < params.blocks; block++) {
    let at = block * RADIX + digit;
    let counted = digitCounts[at];
    digitCounts[at] = running;
    running += counted;
  }
  digitTotals[digit] = running;
  workgroupBarrier();
  var smaller = 0u;
  for (var d = 0u; d < digit; d++) { smaller += digitTotals[d]; }
  digitCounts[params.blocks * RADIX + digit] = smaller;
}

@compute @workgroup_size(${BLOCK_WORKGROUP})
fn scatterLow(@builtin(global_invocation_id) id: vec3<u32>) {
  let block = id.x;
  if (block >= params.blocks) { return; }
  let row = block * RADIX;
  let lastRow = params.blocks * RADIX;
  for (var j = 0u; j < BLOCK; j++) {
    let i = block * BLOCK + j;
    let key = sortKeys[i];
    let digit = key & 0xffu;
    let slot = digitCounts[lastRow + digit] + digitCounts[row + digit];
    digitCounts[row + digit] += 1u;
    halfSorted[slot] = ((key >> 8u) << 24u) | i;
  }
}

@compute @workgroup_size(${BLOCK_WORKGROUP})
fn scatterHigh(@builtin(global_invocation_id) id: vec3<u32>) {
  let block = id.x;
  if (block >= params.blocks) { return; }
  let row = block * RADIX;
  let lastRow = params.blocks * RADIX;
  for (var j = 0u; j < BLOCK; j++) {
    let word = halfSorted[block * BLOCK + j];
    let digit = word >> 24u;
    let slot = digitCounts[lastRow + digit] + digitCounts[row + digit];
    digitCounts[row + digit] += 1u;
    splatOrder[slot] = word & 0xffffffu;
  }
}
`;

/** The sort's six pipelines and the one bind group layout they share, so a pass sets its bind group once */
export interface SplatSortPipelines {
  layout: GPUBindGroupLayout;
  makeKeys: GPUComputePipeline;
  countLow: GPUComputePipeline;
  countHigh: GPUComputePipeline;
  scanDigits: GPUComputePipeline;
  scatterLow: GPUComputePipeline;
  scatterHigh: GPUComputePipeline;
}

/** Builds the sort for a device, once; every cloud and camera shares it */
export function buildSortPipelines(device: GPUDevice): SplatSortPipelines {
  const storage = (type: GPUBufferBindingType, binding: number): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type },
  });
  const layout = device.createBindGroupLayout({
    label: 'splat_sort',
    entries: [
      storage('uniform', 0),
      storage('read-only-storage', 1),
      ...[2, 3, 4, 5, 6].map((binding) => storage('storage', binding)),
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const module = device.createShaderModule({ code: SORT_WGSL, label: 'splat_sort' });
  const build = (entryPoint: string): GPUComputePipeline =>
    device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint }, label: entryPoint });

  return {
    layout,
    makeKeys: build('makeKeys'),
    countLow: build('countLow'),
    countHigh: build('countHigh'),
    scanDigits: build('scanDigits'),
    scatterLow: build('scatterLow'),
    scatterHigh: build('scatterHigh'),
  };
}

/** Records one sort of `blocks` blocks into a compute pass, with the bind group of one cloud and one camera */
export function encodeSort(
  pass: GPUComputePassEncoder,
  pipelines: SplatSortPipelines,
  bindGroup: GPUBindGroup,
  blocks: number,
): void {
  // A budget of 0 draws nothing; the caller has zeroed the count, and WebGPU warns about a dispatch of 0.
  if (blocks === 0) return;

  const blockGroups = Math.ceil(blocks / BLOCK_WORKGROUP);

  pass.setBindGroup(0, bindGroup);
  pass.setPipeline(pipelines.makeKeys);
  pass.dispatchWorkgroups((blocks * SORT_BLOCK) / KEY_WORKGROUP);
  pass.setPipeline(pipelines.countLow);
  pass.dispatchWorkgroups(blockGroups);
  pass.setPipeline(pipelines.scanDigits);
  pass.dispatchWorkgroups(1);
  pass.setPipeline(pipelines.scatterLow);
  pass.dispatchWorkgroups(blockGroups);
  pass.setPipeline(pipelines.countHigh);
  pass.dispatchWorkgroups(blockGroups);
  pass.setPipeline(pipelines.scanDigits);
  pass.dispatchWorkgroups(1);
  pass.setPipeline(pipelines.scatterHigh);
  pass.dispatchWorkgroups(blockGroups);
}
