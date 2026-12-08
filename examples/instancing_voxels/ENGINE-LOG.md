# Voxels: engine log

What this example wished the engine had, what it worked around, and what it expects the engine might change. Read it with [DESIGN.md](DESIGN.md).

Started on 8 December 2026 at the design stage, against `269e5a66`. Every entry is marked **expected** until the build meets it. The build task changes each mark to **hit**, **not hit** or **closed**, adds what happened, and appends anything new under "Found while building". It changes nothing under `src/`.

Line numbers are as of that commit. Closed on the same day at build step 13: every entry is marked, and nothing under `src/` changed.

## At a glance

| #   | Entry                                               | Mark              | What it cost the example                                                     |
| --- | --------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------- |
| 1   | A pipe can't hear its material change               | not hit           | nothing; the theme changes uniforms only                                     |
| 2   | A pipe's colour has to come from a vertex attribute | hit, step 2       | a colour bit of its own, 37 lines                                            |
| 3   | A pipe's bits aren't filtered by the pass's level   | hit, step 5       | two lines, and a read of the material systems                                |
| 4   | The data store a pipe needs is internal             | hit, steps 2 to 6 | about 135 lines of store, of an 830-line backend split                       |
| 5   | Per-camera state has no release call                | hit, step 4       | an idle-free map, about 12 lines                                             |
| 6   | A hit volume needs a triangle index for its normal  | hit, step 6       | one line, a misused field, found by reading the picker                       |
| 7   | Nothing counts what a GPU-culled pipe drew          | hit, step 10      | about 25 lines of raw WebGPU read-back, and the `COPY_SRC` trap              |
| 8   | The shadow pass leaves the render state to the pipe | hit, step 5       | a `stateFor3D()`; right first time, after reading the shadow pass            |
| 9   | A node's change counter is internal                 | hit, step 7       | nothing measurable: 128 bytes a volume a frame                               |
| 10  | Occlusion culling                                   | hit, lived with   | 68% of pages drawn at the opening view                                       |
| 11  | Transparent blocks                                  | not hit           | not attempted                                                                |
| 12  | One submit per camera                               | hit, step 4       | two submits a frame with one shadow map; not measurable in a GPU-bound bench |
| 13  | Pipes are fixed when the view is made               | hit, step 12      | the bench writes the view's private `_pipeById`                              |
| 14  | A node can be attached inside its own constructor   | new, step 2       | no lines, but a silent failure: nothing drew and nothing logged              |

## Wishes, each with a workaround

### 1. A pipe from outside can't hear its material change

**Expected.** A material tells whatever draws it when its shader goes stale, through its `_users` list. `GrassPipe` joins that list in `init` (`src/extras/grass/GrassPipe.ts:344`). The list and the `MaterialUser` type are `@internal` (`src/materials/BaseMaterial3D.ts:439`, `src/materials/BaseMaterial3D.ts:601`), and `docs/architecture.md:61` says a pipe from outside can't join.

- Workaround: the pipe keeps its shaders until the view calls `onShaderSettingsChanged`. An app that changes what the material is made of, such as its `alphaMode`, calls that method on the pipe itself. The example never changes the material that way, so it may not show.
- The engine could: make joining public. Either `MaterialUser` as it is, or an event on the material.
- **Not hit.** The example never changes what its material is made of. The theme's light-to-dark fade repaints the clay through uniforms (`examples/shared/theme/clay.ts:149`), and those reach the pipe's shader with no recompile. The gap is still there for an app that changes `alphaMode` or `vertexColors` on a pipe's material.

### 2. A pipe's colour has to come from a vertex attribute

**Expected.** A pipe's vertex stage sets `position`, `normal` and `uv` as locals, and the engine's bits read them. Colour is different. `vertexColorBit` reads `input.aColor` straight from the geometry (`src/core/shader/bits/vertexColorBit.ts:18`), and `MaterialShaderInputs.color` only says the geometry has that attribute (`src/core/shader/MaterialShaderInputs.ts:27`). A pipe that pulls its vertices from a storage buffer has no such attribute.

- Workaround: a bit of the example's own with a varying and one line in the fragment `material` slot that multiplies `albedo`.
- A side effect to watch: the pick of colour space counts vertex colours as linear inputs (`src/core/gpu/shader/MaterialSystemGpu.ts:576`). It can't know about the example's tint. With a lit material that changes nothing. With an unlit one in display colour it would.
- The engine could: make colour a local like the other three, so a pipe sets it in its vertex stage and `vertexColorBit` reads the local.
- **Hit, step 2.** `voxelColorBit.ts`, 37 lines with both backends: two varyings written in the vertex `end` slot and one `albedo` line in the fragment. The material is lit, so the colour-space pick changed nothing. The bench's mesh variant shows the other side: a `Mesh3D` gets the same colours from `vertexColors: true` and no bit at all.

### 3. The engine doesn't filter a pipe's bits by the pass's level

**Expected.** A pass with a `level` drops the material's bits above it (`src/core/gpu/shader/MaterialSystemGpu.ts:642`, `src/core/gl/shader/MaterialSystemGl.ts:435`). The pipe's own bits are copied in as they are (`src/core/gpu/shader/MaterialSystemGpu.ts:478`). So the example's colour bit would put its varyings and its fragment line into the shadow shader.

- Workaround: the pipe passes the vertex bit alone for the shadow pass and both bits for the forward passes. It picks by `PipeDraw.mode`.
- The engine could: filter a pipe's bits by `ShaderBit.level` as it does the material's, or say in the docs of `compileMaterialShader` that it doesn't.
- **Hit, step 5.** `VoxelPipe.draw` passes the vertex bit alone when `draw.mode` is `DEPTH`, and both bits otherwise. Two lines, one of them a comment, but a pipe that doesn't know has a shadow shader with a dead varying and a fragment line that may read what the pass doesn't bind.

### 4. The store a pipe needs exists, and it is internal

**Expected, and the biggest one.** The example needs a block of data that is a storage buffer on WebGPU and a data texture on WebGL, read by index in the vertex stage, and uploaded in ranges. It needs three of them: quads, page headers, volume rows. The engine has exactly this for its own stores: `DataStoreBuffer` (`src/core/buffers/DataStoreBuffer.ts:26`), the dirty ranges in `src/core/buffers/DirtySlots.ts` with upload sizes tuned on phones, and the texel address helpers (`src/core/buffers/dataTextureLayout.ts:77`). All `@internal`.

- Workaround: the example writes the pair by hand, a WebGPU file and a WebGL file, as grass does with `GrassDrawGpu` and `GrassDrawGl`. It tracks dirty ranges itself with none of the tuning.
- The engine could: offer a public store for pipes. One object, a `ShaderBit` that declares it for both backends, one read function in the shader, ranged uploads. That would remove most of the example's backend split. The compute cull and the CPU cull would still be two.
- **Hit, steps 2, 3 and 6, the biggest as expected, but smaller than predicted.** The backend split is about 830 lines: 509 on WebGPU (`VoxelDrawGpu.ts`, `VoxelCullStateGpu.ts`, `voxelCullWgsl.ts`, `voxelBitGpu.ts`) and 317 on WebGL (`VoxelDrawGl.ts`, `voxelBitGl.ts`). The store itself is about 135 of them: the WebGL `dataTexture` helper and its texel-range uploads (`VoxelDrawGl.ts:33`), both backends' `upload` and `_rebuild`, and the dirty ranges in `VoxelPages._markDirty`. The rest is the two culls and the two vertex stages, WGSL and GLSL, which a store would not remove. So "most of the backend split" was wrong: a public store saves about a sixth of it. It would save the fiddly part, though: the texel addressing, the range merging, and the `Texture.source` typing snag ("Check first" below), which took reading pixi.js's source to get past.

### 5. State per camera has no release call

**Expected.** A GPU cull needs buffers per camera, and `DrawPipe` has no call that says a camera or a pass went away. `PipeDraw.cameraData` is promised to be the same object from frame to frame (`src/core/DrawPipe.ts:45`), so a pipe can key by it. The engine frees such state after 120 idle frames with `IdleFreeMap` (`src/core/IdleFreeMap.ts:11`), which is `@internal` and not exported.

- Workaround: the example writes its own small map with the same idle count.
- The engine could: export `IdleFreeMap` as advanced API, or give the pipe a call when an owner is released.
- **Hit, step 4.** `VoxelDrawGpu` keeps a `Map` keyed by `PipeDraw.cameraData`, a frame counter, and a `forEach` callback bound once that frees a state unused for 120 frames: about 12 lines. Cheap to write, but every GPU-culled pipe writes the same 12 lines, and gets the lifetime wrong if it forgets the idle free.

### 6. A hit volume of your own needs a triangle index to report a normal

**Expected.** Picking a block needs the face the ray entered through, to know where a new block goes. An `IHitVolume3D` can write `out.normal`, but the picker reports it only when the hit has a triangle index (`src/events/EventBoundary3D.ts:491`, `src/events/HitResult3D.ts:200`).

- Workaround: the volume sets `triangleIndex` to the face direction, 0 to 5. It is not a triangle.
- The engine could: report the normal whenever a volume wrote one.
- **Hit, step 6.** `VoxelHitVolume` sets `triangleIndex` to the face direction it entered by, and the controls read the face from it rather than from the normal. The picker keeps the normal only while `triangleIndex` isn't -1 (`src/events/EventBoundary3D.ts:491`, `:502`). And `IHitVolume3D.raycast`'s docs tell a volume without triangles to write a zero normal and -1 (`src/events/HitResult3D.ts:69`), so following the docs loses the face. One line of workaround, but a misuse of a field named for triangles, found only by reading the picker.

### 7. Nothing counts what a GPU-culled pipe drew

**Expected.** `drawCallCount` is the one number the engine asks a pipe for (`src/core/DrawPipe.ts:227`). With an indirect draw the instance count exists only on the GPU, so the example can't show how much the cull dropped without a readback.

- Workaround: step 10 of the build copies the count out after the cull and maps it a few frames later, with raw WebGPU calls. WebGL has the count on the CPU.
- The engine could: build the stats call that `docs/specs/pipes-TODO.md:472` already lists, with instances as well as draws.
- **Hit, step 10.** About 25 lines in `VoxelDrawGpu`: a 4-byte `MAP_READ` buffer made with the raw device, a `copyBufferToBuffer` from the args after the main camera's cull, and a `mapAsync` that skips new copies while it is pending. Pixi's `Buffer` has no read-back, so it is all raw WebGPU. One trap on the way: the args buffer needed `COPY_SRC` in its usage, and without it WebGPU rejected the whole cull encoder, so nothing drew, with only a console warning. Both backends then agree to the page: 1,482 of 2,175 at the opening view, 949 zoomed in.

### 8. The shadow pass leaves the render state to the pipe

**Expected, to check.** In a forward pass the pipe draws with `material.state`. In the shadow pass it brings a state of its own, as grass does (`src/extras/grass/GrassPipe.ts:320`). Grass turns culling off, so it never had to know which way the shadow pass winds its faces. Voxels want back faces culled there.

- Workaround: a `stateFor3D()` state with depth writing on, and one look at the result. Flip the culling if the wrong faces cast.
- The engine could: say in the guide which faces a depth pass draws, or hand the pipe the state on `PipeDraw`.
- **Hit, step 5, and easy.** A `stateFor3D()` with `depthMask` on drew the right faces the first time. The engine's own shadow state culls back faces with counter-clockwise fronts too (`src/core/gpu/ShadowRenderPassGpu.ts:20`), so the face test keeps the same sign in both passes. Learning that took a read of the engine's shadow pass, which the guide could have said in a line.

### 9. A node's change counter is internal

**Expected, small.** The pipe wants to skip a volume whose transform didn't move. The counter that says so, `_worldTransformId`, is `@internal` (`src/scene/Container3D.ts:517`).

- Workaround: write every volume's row every frame. At 128 bytes a volume it costs nothing worth measuring.
- The engine could: nothing, unless a pipe with thousands of nodes turns up.
- **Hit, step 7, and it cost nothing.** `VoxelPipe.update` writes every volume's row every frame and uploads the rows in use, 128 bytes each since the review added the inverse (80 before): 896 bytes with six clouds. Drifting clouds remesh nothing (0 of 60 frames), so the counter would only save those bytes.

## Wishes with no workaround here

### 10. Occlusion culling

**Expected.** Terrain is the textbook case: a hill hides every chunk behind it. A pipe can't read last frame's depth and the pass can't call it twice. This is gap 2 in `docs/specs/pipes.md:282`. The example culls by frustum and face direction only, and says so.

- **Hit, as a gap the example lives with.** Frustum and face direction keep 68% of the pages at the opening view (1,482 of 2,175) and 44% zoomed in (949). The far side of each hill is in that 68%; how much of it occlusion would drop is not measured.

### 11. Transparent blocks

**Expected.** Water and glass need the transparent pass, and draws from different pipes don't sort against each other. Gap 3 in `docs/specs/pipes.md:283`. The example has opaque blocks only.

- **Not hit: not attempted.** The example has no water or glass, so it never met the sorting problem.

### 12. One submit per camera

**Expected.** Each cull runs on its own command encoder and submits at once (`src/extras/grass/GrassDrawGpu.ts:184` is the pattern). With four shadow cascades that is five submits a frame. `docs/specs/pipes-TODO.md:303` measured grass's at about 37 microseconds each and names the fix: a hook that records into the frame's own encoder. The bench in step 12 will say what five cost here.

- **Hit, step 4.** `VoxelDrawGpu.prepare` submits one encoder per camera, as grass does.
- **Not measured cleanly, step 12, and smaller than expected.** The sun casts one shadow map by default, in the bench and in the example, so a frame has two culls and two submits, not five. The bench's scene is GPU-bound: in a profile of `pipe` against `pipe-shadow` (`2026-12-08T02-24-58-427-voxels-probe-chrome-127d`) the self time in `submit` goes from 10 to 106 µs a frame, but that is the GPU holding the CPU back inside `submit`, not what a submit costs. Grass's 37 µs a submit stays the estimate, so about 75 µs a frame here. A pipe on four cascades would pay five, and the hook the TODO names would make it one.

### 13. Pipes and their modes are fixed when the view is made

**Expected.** A view takes pipes only through its `pipes` option (`src/scene/View3D.ts:426`), and reads `modes` once. So the example can't offer a pane row for shadows on the pipe, and its bench has to push into `_pipes` as grass's does (`docs/specs/pipes-TODO.md:299`). Not a problem for the example itself.

- **Hit, step 12, and worse than expected.** Pushing into `_pipes` is enough for grass, whose pipe has no `id`. A pipe with an `id` also has to be in `_pipeById`, which the constructor fills once (`src/scene/View3D.ts:826`) and which is private (`src/scene/View3D.ts:730`). Without it every `VoxelVolume` warns "no pipe of this view has the id 'voxels'" and draws nothing, and the first bench run caught it. `bench/voxels.bench.ts` writes the map through a cast and deletes its entry in `destroy`. The example never met it: it makes its pipe before its view.
- The engine could: an addPipe and a removePipe on the view, which fill both lists and re-read `modes`. That would also give the example a Shadows row in the pane.

## Nothing needed, as far as the design can tell

Each of these is a part of the pipe API the example leans on and expects to work as written. The build confirms or moves it up.

- **Routing.** `renderPipeId`, `attach` and `detach` do what the example needs: a node at any depth reaches the pipe, and leaves it when removed (`src/scene/View3D.ts:1559`). `attach` can come before `init`, which suits a pipe that keeps CPU data per node.
  - **Confirmed, step 7.** A cloud made with `parent` reaches `attach`, and `destroy()` reaches `detach`, which frees its pages: going 0, 4, 1, 6, 2 clouds lands on the same page count each time, with no growth. The one trap is entry 14.
- **A compute pass in `prepare`.** Pixi's device, an encoder of the pipe's own, one submit. The guide's section on it is enough.
  - **Confirmed, step 4.** A compute pass per camera on its own encoder, read by the draw that follows. The one trap was entry 7's `COPY_SRC`.
- **The indirect draw.** One `drawIndirect` per camera. Pages make that enough, so no multi-draw is wished for.
  - **Confirmed, step 4.** The pane's draw row reads 2 a frame with shadows on: the opaque pass and one cascade. 132 chunks and 2,175 pages make no more.
- **Ranged uploads.** Pixi 8.23.0 has both: `Buffer.update` takes a size and an offset, and `BufferImageSource.update` takes a texel range.
  - **Confirmed, step 6.** A tap remeshes 1 to 8 chunks and uploads the page ranges that changed, on both backends; past 32 separate ranges the store uploads the span that holds them all. Digging the whole island away freed every page (2,865 to 0), and rebuilding took them all back from the free stack with no growth. Forcing growth (4,096 to 8,192 pages, and to 65,536 in a stress run) rebuilt the buffers and drew right on both.
- **Picking.** A node that isn't a mesh is picked through `IHitVolume3D`, and pointer events reach it. Only entry 6 is in the way.
  - **Confirmed, step 6.** A DDA walk in `raycast` picks a block on both backends. `hit3D.localPoint` is in the volume's own space, so the block is a floor away. Nothing in the listeners stops propagation, so `OrbitCamera` still orbits on a drag and a tap (under 5 pixels of travel) edits. The bounding sphere is round the node's origin, and the volume's corner is its origin, so the sphere is twice the box's half-diagonal; it only costs a skipped early-out.
- **The shadow fit.** `renderableCount` and `renderableBounds` are easy for a pipe that knows its volumes' boxes (`src/core/render-passes/shadow/ShadowRenderPassBase.ts:398`). The open question on them, #90, doesn't touch this example.
  - **Confirmed, step 5.** One box per volume, from its size and world matrix: 10 lines in `VoxelPipe.renderableBounds`. A cloud's shadow lands on the floor off the island's edge in the reference image, so the fit takes in every volume, not just the island.
- **The material shader.** `compileMaterialShader` gives lighting, shadows, fog and tone mapping to a vertex stage that owns no vertices. Apart from entries 2 and 3, nothing is missing.
  - **Confirmed, steps 2 to 5.** The blocks are lit, shadowed, fogged and tone mapped like the logo beside them, on both backends, and the theme's fade reaches them. Nothing missing beyond entries 2 and 3.
- **Visibility.** `worldVisible` is public, so the pipe can skip a hidden volume.
  - **Confirmed, step 7.** Hiding two clouds sets their rows' visible flag to 0 and drops their pages from the cull (2,152 visible pages to 2,028 on WebGL), with no remesh.

## Found while building

### 14. A node can be attached inside its own constructor

**New, step 2.** `Container3D`'s constructor adds the node to `options.parent` at its end (`src/scene/Container3D.ts:539`), before a subclass's constructor body runs. Setting `renderPipeId` on a node that is already in a scene calls the pipe's `attach` at once (`src/scene/Container3D.ts:561`). So a subclass that takes `parent` and sets its id first hands the pipe a node whose own fields don't exist yet. Here the volume had 0 chunks at `attach`, its page lists were empty typed arrays, writes to them were dropped without an error, and the page count went negative. Nothing drew and nothing logged.

- Workaround: `VoxelVolume` sets `renderPipeId` as the last line of its constructor, with a comment saying why.
- The engine could: say on `renderPipeId` and `DrawPipe.attach` that `attach` can run inside the node's constructor. Deferring `attach` to the next scene update would remove the trap, at the cost of a node that isn't attached for a frame.

## Check first, as the build found it

The design's "Check first" list, answered as each step met it.

- **A pipe's bit adds a varying and a fragment `material` line.** Yes on both backends (steps 2 and 3): `voxelColorBit` writes two varyings in the vertex `end` slot and multiplies `albedo` in `material`, through `compileMaterialShader`, with no engine change.
- **`storage<vec2<u32>>` and `texture_2d<u32>` on `rg32uint`.** Both accepted (steps 2 and 3), for the quads and the page headers. Pixi's ranged `BufferImageSource.update` works out texels from the array's length, so a two-word texel uploads right. One snag: `Texture.source` is typed as the base `TextureSource`, whose `update` takes no range, so the WebGL backend keeps the `BufferImageSource`s themselves and binds them without a `Texture`.
- **Four storage buffers in the vertex stage.** No throw from `assertStageBindingBudget` on an M-series Mac (step 2).
- **Several ranged `Buffer.update` calls in one frame.** Pixi's `GpuBufferSystem.updateBuffer` writes each call at once with `writeBuffer` (`node_modules/pixi.js/lib/rendering/renderers/gpu/buffer/GpuBufferSystem.mjs:33`), so ranges don't replace each other. Before the buffer has a GPU copy, the copy is made from the whole array.

- **Which way faces wind in the shadow pass.** As in the forward passes: counter-clockwise is front, back faces culled (step 5). No flip, and the face-direction test needs no sign change for depth draws. A cascade's `CameraData.projection` has 0 at `elements[11]`, which is how the pipe tells an orthographic cascade from a perspective camera.
- **A bench file can import the pipe from the example folder.** Yes (step 12). `bench/voxels.bench.ts` imports the pipe, the mesher and the terrain by paths ending in .ts, and benchy builds the example's own extensionless imports with it. The catch was entry 13.

## To reflect on after the build

Questions the numbers should settle, for the talk about what the engine changes:

- Does the voxel pipe beat a `Mesh3D` per chunk on frame time, or only on memory and on edits? The mesh pipe already batches and culls on the GPU.
- How much of the example is backend split that a public store (entry 4) would remove? Count the lines in the WebGPU and WebGL files.
- Did any workaround cost more than a few lines? Those are the entries worth an engine change.
- What did the build have to read in `src/` to get unstuck? Each is a gap in the guide.

What the build found, step 13:

- **Frame time: a tie.** On an M3 Max on WebGPU the same 63,886 quads cost 187.7 µs of GPU a frame through the pipe and 184.7 µs as 72 meshes, a shift of −1.6% (−1.8 to −1.4), neutral (DESIGN.md, "The bench"). The engine's mesh pipe is a strong baseline. The pipe wins on memory, 1.07 MB on the GPU against about 6.9 MB of mesh geometry and half the JS heap, and it edits a chunk for about 0.5 ms without touching a geometry. What a mesh per chunk pays to edit wasn't measured, and neither were phones or WebGL.
- **A public store saves about a sixth of the backend split** (entry 4): about 135 of about 830 lines. The rest is the two culls and the two vertex stages, which stay two however the data is held.
- **The workarounds that cost more than a few lines** are entry 4, entry 7, and entry 13 in the bench. Entry 14 cost no lines but a hunt, since nothing failed loudly. Those four, with entry 6's misused field, are the ones worth an engine change: a public pipe store, a stats or read-back call, an addPipe on the view, and either a deferred `attach` or a line on `renderPipeId` and `DrawPipe.attach`.
- **What the build read in `src/` to get unstuck**, each a line the pipes guide could carry: the picker's normal rule (`src/events/EventBoundary3D.ts:491`, entry 6), the constructor order behind entry 14 (`src/scene/Container3D.ts:539`, `:561`), the shadow pass's winding (`src/core/gpu/ShadowRenderPassGpu.ts:20`, entry 8), how the material systems copy a pipe's bits (entry 3), the view's pipe map (`src/scene/View3D.ts:730`, entry 13), and pixi.js's `GpuBufferSystem.updateBuffer` and `BufferImageSource.update` for ranged uploads.
