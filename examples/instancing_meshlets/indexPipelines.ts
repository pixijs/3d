/**
 * The index dispatches' pipelines and bind groups, for the WGSL in `indexShader.ts`, and the room a pass's index
 * buffer may take
 */

import { INDEX_WGSL } from './indexShader';
import { MESHLET_CORNERS } from './meshletLayout';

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

/**
 * The most clusters a pass's index buffer can hold: every cluster the meshes could show at once, up to what one
 * buffer takes, which is twice what one binding takes, as the expand writes it through two
 * @param limits - The device's limits.
 * @param visibleRoom - The most clusters a pass can show.
 */
export function indexRoom(limits: GPUSupportedLimits, visibleRoom: number): number {
  const bytes = Math.min(limits.maxBufferSize, 2 * limits.maxStorageBufferBindingSize);

  return Math.min(visibleRoom, Math.floor(bytes / (MESHLET_CORNERS * 4)));
}

/** The buffers the index dispatches bind, besides the index buffer's unused second half */
export interface IndexBuffers {
  cullInputs: GPUBuffer;
  drawArgs: GPUBuffer;
  visible: GPUBuffer;
  meshRows: GPUBuffer;
  clusterData: GPUBuffer;
  vertices: GPUBuffer;
  indices: GPUBuffer;
  splits: GPUBuffer;
  expandArgs: GPUBuffer;
}

/**
 * The index dispatches' two groups: `sizeIndices`'s, then the expands'. The index buffer goes in as two bindings, as
 * one binding holds at most 128 MiB
 * @param device - The renderer's device.
 * @param pipelines - The index pipelines, for their layouts.
 * @param buffers - What the groups bind.
 * @param unusedHalf - Bound as the second half when one binding holds the whole buffer, as a binding can't be empty.
 */
export function createIndexGroups(
  device: GPUDevice,
  pipelines: IndexPipelines,
  buffers: IndexBuffers,
  unusedHalf: GPUBuffer,
): [size: GPUBindGroup, expand: GPUBindGroup] {
  const { cullInputs, drawArgs, visible, meshRows, clusterData, vertices, indices, splits, expandArgs } = buffers;
  const low = Math.min(indices.size, device.limits.maxStorageBufferBindingSize);
  const group = (layout: GPUBindGroupLayout, bound: [number, GPUBuffer, number?, number?][]) =>
    device.createBindGroup({
      layout,
      entries: bound.map(([binding, buffer, offset, size]) => ({ binding, resource: { buffer, offset, size } })),
    });

  return [
    group(pipelines.size, [
      [0, drawArgs],
      [1, splits],
      [2, expandArgs],
      [3, cullInputs],
    ]),
    group(pipelines.expand, [
      [0, drawArgs],
      [3, cullInputs],
      [4, splits],
      [5, visible],
      [6, clusterData],
      [7, meshRows],
      [8, vertices],
      [9, indices, 0, low],
      low < indices.size ? [10, indices, low] : [10, unusedHalf],
    ]),
  ];
}
