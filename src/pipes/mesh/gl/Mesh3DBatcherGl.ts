import { UniformGroup } from 'pixi.js';
import type { BindGroup, WebGLRenderer } from 'pixi.js';

import type { CameraData } from '../../../core/CameraData';
import type { MaterialSystemGl } from '../../../core/gl/shader/MaterialSystemGl';
import { MATERIAL_GROUP, PIPE_GROUP } from '../../../core/shader/bitRegistry';
import { Matrix4 } from '../../../math/matrix/Matrix4';
import type { Frustum } from '../../../math/misc/Frustum';
import type { View3D } from '../../../scene/View3D';
import { MERGE_THRESHOLD } from '../batch/batchConstants';
import type { Mesh3DBatch } from '../batch/Mesh3DBatch';
import type { Mesh3DData } from '../batch/Mesh3DData';
import type { SortedMesh3DView } from '../batch/SortedMesh3DView';
import { pipelineState } from '../batch/updateMesh3DKeys';
import { transformFrustumToBatch } from '../cull';
import type { DrawList } from '../draw/DrawList';
import { RenderInstanceTexture } from '../draw/RenderInstanceTexture';
import { meshShaderInputs } from '../MeshPipe';
import { MESH3D_SPHERE_STRIDE } from '../stores/Mesh3DDataStoreBuffer';
import { meshShaderBitsGl, meshPipePluginsGl } from './bits/meshPipeBitGl';
import { materialRowBitGl } from './bits/meshPipeVertexBitGl';

interface GlBatcherBuildOptions {
  renderables: SortedMesh3DView<Mesh3DData>;
  list: DrawList;
  globalBindGroup: BindGroup;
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
};

const _noPlanes = new Float32Array(24);

/**
 * `build` walks runs as `Mesh3DBatcherGpu.build` does; change both together. Commands draw with a base vertex of 0,
 * since the WebGL atlas bakes it into the indices (`GeometryAtlas.rebaseIndices`).
 * @internal
 */
export class Mesh3DBatcherGl {
  /**
   * The group `meshPipeBitGl` declares, shared by every batch and set by each `draw`: pixi re-uploads a static
   * group to a program only when it changed since that program read it, so per-batch groups could draw a stale matrix
   */
  public readonly batchTransform = new UniformGroup(
    { uBatchWorldMatrix: { value: new Matrix4(), type: 'mat4x4<f32>' } },
    { isStatic: true, ubo: false },
  );

  private readonly _materialSystem: MaterialSystemGl;

  /** @param materialSystem - The renderer's material system, which builds a run's merged shader. */
  constructor(materialSystem: MaterialSystemGl) {
    this._materialSystem = materialSystem;
  }

  /**
   * Parks `lastVisibilityDirtyId` at -1, which no dirty id matches, so the next draw compacts the new index
   * @returns The number of instances written
   */
  public build(options: GlBatcherBuildOptions): number {
    const { renderables, list, globalBindGroup, passBit, batch, view3d } = options;
    const { commandList, drawData } = list;
    const len = renderables.count;
    if (len === 0) return 0;

    commandList.clear();
    this._ensureCapacity(list, len);

    const indices = renderables.indices;
    const items = renderables.items;
    const index = list.glData.indexStaging!;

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
    index[0] = r._storeIndex;

    for (let i = 1; i < len; i++) {
      r = items[indices[i]];
      cache = r._passCache[passBit];
      index[i] = r._storeIndex;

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
            meshShaderBitsGl(runFirstMesh),
            {
              inputs: meshShaderInputs(runFirstMesh),
              form: 'merged',
              bind: false,
              plugins: meshPipePluginsGl,
              instanceLayout: batch.instanceStoreBuffer?.layout,
              materialRowBitGl,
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
      drawCalls[offset + 3] = 0;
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
      drawCalls[offset + 3] = 0;
      drawCalls[offset + 4] = batchStart;
    }

    commandList.endBuild();

    list.glData.lastVisibilityDirtyId = -1;

    return len;
  }

  /**
   * Frustum culling compacts every draw, since the camera has no change signal; otherwise only a rebuild or a
   * visibility change does. Skips a command with no indices, which pixi would draw as the whole index buffer.
   */
  public draw(
    renderer: WebGLRenderer,
    list: DrawList,
    batch: Mesh3DBatch,
    cullFrustum: Frustum | null,
    camera: CameraData,
    pipeBindGroup: BindGroup,
  ): void {
    const indexTexture = list.glData.indexTexture;
    if (!indexTexture) return;

    const frustumCull = cullFrustum !== null && batch.cull !== 'off';

    if (frustumCull || list.glData.lastVisibilityDirtyId !== batch._visibilityDirtyId) {
      this._compact(list, batch, frustumCull ? cullFrustum : null, indexTexture);
    }

    this.batchTransform.uniforms.uBatchWorldMatrix = batch.renderData.worldTransform;
    this.batchTransform.update();

    const gl = renderer.gl;
    const shaderSys = renderer.shader;
    const geoSys = renderer.geometry;
    const stateSys = renderer.state;

    const commandList = list.commandList;
    const commandCount = commandList.count;
    const drawCalls = list.drawData.drawCalls;

    for (let i = 0; i < commandCount; i++) {
      const b = i * 5;
      if (drawCalls[b + 1] === 0 || drawCalls[b] === 0) continue;
      const cmd = commandList.commands[i];

      cmd.shader.groups[0] = cmd.globalBindGroup;
      cmd.shader.groups[1] = camera.bindGroup;
      cmd.shader.groups[PIPE_GROUP] = pipeBindGroup;
      if (cmd.batchBindGroup) cmd.shader.groups[MATERIAL_GROUP] = cmd.batchBindGroup;

      shaderSys.bind(cmd.shader);
      geoSys.bind(cmd.geometry, shaderSys._activeProgram);
      if (cmd.state) stateSys.set(cmd.state);

      const location = shaderSys._getProgramData(shaderSys._activeProgram).uniformData.uInstanceBase?.location;
      if (location !== undefined) gl.uniform1i(location, drawCalls[b + 4]);

      geoSys.draw(cmd.topology, drawCalls[b], drawCalls[b + 2], drawCalls[b + 1]);
    }
  }

  /**
   * Survivors pack from each command's `firstInstance`, which never moves, since it also bounds the command's staging
   * range. Writes only texels that differ from `indexTexture.data`, which mirrors the GPU copy, and uploads their span.
   */
  private _compact(
    list: DrawList,
    batch: Mesh3DBatch,
    cullFrustum: Frustum | null,
    indexTexture: RenderInstanceTexture,
  ): void {
    const glData = list.glData;
    const commandCount = list.commandList.count;
    const drawCalls = list.drawData.drawCalls;
    const totalInstances = list.view.count;
    const visible = batch.storeBuffer.visible;
    if (cullFrustum !== null) batch._ensureSpheres();
    const spheres = batch.storeBuffer.boundingSpheres as Float32Array;

    const src = glData.indexStaging!;
    const dst = indexTexture.data;

    const planes =
      cullFrustum !== null ? transformFrustumToBatch(cullFrustum.planesData, batch.storeBuffer.data) : null;
    const tp = planes ?? _noPlanes;
    let changedStart = totalInstances;
    let changedEnd = 0;

    for (let k = 0; k < commandCount; k++) {
      const start = drawCalls[k * 5 + 4];
      const end = k + 1 < commandCount ? drawCalls[(k + 1) * 5 + 4] : totalInstances;
      let w = start;

      for (let i = start; i < end; i++) {
        const id = src[i];
        if (visible[id] === 0) continue;

        if (planes !== null) {
          const so = id * MESH3D_SPHERE_STRIDE;
          const radius = spheres[so + 3];

          if (radius >= 0) {
            const cx = spheres[so];
            const cy = spheres[so + 1];
            const cz = spheres[so + 2];

            if (
              tp[0] * cx + tp[1] * cy + tp[2] * cz + tp[3] < -radius ||
              tp[4] * cx + tp[5] * cy + tp[6] * cz + tp[7] < -radius ||
              tp[8] * cx + tp[9] * cy + tp[10] * cz + tp[11] < -radius ||
              tp[12] * cx + tp[13] * cy + tp[14] * cz + tp[15] < -radius ||
              tp[16] * cx + tp[17] * cy + tp[18] * cz + tp[19] < -radius ||
              tp[20] * cx + tp[21] * cy + tp[22] * cz + tp[23] < -radius
            ) {
              continue;
            }
          }
        }

        if (dst[w] !== id) {
          dst[w] = id;
          if (w < changedStart) changedStart = w;
          changedEnd = w + 1;
        }
        w++;
      }

      drawCalls[k * 5 + 1] = w - start;
    }

    indexTexture.upload(changedStart, changedEnd);
    list.glData.lastVisibilityDirtyId = batch._visibilityDirtyId;
  }

  /** Drops the records on growth, so only `build`, which rewrites every one, may call it */
  private _ensureCapacity(list: DrawList, needed: number): void {
    const glData = list.glData;

    const indexTexture = (glData.indexTexture ??= new RenderInstanceTexture(Math.max(256, needed)));
    indexTexture.ensureCapacity(needed);
    if (!glData.indexStaging || glData.indexStaging.length < indexTexture.data.length) {
      glData.indexStaging = new Uint32Array(indexTexture.data.length);
    }
  }
}
