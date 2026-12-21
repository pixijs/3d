import { clearList } from 'pixi.js';
import type { BindGroup, Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { DrawModeBit } from '../../core/DrawPipe';
import type { DrawPipe, PipeDrawOptions } from '../../core/DrawPipe';
import { RenderPassBit } from '../../core/render-passes/RenderPass';
import type { RenderPass } from '../../core/render-passes/RenderPass';
import type { RenderSession } from '../../core/render-passes/RenderSession';
import type { MaterialShaderInputs } from '../../core/shader/MaterialShaderInputs';
import type { ColorSpace } from '../../materials/BaseMaterial3D';
import { Box } from '../../math/shapes/Box';
import { Sphere } from '../../math/shapes/Sphere';
import { BatchedMesh3D } from '../../scene/BatchedMesh3D';
import type { Mesh3D } from '../../scene/Mesh3D';
import type { View3D } from '../../scene/View3D';
import { StableList } from '../../utils/StableList';
import { UnstableList } from '../../utils/UnstableList';
import { Mesh3DBatch } from './batch/Mesh3DBatch';
import { MeshPassCache } from './batch/Mesh3DData';
import type { Mesh3DData } from './batch/Mesh3DData';
import { updateMesh3DKeys } from './batch/updateMesh3DKeys';
import type { MeshSystemGl } from './gl/MeshSystemGl';
import type { MeshSystemGpu } from './gpu/MeshSystemGpu';
import { getMeshBillboardBit } from './meshBillboardBits';
import { BonePit } from './stores/BonePit';
import { MESH3D_LANE_GEOMETRY, MESH3D_LANE_MATERIAL, MESH3D_STORE_STRIDE } from './stores/Mesh3DDataStoreBuffer';

const scratchSphere = new Sphere();
const scratchBox = new Box();
const scratchInputs: MaterialShaderInputs = {
  normal: false,
  uv: undefined,
  uv1: undefined,
  tangent: false,
  color: false,
  billboardBit: undefined,
  shapeBits: undefined,
  receiveShadow: true,
};

/**
 * What a mesh gives its material's shader: the attributes its geometry has, and how it draws, with the billboard bit
 * for its mode and its material's `lit`. A mesh or geometry field read here joins `MeshPipe._computeShaderKey`, since
 * meshes with the same key take the shader their material kept
 * @returns A scratch object, which the next call overwrites
 * @internal
 */
export function meshShaderInputs(mesh: Mesh3DData): MaterialShaderInputs {
  const attributes = mesh.geometry.attributes;

  scratchInputs.normal = !!attributes.aNormal;
  scratchInputs.uv = attributes.aUV?.format;
  scratchInputs.uv1 = attributes.aUV1?.format;
  scratchInputs.tangent = !!attributes.aTangent;
  scratchInputs.color = !!attributes.aColor;
  scratchInputs.billboardBit =
    mesh.billboardMode === 'none' ? undefined : getMeshBillboardBit(mesh.billboardMode, mesh.material.lit);
  scratchInputs.shapeBits = mesh.geometry.extraBits;
  scratchInputs.receiveShadow = mesh.receiveShadow;

  return scratchInputs;
}

/**
 * The mesh pipe's adaptor, `MeshAdaptorGpu` or `MeshAdaptorGl`: made by the renderer's `mesh3d` system at the first
 * `MeshPipe.update` with something to draw, and freed by `MeshPipe.unload`
 * @internal
 */
export interface MeshAdaptor {
  /** The mesh stores, bound at `PIPE_GROUP`; `bindBatchStorage` points four of its slots at each batch */
  readonly bindGroup: BindGroup;

  /** The key the batcher splits its runs on, from the mesh's entry for the pass; the entry must exist */
  computeBatchKey(item: Mesh3DData, bit: number): number;

  /**
   * Compiles the mesh's shader for a pass through `renderer.material3d.compilePassShader`, with this adaptor's mesh
   * bits. `MeshPipe` decides when, writes the result into the mesh's entry for the pass and keeps it on the material
   * for other meshes. So this reads nothing from the mesh or its batch that `MeshPipe._computeShaderKey` leaves out
   */
  compilePassShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass): { shader: Shader; bindsMaterial: boolean };

  /**
   * Uploads the renderer's stores, rebuilds the pipe's draw data when one was reallocated, and re-binds the stores; runs
   * after the mesh update has written them
   */
  update(): void;

  prepare?(options: PipeDrawOptions, session: RenderSession): void;

  draw(options: PipeDrawOptions, session: RenderSession): void;

  releasePass?(passUid: number): void;

  destroy(): void;
}

/**
 * A shader the mesh pipe keeps in `BaseMaterial3D._meshShaders`, which `_markDescriptorDirty` clears. Setting `lit`,
 * `vertexColors` or `colorSpace` bumps no dirty id, so the entry records them and `_ensurePassShader` compares them
 * @internal
 */
export interface KeptMeshShader {
  shader: Shader;
  bindsMaterial: boolean;
  lastViewShaderVersion: number;
  lit: boolean;
  vertexColors: boolean;
  colorSpace: ColorSpace;
}

const meshShaderKeys = new Map<string, number>();

/** The last value a mesh pipe took for its `shaderVersion`; one counter for every view's, so no two share one */
let shaderVersionCount = 0;

/**
 * A view's meshes, and the pipe that draws them
 *
 * Made with the view, so it needs no renderer; its `adaptor` does the drawing.
 * @internal
 */
export class MeshPipe implements DrawPipe {
  public readonly id = 'mesh';

  public readonly modes = DrawModeBit.DEPTH | DrawModeBit.SHADED;

  public readonly view3d: View3D;

  /** Every mesh in the scene, dense; `meshSlots` holds them by slot */
  public readonly meshes = new UnstableList<Mesh3D>('_allMeshIndex');

  /** Indices never move, since ID buffers and store rows refer to a mesh by its slot */
  public readonly meshSlots = new StableList<Mesh3D>();

  public readonly skinnedMeshes = new UnstableList<Mesh3D>('_skinnedMeshIndex');

  public readonly morphedMeshes = new UnstableList<Mesh3D>('_morphedMeshIndex');

  /**
   * The meshes to update this frame, each once; only the first `index` entries are live. A mesh gets the queue on
   * attach, and the drain skips one the pipe no longer holds
   */
  public readonly renderablesToUpdate: { list: Mesh3D[]; index: number } = { list: [], index: 0 };

  /**
   * Destroyed after the scene detaches through it, and after `unload` frees the bind groups over its buffers
   *
   * Holds `meshSlots.items` itself, which `StableList` never replaces.
   */
  public readonly sceneBatch: Mesh3DBatch = new Mesh3DBatch({
    items: this.meshSlots.items as Mesh3DData[],
  });

  /** Every skinned mesh's bones, refilled each frame */
  public readonly bonePit = new BonePit();

  /** `[0]` is always the scene batch, and user batches follow */
  public readonly batches: Mesh3DBatch[] = [this.sceneBatch];

  /** Bumped whenever `batches` gains or loses a batch, so holders of per-batch state rescan only then */
  public batchesDirtyId = 0;

  /** The adaptor, from the first update with a mesh or a batch until `unload` */
  public adaptor: MeshAdaptor | null = null;

  /**
   * Takes a new value when a view setting that picks a shader bit changes; unique across views, so a mesh's pass
   * entry (`MeshPassCache.isStaleFor`) goes stale on a change or a move to another view
   */
  public shaderVersion = ++shaderVersionCount;

  private _lastBonePitBufferVersion = 0;

  /**
   * A watermark of its own, apart from the mesh adaptor's: with one shared watermark, whichever check read it first would
   * hide the change from the other
   */
  private _lastAtlasBufferVersion = 0;

  constructor(view3d: View3D) {
    this.view3d = view3d;
  }

  /** Registers a mesh or a batch of the view's scene; its subtree is the view's to walk */
  public attach(node: Mesh3D | BatchedMesh3D): void {
    if (node instanceof BatchedMesh3D) {
      this.batches.push(node.batch);
      this.batchesDirtyId++;

      return;
    }

    this.meshes.add(node);
    this.meshSlots.add(node);
    node._sceneBatch = this.sceneBatch;
    node._updateQueue = this.renderablesToUpdate;

    if (node.skeleton) {
      this.skinnedMeshes.add(node);
    }

    if (node._morph) {
      this.morphedMeshes.add(node);
    }
    node.geometry._meshUsers.add(node);
    node.material._meshUsers.add(node);
    node._markBatchDirty();
  }

  /**
   * Unregisters a mesh or a batch; a queue entry a mesh leaves behind is skipped by the drain. A mesh's
   * `_lastWorldVisible` resets, so one that comes back hidden still writes its store row
   */
  public detach(node: Mesh3D | BatchedMesh3D): void {
    if (node instanceof BatchedMesh3D) {
      const idx = this.batches.indexOf(node.batch);
      if (idx > 0) {
        this.batches.splice(idx, 1);
        this.batchesDirtyId++;
      }

      return;
    }

    this.meshes.remove(node);
    const slotIndex = this.meshSlots.getIndex(node);
    this.sceneBatch.setPassesAt(slotIndex, 0);

    this.meshSlots.remove(node);
    this.sceneBatch.storeBuffer.remove(node);
    node.geometry._meshUsers.remove(node);
    node.material._meshUsers.remove(node);
    node._lastWorldVisible = 1;
    node._lastBonePitIndex = -1;
    node._sceneBatch = null;
    node._updateQueue = null;
    node.didRenderableUpdate = false;

    if (node.skeleton) {
      this.skinnedMeshes.remove(node);
    }

    if (node._morph) {
      this.morphedMeshes.remove(node);
      node._morph._store?.freeSlot(node._morph);
    }
  }

  /**
   * The mesh part of the frame's update, then the adaptor's. Bones and morphs settle before the batch walks, since
   * store rows copy their offsets, and `Mesh3DBatch.applyEdits` runs last, once every joining item has its keys.
   *
   * The first update with a mesh or a batch makes the mesh adaptor, so a view with none makes neither it nor the renderer's
   * mesh stores. Until then the queue can hold only nodes that left, which it drops. It checks `meshes`, since
   * `meshSlots.count` would count the holes meshes leave.
   *
   * The bone pit refills first, even with no mesh, since it counts renders to tell last render's bones from older ones.
   */
  public update(session: RenderSession): void {
    this._refillBonePit();

    if (!this.adaptor) {
      if (this.meshes.items.length === 0 && this.batches.length === 1) {
        const queue = this.renderablesToUpdate;
        clearList(queue.list, queue.index);
        queue.index = 0;

        return;
      }
      this.adaptor = session.renderer.mesh3d.createMeshAdaptor(this);
    }
    const adaptor = this.adaptor;

    session.renderer.mesh3d.morphStoreBuffer.sync(this.morphedMeshes.items, this.view3d._readsPreviousTransforms);

    this._keepPreviousStores();
    this._updateSceneBatch(session.renderer, adaptor);
    this._updateUserBatches(session.renderer, adaptor);

    this._restampMorphedGeometry(session.renderer.mesh3d);
    this._invalidateGrownStores();

    const batches = this.batches;
    for (let b = 0; b < batches.length; b++) batches[b].applyEdits();

    adaptor.update();
  }

  public prepare(options: PipeDrawOptions, session: RenderSession): void {
    this.adaptor?.prepare?.(options, session);
  }

  public draw(options: PipeDrawOptions, session: RenderSession): void {
    this.adaptor?.draw(options, session);
  }

  public releasePass(passUid: number): void {
    this.adaptor?.releasePass?.(passUid);
  }

  public hasDraws(passBit: number): boolean {
    const batches = this.batches;

    for (let i = 0; i < batches.length; i++) {
      const list = batches[i].drawLists[passBit];
      if (list && list.view.count > 0) return true;
    }

    return false;
  }

  public renderableCount(passBit: number): number {
    const batches = this.batches;
    let count = 0;

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (list) count += list.view.count;
    }

    return count;
  }

  /** The scene batch, always first, holds world-space spheres, and a `BatchedMesh3D`'s are batch-local */
  public renderableBounds(passBit: number, out: Box): void {
    const batches = this.batches;

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      if (!batch.renderData._worldVisible) continue;
      const list = batch.drawLists[passBit];
      if (!list || list.view.count === 0) continue;

      const batchMatrix = b === 0 ? null : batch.renderData.worldTransform;
      const items = list.view.items;
      const renderableIndices = list.view.renderableIndices;

      for (let i = 0; i < list.view.count; i++) {
        const item = items[renderableIndices[i]];
        if (item._worldVisible === 0) continue;
        const sphere = item.boundingSphere;
        if (sphere.radius < 0) continue;

        const world = batchMatrix ? sphere.applyMatrix4(batchMatrix, scratchSphere) : sphere;
        out.union(world.getBounds(scratchBox));
      }
    }
  }

  /** Refills each user batch's `_dirtyIndices` from the start, since appending every index could run past its end */
  public onShaderSettingsChanged(): void {
    this.shaderVersion = ++shaderVersionCount;
    const meshes = this.meshes.items;
    for (let i = 0; i < meshes.length; i++) meshes[i]._markBatchDirty();

    const batches = this.batches;
    for (let b = 1; b < batches.length; b++) {
      const batch = batches[b];
      const items = batch.items;
      for (let i = 0; i < items.length; i++) items[i]._batchDirty = true;
      if (batch._dirtyIndices) {
        for (let i = 0; i < items.length; i++) batch._dirtyIndices[i] = i;
        batch._dirtyCount = items.length;
      }
    }
  }

  public invalidateDrawCaches(): void {
    const batches = this.batches;

    for (let b = 0; b < batches.length; b++) batches[b].invalidateDrawCaches();
  }

  public invalidateBundleCaches(passBit?: number): void {
    const batches = this.batches;

    for (let b = 0; b < batches.length; b++) {
      if (passBit === undefined) {
        batches[b].invalidateBundleCaches();
        continue;
      }
      const list = batches[b].drawLists[passBit];
      if (list) list.gpuData.bundleDirtyId++;
    }
  }

  /** Frees the batches' GPU state, the mesh adaptor and the bone pit's buffers, which the next render makes again */
  public unload(): void {
    const batches = this.batches;

    for (let b = 0; b < batches.length; b++) batches[b].unload();

    this.adaptor?.destroy();
    this.adaptor = null;
    this.bonePit.unload();
  }

  /** The view calls it once its scene has detached through it, and after the last of its `unload` calls */
  public destroy(): void {
    const morphedMeshes = this.morphedMeshes.items;
    for (let i = 0; i < morphedMeshes.length; i++) {
      const morph = morphedMeshes[i]._morph!;
      morph._store?.freeSlot(morph);
    }

    this.sceneBatch.destroy();
    this.bonePit.destroy();

    (this.meshes as UnstableList<Mesh3D> | null) = null;
    this.meshSlots.items.length = 0;
    this.meshSlots.count = 0;
    (this.skinnedMeshes as UnstableList<Mesh3D> | null) = null;
    (this.morphedMeshes as UnstableList<Mesh3D> | null) = null;
    (this.renderablesToUpdate as MeshPipe['renderablesToUpdate'] | null) = null;
    (this.batches as Mesh3DBatch[] | null) = null;
  }

  /**
   * The pit refills every frame, so a skeleton's base moves when a skinned mesh joins or leaves, or the pit starts or
   * stops keeping previous matrices, and the store row that bakes the base is re-emitted when it moves
   */
  private _refillBonePit(): void {
    const bonePit = this.bonePit;
    const relaid = bonePit.keepPrevious(this.view3d._readsPreviousTransforms);
    bonePit.clear();
    const skinnedMeshes = this.skinnedMeshes.items;
    for (let i = 0; i < skinnedMeshes.length; i++) {
      const mesh = skinnedMeshes[i];
      const skeleton = mesh.skeleton!;
      skeleton.updateWorld();
      const base = bonePit.add(skeleton);
      if (relaid || mesh._lastBonePitIndex !== base) {
        mesh._lastBonePitIndex = base;
        mesh._markStoreDirty();
      }
    }
    bonePit.update();
  }

  /** Runs before the batch walks, so a store row a mesh takes this frame starts its previous copy at its own value */
  private _keepPreviousStores(): void {
    const keep = this.view3d._readsPreviousTransforms;
    const batches = this.batches;
    for (let b = 0; b < batches.length; b++) {
      if (batches[b].storeBuffer.keepPrevious(keep)) batches[b].invalidateBundleCaches();
    }
  }

  /**
   * Drains the mesh update queue, keeping meshes queued during the drain for next frame. A geometry is packed before its
   * row is staged, since the row bakes the atlas `baseVertex`
   */
  private _updateSceneBatch(renderer: WebGLRenderer | WebGPURenderer, adaptor: MeshAdaptor): void {
    const view3d = this.view3d;
    const sceneBatch = this.sceneBatch;
    const mesh3d = renderer.mesh3d;
    const geomStore = mesh3d.geometryDataStoreBuffer;
    const store = sceneBatch.storeBuffer;
    const queue = this.renderablesToUpdate;
    const queued = queue.list;
    const queuedCount = queue.index;
    for (let i = 0; i < queuedCount; i++) {
      const renderable = queued[i];
      if (renderable._updateQueue !== queue) continue;
      renderable.didRenderableUpdate = false;

      const material = renderable.material;

      const membershipMask = renderable.renderPassMask;
      if (membershipMask !== renderable._lastRenderPass) {
        sceneBatch.setPassesAt(this.meshSlots.getIndex(renderable), membershipMask);
      }

      let rebuildsLists = false;
      if (renderable._lastDescriptorDirtyId !== material._descriptorDirtyId) {
        rebuildsLists = renderable._lastDescriptorDirtyId !== -1;
        renderable._lastDescriptorDirtyId = material._descriptorDirtyId;
        renderable._batchDirty = true;
      }

      if (renderable._lastRenderPass === 0) continue;

      const geometry = renderable.geometry;
      const unpacked = geometry._geometryAtlasAllocation === null && !geometry.dynamic;
      if (renderable._batchDirty || unpacked) {
        renderable._batchDirty = false;
        rebuildsLists ||= unpacked && geometry._atlasVacated;

        renderer.material3d.materialStoreBuffer.register(material);

        if (!geometry.dynamic) {
          geometry._geometryAtlasAllocation = mesh3d.atlasPool.allocate(geometry);
        }
        geomStore.set(geometry);

        if (!renderable._storeDirty && renderable._storeIndex >= 0) {
          const row = renderable._storeIndex;
          const matLane = row * MESH3D_STORE_STRIDE + MESH3D_LANE_MATERIAL;
          if (store.u32Data[matLane] !== material.materialIndex) {
            store.u32Data[matLane] = material.materialIndex;
            store.markDirty(row);
          }
        }

        let bits = renderable.renderPassMask;
        while (bits) {
          const bit = bits & -bits;
          const pass = view3d.passByBit[bit];
          bits ^= bit;
          if (!pass) continue;
          this._ensurePassShader(renderable, sceneBatch, pass, adaptor);
          this._updateInDrawList(pass, renderable, sceneBatch, rebuildsLists, adaptor);
        }
      }

      if (renderable._storeDirty) {
        renderable._storeDirty = false;
        store.set(renderable);
      }
    }

    const requeued = queue.index - queuedCount;
    for (let i = 0; i < requeued; i++) queued[i] = queued[queuedCount + i];
    clearList(queued, requeued);
    queue.index = requeued;

    store.update();
  }

  /**
   * Skips a slot in no pass, which `Mesh3DBatch.setPassesAt` re-queues when it joins one; packs each geometry before
   * staging its row, as `_updateSceneBatch` does
   */
  private _updateUserBatches(renderer: WebGLRenderer | WebGPURenderer, adaptor: MeshAdaptor): void {
    const view3d = this.view3d;
    const mesh3d = renderer.mesh3d;
    const geomStore = mesh3d.geometryDataStoreBuffer;
    for (let b = 1; b < this.batches.length; b++) {
      const batch = this.batches[b];
      const dirtyIndices = batch._dirtyIndices!;
      const dirtyCount = batch._dirtyCount;

      for (let d = 0; d < dirtyCount; d++) {
        const item = batch.items[dirtyIndices[d]];
        item._batchDirty = false;
        const passes = item._lastRenderPass;
        if (passes === 0) continue;

        const material = item.material;
        let rebuildsLists =
          item.geometry._geometryAtlasAllocation === null && !item.geometry.dynamic && item.geometry._atlasVacated;
        if (item._lastDescriptorDirtyId !== material._descriptorDirtyId) {
          rebuildsLists ||= item._lastDescriptorDirtyId !== -1;
          item._lastDescriptorDirtyId = material._descriptorDirtyId;
        }

        renderer.material3d.materialStoreBuffer.register(material);

        if (!item.geometry.dynamic) {
          item.geometry._geometryAtlasAllocation = mesh3d.atlasPool.allocate(item.geometry);
        }
        geomStore.set(item.geometry);

        batch.storeBuffer.u32Data[item._storeIndex * MESH3D_STORE_STRIDE + MESH3D_LANE_MATERIAL] =
          material.materialIndex;
        batch.storeBuffer.u32Data[item._storeIndex * MESH3D_STORE_STRIDE + MESH3D_LANE_GEOMETRY] =
          item.geometry._geometryDataIndex;
        batch.storeBuffer.markDirty(item._storeIndex);

        let bits = passes;
        while (bits) {
          const bit = bits & -bits;
          const pass = view3d.passByBit[bit];
          bits ^= bit;
          if (!pass) continue;
          this._ensurePassShader(item, batch, pass, adaptor);
          this._updateInDrawList(pass, item, batch, rebuildsLists, adaptor);
        }
      }
      batch._dirtyCount = 0;
      batch.storeBuffer.update();
      batch.instanceStoreBuffer?.update();
    }
  }

  /**
   * Morphed geometry rows bake the atlas `baseVertex`, which growth and compaction move without dirtying a mesh; runs
   * after the batch walks, so this frame's allocations are in place
   */
  private _restampMorphedGeometry(mesh3d: MeshSystemGpu | MeshSystemGl): void {
    const geomStore = mesh3d.geometryDataStoreBuffer;
    const atlasBufferVersion = mesh3d.atlasPool.bufferVersion;
    if (this._lastAtlasBufferVersion !== atlasBufferVersion) {
      this._lastAtlasBufferVersion = atlasBufferVersion;
      const morphedMeshes = this.morphedMeshes.items;
      for (let i = 0; i < morphedMeshes.length; i++) geomStore.set(morphedMeshes[i].geometry);
    }
  }

  /**
   * Writes the mesh's shader, state and topology for `pass` into its pass entry, in place, since other code holds the
   * entry. A fresh entry only takes the state and topology. A stale or missing one takes the shader its material kept
   * for the mesh's key, or has the mesh adaptor compile one, and drops the merged shader. After `markStale` it always
   * compiles
   */
  private _ensurePassShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass, adaptor: MeshAdaptor): void {
    const bit = pass.bit;
    const material = mesh.material;
    const materialEntry = material._passes[bit];
    const ownDescriptor =
      (materialEntry && materialEntry.shaderDescriptor) || (pass.descriptor && pass.descriptor.shaderDescriptor);
    const drawsAsPass = !!pass.level || !!ownDescriptor;

    if (!drawsAsPass && bit !== (material._passBit & RenderPassBit.MATERIAL_PASS_MASK)) return;

    const passDescriptor = drawsAsPass ? pass.descriptor : undefined;
    const state = (materialEntry && materialEntry.state) || (passDescriptor && passDescriptor.state) || material.state;
    const topology =
      (materialEntry && materialEntry.topology) ||
      (passDescriptor && passDescriptor.topology) ||
      material.topology ||
      mesh.geometry.topology;
    const viewShaderVersion = this.shaderVersion;
    const cache = mesh._passCache[bit];

    if (cache && !cache.isStaleFor(mesh, viewShaderVersion)) {
      cache.state = state;
      cache.topology = topology;

      return;
    }

    const shaderKey =
      cache && cache.keepsShaderKeyFor(mesh) ? cache.shaderKey : this._computeShaderKey(mesh, batch, bit);
    const kept = cache && cache.lastGeometryUid === -1 ? undefined : material._meshShaders.get(shaderKey);
    let shader: Shader;
    let bindsMaterial: boolean;

    if (
      kept &&
      kept.lastViewShaderVersion === viewShaderVersion &&
      kept.lit === material.lit &&
      kept.vertexColors === material.vertexColors &&
      kept.colorSpace === material.colorSpace &&
      !kept.shader._destroyed
    ) {
      shader = kept.shader;
      bindsMaterial = kept.bindsMaterial;
    } else {
      ({ shader, bindsMaterial } = adaptor.compilePassShader(mesh, batch, pass));
      material._meshShaders.set(shaderKey, {
        shader,
        bindsMaterial,
        lastViewShaderVersion: viewShaderVersion,
        lit: material.lit,
        vertexColors: material.vertexColors,
        colorSpace: material.colorSpace,
      });
    }

    if (cache) {
      cache.shader = shader;
      cache.mergedShader = null;
      cache.state = state;
      cache.topology = topology;
      cache.bindsMaterial = bindsMaterial;
      cache.claimBuiltFrom(mesh, viewShaderVersion, shaderKey);
    } else {
      (mesh._passCache[bit] = new MeshPassCache(shader, state, topology, bindsMaterial)).claimBuiltFrom(
        mesh,
        viewShaderVersion,
        shaderKey,
      );
    }
  }

  /**
   * The mesh's key for the pass, from every input that picks a bit except the material and the view, as
   * `meshShaderInputs`, `meshShaderBitsGpu` and `meshShaderBitsGl` read them. A new input joins this key and
   * `MeshPassCache.keepsShaderKeyFor`
   */
  private _computeShaderKey(mesh: Mesh3DData, batch: Mesh3DBatch, bit: number): number {
    const geometry = mesh.geometry;
    let extraBits = '';
    for (let i = 0; i < geometry.extraBits.length; i++) extraBits += `${geometry.extraBits[i].name},`;

    const name =
      `${bit}|${geometry.attributeKey}|${extraBits}|${geometry.hasMorphNormals}|${mesh.billboardMode}|` +
      `${mesh.receiveShadow}|${!!mesh._morph}|${!!mesh.skeleton}|${batch.instanceStoreBuffer?.layout.key ?? ''}`;
    let key = meshShaderKeys.get(name);
    if (key === undefined) meshShaderKeys.set(name, (key = meshShaderKeys.size));

    return key;
  }

  /**
   * Updates a mesh in the pass's draw list, and its keys, after its shader, material or geometry changed;
   * `_ensurePassShader` must have written its pass entry first, and a mesh with no entry gets no key
   */
  private _updateInDrawList(
    pass: RenderPass,
    item: Mesh3DData,
    batch: Mesh3DBatch,
    rebuildsLists: boolean,
    adaptor: MeshAdaptor,
  ): void {
    const bit = pass.bit;
    const list = batch.drawLists[bit];

    if (rebuildsLists || !pass._updatesViewKey) {
      list.drawDirtyId++;
    } else {
      list.move(item);
      batch._editsPending = true;
    }

    const cache = item._passCache[bit];
    if (!cache) return;
    updateMesh3DKeys(item, cache, adaptor.computeBatchKey(item, bit));
    if (pass._updatesViewKey) list.view.updateKey(item.uid, item._sortKey);
  }

  /**
   * Invalidates the draw caches over the pipe's own stores when one grows; the adaptor's `update` does it for the
   * renderer's stores, and the view pipe for the material store
   */
  private _invalidateGrownStores(): void {
    for (let b = 0; b < this.batches.length; b++) {
      const batch = this.batches[b];
      const storeVersion = batch.storeBuffer.bufferVersion;
      if (batch._lastStoreBufferVersion !== storeVersion) {
        batch._lastStoreBufferVersion = storeVersion;
        batch.invalidateDrawCaches();
      }
    }
    const boneVersion = this.bonePit.bufferVersion;
    if (this._lastBonePitBufferVersion !== boneVersion) {
      this._lastBonePitBufferVersion = boneVersion;
      this.invalidateDrawCaches();
    }
  }
}
