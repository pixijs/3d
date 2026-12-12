# Voxels: engine log

What this example wished the engine had, what it worked around, and what it expects the engine might change. Read it with [DESIGN.md](DESIGN.md).

Started on 8 December 2026 at the design stage, against `269e5a66`. Every entry is marked **expected** until the build meets it. The build task changes each mark to **hit**, **not hit** or **closed**, adds what happened, and appends anything new under "Found while building". It changes nothing under `src/`.

Line numbers are as of that commit. Closed on the same day at build step 13: every entry is marked, and nothing under `src/` changed.

Reviewed the same day by Astra, a review task that read the build, the bench and this log. Each entry below now ends with the review's verdict. The review closed entry 3 (the API was there), narrowed entries 2 and 7, called 6 and 8 real, and found two gaps this log missed, now entries 15 and 16. The fixes it asked of the example are in the example; still nothing under `src/` changed.

Brought up to the pipes branch, `gpu-driven-grass-pipe` (PR pixijs/3d#96), on 12 December 2026 by a merge, and ported to its pipe API. The branch closes entries 1, 5 and 8, settles 15 another way, and makes 14 sharper; one new entry, 17, came with the port. "After the pipes branch" below has the table, and each entry it touched ends with a **Pipes branch** line. The text above those lines keeps the names the build met: PipeDraw is now `PipeDrawOptions`, compileMaterialShader is now `compilePassShader`, the grass halves GrassDrawGpu and GrassDrawGl are now `GrassAdaptorGpu` and `GrassAdaptorGl`, and this example's VoxelDrawGpu and VoxelDrawGl are now `VoxelAdaptorGpu` and `VoxelAdaptorGl`. Line numbers there are as of `269e5a66`. Still nothing under `src/` changed.

## At a glance

| #   | Entry                                                               | Mark                                       | Review's verdict                                      | What it cost the example                                                     |
| --- | ------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1   | A pipe can't hear its material change                               | not hit                                    | real, for changes that need a recompile               | nothing; the theme changes uniforms only                                     |
| 2   | A pipe's colour has to come from a vertex attribute                 | hit, step 2                                | narrow: only the colour input is missing              | a colour bit of its own, 37 lines, most of them the example's grain          |
| 3   | A pipe's bits aren't filtered by the pass's level                   | closed by the review                       | not a gap: `shapeBits` are filtered                   | one argument, once the review pointed at it                                  |
| 4   | The data store a pipe needs is internal                             | hit, steps 2 to 6                          | real, and reusable                                    | about 135 lines of store, of an 830-line backend split                       |
| 5   | Per-camera state has no release call                                | hit, step 4                                | real lifetime gap                                     | an idle-free map, about 12 lines                                             |
| 6   | A hit volume needs a triangle index for its normal                  | hit, step 6                                | real contract bug                                     | one line, a misused field, found by reading the picker                       |
| 7   | Nothing counts what a GPU-culled pipe drew                          | hit, step 10                               | narrow: convenience, not capability                   | about 25 lines of raw WebGPU read-back, and the `COPY_SRC` trap              |
| 8   | The shadow pass leaves the render state to the pipe                 | hit, step 5; wrong on WebGL                | real: the workaround copied a backend rule, wrong     | the WebGL island cast almost no shadow until the review; now one line        |
| 9   | A node's change counter is internal                                 | hit, step 7                                | no engine change needed                               | nothing measurable: 128 bytes a volume a frame                               |
| 10  | Occlusion culling                                                   | hit, lived with; now a wish for the engine | partly: a graph pass of the pipe's own can read depth | 68% of pages drawn at the opening view; what occlusion saves is unmeasured   |
| 11  | Transparent blocks                                                  | not hit                                    | right: the gap is sorting across pipes                | not attempted                                                                |
| 12  | One submit per camera                                               | hit, step 4                                | the example's choice: the frame's encoder was open    | two submits a frame with one shadow map; their cost not isolated             |
| 13  | An app can't add a pipe after its view is made                      | hit, step 12, by the bench                 | narrowed: a gap for apps, not for benches             | none now: the bench hands its pipe in through `options.pipes`                |
| 14  | A node can be attached inside its own constructor                   | new, step 2                                | real trap: document it, don't defer `attach`          | no lines, but a silent failure: nothing drew and nothing logged              |
| 15  | A WebGPU cascade's frustum comes from a 0-to-1 projection           | new, review                                | real bug, in the engine                               | nothing visible: the shadow cull keeps pages behind the cascade's near plane |
| 16  | A pipe isn't told its WebGPU device changed                         | new, review                                | real gap                                              | about 15 lines: compare the device each frame, drop what was made on it      |
| 17  | A pipe's vertex stage is the engine's, and its normal ignores shear | new, pipes branch                          | not reviewed                                          | a few lines: set `worldNormal` again after the transform                     |

## After the pipes branch

The merge changed no file the example has, and nothing conflicted. The port changed what the branch's pipe API asks: `PipeDrawOptions` for PipeDraw, `compilePassShader` with the pass from `view3d.passByBit`, the adaptor names, `renderPipeId` as an option, and the vertex bits' `fetch` slot. The entries it changed:

| #   | Entry                                                     | On the pipes branch                                            | What the example does now                                                 |
| --- | --------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 1   | A pipe can't hear its material change                     | closed: `users` and `MaterialUser` are public                  | joins in `init`, leaves in `unload`, drops its shaders on a shader change |
| 3   | A pipe's bits aren't filtered by the pass's level         | still not a gap                                                | `shapeBits` through `compilePassShader`'s `inputs`                        |
| 5   | Per-camera state has no release call                      | closed: `passUid` keys a pass, `releasePass` says when it went | cull state per pass, freed in `releasePass`; the idle map is gone         |
| 8   | The shadow pass leaves the render state to the pipe       | closed: the shadow pass keeps its state on its `descriptor`    | draws with it; its own state and the WebGL winding fix are gone           |
| 12  | One submit per camera                                     | the guide's way: submit a pass's encoder straight away         | unchanged                                                                 |
| 14  | A node can be attached inside its own constructor         | sharper: `renderPipeId` is set only as an option               | passes the id to its base and holds back `parent` until its sizes are set |
| 15  | A WebGPU cascade's frustum comes from a 0-to-1 projection | settled: an orthographic map culls with its far plane twice    | nothing                                                                   |
| 16  | A pipe isn't told its WebGPU device changed               | unchanged                                                      | the per-frame device check stays                                          |
| 17  | A pipe's vertex stage is the engine's                     | new                                                            | `fetch` and `afterTransform` slots, and a normal matrix of its own        |

Entries 2, 4, 6, 7, 9, 10, 11 and 13 are as they were. The guide now says entry 13's rule outright: "A view takes its pipes only when you make it" (`src/__docs__/concepts/pipes.md:19`).

## Wishes, each with a workaround

### 1. A pipe from outside can't hear its material change

**Expected.** A material tells whatever draws it when its shader goes stale, through its list of users. `GrassPipe` joins that list in `init` (`src/extras/grass/GrassPipe.ts:344`). The list and the `MaterialUser` type are `@internal` (`src/materials/BaseMaterial3D.ts:439`, `src/materials/BaseMaterial3D.ts:601`), and `docs/architecture.md:61` says a pipe from outside can't join.

- Workaround: the pipe keeps its shaders until the view calls `onShaderSettingsChanged`. An app that changes what the material is made of, such as its `alphaMode`, calls that method on the pipe itself. The example never changes the material that way, so it may not show.
- The engine could: make joining public. Either `MaterialUser` as it is, or an event on the material.
- **Not hit.** The example never changes what its material is made of. The theme's light-to-dark fade repaints the clay through uniforms (`examples/shared/theme/clay.ts:149`), and those reach the pipe's shader with no recompile. The gap is still there for an app that changes `alphaMode` or `vertexColors` on a pipe's material.
- **Review: a real notification gap, not hit here.** Uniform changes reach the pipe. A pipe from outside that caches a shader has no public way to hear a change that needs a recompile.
- **Pipes branch: closed.** `BaseMaterial3D.users` is public (`src/materials/BaseMaterial3D.ts:622`), and `MaterialUser` is the contract: `onMaterialShaderChanged` and `onMaterialPassesChanged`. The pipe joins in `init`, leaves in `unload` and drops its shaders on a shader change. It picks its own passes from `castShadow`, so its `onMaterialPassesChanged` is empty, as grass's is.

### 2. A pipe's colour has to come from a vertex attribute

**Expected.** A pipe's vertex stage sets `position`, `normal` and `uv` as locals, and the engine's bits read them. Colour is different. `vertexColorBit` reads `input.aColor` straight from the geometry (`src/core/shader/bits/vertexColorBit.ts:18`), and `MaterialShaderInputs.color` only says the geometry has that attribute (`src/core/shader/MaterialShaderInputs.ts:27`). A pipe that pulls its vertices from a storage buffer has no such attribute.

- Workaround: a bit of the example's own with a varying and one line in the fragment `material` slot that multiplies `albedo`.
- A side effect to watch: the pick of colour space counts vertex colours as linear inputs (`src/core/gpu/shader/MaterialSystemGpu.ts:576`). It can't know about the example's tint. With a lit material that changes nothing. With an unlit one in display colour it would.
- The engine could: make colour a local like the other three, so a pipe sets it in its vertex stage and `vertexColorBit` reads the local.
- **Hit, step 2.** `voxelColorBit.ts`, 37 lines with both backends: two varyings written in the vertex `end` slot and one `albedo` line in the fragment. The material is lit, so the colour-space pick changed nothing. The bench's mesh variant shows the other side: a `Mesh3D` gets the same colours from `vertexColors: true` and no bit at all.
- **Review: narrower than written.** The engine's `vertexColorBit` does need `aColor`, but a bit of a pipe's own that tints `albedo` is public and works, as this one does. Most of the 37 lines are the example's per-block grain and the position varying it needs, which no colour input would remove. The gap is the colour input alone: a few lines.

### 3. The engine doesn't filter a pipe's bits by the pass's level (closed: it does, for shape bits)

**Expected.** A pass with a `level` drops the material's bits above it (`src/core/gpu/shader/MaterialSystemGpu.ts:642`, `src/core/gl/shader/MaterialSystemGl.ts:435`). The pipe's own bits are copied in as they are (`src/core/gpu/shader/MaterialSystemGpu.ts:478`). So the example's colour bit would put its varyings and its fragment line into the shadow shader.

- Workaround: the pipe passes the vertex bit alone for the shadow pass and both bits for the forward passes. It picks by PipeDraw's `mode`.
- The engine could: filter a pipe's bits by `ShaderBit.level` as it does the material's, or say in the docs of compileMaterialShader that it doesn't.
- **Hit, step 5.** `VoxelPipe.draw` passes the vertex bit alone when `draw.mode` is `DEPTH`, and both bits otherwise. Two lines, one of them a comment, but a pipe that doesn't know has a shadow shader with a dead varying and a fragment line that may read what the pass doesn't bind.
- **Review: not a gap.** compileMaterialShader takes a fifth argument, `MaterialShaderInputs`, whose `shapeBits` a pass with a level filters as it does the material's bits (`src/core/shader/MaterialShaderInputs.ts:32`, `src/core/gpu/shader/MaterialSystemGpu.ts:607`). A bit with no `level` counts as colour (`src/core/shader/ShaderBit.ts:233`), so the shadow pass, which stops at `'cutout'`, drops it on both backends. The pipe now passes the vertex bit as its bits and `{ shapeBits: [voxelColorBit] }`, and picks nothing by `mode`. The build missed it: the docs of `bits` say nothing about levels, and `inputs` is documented as the attributes the geometry carries, so `shapeBits` went unread. A line on `bits` saying they aren't filtered, and pointing at `shapeBits`, would have caught it.

### 4. The store a pipe needs exists, and it is internal

**Expected, and the biggest one.** The example needs a block of data that is a storage buffer on WebGPU and a data texture on WebGL, read by index in the vertex stage, and uploaded in ranges. It needs three of them: quads, page headers, volume rows. The engine has exactly this for its own stores: `DataStoreBuffer` (`src/core/buffers/DataStoreBuffer.ts:26`), the dirty ranges in `src/core/buffers/DirtySlots.ts` with upload sizes tuned on phones, and the texel address helpers (`src/core/buffers/dataTextureLayout.ts:77`). All `@internal`.

- Workaround: the example writes the pair by hand, a WebGPU file and a WebGL file, as grass does with its two halves, then GrassDrawGpu and GrassDrawGl. It tracks dirty ranges itself with none of the tuning.
- The engine could: offer a public store for pipes. One object, a `ShaderBit` that declares it for both backends, one read function in the shader, ranged uploads. That would remove most of the example's backend split. The compute cull and the CPU cull would still be two.
- **Hit, steps 2, 3 and 6, the biggest as expected, but smaller than predicted.** The backend split is about 830 lines: 509 on WebGPU (VoxelDrawGpu.ts, `VoxelCullStateGpu.ts`, `voxelCullWgsl.ts`, `voxelBitGpu.ts`) and 317 on WebGL (VoxelDrawGl.ts, `voxelBitGl.ts`). The store itself is about 135 of them: the WebGL `dataTexture` helper and its texel-range uploads (VoxelDrawGl.ts:33), both backends' `upload` and `_rebuild`, and the dirty ranges in `VoxelPages._markDirty`. The rest is the two culls and the two vertex stages, WGSL and GLSL, which a store would not remove. So "most of the backend split" was wrong: a public store saves about a sixth of it. It would save the fiddly part, though: the texel addressing, the range merging, and the `Texture.source` typing snag ("Check first" below), which took reading pixi.js's source to get past.
- **Review: a real gap, and reusable.** Pixi has both upload calls; what is missing is the typed store over them: range planning, a binding replaced when the store grows, and addressing in the shader for both backends. The engine's own store is not a drop-in for `rg32uint` pages. The review agrees with a sixth over "most of the backend split".

### 5. State per camera has no release call

**Expected.** A GPU cull needs buffers per camera, and `DrawPipe` has no call that says a camera or a pass went away. PipeDraw's `cameraData` is promised to be the same object from frame to frame (`src/core/DrawPipe.ts:45`), so a pipe can key by it. The engine frees such state after 120 idle frames with an idle-free map of its own, IdleFreeMap, which is `@internal` and not exported.

- Workaround: the example writes its own small map with the same idle count.
- The engine could: export that map as advanced API, or give the pipe a call when an owner is released.
- **Hit, step 4.** VoxelDrawGpu keeps a `Map` keyed by PipeDraw's `cameraData`, a frame counter, and a `forEach` callback bound once that frees a state unused for 120 frames: about 12 lines. Cheap to write, but every GPU-culled pipe writes the same 12 lines, and gets the lifetime wrong if it forgets the idle free.
- **Review: a real lifetime gap.** A stable key finds a camera's state; nothing says when to free the GPU buffers it owns. The idle sweep is a reasonable stand-in.
- **Pipes branch: closed.** `PipeDrawOptions.passUid` is the same every frame for one pass or one shadow cascade, and `DrawPipe.releasePass` gets it when the pass goes (`src/core/DrawPipe.ts:237`). `VoxelAdaptorGpu` keys its cull state by `passUid` and frees it there; the map's frame counter and idle sweep are gone. State is now per pass, not per camera, so two passes from one camera would cull twice. This pipe draws in the opaque pass and the shadow cascades only, so it culls as often as before.

### 6. A hit volume of your own needs a triangle index to report a normal

**Expected.** Picking a block needs the face the ray entered through, to know where a new block goes. An `IHitVolume3D` can write `out.normal`, but the picker reports it only when the hit has a triangle index (`src/events/EventBoundary3D.ts:491`, `src/events/HitResult3D.ts:200`).

- Workaround: the volume sets `triangleIndex` to the face direction, 0 to 5. It is not a triangle.
- The engine could: report the normal whenever a volume wrote one.
- **Hit, step 6.** `VoxelHitVolume` sets `triangleIndex` to the face direction it entered by, and the controls read the face from it rather than from the normal. The picker keeps the normal only while `triangleIndex` isn't -1 (`src/events/EventBoundary3D.ts:491`, `:502`). And `IHitVolume3D.raycast`'s docs tell a volume without triangles to write a zero normal and -1 (`src/events/HitResult3D.ts:69`), so following the docs loses the face. One line of workaround, but a misuse of a field named for triangles, found only by reading the picker.
- **Review: a real contract bug.** The picker throws away a normal the volume wrote when `triangleIndex` is -1 (`src/events/EventBoundary3D.ts:491`). A box face is a surface without being a triangle. The fix is to keep and transform a written normal and leave -1 meaning "no triangle", which helps every analytic picker, not only this one.

### 7. Nothing counts what a GPU-culled pipe drew

**Expected.** `drawCallCount` is the one number the engine asks a pipe for (`src/core/DrawPipe.ts:227`). With an indirect draw the instance count exists only on the GPU, so the example can't show how much the cull dropped without a readback.

- Workaround: step 10 of the build copies the count out after the cull and maps it a few frames later, with raw WebGPU calls. WebGL has the count on the CPU.
- The engine could: build the stats call that `docs/specs/pipes-TODO.md:472` already lists, with instances as well as draws.
- **Hit, step 10.** About 25 lines in VoxelDrawGpu: a 4-byte `MAP_READ` buffer made with the raw device, a `copyBufferToBuffer` from the args after the main camera's cull, and a `mapAsync` that skips new copies while it is pending. Pixi's `Buffer` has no read-back, so it is all raw WebGPU. One trap on the way: the args buffer needed `COPY_SRC` in its usage, and without it WebGPU rejected the whole cull encoder, so nothing drew, with only a console warning. Both backends then agree to the page: 1,482 of 2,175 at the opening view, 949 zoomed in.
- **Review: a convenience gap, not a capability gap.** A count that lives on the GPU needs a read-back whoever writes it. An opt-in helper could own the staging buffer, the pending map and the teardown; a generic draw counter couldn't know what a voxel page is. The review also found the example's "main camera" was any shaded draw. The pipe now takes a `mainCamera` and counts its draws alone, and pairs each count with the pages in use at that cull, so removing clouds can't show more than 100%.

### 8. The shadow pass leaves the render state to the pipe

**Expected, to check.** In a forward pass the pipe draws with `material.state`. In the shadow pass it brings a state of its own, as grass does (`src/extras/grass/GrassPipe.ts:320`). Grass turns culling off, so it never had to know which way the shadow pass winds its faces. Voxels want back faces culled there.

- Workaround: a `stateFor3D()` state with depth writing on, and one look at the result. Flip the culling if the wrong faces cast.
- The engine could: say in the guide which faces a depth pass draws, or hand the pipe the state on PipeDraw.
- **Hit, step 5, and wrong on WebGL.** A `stateFor3D()` with `depthMask` on drew the right faces on WebGPU, where the engine's own shadow state culls back faces with counter-clockwise fronts too (`src/core/gpu/ShadowRenderPassGpu.ts:20`). The build read only that pass. WebGL flips y when it draws into a texture, which turns the winding round, and the engine's WebGL shadow pass sets `clockwiseFrontFace = true` for it (`src/core/gl/ShadowRenderPassGl.ts:26`). The pipe didn't, so on WebGL the CPU cull kept the pages that face the sun and the rasterizer then culled their triangles: the island cast almost none of its own shadow. Seeing the logo's shadow on the island had looked like proof; it only showed the island receives.
- **Review: a real gap, and the workaround was wrong.** The pipe now sets `clockwiseFrontFace` from the backend in `init`. The engine could hand a pipe the pass's default state on PipeDraw, as meshes get it, so no pipe copies a backend's winding rule; the review ranks this first of the engine changes.
- **Pipes branch: closed.** The shadow pass keeps its state on its `descriptor`, and the pipes guide's "Every pipe picks its passes" gives the one line: the pass's `descriptor.state`, or the material's `state` in a colour pass, which keeps none. The pipe's own shadow state and its winding fix are gone. The example's shot test reads the same pixels as before the merge on both backends, 177 and 112 px from the reference.

### 9. A node's change counter is internal

**Expected, small.** The pipe wants to skip a volume whose transform didn't move. The counter that says so, `_worldTransformId`, is `@internal` (`src/scene/Container3D.ts:517`).

- Workaround: write every volume's row every frame. At 128 bytes a volume it costs nothing worth measuring.
- The engine could: nothing, unless a pipe with thousands of nodes turns up.
- **Hit, step 7, and it cost nothing.** `VoxelPipe.update` writes every volume's row every frame and uploads the rows in use, 128 bytes each since the review added the inverse (80 before): 896 bytes with six clouds. Drifting clouds remesh nothing (0 of 60 frames), so the counter would only save those bytes.
- **Review: no engine change needed.** A pipe that cared could compare the public matrix and visibility with the row it last wrote; rewriting a few rows is simpler.

## Wishes with no workaround here

### 10. Occlusion culling

**Expected.** Terrain is the textbook case: a hill hides every chunk behind it. A pipe can't read last frame's depth and the pass can't call it twice. This is gap 2 in `docs/specs/pipes.md:282`. The example culls by frustum and face direction only, and says so.

- **Hit, as a gap the example lives with.** Frustum and face direction keep 68% of the pages at the opening view (1,482 of 2,175) and 44% zoomed in (949). The far side of each hill is in that 68%; how much of it occlusion would drop is not measured.
- **Review: partly right.** `DrawPipe` gives a pipe neither last frame's depth nor a second cull phase. But a render-graph pass of the pipe's own can read declared depth and keep its own history, so the door isn't shut. The 68% says nothing about what occlusion would save.
- **Wish: occlusion culling as an engine feature, on the GPU.** Not a hook for each pipe to build its own, but a hierarchical depth buffer (Hi-Z) the engine builds once a frame and every GPU cull tests its bounds against: the mesh pipe's, and a pipe's through a call it can make in its compute pass. The engine has no depth pre-pass today. Hi-Z could come from one, or from the two-phase opaque draw the pipes spec already plans: draw what was visible last frame, build the pyramid from that depth, then test the rest and draw what turned visible (`docs/specs/pipes-TODO.md:445`, `:458`). The evidence from this example: frustum and face-direction culling still draw 68% of the island's pages at the opening view, 1,482 of 2,175, in a scene the bench found GPU-bound, where the pipe and 72 meshes tie on GPU frame time. The pages behind each hill are in that 68%, and nothing else in the frame can drop them. A separate optimisation task, on its own branch, is estimating how many of the drawn pages are hidden; its count is the saving to expect.

### 11. Transparent blocks

**Expected.** Water and glass need the transparent pass, and draws from different pipes don't sort against each other. Gap 3 in `docs/specs/pipes.md:283`. The example has opaque blocks only.

- **Not hit: not attempted.** The example has no water or glass, so it never met the sorting problem.
- **Review: right, and exact about what.** A pipe can draw transparent blocks. What it can't do is interleave their sorted draws with transparent meshes from another pipe.

### 12. One submit per camera

**Expected.** Each cull runs on its own command encoder and submits at once (GrassDrawGpu.ts:184, now `GrassAdaptorGpu`, is the pattern). With four shadow cascades that is five submits a frame. `docs/specs/pipes-TODO.md:303` measured grass's at about 37 microseconds each and names the fix: a hook that records into the frame's own encoder. The bench in step 12 will say what five cost here.

- **Hit, step 4.** VoxelDrawGpu's `prepare` submits one encoder per camera, as grass does.
- **Not measured cleanly, step 12, and smaller than expected.** The sun casts one shadow map by default, in the bench and in the example, so a frame has two culls and two submits, not five. The bench's scene is GPU-bound: in a profile of `pipe` against `pipe-shadow` (`2026-12-08T02-24-58-427-voxels-probe-chrome-127d`) the self time in `submit` goes from 10 to 106 µs a frame, but that is the GPU holding the CPU back inside `submit`, not what a submit costs. Grass's 37 µs a submit stays the estimate, so about 75 µs a frame here. A pipe on four cascades would pay five, and the hook the TODO names would make it one.
- **Review: the example's choice, not a WebGPU rule.** A pass can record compute on the frame's own encoder, `renderer.encoder.commandEncoder`, after finishing any open render pass and clearing `session.activeTarget` (`src/core/render-graph/RenderGraph.ts:1187` documents it). The read-back would then have to wait for the frame's submit before mapping. A helper could make that path easier. Nothing here isolated what a submit costs, so the 75 µs stays an estimate.
- **Pipes branch: the documented way.** The guide's "A compute pass of your own" says to encode a pass's compute on an encoder of your own and submit it straight away (`src/__docs__/concepts/pipes.md:227`), as this pipe does. Its cost here is still not measured.

### 13. An app can't add a pipe after its view is made

**Expected, as "pipes and their modes are fixed when the view is made".** A view takes pipes only through its `pipes` option (`src/scene/View3D.ts:426`), and the design thought it read `modes` once. So the example couldn't offer a pane row for shadows, and its bench would have to push into `_pipes` as grass's does (`docs/specs/pipes-TODO.md:299`).

- **Hit, step 12, by the bench, and worse than expected.** Pushing into `_pipes` is enough for grass, whose pipe has no `id`. A pipe with an `id` also has to be in `_pipeById`, which the constructor fills once (`src/scene/View3D.ts:826`) and which is private (`src/scene/View3D.ts:730`). Without it every `VoxelVolume` warns "no pipe of this view has the id 'voxels'" and draws nothing. The bench wrote the map through a cast. The example never met it: it makes its pipe before its view.
- **Review: narrowed to apps.** Both halves of the old entry were wrong for this example. benchy's `options` are exempt from its literal rule and go straight to the `View3D` the stage makes, so a bench registers a pipe in `options.pipes` when the view is made, and never needs `_pipeById`. And the engine asks for `modes` at each pass, not once, so a pipe can advertise `DEPTH` from the start and gate its shadow draws, caster count and bounds on a flag: a shadow toggle needs no late registration.
- **Fixed after the review.** The bench makes one pipe per tab (benchy opens a tab per job) and passes it as `options: { pipes: [voxels] }`; each variant sets `castShadow`. `VoxelPipe.modes` is always `SHADED | DEPTH`, and `hasDraws`, `renderableCount` and `renderableBounds` read `castShadow` each frame. A pipe with no volumes skips its `update`, so the mesh arm's view, which holds the pipe too, gets no GPU memory from it.
- **The gap that is left:** an app that wants a pipe after its view exists, for a feature it loads later, has no addPipe or removePipe. It has to make the pipe up front or make a new view. The engine could add the pair, filling both lists.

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
- **The material shader.** compileMaterialShader gives lighting, shadows, fog and tone mapping to a vertex stage that owns no vertices. Apart from entries 2 and 3, nothing is missing.
  - **Confirmed, steps 2 to 5.** The blocks are lit, shadowed, fogged and tone mapped like the logo beside them, on both backends, and the theme's fade reaches them. Nothing missing beyond entries 2 and 3.
- **Visibility.** `worldVisible` is public, so the pipe can skip a hidden volume.
  - **Confirmed, step 7.** Hiding two clouds sets their rows' visible flag to 0 and drops their pages from the cull (2,152 visible pages to 2,028 on WebGL), with no remesh.

## Found while building

### 14. A node can be attached inside its own constructor

**New, step 2.** `Container3D`'s constructor adds the node to `options.parent` at its end (`src/scene/Container3D.ts:539`), before a subclass's constructor body runs. Setting `renderPipeId` on a node that is already in a scene calls the pipe's `attach` at once (`src/scene/Container3D.ts:561`). So a subclass that takes `parent` and sets its id first hands the pipe a node whose own fields don't exist yet. Here the volume had 0 chunks at `attach`, its page lists were empty typed arrays, writes to them were dropped without an error, and the page count went negative. Nothing drew and nothing logged.

- Workaround: `VoxelVolume` sets `renderPipeId` as the last line of its constructor, with a comment saying why.
- The engine could: say on `renderPipeId` and `DrawPipe.attach` that `attach` can run inside the node's constructor. Deferring `attach` to the next scene update would remove the trap, at the cost of a node that isn't attached for a frame.
- **Review: a real trap, already avoidable.** Set the id last, as the example does, or add the node to its parent after construction. Document the order beside `attach`; don't defer routing by a frame.
- **Pipes branch: sharper.** `renderPipeId` is read-only, set once from the `renderPipeId` option, so a subclass can't set it last any more. `VoxelVolume` passes the id to its base, takes `parent` out of the options it passes, and adds itself to the parent as its constructor's last line. The trap is the same, with one way out: a node made with `parent` reaches `attach` inside its base's constructor. The engine could still say so on the option.

### 15. A WebGPU shadow cascade's frustum is built from a 0-to-1 projection

**New, from the review.** On WebGPU a cascade's projection maps depth to 0 to 1 (`src/core/render-passes/shadow/ShadowRenderPassBase.ts:232`). `_commitCascadeCamera` builds the cascade's frustum from it with `Frustum.setFromProjectionMatrix` (`src/core/render-passes/shadow/ShadowRenderPassBase.ts:275`), whose docs say the matrix must map depth to -1 to 1 (`src/math/misc/Frustum.ts:102`). The near plane comes out too far back: in the review's check, an orthographic cascade with near 1 and far 11 accepted a point behind the eye.

- What it costs: shadow culls, the engine's and this pipe's, keep casters behind a cascade's near plane. Wasted work, never a missing shadow.
- The engine could: extract the planes before remapping depth, or give the extractor the depth convention.
- Workaround: none needed in the example.
- **Pipes branch: settled another way.** An orthographic shadow map now culls with its far plane in place of its near plane, since casters past the near plane are clamped onto the map (`src/core/render-passes/shadow/ShadowRenderPassBase.ts:338`). The far plane comes out the same in either depth range, so the wrong near plane no longer counts.

### 16. A pipe isn't told its WebGPU device changed

**New, from the review.** Pixi replaces a lost WebGPU device on the same renderer and emits `contextChange` (`node_modules/pixi.js/lib/rendering/renderers/gpu/GpuDeviceSystem.mjs:33`). Its own buffers come back from their data. A pipe that made raw resources on the old device, as this one makes a compute pipeline, its layout, a read-back buffer and each camera's bind group, is not told: `DrawPipe` has `unload` for a view's teardown, but nothing for a device swap. The example's camera states noticed new buffers and built a bind group with the old device's layout, so the cull would have failed on the new device.

- Workaround: VoxelDrawGpu's `upload` compares `renderer.gpu.device` with the one it made its resources on, once a frame, and drops them all when it changed: about 15 lines. The CPU pages stay, and pixi's buffers upload them again.
- The engine could: give `DrawPipe` a device-change call, or document `renderer.runners.contextChange` for pipes that hold raw resources.
- **Pipes branch: unchanged.** `DrawPipe` has `releasePass`, `invalidateDrawCaches` for a store that was made again, and `invalidateBundleCaches`, but no device-change call. `VoxelAdaptorGpu` keeps the check.

### 17. A pipe's vertex stage is the engine's, and its normal ignores shear

**New, pipes branch.** The pass shader no longer takes a pipe's whole vertex `main` in a `source` slot. A pipe's bit sets `position`, `normal` and `modelMatrix` in a `fetch` slot (`src/core/gpu/shader/MaterialSystemGpu.ts:89`, `src/core/gl/shader/MaterialSystemGl.ts:71`), and the engine does the transform. It turns the normal by the matrix's columns, each divided by its squared length (`src/core/gpu/shader/MaterialSystemGpu.ts:106`, `src/core/gl/shader/MaterialSystemGl.ts:88`). That is the inverse's transpose only while the columns stay at right angles: right for a turn and a scale along the volume's axes, wrong for a volume under a non-uniformly scaled parent that turns it, the case the review's normal fix covers.

- How the old bits met it: the template dropped the `source` slot with a warning, so on WebGL the colour bit's `end` line read locals nothing declared and the shader didn't compile. On WebGPU the page stayed blank with nothing in the console. Nothing said the slot was gone.
- Workaround: the fetch reads the matrix from the volume's row, and the `afterTransform` slot sets `worldNormal` again from the inverse rows the row already carries: a few lines per language. The engine's normal is worked out and then dropped.
- The engine could: let a fetch hand over a normal matrix of its own, and fail loudly on a slot the template doesn't have. A `Mesh3D` under such a parent lights the same slightly wrong way, so the normal is the engine's choice for meshes too.
- What the port saved: each vertex bit lost its copy of the transform and the varyings it wrote, about 25 lines per language.

## Check first, as the build found it

The design's "Check first" list, answered as each step met it.

- **A pipe's bit adds a varying and a fragment `material` line.** Yes on both backends (steps 2 and 3): `voxelColorBit` writes two varyings in the vertex `end` slot and multiplies `albedo` in `material`, through compileMaterialShader, with no engine change.
- **`storage<vec2<u32>>` and `texture_2d<u32>` on `rg32uint`.** Both accepted (steps 2 and 3), for the quads and the page headers. Pixi's ranged `BufferImageSource.update` works out texels from the array's length, so a two-word texel uploads right. One snag: `Texture.source` is typed as the base `TextureSource`, whose `update` takes no range, so the WebGL backend keeps the `BufferImageSource`s themselves and binds them without a `Texture`.
- **Four storage buffers in the vertex stage.** No throw from `assertStageBindingBudget` on an M-series Mac (step 2).
- **Several ranged `Buffer.update` calls in one frame.** Pixi's `GpuBufferSystem.updateBuffer` writes each call at once with `writeBuffer` (`node_modules/pixi.js/lib/rendering/renderers/gpu/buffer/GpuBufferSystem.mjs:33`), so ranges don't replace each other. Before the buffer has a GPU copy, the copy is made from the whole array.

- **Which way faces wind in the shadow pass.** On WebGPU as in the forward passes: counter-clockwise is front, back faces culled (step 5). On WebGL the shadow map's fronts are clockwise, which the build missed and the review caught (entry 8). The face-direction test needs no sign change for depth draws. A cascade's `CameraData.projection` has 0 at `elements[11]`, which is how the pipe tells an orthographic cascade from a perspective camera.
- **A bench file can import the pipe from the example folder.** Yes (step 12). `bench/voxels.bench.ts` imports the pipe, the mesher and the terrain by paths ending in .ts, and benchy builds the example's own extensionless imports with it. The catch was entry 13.

## To reflect on after the build

Questions the numbers should settle, for the talk about what the engine changes:

- Does the voxel pipe beat a `Mesh3D` per chunk on frame time, or only on memory and on edits? The mesh pipe already batches and culls on the GPU.
- How much of the example is backend split that a public store (entry 4) would remove? Count the lines in the WebGPU and WebGL files.
- Did any workaround cost more than a few lines? Those are the entries worth an engine change.
- What did the build have to read in `src/` to get unstuck? Each is a gap in the guide.

What the build found, step 13:

- **Frame time: a tie.** On an M3 Max on WebGPU the same 63,886 quads cost 187.7 µs of GPU a frame through the pipe and 184.7 µs as 72 meshes, a shift of −1.6% (−1.8 to −1.4), neutral (DESIGN.md, "The bench"). The engine's mesh pipe is a strong baseline, though at 72 meshes, under the engine's 128, it culls on the CPU. The review found the two arms didn't shade the same pixels and the pipe read its count back. The rerun with both fixed still shows no difference, +1.5% (−7.9 to +11.0), but on a GPU other agents shared it resolved only about ±10% (DESIGN.md, "After the review"). The pipe wins on memory: the probe's peak GPU buffer bytes were 1,389,392 against 8,720,516 after the review, with textures equal. It edits a chunk for about 0.5 ms without touching a geometry. What a mesh per chunk pays to edit wasn't measured, and neither were phones or WebGL.
- **A public store saves about a sixth of the backend split** (entry 4): about 135 of about 830 lines. The rest is the two culls and the two vertex stages, which stay two however the data is held.
- **The workarounds that cost more than a few lines** are entry 4 and entry 7. Entry 13's private write in the bench was avoidable, as the review showed. Entry 14 cost no lines but a hunt, since nothing failed loudly.
- **After the review, the engine changes worth making**, in its order: hand a pipe the pass's default render state on PipeDraw (entry 8, the one workaround that shipped wrong, which the pipes branch now does), a typed, ranged data store for pipes that leaves paging and culling to them (entry 4), and a hit normal that doesn't need a triangle index (entry 6). Then the wish this example makes for the engine as a whole: GPU occlusion culling with a Hi-Z buffer, which every cull would share (entry 10), since 68% of pages still draw. Then the smaller ones: a line beside `attach` on constructor order (entry 14), the cascade frustum's depth range (entry 15), a device-change call (entry 16), and an opt-in read-back helper (entry 7). Entry 13 needs an engine change only for apps that add a pipe late, and entry 3 none at all.
- **What the build read in `src/` to get unstuck**, each a line the pipes guide could carry: the picker's normal rule (`src/events/EventBoundary3D.ts:491`, entry 6), the constructor order behind entry 14 (`src/scene/Container3D.ts:539`, `:561`), the shadow pass's winding (`src/core/gpu/ShadowRenderPassGpu.ts:20`, entry 8, and the WebGL pass the build should also have read, `src/core/gl/ShadowRenderPassGl.ts:26`), how the material systems copy a pipe's bits (entry 3), the view's pipe map (`src/scene/View3D.ts:730`, entry 13), and pixi.js's `GpuBufferSystem.updateBuffer` and `BufferImageSource.update` for ranged uploads.
