import { clearList } from 'pixi.js';
import type { BindGroup, Shader } from 'pixi.js';

import type { GeometryAtlasPool } from '../geometry/GeometryAtlasPool';
import { Box } from '../math/shapes/Box';
import { Sphere } from '../math/shapes/Sphere';
import type { BatchedMesh3D } from '../scene/BatchedMesh3D';
import { Mesh3D } from '../scene/Mesh3D';
import type { View3D } from '../scene/View3D';
import { StableList } from '../utils/StableList';
import { UnstableList } from '../utils/UnstableList';
import { Mesh3DBatch } from './batcher/Mesh3DBatch';
import { MeshPassCache } from './batcher/Mesh3DData';
import type { Mesh3DData } from './batcher/Mesh3DData';
import { updateMesh3DKeys } from './batcher/updateMesh3DKeys';
import { BonePit } from './buffers/BonePit';
import type { GeometryDataStoreBuffer } from './buffers/GeometryDataStoreBuffer';
import { MESH3D_LANE_GEOMETRY, MESH3D_LANE_MATERIAL, MESH3D_STORE_STRIDE } from './buffers/Mesh3DDataStoreBuffer';
import type { MorphStoreBuffer } from './buffers/MorphStoreBuffer';
import { DrawModeBit } from './DrawPipe';
import type { DrawPipe, PipeDrawOptions } from './DrawPipe';
import type { View3DPipeGl } from './gl/View3DPipeGl';
import type { View3DPipeGpu } from './gpu/View3DPipeGpu';
import { RenderPassBit } from './render-passes/RenderPass';
import type { RenderPass } from './render-passes/RenderPass';
import type { RenderSession } from './render-passes/RenderSession';
import { getMeshBillboardBit } from './shader/bits/meshBillboardBits';
import type { MaterialShaderInputs } from './shader/MaterialShaderInputs';
import type { ShaderDescriptor } from './shader/ShaderDescriptor';

const scratchSphere = new Sphere();
const scratchBox = new Box();
const scratchInputs: MaterialShaderInputs = {
  normal: false,
  uv: undefined,
  uv1: undefined,
  tangent: false,
  color: false,
  billboard: undefined,
  shapeBits: undefined,
  receiveShadow: true,
};

/**
 * What a mesh gives its material's shader: the attributes its geometry has, and how it draws, with the billboard bit
 * for its mode and its material's `lit`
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
  scratchInputs.billboard =
    mesh.billboardMode === 'none' ? undefined : getMeshBillboardBit(mesh.billboardMode, mesh.material.lit);
  scratchInputs.shapeBits = mesh.geometry.extraBits;
  scratchInputs.receiveShadow = mesh.receiveShadow;

  return scratchInputs;
}

/**
 * The stores every view's mesh pipe on one renderer shares, which the mesh update writes: `MeshPipeSharedGpu` or
 * `MeshPipeSharedGl`
 * @internal
 */
export interface MeshPipeShared {
  readonly atlasPool: GeometryAtlasPool;
  readonly geometryDataStoreBuffer: GeometryDataStoreBuffer;
  readonly morphStoreBuffer: MorphStoreBuffer;
}

/**
 * The half of the mesh pipe that draws, `MeshPipeGpu` or `MeshPipeGl`: made by the renderer's view pipe at the first
 * `MeshPipe.update` with something to draw, and freed by `MeshPipe.unload`
 * @internal
 */
export interface MeshPipeBackend {
  /** The mesh stores, bound at `PIPE_GROUP`; `bindBatchStorage` points three of its slots at each batch */
  readonly bindGroup: BindGroup;

  /** The stores this renderer's mesh pipes share; `update` uploads them */
  readonly shared: MeshPipeShared;

  /** The key the batcher splits its runs on, from the mesh's entry for the pass; the entry must exist */
  computeBatchKey(item: Mesh3DData, bit: number): number;

  /**
   * Compiles the mesh's shader for a pass: `ownDescriptor` as it is when it has a template, else the material's bits
   * at the pass's level. `MeshPipe` decides when, and writes the result into the mesh's entry for the pass
   */
  compilePassShader(
    mesh: Mesh3DData,
    batch: Mesh3DBatch,
    pass: RenderPass,
    ownDescriptor: ShaderDescriptor | undefined,
  ): { shader: Shader; bindsMaterial: boolean };

  /**
   * Uploads the shared stores, rebuilds the pipe's draw data when one was reallocated, and re-binds the stores; runs
   * after the mesh update has written them
   */
  update(): void;

  prepare?(draw: PipeDrawOptions, session: RenderSession): void;

  draw(draw: PipeDrawOptions, session: RenderSession): void;

  releasePass?(passUid: number): void;

  destroy(): void;
}

/** The last value a mesh pipe took for its `shaderVersion`; one counter for every view's, so no two share one */
let shaderVersionCount = 0;

/**
 * A view's meshes, and the pipe that draws them
 *
 * This half is made with the view and needs no renderer: the batches, the mesh lists, the bone pit, what attaches to
 * them and the mesh half of the frame's update. Its backend, made by the first update with something to draw, draws.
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

  /** The half that draws, from the first update with a mesh or a batch until `unload` */
  public backend: MeshPipeBackend | null = null;

  /**
   * Takes a new value when a view setting that picks a shader bit changes; unique across views, so a mesh's pass
   * entry (`MeshPassCache.isStaleFor`) goes stale on a change or a move to another view
   */
  public shaderVersion = ++shaderVersionCount;

  private _lastBonePitBufferVersion = 0;

  /**
   * A watermark of its own, apart from the backend's: with one shared watermark, whichever check read it first would
   * hide the change from the other
   */
  private _lastAtlasBufferVersion = 0;

  constructor(view3d: View3D) {
    this.view3d = view3d;
  }

  /** Whether the pipe holds no mesh and no batch now; `meshSlots.count` would count the holes meshes leave */
  private _holdsNothing(): boolean {
    return this.meshes.items.length === 0 && this.batches.length === 1;
  }

  /**
   * Registers a mesh or a batch of the view's scene; its subtree is the view's to walk. A mesh asks for its store row
   * here, since one switched in from another pipe has no transform update queued to ask for it. The row is written
   * with the mesh's current visibility, so `_lastWorldVisible` takes it too, and the next flip writes the lane
   */
  public attach(node: Mesh3D | BatchedMesh3D): void {
    if (!(node instanceof Mesh3D)) {
      this.batches.push(node.batch);
      this.batchesDirtyId++;

      return;
    }

    this.meshes.add(node);
    this.meshSlots.add(node);
    node._sceneBatch = this.sceneBatch;
    node._renderQueue = this.renderablesToUpdate;
    node._lastWorldVisible = node._worldVisible;

    if (node.skeleton) {
      this.skinnedMeshes.add(node);
    }

    if (node._morph) {
      this.morphedMeshes.add(node);
    }
    node.geometry._users.add(node);
    node.material._users.add(node);
    node._markBatchDirty();
    node._markStoreDirty();
  }

  /** Unregisters a mesh or a batch; a queue entry a mesh leaves behind is skipped by the drain */
  public detach(node: Mesh3D | BatchedMesh3D): void {
    if (!(node instanceof Mesh3D)) {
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
    node.geometry._users.remove(node);
    node.material._users.remove(node);
    node._lastBonePitIndex = -1;
    node._sceneBatch = null;
    node._renderQueue = null;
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
   * The mesh half of the frame's update, then the backend's. Bones and morphs settle before the batch walks, since
   * store rows copy their offsets, and `Mesh3DBatch.applyEdits` runs last, once every joining item has its keys.
   *
   * The first update with a mesh or a batch makes the backend, so a view with none makes neither it nor the renderer's
   * shared mesh stores. Until then the queue can hold only nodes that left, which it drops.
   */
  public update(session: RenderSession): void {
    const viewPipe = session.renderer.renderPipes.view3d;

    if (!this.backend) {
      if (this._holdsNothing()) {
        const queue = this.renderablesToUpdate;
        clearList(queue.list, queue.index);
        queue.index = 0;

        return;
      }
      this.backend = viewPipe.createMeshPipe(this);
    }
    const backend = this.backend;

    this._refillBonePit();
    backend.shared.morphStoreBuffer.sync(this.morphedMeshes.items);

    this._updateSceneBatch(viewPipe, backend);
    this._updateUserBatches(viewPipe, backend);

    this._restampMorphedGeometry(backend.shared);
    this._invalidateGrownStores();

    const batches = this.batches;
    for (let b = 0; b < batches.length; b++) batches[b].applyEdits();

    backend.update();
  }

  public prepare(draw: PipeDrawOptions, session: RenderSession): void {
    this.backend?.prepare?.(draw, session);
  }

  public draw(draw: PipeDrawOptions, session: RenderSession): void {
    this.backend?.draw(draw, session);
  }

  public releasePass(passUid: number): void {
    this.backend?.releasePass?.(passUid);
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

  /** Frees the batches' GPU state, the backend and the bone pit's buffers, which the next render makes again */
  public unload(): void {
    const batches = this.batches;

    for (let b = 0; b < batches.length; b++) batches[b].unload();

    this.backend?.destroy();
    this.backend = null;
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
   * The pit refills every frame, so a skeleton's base moves when a skinned mesh joins or leaves, and the store row that
   * bakes the base is re-emitted when it moves
   */
  private _refillBonePit(): void {
    const bonePit = this.bonePit;
    bonePit.clear();
    const skinnedMeshes = this.skinnedMeshes.items;
    for (let i = 0; i < skinnedMeshes.length; i++) {
      const mesh = skinnedMeshes[i];
      const skeleton = mesh.skeleton!;
      skeleton.updateWorld();
      const base = bonePit.add(skeleton);
      if (mesh._lastBonePitIndex !== base) {
        mesh._lastBonePitIndex = base;
        mesh._markStoreDirty();
      }
    }
    bonePit.update();
  }

  /**
   * Drains the mesh update queue, keeping meshes queued during the drain for next frame. A geometry is packed before its
   * row is staged, since the row bakes the atlas `baseVertex`
   */
  private _updateSceneBatch(pipe: View3DPipeGpu | View3DPipeGl, backend: MeshPipeBackend): void {
    const view3d = this.view3d;
    const sceneBatch = this.sceneBatch;
    const shared = backend.shared;
    const geomStore = shared.geometryDataStoreBuffer;
    const queue = this.renderablesToUpdate;
    const queued = queue.list;
    const queuedCount = queue.index;
    for (let i = 0; i < queuedCount; i++) {
      const renderable = queued[i];
      if (renderable._pipe !== this) continue;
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

        pipe.materialStoreBuffer.register(material);

        if (!geometry.dynamic) {
          geometry._geometryAtlasAllocation = shared.atlasPool.allocate(geometry);
        }
        geomStore.set(geometry);

        let bits = renderable.renderPassMask;
        while (bits) {
          const bit = bits & -bits;
          const pass = view3d.passByBit[bit];
          bits ^= bit;
          if (!pass) continue;
          this._ensurePassShader(renderable, sceneBatch, pass, backend);
          this._rekeyInPass(pass, renderable, sceneBatch, rebuildsLists, backend);
        }
      }

      if (renderable._storeDirty) {
        renderable._storeDirty = false;
        sceneBatch.storeBuffer.set(renderable);
      }
    }

    const requeued = queue.index - queuedCount;
    for (let i = 0; i < requeued; i++) queued[i] = queued[queuedCount + i];
    clearList(queued, requeued);
    queue.index = requeued;

    sceneBatch.storeBuffer.update();
  }

  /**
   * Skips a slot in no pass, which `Mesh3DBatch.setPassesAt` re-queues when it joins one; packs each geometry before
   * staging its row, as `_updateSceneBatch` does
   */
  private _updateUserBatches(pipe: View3DPipeGpu | View3DPipeGl, backend: MeshPipeBackend): void {
    const view3d = this.view3d;
    const shared = backend.shared;
    const geomStore = shared.geometryDataStoreBuffer;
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

        pipe.materialStoreBuffer.register(material);

        if (!item.geometry.dynamic) {
          item.geometry._geometryAtlasAllocation = shared.atlasPool.allocate(item.geometry);
        }
        geomStore.set(item.geometry);

        batch.storeBuffer.u32Data[item._storeIndex * MESH3D_STORE_STRIDE + MESH3D_LANE_MATERIAL] =
          material._materialIndex;
        batch.storeBuffer.u32Data[item._storeIndex * MESH3D_STORE_STRIDE + MESH3D_LANE_GEOMETRY] =
          item.geometry._geometryDataIndex;
        batch.storeBuffer.markDirty(item._storeIndex);

        let bits = passes;
        while (bits) {
          const bit = bits & -bits;
          const pass = view3d.passByBit[bit];
          bits ^= bit;
          if (!pass) continue;
          this._ensurePassShader(item, batch, pass, backend);
          this._rekeyInPass(pass, item, batch, rebuildsLists, backend);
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
  private _restampMorphedGeometry(shared: MeshPipeShared): void {
    const geomStore = shared.geometryDataStoreBuffer;
    const atlasBufferVersion = shared.atlasPool.bufferVersion;
    if (this._lastAtlasBufferVersion !== atlasBufferVersion) {
      this._lastAtlasBufferVersion = atlasBufferVersion;
      const morphedMeshes = this.morphedMeshes.items;
      for (let i = 0; i < morphedMeshes.length; i++) geomStore.set(morphedMeshes[i].geometry);
    }
  }

  /**
   * Writes the mesh's shader, state and topology for `pass` into its pass entry, in place, since other code holds the
   * entry. A fresh entry only takes the state and topology; a stale or missing one has the backend compile again,
   * which drops the merged shader
   */
  private _ensurePassShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass, backend: MeshPipeBackend): void {
    const bit = pass.bit;
    const material = mesh.material;
    const materialEntry = material._passes[bit];
    const ownDescriptor =
      (materialEntry && materialEntry.shaderDescriptor) || (pass.descriptor && pass.descriptor.shaderDescriptor);
    const level = pass.level;
    const drawsAsPass = !!level || !!ownDescriptor;

    if (!drawsAsPass && bit !== (material._passBit & RenderPassBit.MATERIAL_PASS_MASK)) return;

    const passEntry = drawsAsPass ? pass.descriptor : undefined;
    const state = (materialEntry && materialEntry.state) || (passEntry && passEntry.state) || material.state;
    const topology =
      (materialEntry && materialEntry.topology) ||
      (passEntry && passEntry.topology) ||
      material.topology ||
      mesh.geometry.topology;
    const viewShaderVersion = this.shaderVersion;
    const cache = mesh._passCache[bit];

    if (cache && !cache.isStaleFor(mesh, viewShaderVersion)) {
      cache.state = state;
      cache.topology = topology;

      return;
    }

    if (ownDescriptor && !level && !ownDescriptor.template) {
      throw new Error(
        `[MeshPipe] The '${pass.name}' pass draws ${material.constructor.name} with a shader that has no ` +
          "template. Give the pass a `level`, such as 'shape', to draw it with the material's own bits, or " +
          'give the shader a template of its own.',
      );
    }

    const { shader, bindsMaterial } = backend.compilePassShader(mesh, batch, pass, ownDescriptor);

    if (cache) {
      cache.shader = shader;
      cache.mergedShader = null;
      cache.state = state;
      cache.topology = topology;
      cache.bindsMaterial = bindsMaterial;
      cache.claimBuiltFrom(mesh, viewShaderVersion);
    } else {
      (mesh._passCache[bit] = new MeshPassCache(shader, state, topology, bindsMaterial)).claimBuiltFrom(
        mesh,
        viewShaderVersion,
      );
    }
  }

  /**
   * Re-keys a mesh in a pass whose shader, material or geometry changed; `_ensurePassShader` must have written its pass
   * entry first, and a mesh with no entry gets no key
   */
  private _rekeyInPass(
    pass: RenderPass,
    item: Mesh3DData,
    batch: Mesh3DBatch,
    rebuildsLists: boolean,
    backend: MeshPipeBackend,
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
    updateMesh3DKeys(item, cache, backend.computeBatchKey(item, bit));
    if (pass._updatesViewKey) list.view.updateKey(item.uid, item._sortKey);
  }

  /** Covers the pipe's own stores; the backend's `update` covers the shared ones, and the view pipe the material store */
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
