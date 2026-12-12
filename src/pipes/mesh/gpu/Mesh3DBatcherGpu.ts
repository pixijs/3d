import type { BindGroup } from 'pixi.js';

import type { MaterialSystemGpu } from '../../../core/gpu/shader/MaterialSystemGpu';
import type { View3D } from '../../../scene/View3D';
import { MERGE_THRESHOLD } from '../batch/batchConstants';
import type { Mesh3DBatch } from '../batch/Mesh3DBatch';
import type { Mesh3DData } from '../batch/Mesh3DData';
import type { SortedMesh3DView } from '../batch/SortedMesh3DView';
import { pipelineState } from '../batch/updateMesh3DKeys';
import type { DrawArgs } from '../draw/DrawArgs';
import type { DrawCommandList } from '../draw/DrawCommandList';
import { meshShaderInputs } from '../MeshPipe';
import { meshShaderBitsGpu, meshPipePluginsGpu } from './bits/meshPipeBitGpu';

interface GpuBatcherBuildOptions {
  renderables: SortedMesh3DView<Mesh3DData>;
  globalBindGroup: BindGroup;
  commandList: DrawCommandList;
  drawData: DrawArgs;
  passBit: number;
  batch: Mesh3DBatch;
  view3d: View3D;
}

/**
 * Stands in for an unatlased geometry's allocation, so the walk reads one shape without a branch; a
 * real allocation's index count of 0 is kept, so an empty atlased geometry draws nothing
 */
const noAlloc = {
  atlas: null,
  indexCount: undefined,
  firstIndex: undefined,
  baseVertex: undefined,
};

/**
 * Turns a pass's sorted renderables into instanced WebGPU draw commands, one run at a time
 *
 * A run is a stretch of rows with one batch key and one texture set. In a run that binds its material it
 * records a command per change of material, and draws merged once it needs more than `MERGE_THRESHOLD`.
 * `Mesh3DBatcherGl.build` walks runs the same way; change both together.
 * @internal
 */
export class Mesh3DBatcherGpu {
  private readonly _materialSystem: MaterialSystemGpu;

  /** @param materialSystem - The renderer's material system, which builds a run's merged shader. */
  constructor(materialSystem: MaterialSystemGpu) {
    this._materialSystem = materialSystem;
  }

  /**
   * Rebuilds `commandList` from the sorted renderables
   *
   * Each later material of a direct run refreshes its own bind group, since the capture at a run's
   * start refreshes only the first material's. Each run takes `bindsMaterial` from its mesh's pass entry.
   */
  public build(options: GpuBatcherBuildOptions): void {
    const { renderables, globalBindGroup, commandList, drawData, passBit, batch, view3d } = options;
    const len = renderables.count;
    if (len === 0) return;

    commandList.clear();

    const indices = renderables.indices;
    const items = renderables.items;

    let r = items[indices[0]];
    let cache = r._passCache[passBit];
    let currentAlloc = r.geometry._geometryAtlasAllocation || noAlloc;
    let currentBatchKey = cache.batchKey;
    let currentGeometry = currentAlloc.atlas ? currentAlloc.atlas.geometry : r.geometry;
    let currentShader = cache.shader;
    let currentState = pipelineState(currentBatchKey, cache.state);
    let currentTopology = cache.topology;
    let currentMaterial = r.material;
    let bindsMaterial = cache.bindsMaterial;

    let batchStart = 0;
    let runStart = 0;
    let runCommandStart = 0;
    let runFirstMaterial = currentMaterial;
    let merged = false;

    if (bindsMaterial) commandList.captureMaterialTextures(currentMaterial);

    for (let i = 1; i < len; i++) {
      r = items[indices[i]];
      cache = r._passCache[passBit];

      const rBatchKey = cache.batchKey;
      const m = r.material;
      const keyChanged = rBatchKey !== currentBatchKey;

      if (!keyChanged && (!bindsMaterial || m === currentMaterial)) continue;

      const sameRun = !keyChanged && currentMaterial._textureSetId === m._textureSetId;
      if (sameRun) {
        if (merged) {
          currentMaterial = m;
          continue;
        }
        const commandsWithNewMaterial = commandList.count - runCommandStart + 2;
        if (commandsWithNewMaterial > MERGE_THRESHOLD) {
          commandList.count = runCommandStart;
          batchStart = runStart;
          merged = true;
          const runFirstMesh = items[indices[runStart]];
          currentShader = runFirstMesh._passCache[passBit].mergedShader ??= this._materialSystem.compilePassShader(
            runFirstMesh.material,
            view3d.passByBit[passBit],
            view3d,
            meshShaderBitsGpu(runFirstMesh),
            {
              inputs: meshShaderInputs(runFirstMesh),
              form: 'merged',
              bind: false,
              plugins: meshPipePluginsGpu,
              instanceLayout: batch.instanceStoreBuffer?.layout,
            },
          ).shader;
          currentMaterial = m;
          continue;
        }
      }

      const cmd = commandList.next();
      cmd.geometry = currentGeometry;
      cmd.shader = currentShader;
      cmd.globalBindGroup = globalBindGroup;
      cmd.batchBindGroup = bindsMaterial
        ? merged
          ? runFirstMaterial._getMergedBindGroup()
          : currentMaterial._getBindGroup()
        : undefined;
      cmd.state = currentState;
      cmd.topology = currentTopology;
      cmd.batchKey = currentBatchKey;
      cmd.textureSetId = bindsMaterial ? runFirstMaterial._textureSetId : 0;
      cmd.merged = bindsMaterial && merged;
      commandList.captureGeometry(currentGeometry);
      const offset = (commandList.count - 1) * 5;
      const drawCalls = drawData.ensureCapacity(commandList.count);
      drawCalls[offset] =
        currentAlloc.indexCount ?? (currentGeometry.indexCount || currentGeometry.indexBuffer.data.length);
      drawCalls[offset + 1] = i - batchStart;
      drawCalls[offset + 2] = currentAlloc.firstIndex || 0;
      drawCalls[offset + 3] = currentAlloc.baseVertex || 0;
      drawCalls[offset + 4] = batchStart;

      batchStart = i;
      const materialChanged = m !== currentMaterial;
      currentMaterial = m;

      if (!sameRun) {
        if (keyChanged) {
          currentAlloc = r.geometry._geometryAtlasAllocation || noAlloc;
          currentBatchKey = rBatchKey;
          currentGeometry = currentAlloc.atlas ? currentAlloc.atlas.geometry : r.geometry;
          currentState = pipelineState(rBatchKey, cache.state);
          currentTopology = cache.topology;
          bindsMaterial = cache.bindsMaterial;
        }
        currentShader = cache.shader;
        runStart = i;
        runCommandStart = commandList.count;
        runFirstMaterial = m;
        merged = false;
      }

      if (bindsMaterial && (materialChanged || keyChanged)) {
        if (sameRun) commandList.refreshMaterialBindings(m);
        else commandList.captureMaterialTextures(m);
      }
    }

    {
      const cmd = commandList.next();
      cmd.geometry = currentGeometry;
      cmd.shader = currentShader;
      cmd.globalBindGroup = globalBindGroup;
      cmd.batchBindGroup = bindsMaterial
        ? merged
          ? runFirstMaterial._getMergedBindGroup()
          : currentMaterial._getBindGroup()
        : undefined;
      cmd.state = currentState;
      cmd.topology = currentTopology;
      cmd.batchKey = currentBatchKey;
      cmd.textureSetId = bindsMaterial ? runFirstMaterial._textureSetId : 0;
      cmd.merged = bindsMaterial && merged;
      commandList.captureGeometry(currentGeometry);
      const offset = (commandList.count - 1) * 5;
      const drawCalls = drawData.ensureCapacity(commandList.count);
      drawCalls[offset] =
        currentAlloc.indexCount ?? (currentGeometry.indexCount || currentGeometry.indexBuffer.data.length);
      drawCalls[offset + 1] = len - batchStart;
      drawCalls[offset + 2] = currentAlloc.firstIndex || 0;
      drawCalls[offset + 3] = currentAlloc.baseVertex || 0;
      drawCalls[offset + 4] = batchStart;
    }

    commandList.endBuild();
  }
}
