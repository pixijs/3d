/**
 * The cluster cull's three compute pipelines and the bind group layouts `MeshletCullState` makes its groups for; the
 * WGSL is in `cullShader.ts`
 */

import { CULL_WGSL } from './cullShader';

/** The three pipelines and the bind group layouts `MeshletCullState` makes its groups for */
export interface CullPipelines {
  selectClusters: GPUComputePipeline;
  sizeWork: GPUComputePipeline;
  cullClusters: GPUComputePipeline;
  /** Group 0 of all three: the inputs, the mesh rows, each mesh's geometry, the clusters, the depth pyramid */
  shared: GPUBindGroupLayout;
  /** Group 1 of the first two: the work list and its counter, both written, then the stats at binding 6 */
  select: GPUBindGroupLayout;
  /** Group 1 of the third: the work list and its counter, read, then the draw args, the visible list and the stats */
  cull: GPUBindGroupLayout;
}

/**
 * Builds the pipelines with layouts of their own: the first two dispatches write the work list that the third reads,
 * so its group 1 differs, and an `'auto'` layout would tie each group to one pipeline
 */
export function createCullPipelines(device: GPUDevice): CullPipelines {
  const module = device.createShaderModule({ code: CULL_WGSL, label: 'meshlet_cull' });
  const read: GPUBufferBindingType = 'read-only-storage';
  const entries = (first: number, types: GPUBufferBindingType[]): GPUBindGroupLayoutEntry[] =>
    types.map((type, i) => ({ binding: first + i, visibility: GPUShaderStage.COMPUTE, buffer: { type } }));
  const pyramid: GPUBindGroupLayoutEntry = {
    binding: 4,
    visibility: GPUShaderStage.COMPUTE,
    texture: { sampleType: 'unfilterable-float' },
  };
  const shared = device.createBindGroupLayout({ entries: [...entries(0, ['uniform', read, read, read]), pyramid] });
  const stats: GPUBindGroupLayoutEntry = {
    binding: 6,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type: 'storage' },
  };
  const select = device.createBindGroupLayout({ entries: [...entries(0, ['storage', 'storage']), stats] });
  const cull = device.createBindGroupLayout({ entries: [...entries(2, [read, read, 'storage', 'storage']), stats] });
  const pipeline = (group1: GPUBindGroupLayout, entryPoint: string) =>
    device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [shared, group1] }),
      compute: { module, entryPoint },
      label: `meshlet_${entryPoint}`,
    });

  return {
    selectClusters: pipeline(select, 'selectClusters'),
    sizeWork: pipeline(select, 'sizeWork'),
    cullClusters: pipeline(cull, 'cullClusters'),
    shared,
    select,
    cull,
  };
}
