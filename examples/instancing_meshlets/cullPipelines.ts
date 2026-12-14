/**
 * The cluster cull's six compute pipelines (Phase 1 and Phase 2) and the bind group layouts/builders `MeshletCullState`
 * uses; the WGSL is in `cullShader.ts` and `occlusionTest.ts`
 */

import { CULL_WGSL } from './cullShader';

/** The six pipelines and the bind group layouts `MeshletCullState` makes its groups for */
export interface CullPipelines {
  selectClusters: GPUComputePipeline;
  sizeWork: GPUComputePipeline;
  emitRanges: GPUComputePipeline;
  cullClusters: GPUComputePipeline;
  sizeRetest: GPUComputePipeline;
  cullLate: GPUComputePipeline;
  /** Group 0 of all six: inputs, mesh rows, clusters and depth pyramid */
  shared: GPUBindGroupLayout;
  /** Group 1 of `selectClusters` and `sizeWork`: work list, counter, stats, per-mesh geometry and long runs */
  select: GPUBindGroupLayout;
  /** Group 1 of `emitRanges`: work list, and the long runs read-only */
  emit: GPUBindGroupLayout;
  /** Group 1 of `cullClusters`: work list, counter, draw args, visible list, stats and retest output */
  cull: GPUBindGroupLayout;
  /** Group 1 of `sizeRetest`: retest buffer read-write */
  sizeRetestLayout: GPUBindGroupLayout;
  /** Group 1 of `cullLate`: draw args, visible list, stats and retest read-only */
  late: GPUBindGroupLayout;
}

/** The group 1 bind groups for Phase 1 and Phase 2 cull dispatches */
export interface CullGroups {
  select: GPUBindGroup;
  emit: GPUBindGroup;
  cull: GPUBindGroup;
  sizeRetest: GPUBindGroup;
  late: GPUBindGroup;
}

/** Buffers needed to build `CullGroups`, in `MeshletCullState`'s slot order */
export interface CullBuffers {
  meshGeometry: GPUBuffer;
  work: GPUBuffer;
  workArgs: GPUBuffer;
  ranges: GPUBuffer;
  drawArgs: GPUBuffer;
  visible: GPUBuffer;
  stats: GPUBuffer;
  retest: GPUBuffer;
}

/**
 * Builds the pipelines with explicit layouts: `meshGeometry` sits in `select`'s group 1 rather than `shared` so
 * `cullClusters` stays within WebGPU's 8 storage buffers per stage
 */
export function createCullPipelines(device: GPUDevice): CullPipelines {
  const module = device.createShaderModule({ code: CULL_WGSL, label: 'meshlet_cull' });
  const read: GPUBufferBindingType = 'read-only-storage';
  const entry = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type },
  });
  const layout = (entries: GPUBindGroupLayoutEntry[]) => device.createBindGroupLayout({ entries });
  const shared = layout([
    entry(0, 'uniform'),
    entry(1, read),
    entry(2, read),
    { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'unfilterable-float' } },
  ]);
  const select = layout([
    entry(0, 'storage'),
    entry(1, 'storage'),
    entry(6, 'storage'),
    entry(7, read),
    entry(10, 'storage'),
  ]);
  const emit = layout([entry(0, 'storage'), entry(11, read)]);
  const cull = layout([
    entry(2, read),
    entry(3, read),
    entry(4, 'storage'),
    entry(5, 'storage'),
    entry(6, 'storage'),
    entry(8, 'storage'),
  ]);
  const sizeRetestLayout = layout([entry(8, 'storage')]);
  const late = layout([entry(4, 'storage'), entry(5, 'storage'), entry(6, 'storage'), entry(9, read)]);
  const pipeline = (group1: GPUBindGroupLayout, entryPoint: string) =>
    device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [shared, group1] }),
      compute: { module, entryPoint },
      label: `meshlet_${entryPoint}`,
    });

  return {
    selectClusters: pipeline(select, 'selectClusters'),
    sizeWork: pipeline(select, 'sizeWork'),
    emitRanges: pipeline(emit, 'emitRanges'),
    cullClusters: pipeline(cull, 'cullClusters'),
    sizeRetest: pipeline(sizeRetestLayout, 'sizeRetest'),
    cullLate: pipeline(late, 'cullLate'),
    shared,
    select,
    emit,
    cull,
    sizeRetestLayout,
    late,
  };
}

/** Group 0 for Phase 1 or Phase 2: uniform inputs, mesh rows, clusters and the bound depth pyramid */
export function createSharedCullGroup(
  device: GPUDevice,
  pipelines: CullPipelines,
  inputs: GPUBuffer,
  meshRows: GPUBuffer,
  clusters: GPUBuffer,
  pyramid: GPUTextureView,
): GPUBindGroup {
  return device.createBindGroup({
    layout: pipelines.shared,
    entries: [
      { binding: 0, resource: { buffer: inputs } },
      { binding: 1, resource: { buffer: meshRows } },
      { binding: 2, resource: { buffer: clusters } },
      { binding: 3, resource: pyramid },
    ],
  });
}

/** All five group 1 bind groups for Phase 1 and Phase 2 cull dispatches */
export function createCullGroups(device: GPUDevice, pipelines: CullPipelines, buffers: CullBuffers): CullGroups {
  const group = (layout: GPUBindGroupLayout, pairs: [number, GPUBuffer][]) =>
    device.createBindGroup({
      layout,
      entries: pairs.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });

  return {
    select: group(pipelines.select, [
      [0, buffers.work],
      [1, buffers.workArgs],
      [6, buffers.stats],
      [7, buffers.meshGeometry],
      [10, buffers.ranges],
    ]),
    emit: group(pipelines.emit, [
      [0, buffers.work],
      [11, buffers.ranges],
    ]),
    cull: group(pipelines.cull, [
      [2, buffers.work],
      [3, buffers.workArgs],
      [4, buffers.drawArgs],
      [5, buffers.visible],
      [6, buffers.stats],
      [8, buffers.retest],
    ]),
    sizeRetest: group(pipelines.sizeRetestLayout, [[8, buffers.retest]]),
    late: group(pipelines.late, [
      [4, buffers.drawArgs],
      [5, buffers.visible],
      [6, buffers.stats],
      [9, buffers.retest],
    ]),
  };
}
