# The mesh pipe owns its state

A design for the step after "batching moves into the mesh pipe". All nine steps are built, and the as-built notes below say where the build differs from the design. Line numbers in "Where each piece lives now" are from `d24f3bf5`, before the work.

Drawing already lives in pipes. Mesh state does not: the view, the two view pipes, materials, geometry and the shader compilers still hold it. So a view with only grass builds mesh machinery, and a new pipe has to work around it. This step moves that state into `MeshPipe` and its two backends.

## Where each piece lives now

**4. Mesh stores on the view pipes.**

- `src/core/gpu/View3DPipeGpu.ts:88-95` and `src/core/gl/View3DPipeGl.ts:78-85` hold the morph store, the geometry store, the atlas pool and the batcher, one of each per renderer. Line 86 and line 76 hold the material store, which stays.
- `View3DPipeGpu.ts:328-330` and `View3DPipeGl.ts:275-277` upload them each frame. `View3DPipeGpu.ts:332-342` and `View3DPipeGl.ts:279-281` compare their versions through a shared check, detectSharedCacheInvalidation, and, on any growth, rebuild every pipe's draw data. The watermarks are on `View3DGlobalData` (`src/scene/View3DGlobalData.ts:19-23`).
- `src/pipes/mesh/MeshPipe.ts:200-207` and `:366-500` reach all of them through `session.renderer.renderPipes.view3d`. So do `MeshAdaptorGpu.ts:161-163`, `MeshAdaptorGl.ts:131-133` and `src/pipes/mesh/gl/bits/meshPipeBitGl.ts:71`.

**5. Mesh state on the view.**

- `src/scene/View3D.ts:722` is `meshes`, a dense list of every `Mesh3D`. Its one reader in `src` is `MeshPipe.onShaderSettingsChanged` (`MeshPipe.ts:280`).
- `View3D.ts:785` is the bone pit, with its watermark at `:788` and a second atlas watermark at `:795`. `MeshPipe.ts:346`, `:495` and `:540` use them. Bone pit growth rebuilds every pipe (`MeshPipe.ts:543`).
- `View3D.ts:808` is the mesh update queue, filled at `:1574` and drained at `MeshPipe.ts:370`.
- `View3D.ts:1627-1632` and `:1658-1663` test `instanceof BatchedMesh3D` and `instanceof Mesh3D` to attach and detach. `:1971-1977` unlinks a root that is a mesh by hand, since the root never detaches.
- `View3DPipeGpu.ts:307` and `View3DPipeGl.ts:254` return early when the mesh pipe is the only pipe and `MeshPipe.isEmpty()` (`MeshPipe.ts:128`).

**6. Mesh lists on resources.**

- `src/materials/BaseMaterial3D.ts:533` is `_meshes`, and `:540` is `_pipes`. `_markDescriptorDirty` (`:1073-1078`) marks each mesh dirty and then calls each pipe's `onShaderSettingsChanged`. `disablePass` (`:1069-1070`) queues each mesh.
- `src/geometry/Geometry3D.ts:424` is `_meshes`. `unload` (`:751-752`) marks each mesh dirty.
- `MeshPipe.ts:151-152` and `:173-174`, `Mesh3D.ts:374-375`, `:430-431` and `:713-714`, and `View3D.ts:1973-1974` keep both lists.
- The batcher's stamps sit on the resources too: `_captureTick` (`BaseMaterial3D.ts:501`, `Geometry3D.ts:437`), `_lastTextureDirtyId` (`BaseMaterial3D.ts:549`) and `_textureSetId` (`:514`).

**7. Mesh choices in the shader compilers.**

- `src/core/gpu/shader/MaterialSystemGpu.ts:586-590` and `src/core/gl/shader/MaterialSystemGl.ts:375-379` turn `inputs.billboard`, a mesh's `BillboardMode`, into a bit with `getMeshBillboardBit`.
- `src/core/gpu/codegen/compileWgslSource.ts:80` and `src/core/gl/codegen/compileGlslSource.ts:74` put the batched-mesh instance reader first in the default plugins, so every compile runs it.

**Culling.**

- `src/core/DrawPipe.ts:52` and `:57` were PipeDrawOptions.cullResults and cullIndex, both `@internal`.
- src/core/render-passes/ForwardRenderPass.ts:52 made a `CullResults` per forward pass, handed it over at :58 and freed it at :109 and :114.
- `src/core/gpu/ShadowRenderPassGpu.ts:22` keeps one per light. `:66` sweeps detached batches from it, `:73-74` makes and trims it, and `shadowPassUtils.ts:97` frees it.
- Only `MeshAdaptorGpu` reads them (`MeshAdaptorGpu.ts:209`, `:220`, `:264`, `:277`, `:286`). WebGL never does. `GraphDebugSnapshot.ts:851-924` reads them for the debug overlay.

## Target

**The view** keeps the tree walk, lights, picking, the transform queue and the pipes. It keeps no mesh list, no bone pit and no mesh watermark. It never tests for a mesh class.

**`MeshPipe`** keeps the dense `meshes` list, moved as it is, beside `meshSlots`. It keeps the bone pit and both watermarks. Its backend keeps the cull results and the watermarks for the mesh stores, and uploads those stores.

**One object per renderer** holds what every view's mesh pipe shares: the batcher, the atlas pool, the geometry store and the morph store. I call it MeshPipeSharedGpu and MeshPipeSharedGl. The view pipe makes it the first time `createMeshAdaptor` runs and destroys it after its views unload. The view pipe never reads inside it. The material store stays on the view pipe, and its growth still rebuilds every pipe. Later the object became a renderer system, `renderer.mesh3d` (`MeshSystemGpu` and `MeshSystemGl`), which makes each piece the first time a mesh pipe reads it and frees them with the renderer, so the view pipe holds none of it. Later still the material store moved to `renderer.material3d`, made and freed the same way.

**`MeshPipe` makes its backend late.** `init` keeps the renderer. The first `update` with something attached makes the backend. A view with only grass makes neither the backend nor the shared object.

### `renderPipeId`

```ts
// Container3D
public readonly renderPipeId: string | null = null; // null: the node draws nothing itself
```

`Mesh3D` defaults to `'mesh'` and takes `Mesh3DOptions.renderPipeId`. `BatchedMesh3D` is `'mesh'` and takes no option. A plain `Container3D`, a light and a camera are `null`.

The block shows the field as it is now. The plan had a getter and setter, and a _pipe field the view set on attach. On 11 December `renderPipeId` became a plain `readonly` field. `Container3DOptions.renderPipeId` sets it, `Mesh3D` passes its own option or `'mesh'`, and `BatchedMesh3D` passes `'mesh'`. The setter, the _renderPipeId field behind it and View3D._switchPipe went, with the tests that moved a mesh between pipes.

### `DrawPipe`

Routing needs attach and detach on pipes. This reverses the 5 December line that `DrawPipe` gets none until a second pipe needs scene nodes. Four optional members, of which three were built (see "The first-frame problem" for `isEmpty`):

```ts
/** The `renderPipeId` this pipe takes scene nodes for */
readonly id?: string;
/** A node with this pipe's id joined the view's scene; can come before `init` */
attach?(node: Container3D): void;
/** The node left the scene, or switched to another pipe */
detach?(node: Container3D): void;
/** Whether the pipe has nothing to draw in any pass; asked before `update`. Left out means it has */
isEmpty?(): boolean;
```

`MeshPipe.id` is `'mesh'`. The view keeps a new `Record<string, DrawPipe>`, _pipeById, filled where `_pipes` is filled. `_attach` does one lookup, sets the node's new _pipe field and calls `attach`. `_detach` calls that pipe's `detach` and clears the field. A root that is a mesh detaches the same way in `destroy`. (11 December: the field is gone, since `renderPipeId` is readonly and the view's pipes are fixed. `_detach` looks the pipe up again by the node's id, `destroy` detaches the root itself only when the scene outlives the view, and the mesh pipe's drain skips a mesh whose `_updateQueue` isn't its own.)

A node whose id has no pipe stays in the tree. Transforms, picking and raycasts work. It draws nothing, and the view warns once per id.

### Switching at runtime

The update queue stays on the view and becomes one list per pipe id, the way `_childrenToUpdate` is one list per depth. A node holds its list from attach, so a push costs what it costs now. `didRenderableUpdate` and the queue call move down to `Container3D`, as _queueRenderableUpdate. Each pipe drains its own list, and skips a node it no longer holds.

After review, the mesh pipe owns the queue instead (decision A, 7 December). Only `Mesh3D` pushes and only the mesh pipe drains, so a queue on the view for another pipe filled with meshes no one drained. `MeshPipe.renderablesToUpdate` is the queue, `attach` gives a mesh it, and `_updateQueue`, `didRenderableUpdate` and _queueRenderableUpdate are back on `Mesh3D`. On 11 December the queue call took back its name from main, `_queueMeshUpdate`, since only a mesh has it again.

As built in step 3, the setter switches the node at once: the view calls the old pipe's `detach` and the new pipe's `attach`, as removing and adding the node would. An earlier draft had the setter raise a flag and the view walk the lists before the next update. That missed a node whose old id named no pipe, since it sits in no list, and it cost a check every frame. Switching at once costs nothing on a frame with no switch.

### `PipeDrawOptions`

PipeDrawOptions.cullResults and cullIndex go. One field replaces them:

```ts
/** The pass or the shadow cascade that asks: the same id every frame */
passUid: number;
```

`MeshAdaptorGpu` keeps a `Map` from `passUid` to `CullResults`. Its `update` sweeps detached batches once a frame and frees a pass unused for 120 frames, as `GrassAdaptorGpu.ts:12` does. `cullFrustum` stays.

Step 9 built the field as `owner: object`, the forward pass or the cascade's slot itself. Review then made it a number: the forward pass's `uid` or the cascade slot's, from one counter. Three things follow from the 120 frames. A cascade that redraws less often than that, such as one with `update: 0`, culls and records its bundle again when it next draws. A light that goes keeps its cascades' results for 120 frames, where before it gave them back at once. A view with nothing to draw runs no update, so its results wait for the next frame it draws or for the renderer's GC to unload it.

Later, `DrawPipe.releasePass` replaced the 120 frames, and IdleFreeMap went. The view calls it with a pass's `passUid` when it tears its graph down, and with each cascade's when the cascade's light leaves the view or is destroyed. A pass or a cascade that skips frames keeps its results.

### Resources

A material and a geometry each keep one list of users. A user is whatever draws with the resource: a `Mesh3D`, or a pipe such as `GrassPipe`.

```ts
/** @internal */
interface MaterialUser {
  _materialUserIndex: number;
  _onMaterialChanged(change: 'descriptor' | 'passes'): void;
}
```

A GeometryUser is the same, with an _onGeometryChanged() hook. The resource calls the hook and names no mesh. `Mesh3D` answers by marking itself and joining its pipe's queue. `GrassPipe` answers by dropping its shaders. `BaseMaterial3D._pipes` goes.

Later, on 11 December, `MaterialUser` became public for pipe authors, and the hook split in two: `onMaterialShaderChanged()` for the descriptor change and `onMaterialPassesChanged()` for `disablePass`. A pipe joins with `material.users.add(this)` and leaves with `material.users.remove(this)`: the material's list is the public `users`, an `UnstableList`, which is public too. `_materialUserIndex` stays internal and optional, so a pipe from outside needn't declare it. `GrassPipe` declares `implements MaterialUser`, and its passes method is empty.

Later the same day, `GeometryUser` became public the same way: the geometry's list is the public `users`, the hook is `onGeometryChanged()`, and `_geometryUserIndex` stays internal and optional. `Geometry3D.unload` calls the hook for a packed or dynamic geometry, and `Mesh3D` answers by marking its batch dirty.

### Shader pieces

`MaterialShaderInputs.billboardBit` becomes a `ShaderBit`. The mesh pipe picks it with `getMeshBillboardBit`, and the material system puts it where it puts it now. `compileShader` takes the pipe's plugins and runs them after the material's and before the defaults. The mesh backends pass the instance reader. Both compilers drop it from their defaults.

## Public API changes

- `Container3D.renderPipeId` and `Mesh3DOptions.renderPipeId`: new.
- `DrawPipe.id`, `attach`, `detach`: new and optional. `isEmpty` was built in step 4 and taken out after review.
- `PipeDrawOptions.passUid`: new. PipeDrawOptions.cullResults and cullIndex go; both were `@internal`.
- **Breaking for pipe authors:** `MaterialShaderInputs.billboardBit` takes a bit, not a mode.
- `View3D.meshes` goes. It is `@internal` today, so this breaks no user. `bench/attach.bench.ts:30` and four test files read it.
- `View3D.cull` and the `cull` option stay. They already only forward to the mesh pipe (`View3D.ts:864`, `:1292-1302`).
- New behaviour: a mesh whose id has no pipe in its view draws nothing.
- New behaviour: a view with no meshes runs its frame, so its background draws. It drew nothing before, background included.

## Steps

Each is one commit, captured against its parent with the render-equivalence harness. The harness lives in the `refactor-pipe-bind-groups` worktree, in `.pipes-proof`: harness.patch, the tools folder and a README that says how to apply it. This worktree's `.pipes-proof` holds old captures only.

1. `MeshPipe` takes `meshes`, the bone pit and the two watermarks. Bone pit growth rebuilds mesh draws only.
2. Routing: `renderPipeId`, `DrawPipe.id`, `attach`, `detach`, _pipeById. The `instanceof` tests and the root unlink go.
3. The update queue splits by pipe id, and the setter can switch a node.
4. `DrawPipe.isEmpty` replaces the mesh-only early return.
5. Resources keep users. `_meshes` and `_pipes` go.
6. The mesh stores move behind `createMeshAdaptor`. The mesh backend uploads them and checks their versions.
7. `MeshPipe` makes its backend late.
8. The billboard bit and the instance reader come from the mesh backends.
9. Cull results move into `MeshAdaptorGpu`. WebGPU only.

Every step holds the gate. The gate can't see two things. Step 3 adds the switch, which no mesh scene uses. Step 9 changes when cull memory is freed. Tests cover both.

Step 9 is the riskiest: it changes who frees a recorded bundle and its buffers. It goes last and alone, on one backend, and nothing depends on it, so it can wait without holding up the rest.

Steps 3, 6 and 9 touch per-frame code. Each needs a `benchy` reading, taken with the branch's other readings on a quiet machine.

## The first-frame problem

The early return runs before `updateView3DScene`. It has to: `validateCamera` throws on a hidden camera, and an empty view must not throw. `hasDraws` can't answer there, because draw lists fill in `update`.

A pipe has two levels. Its storage list changes on attach. Its per-pass lists fill in `update`. `isEmpty` asks the storage list, so it is right on the first frame. The view returns early when every pipe has `isEmpty` and answers true. Only `MeshPipe` has it, so the test equals today's. A pipe without it, such as grass, always draws.

After review the early return went, with `isEmpty` (the review's call, 7 December: less code). A view with no meshes runs its frame. Its background draws if it has one, and nothing else does. A hidden camera now throws on an empty view as it does on a full one. The mesh pipe keeps a private check of its own lists, so it still makes its backend only once it holds a mesh. No test needed the early return.

## Risks

- **Mesh visit order changes.** Draw submissions differ in the capture, because joiners get tail commands in visit order. Steps 1 and 5 move each list as it is and keep its order.
- **A switched node draws a frame late, or twice.** Its entry in the old pipe's list stays until that pipe drains, which skips it. Step 3 tests that the next render draws the node from its new pipe and not from its old one.
- **Code reads a backend that isn't there.** A null read throws in a view with grass and no mesh. `view3DPipes.test.ts` draws that view on both backends.
- **A store grows and the mesh pipe misses it.** WebGPU reports a destroyed buffer, or pixels go stale. The `store-buffer-grow` scene, `shadowStoreGrowth.test.ts` and `bonePitGrowth.test.ts` catch it.
- **A bit or plugin lands in another place.** The shader capture differs. Step 8 touches nothing else, so the diff names the cause.
- **A cull result outlives its batch, or never returns to the pool.** WebGPU reports a bundle bound to a freed buffer, or the pool count is off. Step 9 runs the shadow suites that CI skips and adds a release test on the `rendererGc.test.ts` recipe.
- **Two forward passes share a bit and a camera.** With cull state keyed by camera they would re-record each other's bundle every frame. `passUid` avoids it. I have not checked whether a test scene does this.

I am unsure what a material that reads instance data does on a pipe without the reader after step 8. Step 8 adds a test that it still throws the named error.

## Open questions

1. **Who is a material's user: the node, or the pipe?** Pick: the node. The list keeps its order and its cost. Pipes as users needs a map from material to meshes in every pipe.
2. **A node whose id has no pipe.** Pick: draw nothing and warn once per id. A missing mesh with no message is hard to find, and attach is not per-frame code.
3. **How a pipe keys its cull state.** Pick: a new `PipeDrawOptions.passUid`. `cameraData` plus `passBit` adds no field but lets two passes share one bundle.
4. **When cull state is freed.** Pick: after 120 unused frames, as grass does. The other way is a release call on `DrawPipe`, one more member for every pipe.
5. **The batcher's stamps on resources** (`_captureTick`, `_lastTextureDirtyId`, `_textureSetId`). Pick: leave them. `CODING_STANDARDS.md` prefers a stamp to a lookup, and moving them buys a map read per resource per build.
6. **`MaterialShaderInputs.billboardBit` as a bit.** Pick: do it. The other way keeps the mode public and the material system keeps choosing a mesh bit.
