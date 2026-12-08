# Meshlets: engine log

What the meshlet example wished the engine had, what it worked around, and what was fine. Started on 8 December 2026 with the design ([DESIGN.md](DESIGN.md)), against `269e5a66`. Line numbers are that commit's.

## How to keep it

- Every entry so far is **expected**: I read the code and did not run it. The build changes each status to **met** (the gap is real, and here is what it cost), **not met** (I was wrong) or **fine** (nothing needed).
- Add an entry the moment something is missing, awkward or surprisingly easy. A measured cost beats an opinion: lines of workaround, microseconds, draw calls.
- An entry says what the example wanted, what the engine has today with a file reference, what the example does about it, and the change I'd expect. "Nothing needed" is a good entry.
- The example uses the public API only. Where an internal is the only way, the line carries an `unused-internal-disable` comment naming the gap (`CODING_STANDARDS.md`, "Imports and exports"), and the entry here says so.

## Summary

| #   | Topic                                           | Status   | Size of the wish                           |
| --- | ----------------------------------------------- | -------- | ------------------------------------------ |
| 1   | Many materials in one draw                      | expected | Medium: an option and two public accessors |
| 2   | Hearing a material or geometry change           | expected | Small: make the user lists public          |
| 3   | Hearing a node move, hide or swap its parts     | expected | Small to medium                            |
| 4   | Freeing state per camera                        | expected | Tiny: export one class                     |
| 5   | One submit per cull                             | expected | Medium: the compute hook after 4e          |
| 6   | Occlusion culling                               | expected | Large: gap 2, already listed               |
| 7   | Whether a material shader reads its material    | expected | Tiny                                       |
| 8   | A draw with no vertex attributes                | expected | Unknown until step 1                       |
| 9   | Colouring by meshlet inside the material shader | expected | Small, or nothing                          |
| 10  | The compute bind group boilerplate              | expected | Small helper, or the compute system        |
| 11  | Drawn counts for the pane                       | expected | Small: already an idea in the pipes to-do  |
| 12  | The pass check written twice                    | expected | Known rough edge                           |
| 13  | Routing by `renderPipeId`                       | expected | Nothing needed                             |
| 14  | Camera, frustum and cull key in `PipeDraw`      | expected | Nothing needed                             |
| 15  | Storage buffers and bind groups                 | expected | Nothing needed, one note                   |
| 16  | Shadows and the light's fit                     | expected | Nothing new: #90                           |
| 17  | `init`, `unload` and buffer uploads             | expected | Nothing needed                             |
| 18  | WebGL                                           | expected | Nothing needed                             |

## Entries

### 1. Many materials in one draw

- **Wanted.** One indirect draw for every visible meshlet, each reading its own material. That is the whole point of a shared material store.
- **Today.** `compileMaterialShader` on WebGPU compiles the direct form: one material per draw, bound at group 3 (`src/core/gpu/shader/MaterialSystemGpu.ts:413`, and `:476` where `compileShader` defaults `form` to `'direct'`). The merged form exists and reads a row of `uMaterialStorage` by `vMaterialIndex`, but only the mesh pipe can ask for it (`src/core/gpu/MeshPipeGpu.ts:103`), and only the mesh pipe's vertex stage writes `vMaterialIndex`, from its own store (`src/core/gpu/bits/meshPipeVertexBitGpu.ts`). A material's row, `_materialIndex`, is internal (`src/materials/BaseMaterial3D.ts:607`). WebGL already gives a pipe the merged form, with the row in a plain uniform (`src/core/gl/shader/MaterialSystemGl.ts:192`).
- **Workaround.** One indirect draw per material, each with its own range of the visible list and its own counter in the cull. Six materials are six draws per camera, and the cull does one extra read to find the range.
- **Expected change.** Let a pipe ask `compileMaterialShader` for the merged form, with the rule that its vertex stage sets `vMaterialIndex`. Give it a public way to read a material's row, and say that `invalidateDrawCaches` is the signal that rows moved (`src/core/DrawPipe.ts:210` already covers a store that grew). Draws would then split by texture set, not by material. Measure the saving before building it: six draws against one is small here.

### 2. Hearing a material or geometry change

- **Wanted.** To drop compiled shaders when a material's `alphaMode` or other shader-picking field changes, and to rebuild meshlets when a geometry's vertices change.
- **Today.** A material and a geometry tell their users, but the lists are internal: `_users` on `BaseMaterial3D` (`src/materials/BaseMaterial3D.ts:601`, the `MaterialUser` interface at `:439`) and on `Geometry3D` (`src/geometry/Geometry3D.ts:471`, `GeometryUser` at `:341`). `GrassPipe` joins the material's list because it lives in `src` (`src/extras/grass/GrassPipe.ts:344`). `docs/architecture.md` says it outright: a pipe from outside can't join the list.
- **Workaround.** None that is honest. The example's materials don't change kind. The README says a change of kind needs a call to the pipe's `onShaderSettingsChanged`.
- **Expected change.** Make the two user lists public at the `@advanced` tier, or give `DrawPipe` the two callbacks and have the view add the pipe as a user of what its nodes hold.

### 3. Hearing a node move, hide or swap its parts

- **Wanted.** To rewrite one mesh's row when its world matrix or visibility changes, and to re-sort it when its `material` or `geometry` is assigned.
- **Today.** The mesh pipe gets a queue: `attach` gives each mesh `_renderQueue` (`src/core/MeshPipe.ts:209`) and `Mesh3D._queueRenderableUpdate` fills it (`src/scene/Mesh3D.ts:470`). A mesh another pipe holds has no queue, so its setters tell nobody (`src/scene/Mesh3D.ts:393` and `:449` swap users only while the mesh pipe holds the mesh). The counter that says a world matrix was recomputed, `_worldTransformId`, is internal (`src/scene/Container3D.ts:517`). `docs/architecture.md` says a pipe from outside keeps what it needs itself.
- **Workaround.** Each frame `update` walks every mesh: copies 16 floats of `worldTransform` and compares as it copies, reads `worldVisible`, and compares `material` and `geometry` with the ones it stored. At 529 meshes that is about 8,500 float copies a frame. Measure it; I expect tens of microseconds.
- **Expected change.** Either a public counter per node that a pipe can compare, or the view handing a pipe the nodes that changed since last frame, as it hands the mesh pipe its queue. The second scales to 100,000 nodes and the first doesn't.

### 4. Freeing state per camera

- **Wanted.** To free a camera's cull buffers when the camera or the cascade stops drawing.
- **Today.** `DrawPipe` has no call that says a camera went away. The engine's answer is `IdleFreeMap`, which frees a value unused for 120 frames, and its own doc says why it exists. It is `@internal` (`src/core/IdleFreeMap.ts:9`). Grass and the mesh pipe both use it.
- **Workaround.** Copy its 20 lines into the example.
- **Expected change.** Export `IdleFreeMap` at the `@advanced` tier. Every pipe that culls per camera needs it.

### 5. One submit per cull

- **Wanted.** Every camera's cull in one command buffer.
- **Today.** A pipe encodes its own compute pass and submits it straight away (`src/__docs__/concepts/pipes.md`, "A compute pass of your own"; `src/extras/grass/GrassDrawGpu.ts:175`). `prepare` runs per camera, so four cascades and the view are five encoders and five submits a frame. The pipes to-do measured grass's submit at about 37 µs.
- **Workaround.** Live with it. Record the measured cost with five cameras.
- **Expected change.** The compute hook the to-do lists as a follow-up to 4e: a pipe records into an encoder the engine submits once, before the frame's draws.

### 6. Occlusion culling

- **Wanted.** To skip meshlets hidden behind nearer stones. In a ring of standing stones that is most of what the frustum keeps.
- **Today.** Gap 2 of `docs/specs/pipes.md`: a pipe is not a pass, so it can't read last frame's depth pyramid, and nothing calls a pipe twice in one pass for the two-phase test.
- **Workaround.** None. Not built.
- **Expected change.** As the spec says. This entry only adds weight to it: without occlusion culling and without an index buffer, a meshlet draw shades 3 vertices per triangle against about 0.6 for an indexed mesh, so it has to cull four fifths of the triangles to break even on vertex work. The build's numbers will say how far the frustum and facing tests get.

### 7. Whether a material shader reads its material

- **Wanted.** To know that the shadow pass's shader ignores the material, so every material's meshlets can go in one depth draw.
- **Today.** `compileMaterialShader` sets the material's group on the shader only when the shader reads it (`src/core/gpu/shader/MaterialSystemGpu.ts:435`), and `bindMaterial` reads that slot as the sign (`:446`). The group's index, `MATERIAL_GROUP`, is internal (`src/core/batcher/batchConstants.ts:20`).
- **Workaround.** Test `shader.groups[3]` with the number written out.
- **Expected change.** Export the constant, or have the call say whether the shader binds a material.

### 8. A draw with no vertex attributes

- **Wanted.** A draw whose vertex stage takes only `vertex_index` and `instance_index` and pulls everything from storage buffers.
- **Today.** Unknown. Every vertex stage in the engine declares at least `aPosition`, and the compiler builds the vertex input struct from the bits' attributes. An empty struct is not valid WGSL. pixi's `drawIndirect` picks the indexed call from `geometry.indexBuffer`, so a geometry with none should take the non-indexed path.
- **Workaround.** If it fails, a 192-entry `uint32` corner attribute, read where the design reads `vertex_index`.
- **Expected change.** None if it works. If the compiler emits an empty struct, it should leave the struct out.

### 9. Colouring by meshlet inside the material shader

- **Wanted.** The debug view that gives each meshlet its own colour, still lit, fogged and shadowed.
- **Today.** A material takes a tint from `aColor` when `MaterialShaderInputs.color` is set (`src/core/shader/MaterialShaderInputs.ts`), which is a vertex attribute, and this pipe has none. A bit can fill fragment slots (`src/core/shader/ShaderBit.ts:418`), so a bit of the pipe's own might do it.
- **Workaround.** A second, unlit shader through `compileViewShader`.
- **Expected change.** Probably nothing. Check the fragment slots first and write down which one worked.

### 10. The compute bind group boilerplate

- **Wanted.** A compute bind group that stays valid.
- **Today.** pixi can give a `Buffer` a new GPU buffer, so a raw `GPUBindGroup` has to be checked and rebuilt before each use. `GrassCullStateGpu.computeBindGroup` is 25 lines of exactly that (`src/extras/grass/GrassCullStateGpu.ts:60`). The engine's own compute system is internal (`src/core/gpu/ComputeSystemGpu.ts:130`).
- **Workaround.** Copy the pattern, with six buffers where grass has three.
- **Expected change.** A small public helper, or the public compute system the pipes to-do lists under "Later".

### 11. Drawn counts for the pane

- **Wanted.** How many meshlets the cull kept, as a number.
- **Today.** The count lives in the indirect args on the GPU. `DrawPipe.drawCallCount` covers draw calls only (`src/core/DrawPipe.ts:227`).
- **Workaround.** Copy the args to a mappable buffer every tenth frame and read them when the map resolves.
- **Expected change.** The pipes to-do already floats a stats call per pipe on the view. This is one more user for it.

### 12. The pass check written twice

- **Today.** Every pass of a pipe's modes calls `draw`, whatever `hasDraws` answered (`src/core/DrawPipe.ts:176`), so the pipe tests the pass bit in both. The pipes to-do lists it as a known rough edge. Same here, plus `prepare` makes three.

### 13. Routing by `renderPipeId`

- **Wanted.** Scene nodes of the pipe's own, and a way to send the same nodes to the mesh pipe.
- **Today.** It is all there: `DrawPipe.id`, `attach` and `detach` (`src/core/DrawPipe.ts:118`), the option on `Mesh3D` (`src/scene/Mesh3D.ts:132`), and the setter that moves a node at once (`src/scene/Container3D.ts:561`). `attach` can come before `init`, and the doc says so.
- **Expected.** Nothing needed. Two things to confirm in the build: a node arrives typed `Container3D`, so the pipe narrows it with `instanceof`; and a mesh the pipe holds still answers pointer events and bounds queries.

### 14. Camera, frustum and cull key in `PipeDraw`

- **Today.** `cameraData` is the same object from frame to frame for one camera or cascade (`src/core/DrawPipe.ts:38`), `cullFrustum.planesData` is public (`src/math/misc/Frustum.ts:59`), and the view's main camera is `session.view3d.camera`, which grass also uses for its shadow passes (`src/extras/grass/GrassPipe.ts:491`).
- **Expected.** Nothing needed. Phase 2 reads the projection scale from `cameraData.projection` and the height from `session.viewport`; note it here if that turns out awkward.

### 15. Storage buffers and bind groups

- **Today.** The draw's vertex stage reads four storage buffers of 8 (`docs/specs/pipes.md`, the table of storage buffers per stage). A pipe gets one bind group, `pipe`, since the other three are taken.
- **Expected.** Nothing needed. One note: per-camera data and static data share that one group, so each camera's group repeats the static buffers, as grass's does.

### 16. Shadows and the light's fit

- **Today.** `renderableCount` and `renderableBounds` are optional and exist for the directional light's fit (`src/core/DrawPipe.ts:192`), with #90 open on whether they stay. `stateFor3D` is public for the depth state (`src/materials/BaseMaterial3D.ts:42`).
- **Expected.** Nothing new. Check what the fit does with 529 casters, since the spec mentions a 256 rule.

### 17. `init`, `unload` and buffer uploads

- **Today.** `init` runs on the first render and after each unload, and `unload` is its counterpart (`src/core/DrawPipe.ts:140`, `:230`). A pixi `Buffer`'s `update()` uploads at once when the buffer has a GPU copy, so a compute pass submitted after it reads the new data.
- **Expected.** Nothing needed. The view doesn't own the pipe, so the example never destroys it, as examples have no teardown.

### 18. WebGL

- **Today.** No compute and no storage buffers. Grass keeps a second backend with a CPU cull and data textures.
- **Expected.** Nothing needed from the engine. The design sends the stones to the mesh pipe on WebGL through `renderPipeId`, so there is no second backend to write. If the build finds that awkward, say why here.

## Found while building

Nothing yet. The build task adds entries from 19.
