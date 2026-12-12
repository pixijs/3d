# Meshlets: engine log

What the meshlet example wished the engine had, what it worked around, and what was fine. Started on 8 December 2026 with the design ([DESIGN.md](DESIGN.md)), against `269e5a66`. Line numbers are that commit's. On 12 December the example moved to the pipes branch, which answers entries 1, 2, 4, 7, 20 and 26: see the last section.

## How to keep it

- Each entry started as **expected**: I read the code and did not run it. The build changed each status to **met** (the gap is real, and here is what it cost), **not met** (I was wrong) or **fine** (nothing needed). After step 7 none is left expected.
- Add an entry the moment something is missing, awkward or surprisingly easy. A measured cost beats an opinion: lines of workaround, microseconds, draw calls.
- An entry says what the example wanted, what the engine has today with a file reference, what the example does about it, and the change I'd expect. "Nothing needed" is a good entry.
- The example uses the public API only. Where an internal is the only way, the line carries an `unused-internal-disable` comment naming the gap (`CODING_STANDARDS.md`, "Imports and exports"), and the entry here says so.

## Summary

| #   | Topic                                           | Status | Size of the wish                               |
| --- | ----------------------------------------------- | ------ | ---------------------------------------------- |
| 1   | Many materials in one draw                      | met    | Medium: an option and two public accessors     |
| 2   | Hearing a material or geometry change           | met    | Small: make the user lists public              |
| 3   | Hearing a node move, hide or swap its parts     | met    | Small to medium                                |
| 4   | Freeing state per camera                        | met    | Tiny: export one class                         |
| 5   | One submit per cull                             | met    | Medium: the compute hook after 4e              |
| 6   | Occlusion culling                               | met    | Large: gap 2; four pieces, listed in the entry |
| 7   | Whether a material shader reads its material    | met    | Tiny                                           |
| 8   | A draw with no vertex attributes                | met    | None in the engine; a pixi id bug              |
| 9   | Colouring by meshlet inside the material shader | fine   | Nothing; a line on bit order                   |
| 10  | The compute bind group boilerplate              | met    | Small helper, or the compute system            |
| 11  | Drawn counts for the pane                       | met    | Small: already an idea in the pipes to-do      |
| 12  | The pass check written twice                    | met    | Known rough edge                               |
| 13  | Routing by `renderPipeId`                       | fine   | Nothing needed                                 |
| 14  | Camera, frustum and cull key in PipeDraw        | fine   | Nothing needed; a frozen frustum has no eye    |
| 15  | Storage buffers and bind groups                 | fine   | Nothing needed, one note                       |
| 16  | Shadows and the light's fit                     | met    | Small: the 256 cap counts a pipe's one box     |
| 17  | `init`, `unload` and buffer uploads             | fine   | Nothing needed                                 |
| 18  | WebGL                                           | fine   | Nothing needed                                 |
| 19  | A pipe's meshes as shadow receivers             | met    | Nothing new: the fit bug the kit names         |
| 20  | Two doc lines that contradict pipes             | met    | Tiny: two doc lines                            |
| 21  | A throw inside a pipe loses its stack           | met    | Tooling: one `console.error`                   |
| 22  | Freeing a pipe's buffers before its bind groups | met    | Nothing; a line in the guide                   |
| 23  | The `Mesh3D` fields a pipe carries itself       | met    | Nothing; a list in the guide                   |
| 24  | Adding a pipe to a view that already exists     | met    | Small, for apps: no add after construction     |
| 25  | Levels for the mesh pipe                        | fine   | Nothing; 47 µs a frame for 529 stones          |
| 26  | The shadow pass's state                         | met    | Tiny: hand the pass's state to PipeDraw        |
| 27  | What a triangle costs the meshlet draw          | met    | None in the engine; WebGPU has no mesh shaders |
| 28  | The indexed draw's buffer                       | met    | Small, in pixi: ask for the adapter's limits   |
| 29  | Whether a camera is orthographic                | met    | Tiny: a flag or a direction on `CameraData`    |

## Entries

### 1. Many materials in one draw

- **Wanted.** One indirect draw for every visible meshlet, each reading its own material. That is the whole point of a shared material store.
- **Today.** compileMaterialShader on WebGPU compiles the direct form: one material per draw, bound at group 3 (`src/core/gpu/shader/MaterialSystemGpu.ts:413`, and `:476` where `compileShader` defaults `form` to `'direct'`). The merged form exists and reads a row of `uMaterialStorage` by `vMaterialIndex`, but only the mesh pipe can ask for it (src/core/gpu/MeshPipeGpu.ts:103), and only the mesh pipe's vertex stage writes `vMaterialIndex`, from its own store (src/core/gpu/bits/meshPipeVertexBitGpu.ts). A material's row, _materialIndex, is internal (`src/materials/BaseMaterial3D.ts:607`). WebGL already gives a pipe the merged form, with the row in a plain uniform (`src/core/gl/shader/MaterialSystemGl.ts:192`).
- **Workaround.** One indirect draw per material, each with its own range of the visible list and its own counter in the cull. Six materials are six draws per camera, and the cull does one extra read to find the range.
- **Expected change.** Let a pipe ask compileMaterialShader for the merged form, with the rule that its vertex stage sets `vMaterialIndex`. Give it a public way to read a material's row, and say that `invalidateDrawCaches` is the signal that rows moved (`src/core/DrawPipe.ts:210` already covers a store that grew). Draws would then split by texture set, not by material. Measure the saving before building it: six draws against one is small here.
- **Step 2: met, and cheap.** Six materials are six `drawIndirect` calls per camera, each with its own range of the visible list (`MeshletStore` groups the rows by material, and each draw's `firstInstance` in `zeroArgs` is where its range starts). The store's grouping is 15 lines. Materials of one kind share one compiled `Shader`, so the six draws reuse one pipeline and `bindMaterial` swaps group 3 between them: the cost is six draw calls, not six pipelines.

### 2. Hearing a material or geometry change

- **Wanted.** To drop compiled shaders when a material's `alphaMode` or other shader-picking field changes, and to rebuild meshlets when a geometry's vertices change.
- **Today.** A material and a geometry tell their users, but the lists are internal: `_users` on `BaseMaterial3D` (`src/materials/BaseMaterial3D.ts:601`, the `MaterialUser` interface at `:439`) and on `Geometry3D` (`src/geometry/Geometry3D.ts:471`, `GeometryUser` at `:341`). `GrassPipe` joins the material's list because it lives in `src` (`src/extras/grass/GrassPipe.ts:344`). `docs/architecture.md` says it outright: a pipe from outside can't join the list.
- **Workaround.** None that is honest. The example's materials don't change kind. The README says a change of kind needs a call to the pipe's `onShaderSettingsChanged`.
- **Expected change.** Make the two user lists public at the `@advanced` tier, or give `DrawPipe` the two callbacks and have the view add the pipe as a user of what its nodes hold.
- **Step 2: met.** The geometry or material a mesh holds is compared with the one its row was written for, every frame, in `MeshletStore.isStale` (4 lines). A swapped material moved one stone's 762 meshlets from one draw's range to another's with no event. What still goes unheard is a change _inside_ a material or geometry: a new `alphaMode`, or rewritten vertices.

### 3. Hearing a node move, hide or swap its parts

- **Wanted.** To rewrite one mesh's row when its world matrix or visibility changes, and to re-sort it when its `material` or `geometry` is assigned.
- **Today.** The mesh pipe gets a queue: `attach` gives each mesh _renderQueue (src/core/MeshPipe.ts:209) and Mesh3D._queueRenderableUpdate fills it (`src/scene/Mesh3D.ts:470`). A mesh another pipe holds has no queue, so its setters tell nobody (`src/scene/Mesh3D.ts:393` and `:449` swap users only while the mesh pipe holds the mesh). The counter that says a world matrix was recomputed, `_worldTransformId`, is internal (`src/scene/Container3D.ts:517`). `docs/architecture.md` says a pipe from outside keeps what it needs itself.
- **Workaround.** Each frame `update` walks every mesh: copies 16 floats of `worldTransform` and compares as it copies, reads `worldVisible`, and compares `material` and `geometry` with the ones it stored. At 529 meshes that is about 8,500 float copies a frame. Measure it; I expect tens of microseconds.
- **Expected change.** Either a public counter per node that a pipe can compare, or the view handing a pipe the nodes that changed since last frame, as it hands the mesh pipe its queue. The second scales to 100,000 nodes and the first doesn't.
- **Step 2: met.** The walk is in `MeshletStore.update`: 16 compares a mesh, plus `worldVisible`, and an upload only when a row changed. At 121 still stones nothing uploads after the first frame. The cost is measured in step 7.
- **Step 7: measured.** At 529 stones the walk takes 50 µs a frame and `isStale` 9 µs (`benchy profile`, 960 frames on a loaded machine, so a lead rather than a verdict). That is about 0.1 µs a stone: nothing here, and 10 ms a frame at 100,000 stones, where the change list would matter.

### 4. Freeing state per camera

- **Wanted.** To free a camera's cull buffers when the camera or the cascade stops drawing.
- **Today.** `DrawPipe` has no call that says a camera went away. The engine's answer is IdleFreeMap, which frees a value unused for 120 frames, and its own doc says why it exists. It is `@internal` (src/core/IdleFreeMap.ts:9). Grass and the mesh pipe both use it.
- **Workaround.** Copy its 20 lines into the example.
- **Expected change.** Export IdleFreeMap at the `@advanced` tier. Every pipe that culls per camera needs it.
- **Step 3: met.** IdleFreeMap.ts was the engine's 54 lines less the `kept` callback, 50 with its docs. Each camera gets a uniform, its draw args, a visible list as long as every item, and two bind groups; the copy frees them two seconds after the camera's last pass.

### 5. One submit per cull

- **Wanted.** Every camera's cull in one command buffer.
- **Today.** A pipe encodes its own compute pass and submits it straight away (`src/__docs__/concepts/pipes.md`, "A compute pass of your own"; src/extras/grass/GrassDrawGpu.ts:175). `prepare` runs per camera, so four cascades and the view are five encoders and five submits a frame. The pipes to-do measured grass's submit at about 37 µs.
- **Workaround.** Live with it. Record the measured cost with five cameras.
- **Expected change.** The compute hook the to-do lists as a follow-up to 4e: a pipe records into an encoder the engine submits once, before the frame's draws.
- **Step 3: met.** One encoder and one `queue.submit` per camera, after two `writeBuffer` calls (`MeshletCull.run`). With one camera that is one submit a frame; step 4 adds a cull per cascade. The cost is measured in step 7.
- **Step 4.** The theme's key light draws one shadow map, not cascades, so a frame is two culls and two submits: the view's camera and the map.
- **Step 7: measured, in part.** The second encoder and the cull's `writeBuffer` calls cost 12 µs a frame over the mesh path. The submits themselves can't be priced here: the frame is GPU-bound, and the CPU waits inside `submit`, 9.9 ms a frame, where the mesh path waits for the canvas texture instead.

### 6. Occlusion culling

- **Wanted.** To skip meshlets hidden behind nearer stones. In a ring of standing stones that is most of what the frustum keeps.
- **Today.** Gap 2 of `docs/specs/pipes.md`: a pipe is not a pass, so it can't read last frame's depth pyramid, and nothing calls a pipe twice in one pass for the two-phase test.
- **Workaround.** None. Not built.
- **Expected change.** As the spec says. This entry only adds weight to it: without occlusion culling and without an index buffer, a meshlet draw shades 3 vertices per triangle against about 0.6 for an indexed mesh, so it has to cull four fifths of the triangles to break even on vertex work. The build's numbers will say how far the frustum and facing tests get.
- **Step 3: met, with numbers.** From the default camera the frustum keeps 76,310 of 92,202 meshlets, and the facing test brings that to 58,452: 37% culled, against the 80% the vertex work needs to break even. The facing test drops only 23% of what the frustum keeps, because a carved stone's meshlets bend through wide cones. Without occlusion the meshlet path shades about three times the mesh path's vertices here; step 7 says what that costs in frame time.
- **Step 7: met, and it decides the comparison.** At the opening view the meshlet path draws 87,989 meshlets, 5.63 million triangles, and the mesh path the 301 stones whose spheres touch the frustum, 7.82 million. Testing each meshlet against the frustum drops 12% more than testing each stone, and the facing test drops 18% of what is left. At about twice the cost a triangle (entry 27), the meshlet path breaks even drawing 44 to 55% of the mesh path's triangles, and it draws 72%. So occlusion culling would have to drop a quarter to two fifths of what the frustum and facing tests keep, and the shadow map, which no camera occludes, needs a cut of its own. Neither more triangles nor more stones closes the gap: from 5.6 to 25.8 million triangles the ratio stays between 1.7 and 2.6, because both paths cost per triangle drawn.
- **After the workarounds: what the pipe needs.** Of the techniques the WebGPU meshlet renderers use, occlusion culling is the one a pipe can't build today, and with the indexed draw within 6% of the mesh path without the shadow map (entry 28), it is what is left. Exactly what the pipe needs, in the order it would use them:
  1. Last frame's depth for the view's camera, resolved to one sample, readable in `prepare`: the texture and its size. Today depth is a transient of the render graph (`src/core/render-graph/RenderGraph.ts:425`), gone at the end of the frame, and a pipe is not a pass, so it can't declare a read of it (`docs/specs/pipes.md`, gap 2).
  2. The view-projection that depth was drawn with, to carry a meshlet's sphere into last frame's screen. `CameraData.previousViewProjection` holds it (`src/core/CameraData.ts:123`), but it is `@internal`, and it carries the jitter.
  3. A depth pyramid built from that depth: either the engine builds one and hands it to every pipe that culls on the GPU, or the pipe gets a compute slot after the opaque pass to build its own. Today a pipe's compute runs only in `prepare`, before any pass draws (entry 5).
  4. For the two-phase cull, a second opaque draw in the same frame. The pipe draws what was visible last frame; the pyramid is rebuilt from that depth; the pipe culls the rest against it in a compute slot, then draws what turned visible. That is the spec's early and late opaque phase (section 4): PipeDraw would say which phase is drawing, and the late draw needs the compute slot before it. It can't be a second `OpaqueRenderPass`: `View3D._ensureInitialized` throws when two passes without a camera share a bit, and `passByBit` keeps one owner per bit.

  With 1 to 3 the pipe can cull against last frame's depth in one phase, and a meshlet that comes into view draws a frame late. With 4 as well it is the two-phase cull, which has no such lag. The shadow maps need none of it: no camera occludes them, and the facing test is all they get (entry 29).

### 7. Whether a material shader reads its material

- **Wanted.** To know that the shadow pass's shader ignores the material, so every material's meshlets can go in one depth draw.
- **Today.** compileMaterialShader sets the material's group on the shader only when the shader reads it (`src/core/gpu/shader/MaterialSystemGpu.ts:435`), and `bindMaterial` reads that slot as the sign (`:446`). The group's index, `MATERIAL_GROUP`, is internal (src/core/batcher/batchConstants.ts:20).
- **Workaround.** Test `shader.groups[3]` with the number written out.
- **Expected change.** Export the constant, or have the call say whether the shader binds a material.
- **Step 4: met.** The clay material's shadow shader leaves group 3 unset, so every survivor of a shadow cull goes in draw 0 and the shadow map is one draw for six materials (7 draws a frame, not 12). The pipe writes `MATERIAL_GROUP = 3` out with a comment and asks once per material in `MeshletDraws.shadowDrawCount`, 8 lines; an alpha-tested material would read its texture there and split the draw again.

### 8. A draw with no vertex attributes

- **Wanted.** A draw whose vertex stage takes only `vertex_index` and `instance_index` and pulls everything from storage buffers.
- **Today.** Unknown. Every vertex stage in the engine declares at least `aPosition`, and the compiler builds the vertex input struct from the bits' attributes. An empty struct is not valid WGSL. pixi's `drawIndirect` picks the indexed call from `geometry.indexBuffer`, so a geometry with none should take the non-indexed path.
- **Workaround.** If it fails, a 192-entry `uint32` corner attribute, read where the design reads `vertex_index`.
- **Expected change.** None if it works. If the compiler emits an empty struct, it should leave the struct out.
- **Step 1: met, but in pixi, not the engine.** The engine is fine: with no attributes, `wgslAttributesPlugin` emits no struct at all (`src/core/gpu/codegen/wgslAttributesPlugin.ts:62`), compileMaterialShader with no `MaterialShaderInputs` adds no attribute bit, and the shader compiled first time. The draw then threw `Cannot read properties of undefined (reading 'buffer')` inside pixi's `GpuEncoderSystem.setGeometry`. The cause is pixi's `createIdFromString` (`node_modules/pixi.js/lib/rendering/renderers/shared/utils/createIdFromString.mjs:4`): it keeps one table of strings for every id group but counts each group separately. A geometry with no attributes and a program with no attributes both key on the empty string, so they get the same id, and that id was already the first real geometry's and the first real program's. The pair's cache key, `1 << 16 | 1`, hit the cached vertex layout of a fullscreen draw, which binds `aPosition` (seen live in `renderer.pipeline._bindingNamesCache`).
- **Workaround in the example.** The draw's geometry carries one `uint32` attribute the shader never reads, so its layout string is its own. Seven lines with the comment (the empty geometry in [MeshletPipe.ts](MeshletPipe.ts)). No vertex buffer is bound for it, since the program reads none.
- **Change.** A pixi fix: key its table of strings by group as well as string. Until then, any pipe that pulls vertices from storage hits this, so `DrawPipe`'s guide could say "give the geometry one attribute". Nothing in `src/` needs to change.

### 9. Colouring by meshlet inside the material shader

- **Wanted.** The debug view that gives each meshlet its own colour, still lit, fogged and shadowed.
- **Today.** A material takes a tint from `aColor` when `MaterialShaderInputs.color` is set (`src/core/shader/MaterialShaderInputs.ts`), which is a vertex attribute, and this pipe has none. A bit can fill fragment slots (`src/core/shader/ShaderBit.ts:418`), so a bit of the pipe's own might do it.
- **Workaround.** A second, unlit shader through `compileViewShader`.
- **Expected change.** Probably nothing. Check the fragment slots first and write down which one worked.
- **Step 5: fine.** The fragment `material` slot did it, with no second shader. `meshletColorBit` declares a `u32` varying, sets it from the item in the vertex `end` slot, and writes `albedo` from a hash in `material` (20 lines in `meshletBits.ts`). The stones stay lit, shadowed and fogged. One thing to know: a pipe's bits go before the material's (`src/core/gpu/shader/MaterialSystemGpu.ts:460`), and the material multiplies `albedo` by its base colour, so a pipe can tint the material but not replace it. Replacing would need the trailing bits only the mesh pipe can pass, through the internal `compileShader`. **Change:** nothing; a line on bit order in compileMaterialShader's doc would save the next pipe the read.

### 10. The compute bind group boilerplate

- **Wanted.** A compute bind group that stays valid.
- **Today.** pixi can give a `Buffer` a new GPU buffer, so a raw `GPUBindGroup` has to be checked and rebuilt before each use. `GrassCullStateGpu.computeBindGroup` is 25 lines of exactly that (`src/extras/grass/GrassCullStateGpu.ts:60`). The engine's own compute system is internal (src/core/gpu/ComputeSystemGpu.ts:130).
- **Workaround.** Copy the pattern, with six buffers where grass has three.
- **Expected change.** A small public helper, or the public compute system the pipes to-do lists under "Later".
- **Step 3: met.** `MeshletCullState.computeBindGroup` is 30 lines that compare six GPU buffers with the ones the group was made over and rebuild it when one changed, plus 8 lines of raw `createComputePipeline` with `layout: 'auto'` in `MeshletCull`. It is grass's pattern with six buffers; nothing about it was specific to meshlets.
- **Step 6: met, and it grew.** Three dispatches share group 0, and an `'auto'` layout ties a bind group to the one pipeline it came from, so the cull now builds its layouts by hand: three bind group layouts and a pipeline layout per pipeline, 25 lines in `createCullPipelines` (`cullShader.ts`). `MeshletCullState.bindCompute` compares eight buffers and makes three groups. Still plain WebGPU with nothing meshlet-specific in it: the public compute system would take most of it.

### 11. Drawn counts for the pane

- **Wanted.** How many meshlets the cull kept, as a number.
- **Today.** The count lives in the indirect args on the GPU. `DrawPipe.drawCallCount` covers draw calls only (`src/core/DrawPipe.ts:227`).
- **Workaround.** Copy the args to a mappable buffer every tenth frame and read them when the map resolves.
- **Expected change.** The pipes to-do already floats a stats call per pipe on the view. This is one more user for it.
- **Step 3: met.** The read-back in `MeshletCull` is about 35 lines: a `MAP_READ` buffer, a `copyBufferToBuffer` after every tenth main-camera cull, `mapAsync`, a sum, and a rejection handler for a buffer destroyed mid-map. The pane's rows lag the picture by a few frames, which nobody will notice. Draw calls came free from `drawCallCount`.
- **Step 5.** The pane can't show the mesh pipe's draw calls beside the meshlet pipe's: the view's pipes are internal (`_pipes`, `src/scene/View3D.ts:727`) and nothing else counts them, so `draw calls` shows a dash while the stones are meshes. A per-pipe stats call on the view would give the A/B its third number. The reference shot shows dashes for the two read-back rows, on two runs out of two: under the shot test's fake clock the map never resolves within its 30 frames. Stable, so nothing was rounded, but a count the GPU reports can't be in a reference picture.

### 12. The pass check written twice

- **Today.** Every pass of a pipe's modes calls `draw`, whatever `hasDraws` answered (`src/core/DrawPipe.ts:176`), so the pipe tests the pass bit in both. The pipes to-do lists it as a known rough edge. Same here, plus `prepare` makes three.
- **Step 3: met.** `hasDraws`, `prepare` and `draw` each test `passBit === RenderPassBit.OPAQUE`. Three one-line guards, so the cost is reading, not writing.

### 13. Routing by `renderPipeId`

- **Wanted.** Scene nodes of the pipe's own, and a way to send the same nodes to the mesh pipe.
- **Today.** It is all there: `DrawPipe.id`, `attach` and `detach` (`src/core/DrawPipe.ts:118`), the option on `Mesh3D` (`src/scene/Mesh3D.ts:132`), and the setter that moves a node at once (`src/scene/Container3D.ts:561`). `attach` can come before `init`, and the doc says so.
- **Expected.** Nothing needed. Two things to confirm in the build: a node arrives typed `Container3D`, so the pipe narrows it with `instanceof`; and a mesh the pipe holds still answers pointer events and bounds queries.
- **Step 1: fine.** `attach` came before `init`, as documented, and `node instanceof Mesh3D` was all the narrowing needed. The mesh's `worldTransform` and `worldVisible` are kept up to date by the view whatever pipe holds it.
- **Step 5: fine, both checks.** A stone the meshlet pipe holds answered `pointerdown` when clicked at its screen position, and `getLocalBounds` is its geometry's: picking raycasts the geometry on the CPU (`src/events/intersectRayGeometry.ts`), whichever pipe draws it.

### 14. Camera, frustum and cull key in PipeDraw

- **Today.** `cameraData` is the same object from frame to frame for one camera or cascade (`src/core/DrawPipe.ts:38`), `cullFrustum.planesData` is public (`src/math/misc/Frustum.ts:59`), and the view's main camera is `session.view3d.camera`, which grass also uses for its shadow passes (`src/extras/grass/GrassPipe.ts:491`).
- **Expected.** Nothing needed. Phase 2 reads the projection scale from `cameraData.projection` and the height from `session.viewport`; note it here if that turns out awkward.
- **Step 3: met, a small gap.** `freeze cull` and the read-back need to know a draw is the view's main camera. PipeDraw doesn't say, and `session.view3d.camera` doesn't help: its `CameraData` is the internal `_cameraData` (`src/scene/cameras/Camera3D.ts:361`), so the pipe can't compare it with `draw.cameraData`. The example takes `draw.mode === DrawModeBit.SHADED` as the main camera (one line, with a comment), which holds only while the view has no second forward camera. Grass gets away with `session.view3d.camera.worldTransform` because it only needs the eye. **Change:** expose `Camera3D.cameraData` read-only, or put the `Camera3D` on PipeDraw.
- **Step 4: fine after all; step 3 missed it.** `Camera3D.cullFrustum` is public and documented for exactly this: assign a frozen copy to watch culling from elsewhere (`src/scene/cameras/Camera3D.ts:237`), and the forward pass hands it to every pipe as `draw.cullFrustum` (src/core/render-passes/RenderForwardDescriptor.ts:36). So `draw.cullFrustum === session.view3d.camera.cullFrustum` says "the view's camera" with public API, and `freeze cull` now sets the camera's `cullFrustum`, which freezes the mesh pipe too. The pipe lost its own `freezeCull` and its copy of the planes. One gap is left: a frustum has no eye, so the facing test against a frozen frustum needs the eye from the frame before the freeze, which the pipe keeps (7 lines). A pipe with no facing test needs nothing.
- **Step 6: fine.** The level pick reads the view's camera in every pass, shadow maps included, so a stone's shadow matches its picture: `camera.worldTransform` for the eye, `camera.fov` and `view3d.height` for the size on screen, as grass reads the eye (5 lines in `MeshletCull._fillInputs`). The prediction was `cameraData.projection` and `session.viewport`, but in a shadow pass `cameraData` is the light's, and the view's height in CSS pixels keeps `detail` in the pixels the reader sees on any screen. The frozen eye from step 4 now also pins the levels.

### 15. Storage buffers and bind groups

- **Today.** The draw's vertex stage reads four storage buffers of 8 (`docs/specs/pipes.md`, the table of storage buffers per stage). A pipe gets one bind group, `pipe`, since the other three are taken.
- **Expected.** Nothing needed. One note: per-camera data and static data share that one group, so each camera's group repeats the static buffers, as grass's does.
- **Step 1: fine.** Four storage buffers in `pipe`, each tagged `visibility: 'vertex'`, compiled and bound with a plain pixi `BindGroup` keyed by name. The mesh row is a struct, declared through the bit's `structs` and read as a storage array of that struct, which worked first time.

### 16. Shadows and the light's fit

- **Today.** `renderableCount` and `renderableBounds` are optional and exist for the directional light's fit (`src/core/DrawPipe.ts:192`), with #90 open on whether they stay. `stateFor3D` is public for the depth state (`src/materials/BaseMaterial3D.ts:42`).
- **Expected.** Nothing new. Check what the fit does with 529 casters, since the spec mentions a 256 rule.
- **Step 4: fine.** `renderableCount` returns the shown casters and `renderableBounds` one box round them, both kept by the store's walk and refitted only when a row changed (`MeshletStore._fitCasters`, 11 lines). The fit took the pipe's stones like any mesh: the meshlet and mesh pictures, shadows included, differ by at most 27 of 255 on 0.03% of pixels. The 256 cap is still to see: at 529 stones in step 6 the count passes it, and the engine fits once, freezes the box and warns (`src/core/render-passes/shadow/ShadowRenderPassBase.ts:57`).
- **Step 6: met.** At 529 stones the fit warned, as read: "Shadow auto-fit: 529 shadow casters is over the auto-measure cap (256), so the shadow box was fitted once and frozen", and a warning fails the shot test. The example calls `stage.shadowOverFloor()`, one line, which sets a box of the stage's own and refits it each frame by walking the scene. The cap counts every pipe's `renderableCount` (`_countSceneCasters`, `:393`), but it exists because measuring meshes one by one costs; this pipe answers `renderableBounds` with one box it already keeps, refitted only when a stone moves. **Change:** small. Let the cap count only what is measured per caster, or let a pipe say its bounds are cheap, so a pipe that keeps its own box isn't frozen for the mesh pipe's cost.

### 17. `init`, `unload` and buffer uploads

- **Today.** `init` runs on the first render and after each unload, and `unload` is its counterpart (`src/core/DrawPipe.ts:140`, `:230`). A pixi `Buffer`'s `update()` uploads at once when the buffer has a GPU copy, so a compute pass submitted after it reads the new data.
- **Expected.** Nothing needed. The view doesn't own the pipe, so the example never destroys it, as examples have no teardown.
- **Step 7: fine.** `view3d.unload()` and the next render bring the pipe back: `init` runs again, the store rebuilds, the shaders compile again, and the picture matches the one before to the pixel. Changing `detail` after the unload moved the count from 87,989 to 162,349 meshlets and back, so the cull ran again rather than showing an old read-back, and `show: meshlets` compiled its shaders. No warnings.

### 18. WebGL

- **Today.** No compute and no storage buffers. Grass keeps a second backend with a CPU cull and data textures.
- **Expected.** Nothing needed from the engine. The design sends the stones to the mesh pipe on WebGL through `renderPipeId`, so there is no second backend to write. If the build finds that awkward, say why here.
- **Step 2: fine.** Two lines in `index.ts`: the view's `pipes` is empty on WebGL, and each stone's `renderPipeId` starts as `'mesh'` there. The `drawn by` row is greyed out. The same scene draws on WebGL with no second backend.

## Found while building

### 19. A pipe's meshes as shadow receivers

- **Seen in step 1.** A stone drawn by the pipe, under a caster drawn by the mesh pipe, showed no shadow. The theme stage fits the key light's shadow box to the casters it knows (`renderableBounds` on each pipe), and a receiver outside that box reads as lit: the engine bug `examples/shared/theme/README.md` describes under `ThemeStage.ts`. A pipe that casts nothing adds nothing to the box, so its meshes are outside it.
- **Workaround.** For the check, a fixed `stage.key.shadow.bounds` over both stones: the shadow then lands on the meshlet stone, at the same place and softness as on a mesh. From step 4 the pipe's stones cast and fill `renderableBounds`, which covers them.
- **Step 4: gone.** With the stones casting, the box covers them and they receive as meshes do.
- **Change.** Nothing new for pipes: it is the fit bug the theme kit already works around. It shows sooner here because the stones receive before they cast.

### 20. Two doc lines that say the opposite of what a pipe does

- `ShaderBit.bindings` (`src/core/shader/ShaderBit.ts:337`) says "Don't add bindings of your own to `global`, `camera` or `pipe`". A pipe from outside does exactly that: its bits declare its storage in `pipe` and it binds group 2 itself (`src/__docs__/concepts/pipes.md`, "Material shader"; `src/extras/grass/grassBits.ts:107`). The rule is right for a material's bits; it should say so.
- `DrawPipe`'s class doc (`src/core/DrawPipe.ts:81`) says "Only `modes`, `hasDraws`, `draw` and the two `renderable` methods are required", but the interface marks `renderableCount` and `renderableBounds` optional, and `docs/architecture.md` says only `modes`, `hasDraws` and `draw` are.
- **Change.** Two one-line doc fixes.

### 21. A throw inside a pipe loses its stack in the playground

- **Seen in step 1.** The example frame catches an example's error and posts only `err.message` to the parent (`playground/src/scene-frame-entry.ts:98`), and logs nothing. A throw from pixi inside `draw` showed as a frozen loading screen; finding where it came from took a temporary `try` around `app.render()`.
- **Change.** Tooling, not the engine: `console.error(err)` beside the `postMessage`. Small, and it would have saved the most time of anything in step 1.

### 22. Freeing a pipe's buffers before its bind groups

- **Seen in step 2.** Switching `drawn by` made pixi warn four times that a buffer "was destroyed while still bound to a shader". The store rebuilt and destroyed its buffers inside its `update`, before the pipe dropped the bind group over them.
- **Workaround.** The store answers `isStale()` first; the pipe drops its bind group, then lets the store rebuild. Five lines.
- **Change.** Nothing. pixi's warning did its job. It is one more ordering rule a pipe from outside learns by hitting it, and the grass pipe follows it without saying so (`src/extras/grass/GrassCullStateGpu.ts:88` destroys its bind group first). A line in the pipes guide would cover it.

### 23. The `Mesh3D` fields a pipe carries itself

- **Seen in step 4.** A pipe that takes `Mesh3D`s honours their fields only as far as it reads them. `worldTransform`, `worldVisible`, `geometry` and `material` were in the row from step 2. `castShadow` went in now: one float in the row and one test in the cull, 3 lines, and a stone set to `false` left the caster count and the shadow map. `receiveShadow` is not honoured: in the mesh pipe it picks a shader per mesh (`MaterialShaderInputs.receiveShadow`, read at `src/core/gpu/shader/MaterialSystemGpu.ts:627`), so here it would split each material's draw in two.
- **Change.** Nothing in the engine. The pipes guide could list the fields a pipe that holds `Mesh3D`s is expected to read, so the next pipe doesn't find them one at a time.

### 24. Adding a pipe to a view that already exists

- **Wanted.** To add a pipe to a view that already exists, and take it out again.
- **Today.** A view takes its pipes only at construction (`src/scene/View3D.ts:826`). `_pipes` is `@internal` (`:727`), and the id map that routes each node's `renderPipeId` is `private` (`_pipeById`, `:730`), so a pipe pushed into `_pipes` alone draws nothing for nodes with its id, and warns.
- **Step 6: fine for the example and its bench.** The example builds its view with the pipe. The bench first reached the private map, but benchy's `options` are code, so `bench/meshlets.bench.ts` now passes one pipe in `options.pipes` and each run's view takes it at construction, with no internals.
- **The gap is for apps.** An app that loads a pipe later, as an extra it fetches on demand, has no public way to hand it to its view. **Change:** an add and a remove for pipes on `View3D`. Small.

### 25. Levels for the mesh pipe

- **Seen in step 6.** The engine picks no level of detail; `examples/instancing_lod` teaches swapping `Mesh3D.geometry` from application code. The mesh path does that with the meshlet cull's formula: `LevelPick` in `levelPick.ts`, 60 lines with the docs, measuring each stone's world sphere once and setting 529 geometries a frame, which the setter skips when nothing changed (`src/scene/Mesh3D.ts:394`). The meshlet pipe keeps each stone at its finest geometry and picks on the GPU, so its stones still pick and ray-test at full detail.
- **Seen.** At the opening view and `detail` 40, the cull kept 87,989 meshlets, 5.6 million triangles, against 162,349 and 10.4 million at `detail` 0. The two paths' pictures match: the WebGL shot, which draws meshes with the JavaScript pick, is 0.10% off the WebGPU reference.
- **Change.** Nothing needed to make it work. What the pick costs a frame is step 7's to measure.
- **Step 7: fine.** The pick takes 47 µs a frame for 529 stones (`levelPick.ts:39` in the profile), about what the meshlet store's walk takes (entry 3). So the design's guess that the stone count favours the meshlet path doesn't hold at this size: both pay about 0.1 µs a stone. Levels take a third off both paths' GPU time.

### 26. The shadow pass's state

- **Seen in step 7.** The pipe drew both faces into the shadow map, a line copied from grass (`src/extras/grass/GrassPipe.ts:320`), whose blades are cards seen from both sides. The engine's shadow pass draws a mesh's front faces only. It builds that state in its constructor (`src/core/gpu/ShadowRenderPassGpu.ts:20`) and keeps it as the pass's `descriptor` (`src/core/render-passes/RenderPass.ts:176`). A pipe passes a `state` with each draw and sees nothing of the pass's: PipeDraw carries the pass as `owner`, typed `object` (`src/core/DrawPipe.ts:54`).
- **Cost.** Both faces cost 13% of the meshlet frame at the opening view, 2.3 ms on a loaded machine (`meshlets-bothfaces` against `meshlets`, four blocks from 0.95 to 1.35). The picture is the same.
- **Workaround.** `stateFor3D()` alone matches the pass, since a pixi `State` writes depth by default. One line, once you know.
- **Change.** Tiny: hand the pass's `state` to the pipe in PipeDraw, or say in the pipes guide that a depth draw takes `stateFor3D()` unless its geometry is two-sided.

### 27. What a triangle costs the meshlet draw

- **Seen in step 7.** The meshlet path draws fewer triangles than the mesh path and still takes about twice the GPU time. Per triangle drawn with no shadow map, the meshlet draw costs 1.8 to 2.3 times what the mesh pipe's does (1.26 against 0.69 ns, and 1.02 against 0.45, in two loaded runs). In the shadow map, which draws depth only, it costs about 2.5 times. The bench rules out three suspects. The cull takes 0.08 ms. An index buffer's vertex reuse is worth nothing measurable: the mesh path with its index buffer expanded away, three vertices a triangle, takes 0.97 to 1.08 times the indexed one's time (`meshes-full-unindexed`, three runs). The facing test saves 12% of the frame rather than costing. That leaves the vertex stage. Each of a meshlet's 192 corners reads the visible list, then the corner list, then the vertex, from storage buffers, and each read waits on the one before (`meshletBits.ts`). I haven't profiled the shader, so that is the suspect left standing, not a measurement.
- **Today.** WebGPU has no mesh shaders, where a workgroup reads a meshlet once and emits its unique vertices with local indices. It also has no draw that takes an index range per instance. So a meshlet draw can't hand the GPU an index buffer per meshlet, and it pulls its vertices by hand. Neither is the engine's to give.
- **Change.** Nothing in the engine. Two changes in the example could narrow the gap. The first is built: the cull writes the visible meshlets' corners into one index buffer, so the draw is indexed and the GPU fetches each vertex itself. It takes a third off the opening frame, and without the shadow map it brings the meshlet path within 6% of the mesh path (entry 28). The second is built too: the shadow passes test each meshlet's cone along the light's direction, which takes 4% off the frame, and 6% off the indexed one (entry 29).
- **Workaround 3: not the chain of reads.** `MeshletPipe.cornerVertices` gives each meshlet's corners their own copies of their vertices, 3 KB a meshlet (11.8 MiB here), so a corner reads the visible list and then its vertex, with no corner list between. It is worth nothing measurable: 0.98 to 1.03 of the meshlet frame, and 0.96 to 1.02 without the shadow map (session `…f17a`, as entry 28). So the suspect above was wrong. What the indexed draw removes and this doesn't is the instance per meshlet, 88,000 instances of 192 vertices against a draw a material, and the vertex reuse an index buffer allows, which the mesh path showed is worth nothing here. The bench doesn't split it further, and I haven't profiled it.

### 28. The indexed draw's buffer

- **Seen in workaround 1.** `MeshletPipe.indexed` turns on two more dispatches in the cull's compute pass (`indexShader.ts`). The first sizes each material's run of an index buffer, and the second writes each visible meshlet's 192 corners into it: the mesh's row in the high 14 bits, the vertex's number in the low 18. Each material then draws as one `drawIndexedIndirect`, which pixi's `drawIndirect` issues when the geometry has an index buffer. The buffer takes 768 bytes a meshlet, sized for every meshlet in the scene as the visible list is. pixi's device asks for WebGPU's default buffer limits (`node_modules/pixi.js/lib/rendering/renderers/gpu/GpuDeviceSystem.mjs:75`): at most 256 MiB a buffer, and at most 128 MiB of it bound as storage at once. So one camera's buffer holds 349,525 meshlets, written through two bindings, and the view and the sun take 512 MiB between them.
- **Cost.** At the example's levels, nothing: the opening view draws 87,989 meshlets. At `detail` 0 the sun's camera sees 53,573 meshlets more than the buffer holds, and those draw the old way, as a second draw a material. A frame time: session `2026-12-08T10-00-23-519-meshlet-draws-chrome-f17a`, four blocks, every one shared with other GPU work (load 6 to 10), so read the ratios. At the opening view the indexed path takes 0.64 to 0.70 of the meshlet path's time and 1.32 to 1.45 of the mesh path's; without the shadow map, 0.59 to 0.64 and 1.03 to 1.06. The session ran the build of workaround 3, whose `indexed` arm runs this code.
- **Workaround.** Two storage bindings for one buffer, and the overflow draw. With `shadowCone`, `indexed` is the example's default, so a camera's 256 MiB index buffer is part of every run: 512 MiB for the view and the sun.
- **Workaround 4 needs nothing more.** `MeshletPipe.triangleCull` drops each triangle facing away before it reaches the index buffer. It runs only where every draw of the pass shows front faces only, which it reads from each material's public `state.culling` and `state.clockwiseFrontFace`, and from its own shadow state (entry 26). Its numbers are in the README: sessions `2026-12-08T10-10-46-087-meshlet-draws-chrome-fad8` and `2026-12-08T10-28-35-073-meshlet-draws-chrome-6cf4`, and a rerun, `2026-12-08T11-07-58-382-meshlet-draws-chrome-7366`, all on a loaded machine. Its gain isn't settled, so it stays off.
- **Change.** Small, and pixi's rather than the engine's: request the adapter's `maxBufferSize` and `maxStorageBufferBindingSize`, as pixi already does for its sampler counts. An app can hand `init` its own device in `gpu` today, but the playground and benchy build theirs, so the example can't count on more.

### 29. Whether a camera is orthographic

- **Seen in workaround 2.** `MeshletPipe.shadowCone` runs the facing test in the shadow maps too. A sun's map is orthographic: it has no eye, only the way it looks, and the test takes that instead. `CameraData` carries `position`, the eye, and the matrices (`src/core/CameraData.ts:106`), and nothing says which kind of projection made them. The example reads it off the projection, whose element 11 is -1 for a perspective camera and 0 for an orthographic one, and takes the look from the view matrix's third row, negated (`MeshletCull.ts`).
- **Cost.** Three lines. The test drops only what the shadow pass's back-face cull would, so the shadow map is the same to the pixel, but it drops it before the vertex stage. Session `…f17a`, as entry 28: at the opening view it takes the meshlet frame to 0.95 to 0.96 of its time, and the indexed one to 0.90 to 0.97.
- **Change.** Tiny: `CameraData` says whether its projection is orthographic, or carries the direction it looks.

## After the pipes branch

On 12 December 2026 the example merged `gpu-driven-grass-pipe` at `be7efce9` (pixijs/3d#96). Nothing conflicted, since the example touches no engine file. What the port changed, and what the branch answered:

- **Names.** PipeDraw is `PipeDrawOptions`. compileMaterialShader is `compilePassShader` on `renderer.material3d`: it takes the pass from `view3d.passByBit` and returns the shader with `bindsMaterial`. The mesh pipe's backend half is now `MeshAdaptor`, which the example never used.
- **The vertex stage.** The engine's template owns the vertex `main` again, and a pipe's bit fills its `vertex.fetch` slot: it sets `position`, `normal` and `modelMatrix` from `vertexIndex` and `instanceIndex`. The engine then moves the vertex into the world, with the `normalScale` lines the example had copied. Each fetch is three lines plus three shared ones (`meshletBits.ts`), and the 39-line `vertexSource` is gone.
- **Entry 4: answered.** `releasePass(passUid)` says when a pass or a cascade goes. The pipe keeps its cull per `passUid` and frees it there, and IdleFreeMap.ts is gone. Checked live: `view3d.unload()` freed both culls, and the next frame made them again under new ids, with the same 87,989 meshlets.
- **Entry 7: answered.** `compilePassShader` returns `bindsMaterial`, which `MeshletDraws.shadowDrawCount` reads instead of `shader.groups[3]`.
- **Entry 26: answered.** The shadow map draws with its pass's `descriptor.state`, from `view3d.passByBit`, as the pipes guide says. The bench arm `meshlets-bothfaces` turned off culling on the pipe's own shadow state. The pipe has no state of its own now, so the arm went; its result stays in entry 26.
- **Entry 2: answered for materials.** `material.users` is public. The pipe joins each material's list and drops its shaders on `onMaterialShaderChanged`. A user is in one material's list at a time (`_materialUserIndex`), so a pipe that draws six materials makes six user objects, in `MeshletDraws.followMaterials`, which also registers each material's row in the store, as the guide asks. `geometry.users` is public too, but its one call says a geometry's GPU data was freed, which the pipe doesn't read. Vertices rewritten in place still go unheard.
- **Entry 1: answered, not used.** `compilePassShader` with `form: 'merged'` and `material.materialIndex` are public, so one draw could take every material. The example still draws one per material, and the saving is unmeasured.
- **Entry 20: answered.** Both doc lines now match what a pipe does.
- **New: a node's `renderPipeId` is fixed when it is made.** The `drawn by` row used to move each stone by setting it. Now it destroys the stones and makes them again with the other id, sharing the geometries and materials (`makeStones` in `index.ts`). Nothing wanted: the A/B works, and a stone is a cheap node.
- **Unchanged, checked:** entry 5 (the guide still has a pipe submit its own compute pass), entry 24 (a view takes its pipes only when it is made) and entry 29 (`CameraData` says nothing of its projection's kind). I didn't recheck the others.
- **Checked live** on WebGPU and WebGL, at 1280 by 720, with no console errors or warnings. WebGPU draws the opening view with the counts from before the merge: 87,989 meshlets, 5.63 million triangles, 14 draw calls. Every pane row ran. WebGL draws the stones as meshes, with the meshlet rows greyed out, as before.
