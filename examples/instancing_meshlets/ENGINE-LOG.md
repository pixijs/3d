# Meshlets: engine log

What the meshlet example wished the engine had, what it worked around, and what was fine. Started on 8 December 2026 with the design ([DESIGN.md](DESIGN.md)), against `269e5a66`. Line numbers are that commit's. On 12 December the example moved to the pipes branch, which answers entries 1, 2, 4, 7, 20 and 26: see "After the pipes branch". On 12 and 13 December the pipe was rebuilt around per-cluster detail, textured meshes and an occlusion test: see the last section, entries 30 to 38.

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
| 30  | A normal map through a pipe's own UVs           | met    | Answered: `pipeUv`, one engine commit          |
| 31  | A `Model3D`'s meshes in another pipe            | met    | Small: a `renderPipeId` option on `Model3D`    |
| 32  | Occlusion without the frame's depth             | met    | Built in the pipe; entry 6's wish still saves  |
| 33  | A shadow map kept between frames                | fine   | Nothing needed                                 |
| 34  | Buffers sized by what a pass draws              | fine   | Nothing needed; entry 28's wish for the lists  |
| 35  | One sample a pixel and FXAA                     | fine   | Nothing needed                                 |
| 36  | A compute rasteriser and a visibility buffer    | met    | Large, and not worth it at this scene's size   |
| 37  | A cull left out while nothing moves             | fine   | Nothing needed; a line on pixi's buffer GC     |
| 38  | Where a cull's time goes                        | fine   | Nothing in the engine; entry 5's one submit    |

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
- **Answered on 14 December.** `DrawPipe.onNodeChanged`: see "After the Bistro and the city".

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
- **Step 6: fine.** The level pick reads the view's camera in every pass, shadow maps included, so a stone's shadow matches its picture: `camera.worldTransform` for the eye, `camera.fov` and `view3d.height` for the size on screen, as grass reads the eye (5 lines where the cull fills its inputs, now `CullInputs.fill`). The prediction was `cameraData.projection` and `session.viewport`, but in a shadow pass `cameraData` is the light's, and the view's height in CSS pixels keeps `detail` in the pixels the reader sees on any screen. The frozen eye from step 4 now also pins the levels.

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
- **Workaround 3: not the chain of reads.** A corner-vertices switch on the pipe, since removed, gave each meshlet's corners their own copies of their vertices, 3 KB a meshlet (11.8 MiB here), so a corner reads the visible list and then its vertex, with no corner list between. It is worth nothing measurable: 0.98 to 1.03 of the meshlet frame, and 0.96 to 1.02 without the shadow map (session `…f17a`, as entry 28). So the suspect above was wrong. What the indexed draw removes and this doesn't is the instance per meshlet, 88,000 instances of 192 vertices against a draw a material, and the vertex reuse an index buffer allows, which the mesh path showed is worth nothing here. The bench doesn't split it further, and I haven't profiled it.

### 28. The indexed draw's buffer

- **Seen in workaround 1.** `MeshletPipe.indexed` turns on two more dispatches in the cull's compute pass (`indexShader.ts`). The first sizes each material's run of an index buffer, and the second writes each visible meshlet's 192 corners into it: the mesh's row in the high 14 bits, the vertex's number in the low 18. Each material then draws as one `drawIndexedIndirect`, which pixi's `drawIndirect` issues when the geometry has an index buffer. The buffer takes 768 bytes a meshlet, sized for every meshlet in the scene as the visible list is. pixi's device asks for WebGPU's default buffer limits (`node_modules/pixi.js/lib/rendering/renderers/gpu/GpuDeviceSystem.mjs:75`): at most 256 MiB a buffer, and at most 128 MiB of it bound as storage at once. So one camera's buffer holds 349,525 meshlets, written through two bindings, and the view and the sun take 512 MiB between them.
- **Cost.** At the example's levels, nothing: the opening view draws 87,989 meshlets. At `detail` 0 the sun's camera sees 53,573 meshlets more than the buffer holds, and those draw the old way, as a second draw a material. A frame time: session `2026-12-08T10-00-23-519-meshlet-draws-chrome-f17a`, four blocks, every one shared with other GPU work (load 6 to 10), so read the ratios. At the opening view the indexed path takes 0.64 to 0.70 of the meshlet path's time and 1.32 to 1.45 of the mesh path's; without the shadow map, 0.59 to 0.64 and 1.03 to 1.06. The session ran the build of workaround 3, whose `indexed` arm runs this code.
- **Workaround.** Two storage bindings for one buffer, and the overflow draw. With `shadowCone`, `indexed` is the example's default, so a camera's 256 MiB index buffer is part of every run: 512 MiB for the view and the sun.
- **Workaround 4 needs nothing more.** `MeshletPipe.triangleCull` drops each triangle facing away before it reaches the index buffer. It runs only where every draw of the pass shows front faces only, which it reads from each material's public `state.culling` and `state.clockwiseFrontFace`, and from its own shadow state (entry 26). Its numbers were in the README until the rebuild rewrote its Measured section: sessions `2026-12-08T10-10-46-087-meshlet-draws-chrome-fad8` and `2026-12-08T10-28-35-073-meshlet-draws-chrome-6cf4`, and a rerun, `2026-12-08T11-07-58-382-meshlet-draws-chrome-7366`, all on a loaded machine. Its gain isn't settled, so it stays off.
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
- **New: a node's `renderPipeId` is fixed when it is made.** The `drawn by` row used to move each stone by setting it. Now it destroys the stones and makes them again with the other id, sharing the geometries and materials (`makeMeshes` in `index.ts`). Nothing wanted: the A/B works, and a stone is a cheap node.
- **Unchanged, checked:** entry 5 (the guide still has a pipe submit its own compute pass), entry 24 (a view takes its pipes only when it is made) and entry 29 (`CameraData` says nothing of its projection's kind). I didn't recheck the others.
- **Checked live** on WebGPU and WebGL, at 1280 by 720, with no console errors or warnings. WebGPU draws the opening view with the counts from before the merge: 87,989 meshlets, 5.63 million triangles, 14 draw calls. Every pane row ran. WebGL draws the stones as meshes, with the meshlet rows greyed out, as before.

## After per-cluster detail

On 12 and 13 December 2026 the pipe was rebuilt. It takes any `Mesh3D`, with UVs or without, and any material. It builds a cluster hierarchy per geometry with meshoptimizer and picks each cluster's level on the GPU by its error on the pass's own target, so the fixed levels and the `detail` row of the first design are gone. It tests occlusion against a depth it draws itself. The README's Measured section was written again from the rebuilt pipe's runs, so the numbers in entries 1 to 29 are the first design's and no longer there. What the rebuild asked of the engine:

### 30. A normal map through a pipe's own UVs

- **Wanted.** The helmets' `Material3D` has five maps. The pipe reads each vertex's UV from a storage buffer in its fetch, so its geometry has no `aUV` attribute.
- **Was.** The fetch sets `uv`, and every map but one read it. The normal map's bit was added only when `MaterialShaderInputs.uv` named an attribute's format, so a pipe with no attribute lost its normal maps.
- **Change, made.** `MaterialShaderInputs.pipeUv`, in engine commit `07074ab7`: the pipe says its fetch sets `uv`, and the normal mapping bit is added as it is with `uv`, on both backends. The example passes `{ pipeUv: true }` for a material that reads UVs (`MeshletDraws.ts`). Checked live: the helmets show their normal maps.

### 31. A `Model3D`'s meshes in another pipe

- **Wanted.** `new Model3D({ source })`, drawn by the meshlet pipe.
- **Today.** A node's `renderPipeId` is fixed when it is made, and a `Model3D` makes its meshes for the mesh pipe. No option says otherwise.
- **Workaround.** `helmets.ts` makes the model, finds its mesh by label, and makes a `Mesh3D` of its own per helmet from that geometry and material, with the file node's rotation. Eight lines for a file with one mesh; a file with a hierarchy would need its transforms walked.
- **Change.** Small: a `renderPipeId` option on `Model3D`, handed to every mesh it makes.

### 32. Occlusion without the frame's depth

- **Built, in the pipe.** Entry 6 still holds: a pipe can't read the frame's depth. So the pipe draws its own. Last frame's index buffer is still on the GPU, and in `prepare` the pipe draws it again, depth only, with this frame's camera and transforms, into a depth texture of its own (occluderShader.ts). A compute pass reduces that to a pyramid of farthest depths, and the cull drops each mesh and each cluster whose sphere sits wholly behind it (`occlusionTest.ts`). The occluders are real triangles where they are now, so nothing comes into view a frame late, and the picture is the same with the test on and off: at three views the two differ by no more than two frames of the same setting do.
- **What it drops.** At the opening view 5% of the clusters every other test keeps, a few metres up 22%, and at a walker's eye among the outer rings 83%: 16,461 clusters down to 2,814.
- **What it costs.** The same whatever it hides, 0.09 to 0.14 ms a frame at 1920 × 1080. With no shadow map, at the low view the frame went from 0.485 to 0.570 ms with the test, and at the walker's view from 0.471 to 0.397 ms (four blocks, a busy machine, 4× MSAA). The depth draw alone adds 0.03 ms and the pyramid alone 0.03 ms; together they add 0.14, so reading a depth texture in the frame that drew it is the dear part. I didn't find out why.
- **Final runs,** one sample a pixel under FXAA, the shadow map kept (`2026-12-13T00-40-33-276-meshlets-low-chrome-03e0`, `2026-12-13T00-50-57-149-meshlets-ground-chrome-284b`, four blocks each). A few metres up: 355 µs a frame with the test and 370 without while the camera stands, 504 and 503 while it circles. At the walker's view: 320 and 378 standing, 459 and 505 circling. A still frame gains even where the test rests, because the cull that settles runs before the test has rested, and what it hid stays out of the index buffer.
- **So the test rests.** On every frame whose counts are read back, the cull counts what the occlusion test alone dropped: a mesh the test drops whole still sends its clusters through every other test on that frame, so the count is exact. Under half, three reads running, and the test stops; it then runs one frame in 120 to measure again, and wakes when the share is back over half (`MeshletOccluders.ts`). Checked live: it rests at the opening and the low view and wakes on the way down to the walker's.
- **The engine's part.** The frame already has the depth the pipe draws a second time. What entry 6 lists would save the depth draw, most of the test's cost. One route needs no new engine API and is untried: a `Pass3D` at `'afterOpaque'` can read `PassContext.opaqueDepth`, so the pipe could draw last frame's survivors in the opaque pass, then build the pyramid from the frame's own depth in that pass, cull the rest against it and draw what turned up. It costs a split of the opaque render pass and a second set of draws, and a `Pass3D` isn't handed the pipe's `PipeDrawOptions`.

### 33. A shadow map kept between frames

- **Fine.** `light.shadow.update = 'manual'` and `light.refreshShadows()`. With it the engine skips the shadow pass, and the pipe's `prepare` and `draw` for it: the frame's draw calls go from 16 to 14.
- **What makes it safe here.** The pipe picks a shadow's detail by its error in the map's own texels, so the map is right from wherever the camera stands, and it is drawn once. A mesh has one geometry for every pass, so the mesh path's map has to be drawn again whenever a stone changes level, which `LevelPick.update` now reports.
- **A pass that runs once.** A kept map's pass culls once, so the pipe reads its counts back on that frame rather than on its usual tenth, and frees nothing: `releasePass` is not called for a pass that is only resting.

### 34. Buffers sized by what a pass draws

- **Was.** Entry 28: an index buffer of 256 MiB a pass, 512 MiB for the view and the sun, to draw about 14,000 clusters, 11 MB.
- **Now.** Each pass's cull is read back every ten frames (`CullCounts.ts`), and its index buffer follows: 12 MiB at first, made again half as big again as what the pass would draw with nothing hidden, when that outgrows it or falls under an eighth of it. With nothing hidden, because the occluders are no help on a pass's first frame or after the camera jumps; sized by what was drawn, the buffer shrank at the walker's view, lost its occluders with the old buffer, overflowed, grew, and went round again. Until the bigger one is made, what doesn't fit draws an instance a cluster, so no frame is short of triangles. Both lists stop at what one storage binding holds, 128 MiB on pixi's device; the cull leaves out what doesn't fit, counts it, and the pipe warns once and shows the count as `droppedClusters`. That is 16.7 million clusters in view at once, or a work list for about 7,600 of these stones.
- **Change.** Nothing new. Entry 28's wish, that pixi ask for the adapter's limits, now decides only how big a scene the lists hold.
- **A WebGPU rule worth a line in the guide.** A buffer can't be written by the dispatch it sizes: `dispatchWorkgroupsIndirect` and a writable binding of the same buffer don't go in one dispatch. The work counter is bound writable for the dispatches that fill it and read-only for the one it sizes (`cullShader.ts`).

### 35. One sample a pixel and FXAA

- **Fine.** `FxaaEffect` from `@pixi/3d/extras` in the view's `passes`, with the canvas's `antialias` left off. Four samples a pixel cost a frame of these small triangles about a sixth more than one sample and the FXAA pass.

### 36. A compute rasteriser and a visibility buffer

- **Not built.** The plan had a second way to draw: clusters of tiny triangles rasterised in compute into a visibility buffer, then shaded by the material's own shader in one screen pass.
- **Why not.** With detail picked per cluster the frame draws 550,000 to 700,000 triangles of several pixels each, where the first design drew 5.6 million. Drawing them is about 0.2 ms of the view's pass (entry 38). A screen pass that shades from a visibility buffer costs more than that before it saves anything, so there is nothing for a rasteriser to win at this scene's size. It pays where triangles are smaller than a pixel, which the error of one pixel is there to prevent.
- **What it would need.** Large: a material shader that takes its vertex data from a fetch in the fragment stage, writes depth itself, and samples its maps with gradients it is handed, since a screen pass has none of a triangle's own.

### 37. A cull left out while nothing moves

- **Built.** A cull's result, the visible list and the index buffer, stays on the GPU. A pass whose inputs match its last cull's, byte for byte, over meshes whose rows haven't changed, would write the same again. So after a second cull with the same inputs, which has the first's triangles as its occluders and whose counts are read back, the pass's culls are left out until the camera, a switch or a mesh changes (`MeshletCull.run`, `CullInputs.sameAs`). A still camera then pays for its draws alone, and so does a shadow map whose light and casters hold still.
- **Fine.** Nothing needed: the inputs come from `PipeDrawOptions`, and the store already walks its meshes every frame (entry 3) and now counts the changes.
- **What it saves.** The cull, 0.13 ms a pass at a pixel of error (entry 38). At the opening view the still frame takes 449 µs where the circling one takes 570 (`2026-12-13T00-24-12-132-meshlets-chrome-379d`, `2026-12-13T00-28-17-698-meshlets-orbit-chrome-111c`), and at full detail 1,361 where the circling one takes 2,534. A shadow map drawn every frame under a light that holds still is drawn from its settled index buffer, with no cull.
- **A trap worth a line in the guide.** pixi collects the GPU copy of a `Buffer` nobody has asked for in a while (`getGPUBuffer` stamps it), and makes a new one from the CPU data on the next ask. A buffer the GPU wrote has no CPU data to come back from. The pipe asks for every buffer each frame, cull or no cull, and culls again if one came back new (`MeshletCullState.bindCompute`). `autoGarbageCollect = false` on the buffer would say the same.

### 38. Where a cull's time goes

- **Measured.** One cull a frame, the camera circling and the shadow map kept, with the cull's parts turned off by the bench scene's `change` knob: `cull-only`, `cull-only+no-index` and `cull-only+no-triangles` beside the arms of `meshlets-steps`. A scratch bench, session `2026-12-13T00-37-18-574-cull-cost-chrome-a9a5`, four blocks, every arm steady within 1.2%. All in µs of GPU time a frame, less the 236 a frame with no stones takes:

  | Part                                     | A pixel of error | Full detail |
  | ---------------------------------------- | ---------------- | ----------- |
  | Pick and test the clusters, 3 dispatches | 69               | 208         |
  | Size and write the index buffer, 2 more  | 68               | 1,012       |
  | The same without `triangleCull`          | 77               | 949         |
  | The pipe's draws                         | 197              | 1,075       |
  | Its draws without `triangleCull`         | 229              | 1,921       |
  | Its draws without `indexed`              | 359              | 3,913       |
  | The mesh path's draws                    | 212              | 2,236       |

- **The index buffer costs 5 to 7 ns a cluster,** tested or not, for the 13,800 clusters of a pixel of error and the 150,000 of full detail, as the example's opening view counts them. Untested, a cluster is 768 bytes of indices, so that is over 100 GB a second; testing each triangle writes fewer and costs the same. That looks like the memory's pace and not the shader's, which I didn't test further. WebGPU has no mesh shaders, so the indices have to be written somewhere, and an instance per cluster, which writes none, loses more in the draw than the writes cost.
- **The picking isn't priced by its dispatches.** 69 µs to test the 37,000 clusters the first dispatch picks at a pixel of error, and 208 for the 620,000 it picks at full detail, so most of the first isn't paid per cluster. Those counts are the example's opening view too. I took it for a cost per dispatch and tried the pass with fewer: no dispatch that only sizes the next one, and both indirect dispatches made direct ones, sized from the last read-back, with each thread taking every n-th item until the list ends. Four dispatches where there were five, none indirect, and the same clusters drawn. The cull alone took the same 373 µs a frame either way, and the whole frame 1 to 1.5% less, under what the bench can call a gain (session `2026-12-13T01-10-06-474-dispatch-chrome-adf5`, the pipe of commit `4b374d3f` against the change, four blocks). Not kept: the pass that sizes itself is exact every frame, and the other guesses from a count ten frames old. Where the 69 µs goes is still open. A GPU profiler that splits a compute pass would say, which the bench's stamps per pass can't.
- **Engine.** Nothing new. Entry 5's one submit for every pass's cull would save the encoder and the submit, which this doesn't measure: the GPU's time is stamped per pass.

## After engine hooks and Pixi patch

On 13 December 2026 the example's remaining pipe wins, two engine hooks, and a repo-local Pixi.js patch landed as separate commits:

- **Position-only shadow shader and split draw loop (`67cf041a`).** Single-draw opaque shadow maps compile a position-only `ShaderBitTemplate` through `compileViewShader` (`meshletBits.ts`), skipping normal unpacking, `normalScale` and all varyings. `MeshletDraws.ts` separates that fast path from the material-bound draw loop.
- **Entry 5: answered (`b04e424c`).** `RenderSession.acquireComputeEncoder` lets every pipe record its pre-pass compute dispatches into one shared `GPUCommandEncoder`, which the render graph submits once before any render pass draws. Both `GrassPipe` and `MeshletPipe` use it. Checked on `grass-shadow` against `67cf041a` (`2026-12-13T15-10-34-809-grass-chrome-0d20`): 0 of 2,073,600 pixels changed, `gpu.frame` 636.8 to 630.7 µs (-0.1% HL, neutral), and `cpu.frame` dropped about 0.1 ms in quiet blocks from collapsing four submits into one.
- **Entry 29: answered (`b04e424c`).** `CameraData.isOrthographic` exposes the projection kind directly, so `MeshletCull.ts` drops its `projection.m[11]` check.
- **Entries 6 and 32: answered (`bd286df2`, wired in `7108588f`).** `OpaqueRenderPass` splits into `'early'` and `'late'` phases only when a pipe opts in with `DrawPipe.usesDepthPyramid`. Between phases `DepthPyramidSystemGpu` reduces the opaque pass's own depth buffer (1× `textureGather` or 4× MSAA `textureLoad`) into a shared `DepthPyramid` passed on `PipeDrawOptions.depthPyramid`. `MeshletPipe` drops its duplicate depth texture, duplicate pyramid and occluderShader.ts draw pass, and ordinary meshes such as the ground now occlude meshlets too. Zero overhead for views with no opt-in pipe (`grass-shadow` above). Measured at `6dcf3552` (`2026-12-13T15-12-21-161-meshlets-ground-chrome-8ef1`, `2026-12-13T15-16-08-432-meshlets-low-chrome-ce1c`): at the walker's eye, 314 µs standing and 442 µs circling (against 507 µs without occlusion, -13.3% HL, and 564 µs for the mesh path, -21.5%); a few metres up, 375 µs standing and 529 µs circling (resting cleanly beside 530 µs without occlusion).
- **Entries 8 and 28, plus depth-only pipelines (`patches/pixi.js.patch`, `6dcf3552`).** Kept as a patch file rather than editing `node_modules`. Requests `adapter.limits.maxBufferSize` and `adapter.limits.maxStorageBufferBindingSize` in Pixi's WebGPU device setup, scopes `createIdFromString` per `groupId`, and omits `descriptor.fragment` on depth-only pipelines when there are no color targets and the fragment source has no `discard` or `frag_depth`. Tested live with `shadowPassLevel.test.ts` (22/22), `GrassPipe.test.ts` (23/23) and the `instancing_meshlets` visual shots. Interleaved `benchy` A/B against unpatched `HEAD` on M3 Max Chrome WebGPU (`2026-12-13T15-31-05-091-meshlets-orbit-chrome-e2ba`, `2026-12-13T15-32-57-108-meshlets-orbit-chrome-a7ca`): `meshlets-full-drawn` 2,634 to 2,627 µs (-0.6% HL, neutral) and `meshes-full-drawn` 5,331 to 5,330 µs (+0.0% HL, neutral). Dawn on Metal already strips side-effect-free `targets: []` fragment stages, so on M3 Max the patch's practical gains are lifting the 128 MiB storage binding limit and fixing `createIdFromString` scoping, while keeping depth-only descriptors spec-clean for other drivers.

## After the Bistro and the city

On 14 December 2026 the pipe was measured on two scenes it wasn't built round: the Bistro, 2,567 meshes of 233 materials, and a city of 13,075 buildings laid out four times, 52,300 meshes.

- **Entry 3: answered (`be0baf11`).** `DrawPipe.onNodeChanged` tells a pipe each node it holds that moved, was shown or hidden, or swapped its parts. `MeshletPipe` passes it to `MeshletStore.touch`, and `update` writes the rows of the meshes that said so and uploads that range. Nothing walks the meshes. The walk was the 0.1 µs a mesh step 7 measured, which made it the city's whole frame: 52,300 buildings that stand still cost 3.1 ms of JavaScript a frame. With the hook, `cpu.frame` along a street goes from 3.09 to 0.21 ms, over the river from 3.51 to 0.67, and from above, still, from 3.36 to 0.72 (`2026-12-14T02-16-31-697-ab-city-street-chrome-6920`, `2026-12-14T02-15-12-158-ab-city-move-chrome-4c92`, `2026-12-14T02-14-12-478-ab-city-top-chrome-bf40`, four blocks each). The Bistro and the stones, with their hundreds of meshes, read neutral to 14% less.
- **A GPU reads slower when JavaScript feeds it slowly.** The same sessions read `gpu.frame` 1.23 to 0.43 ms along the street and 2.34 to 1.31 over the river, and the pipe's GPU work did not change. To check, one arm ran the new pipe with 2.6 ms of an empty loop in front of each frame: its `gpu.frame` read 1.23 ms against 0.43 for the same draws (`2026-12-14T02-20-53-214-diag-street-chrome-6e49`). The stamps are wall-clock. My reading is that a GPU left idle for most of each frame runs what it is given at a lower clock; the bench shows the effect and not the cause. So a bench whose frame is mostly JavaScript overstates its GPU time, by up to three times here, and a `gpu.frame` verdict between two arms means what it says only when both arms cost the same JavaScript. Every city number before this entry was read that way.
- **Recorded draws (`2211fcc3`): fine, but for one internal.** A pass's draws are the same commands every frame, since the cull changes the buffers they read and not the draws. The pipe records them once in a render bundle (`renderer.encoder.beginBundle`, `endBundle`, `executeBundle`) and replays it, as the mesh pipe does when `PipeDrawOptions.cacheable` says the pass allows it. `invalidateDrawCaches` and `invalidateBundleCaches` say when a store or a pass's bindings were made again, and `isBundleValid` when the target changed. That was all there, and it takes the Bistro's 233 materials from 0.44 to 0.27 ms of JavaScript a frame standing and from 1.61 to 0.59 from above.
- **The internal.** A recording holds each material's GPU bind group. A slot given another texture source tells the pipe through `onMaterialShaderChanged`. A texture resized, or given another style, tells no one, and pixi then makes the material a new group, which the recording doesn't bind. So once a frame the pipe calls `bindMaterial` for each material and compares the GPU bind group with the one it recorded. To ask for that group it needs the index a material binds at, `MATERIAL_GROUP`, which is internal: `boundGroup` in `MeshletDraws.ts` carries the `unused-internal-disable` comment.
- **Change.** Small: `bindMaterial` could return whether the material's binding changed since the last call, or the material could carry a public counter that moves when it does. Either drops the internal, and a counter drops the call per material per frame too: 0.035 ms a frame for the Bistro's 233, a quarter of the pipe's JavaScript while the camera moves (`benchy profile`, `2026-12-14T05-44-37-738-bistro-move-chrome-1694`).
- **Clusters built on workers (`30eb7c1a`): fine.** `MeshletPipe.prebuild` copies each geometry's positions, normals, UVs and indices to up to eight workers and keeps what they send back, so the first frame finds its clusters built. The Bistro's build goes from 3.2 s on the page's thread to 0.7 s off it. Nothing needed from the engine: a `Geometry3D`'s attributes are typed arrays a worker can take.
- **A mesh that joins or leaves (`ab-*-churn`, a scratch bench): met, in pixi.** The frame a mesh joined or left took 70 ms in the Bistro and 110 ms in the city laid out four times, against 0.3 and 0.4 for the frames round it. Most of it was one line: the pass's index buffer, made again with its cull. pixi reads an index buffer's `data` for the size of an index (`GpuEncoderSystem._setIndexBuffer`), so the buffer has one word of it, and pixi maps a buffer that has any data across its whole size as it makes it (`Buffer`'s `mappedAtCreation`, `GpuBufferSystem.createGPUBuffer`). That is 0.3 to 0.45 ms a MiB: 10 and 22 ms for the Bistro's two passes, 82 ms for the city's 256 MiB. The GPU alone writes this buffer.
- **Workaround.** A pass keeps its index buffer when its cull is made again (`MeshletCullState.releaseIndices`, the pipe's `_spares`), and the geometries' buffers stay when a mesh joins or leaves with a geometry they hold. A join or leave is then 4 ms in the Bistro and 24 in the city. The buffer still costs that each time a pass's view outgrows it.
- **Change, in pixi.** Small: map a buffer as it is made only when its data fills it, and write a shorter one with `queue.writeBuffer`; or let an index buffer say its format without data.
- **A mesh that brings a new geometry.** It laid every geometry out again and uploaded them all, 55 ms in the Bistro for its 81 MiB. The geometries' buffers now take a new geometry after the last and upload its part alone, 4 ms, with room for half as much again made when they fill. A geometry no mesh uses keeps its place until a new one arrives and over half the buffers are unused. Nothing needed from the engine.
- **A mesh's row.** A join or leave grouped the meshes by material again and rewrote every row, 0.4 µs a mesh: 20 ms at the city's 52,300. The rows now stand in the order the meshes joined. A mesh that joins takes the next row, with room for half as many again made when the rows fill, and one that leaves hands its row to the last mesh. Each material's range of the visible list is sized from counts kept per material, so nothing walks the meshes. The frame a mesh joins or leaves goes from 16.8 to 2.2 ms of JavaScript in the city, 2.16 to 1.71 in the Bistro and 0.35 to 0.27 on the stones (`2026-12-14T04-57-29-409-ab-city-churn-chrome-56ea`, `2026-12-14T04-55-56-021-ab-bistro-churn-chrome-2acb`, `2026-12-14T04-58-50-877-ab-stones-churn-chrome-b64f`, four blocks each). Nothing needed from the engine.
- **`queue.writeBuffer` is priced by the byte.** The first cut of that uploaded every row after a join or leave, into the buffers it kept, and the stones read 28% slower for it: 0.5 MiB a frame cost 0.2 ms inside `writeBuffer`, about 0.4 ms a MiB, over ten times what making those two buffers new each time had cost (`benchy profile`, `2026-12-14T04-39-30-711-ab-stones-churn-chrome-9510`). So the store lists the rows that changed and uploads those, near ones in one write. Worth a line in the guide beside the trap above: write the part of a kept buffer that changed, never all of it.
- **What `cpu.frame` holds.** A frame bound by the GPU spends most of `render` inside WebGPU's getCurrentTexture and submit calls, waiting. The flying city reads 0.67 ms of `cpu.frame`, and a profile has 0.04 ms of it in JavaScript (`2026-12-14T05-49-49-039-meshlet-city-move-chrome-db3b`). So the pipe's `cpu.frame` follows its `gpu.frame`, and two arms' JavaScript is compared with `benchy profile`.
- **Left.** Each pass's lists and bind groups are still made again when a mesh joins or leaves, since their sizes follow the meshes. That is what remains of such a frame: 1.7 ms of JavaScript in the Bistro, where a frame with no change takes 0.3 and most of the rest records 233 materials' draws again, and 2.2 ms in the city. Keeping them takes lists with room to spare and a way to retire the buffers a pass outgrows.
