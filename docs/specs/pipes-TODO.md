# Pipes: to do

**Status, 4 December 2026.** Branch `pixijs-pipes-bind-groups`, local only: nothing is pushed and no PR is open. Head is the commit that last changed this file. Done: both "Before" items, steps 1 to 3, 4a, and two pieces of 4b, its first piece and the split of the engine template, each committed on 4 December once Mat said so. Next: the call that compiles a material with a pipe's vertex bits, then the rest of 4b and 4c to 4e. Dennis's PRs wait until after 4c. What is not closed is under "Open".

Read this file first at the start of a step. Update it in the same commit as each change. A tick means done and committed on this branch.

The steps of [pipes.md](pipes.md). Each step is one PR, compared with its pinned parent commit. Steps 1 to 3 each pass the gate below. Each part of step 4 says how much of it applies.

## Where each step is

| Step   | Commits                                 | Compared with |
| ------ | --------------------------------------- | ------------- |
| Before | `54be3853`, `e2341644`                  | `27e48479`    |
| 1      | `c81096cb`, `a43c0a4a`                  | `e2341644`    |
| 2      | `5a4aa901` to `4e42c9b3`, eight commits | `a43c0a4a`    |
| 3      | `f2d005b5` to `d1339561`, three commits | `4e42c9b3`    |
| 4a     | `ad724303`, `c26e2a14`                  | `d1339561`    |
| 4b     | `ec9949f5`, then the commit after it    | `c26e2a14`    |

`c1836c86`, between step 1's two commits, only adds the `b256-shadows` and `b64-shadows` bench variants. Neither gives a clean reading on WebGPU. Mat keeps it for now, as of 3 December.

The capture harness for the shader, draw and pixel comparisons is in the folder .pipes-proof at the root of this worktree: its patch, its tools, its README and each step's captures. Git does not track it. The main checkout's .git/info/exclude lists it, so it is on this machine only. 4b and 4c use it to show the mesh pipe unchanged.

## Open

1. **Step 3's WebGPU reading is loose.** `transparency blend` against `4e42c9b3` could not tell in two runs on a busy machine: -1.17% (from -6.7% to +4.4%) at 8 blocks, and +0.66% (from -3.3% to +5.9%) at 16. WebGL2 `b1024-shadows` passed: -0.63% (from -33% to +0.5%), neutral. It needs one rerun on a quiet machine.
2. **Step 2's WebGL2 reading is loose.** Three runs on a busy machine: 16 blocks said neutral (+1.5%, from -1.9% to +6.7%), 8 blocks could not tell, and 12 blocks said slower (+10.7%, at 25% resolution). The gate wants no "slower" and no "could not tell", so it needs one rerun on a quiet machine.
3. **4a's WebGL2 reading is loose.** `b1024-shadows` against `d1339561` could not tell: +0.41% (from -9.9% to +9.7%), on a busy machine. WebGPU passed. Both readings predate the review changes of 4 December. It needs one rerun of both on a quiet machine.
4. **The WebGPU perf gate can't run as written.** `b1024-shadows` takes about 530 ms of GPU time a frame on WebGPU, on the parent too, and the bench aborts. Steps 1 and 2 measured `transparency blend` there, which Mat agreed for step 2. `pipes.md` still names `b1024-shadows` on both backends. The Chrome indirect-draw fix is not approved and not done.
5. **CI has not run on any step.** Nothing is pushed. The spec wants one PR per step, and all three sit in order on this one branch. When step 1 becomes a PR, `a43c0a4a` squashes into `c81096cb`.

## Before

- [x] Land the combined scene with its references on both backends: a skinned mesh, a morphed mesh, a `BatchedMesh3D` with instance data, shadows, and velocity shown after motion. It is `mesh-store-readers`. Velocity shows camera motion only until #50 lands
- [x] Add the `b1024-shadows` variant to `batches.bench.ts`: 1024 batches in the shadow pass, the sun casting four cascades

## Step 1: bind groups (`breaking:`)

- [x] Add the `pipe` group at 2 and move `batch` to 3 in both engine templates
- [x] Move the five storage bindings out of `globalBitGpu` into a mesh pipe bit
- [x] Move `uInstanceStorage` to `pipe` in `instanceAccessPlugin`, still declared only where a shader reads it
- [x] Move their WebGL twins out of `globalBitGl.ts`, `instanceFetchBitGl` and `instanceAccessPluginGl`
- [x] Add the pipe `BindGroup` to `View3DGlobalData`, and write to it from `bindBatchStorage` and both `execute` methods. Step 2 then moved it onto the mesh pipe
- [x] Bind through `PIPE_GROUP` and `MATERIAL_GROUP` in `DrawCommandList` and `Mesh3DBatcherGl`
- [x] Add `pipe` to `ENGINE_BIND_GROUPS`
- [x] Count storage buffers in `assertStageBindingBudget`
- [x] Update the custom shader docs and the skill reference
- [x] Add `'pipe'` to the mesh templates in `engineTemplateCopy.ts`, `portalBit.test.ts`, `passLevel.test.ts` and `BatchedMesh3D.instanceData.test.ts`. `portalBit.test.ts` needed none
- [x] Point the slot checks at the pipe group in `globalUniformBlockGl.test.ts`, `shadowCascadeBonePitRebind.test.ts`, `shadowMapSlotGl.test.ts` and `BatchedMesh3D.instanceData.test.ts`
- [x] New tests: eight storage buffers compile and a ninth throws, no storage in sky and effect shaders, missing `'pipe'` throws, pipe group released
- [x] Review the step's shader diff once and accept it. Mat approved step 1 on 3 December with the diff summarised: the stores move from group 0 to group 2, the material group moves from 2 to 3, and sky and effect shaders lose the store declarations

## Step 2: draw pipes (`chore:`)

- [x] Add `DrawPipe` and `PipeDraw` in `src/core`, with the pass's bit named `passBit`
- [x] Add `DrawModeBit`, with `DEPTH` at `1 << 0` and `SHADED` at `1 << 1`, and `PipeDraw.mode`: `renderForward` fills `SHADED`, the shadow passes fill `DEPTH`, and the mesh pipe picks its `cpuSubmissionLimit` key from it
- [x] Add `MeshPipeGpu` and `MeshPipeGl` from the forward files, the shadow loops and `bindBatchStorage`
- [x] Move the pipe `BindGroup` off `View3DGlobalData` onto `MeshPipeGpu` and `MeshPipeGl`, released in the pipe's `unload` and `destroy`, and drop the pipeBindGroup field and the lookups of it through `getGlobalGpuData` and `getGlobalGlData`
- [x] Point the six tests that read the pipe group from the view's global data at the mesh pipe, each keeping its check
- [x] Move the mesh half of `updateView3DScene` and the store rebinds into `update`. The code stays in that file as `updateView3DMeshes`, which `update` calls
- [x] Fill `view3d._pipes` in `View3D._ensureInitialized`
- [x] Keep `prepareForward` and `renderForward` on `View3DPipe`, looping the pipes
- [x] Loop the pipes from both shadow passes, with the cascade's own frustum
- [x] Ask the pipes for `renderableCount` and renderableBounds in the shadow fit, as two calls with the shadow bit, each with a TODO that points at #90
- [x] Replace the render graph's loop over `_meshBatches`, where it binds a pass's sampled textures, with `invalidateBundleCaches(pass.bit)` on each pipe
- [x] Leave the "no meshes" early return in both `execute` methods as it is

## Step 3: modes (`chore:`)

- [x] Add `DrawPipe.modes`, a number of ORed `DrawModeBit` values, with both bits set on the mesh pipe
- [x] A caller skips a pipe when `pipe.modes & mode` is zero, for its questions as for its draws
- [x] Write the vertex locals and varyings next to the engine template, in the JSDoc of `gpuTemplate`
- [x] New test: a stub pipe with only the shaded bit is never called by the shadow pass. It is `drawPipeModes.test.ts`

## Gate for steps 1 to 3

| Gate                                                                                  | Step 1                            | Step 2                             | Step 3            |
| ------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------- | ----------------- |
| `npm test`                                                                            | pass, 3685 tests                  | pass, 3685 tests                   | pass, 3687 tests  |
| CI                                                                                    | not run                           | not run                            | not run           |
| No file under `tests/snapshots` changed and no `pixelMatch` raised                    | yes                               | yes                                | yes               |
| The tests CI skips, locally: the shadow suites that check `isCI`                      | pass                              | pass                               | pass              |
| Same-machine RGBA bytes and image sizes match the parent, for every case              | yes                               | yes                                | yes               |
| Shader sources from both compile paths match the parent                               | yes, apart from the accepted diff | yes, 5279 of 5279                  | yes, 5279 of 5279 |
| Draw submissions per pass and per cascade match the parent                            | yes                               | yes                                | yes               |
| `benchy batches --variant b1024-shadows --against <parent>` on `--backend webgl2`     | neutral, +0.10%                   | neutral in one run of three, +1.5% | neutral, -0.63%   |
| The same on `--backend webgpu`. It can't run there, so `transparency blend` stands in | neutral, +1.49%                   | neutral, -2.0%                     | could not tell    |
| `docs/architecture.md` updated                                                        | yes                               | yes                                | yes               |

About twenty cases flicker on the parent itself, most of them glTF scenes. A step passes those when its image is one the parent also makes.

## Step 4: a second pipe

Each part is one PR. In every scene without grass, the mesh pipe's pixels, shader sources and draw submissions still match their parent.

### 4a: a pipe from outside

No visual change, so it passes the gate of steps 1 to 3. Mat reviewed it on 4 December and said to commit it without the example. It is two commits: a pipe from outside, then the camera's bind group.

- [x] Make `DrawPipe` public, with the types its methods take: `PipeDraw`, `DrawModeBit` and `CameraData`
- [x] Let code outside the engine give a view its pipes: the `pipes` option of `View3D`
- [x] Revisit the "no meshes" early return in both `execute` methods: it now returns only when the mesh pipe is the view's only pipe
- [x] Tests: `src/scene/__tests__/view3DPipes.test.ts` draws a triangle from an added pipe in a view with no meshes, through unload too, on both backends
- [x] Make `CameraData.bindGroup` public, with its first four fields in order, and say in the docs of `PipeDraw` and `DrawPipe` that every pipe gets it. `view3DPipes.test.ts` binds it and draws two cameras in one frame, each from its own camera, on both backends
- [x] Type `RenderSession.renderer` as `WebGLRenderer | WebGPURenderer`, so a pipe reaches `encoder.draw` with no cast

What 4a decided, for the review:

- Pipes are fixed at construction, as `graph` is: `new View3D({ pipes })`, with no setter and no public list. Mat agreed this in review on 4 December. A pipe with nothing to draw says so through `hasDraws`, and it reads its view from `session.view3d`.
- The view keeps one list, `view3d._pipes`: its mesh pipe first, then the option's pipes. Mat asked for one list in the same review. `View3D._ensureInitialized` puts the mesh pipe first and `View3D.unload` takes it out. `View3D.unload` calls `unload` on a pipe from the option and keeps it, and destroys only the mesh pipe.
- Only `modes`, `hasDraws`, `draw`, `renderableCount` and `renderableBounds` are required. `update`, `prepare`, `invalidateDrawCaches`, `invalidateBundleCaches` and `unload` are optional, and `destroy` left the interface.
- `renderableCount` and `renderableBounds` stay required and keep their pointer to #90.
- `CameraData` shows `position`, `view`, `projection`, `viewProjection` and `bindGroup`. The rest stays internal. The docs list the block's first four fields, the ones a pipe reads; the six after them are for the engine's own shaders.
- `PipeDraw` hides `cullResults` and `cullIndex`, the mesh pipe's cull state, until gap 1.
- A pipe draws with pixi's own `renderer.encoder` and its own shader. It can't use the engine's materials or lighting until 4b.
- No guide yet. That is 4d.

The example, shaders_custom-pipe under examples, is written and not committed. Mat said twice on 4 December to commit without it, for 4a and for 4b's first piece. It compiles its shader with that piece, so it reads the camera from the engine's own block and copies no matrix. It goes in its own commit on Mat's go. Its pipe draws a grid of lines under a clay cube, which hides the lines behind it. It is the first use of 4a from outside `src`, and `npm run test:example-shots -- shaders_custom-pipe` passes on WebGPU and WebGL.

Rough edges the example showed. 4a's second commit fixed the first two, and the rest are open:

- Fixed: reaching `encoder.draw` took a cast, since `session.renderer` was typed as pixi's `Renderer`.
- Fixed: one camera only on WebGPU. A pipe that keeps the camera matrix in its own uniform group draws every camera of a frame with the last matrix written, since the frame's draws run after its last uniform write. Measured on 4 December: a second camera's pass drew with the main camera's matrix on WebGPU and was right on WebGL. The camera's own bind group is the fix, and it is public now. A pipe with `DrawModeBit.DEPTH` meets this at once, since four cascades are four cameras.
- A pipe with no shadows still writes `renderableCount` and `renderableBounds`. That is #90.
- The pass check is written twice, in `hasDraws` and in `draw`, since every forward pass calls `draw` whatever `hasDraws` answered.
- A pipe can't tell what colour space its pass wants. Measured on 4 December: a pipe's 0.5 grey lands as 128 in a plain view and as 186 once the view has a `'beforeToneMapping'` effect, on both backends.
- A pipe gets no fog, lighting or tone mapping, and writes its shader twice, in GLSL and WGSL. That is 4b.

Gate for 4a, against `d1339561`:

- `npm test`: pass, 3691 tests. Its first run lost 11 tests when the GPU process died under another workspace's test run. The test stage passed when run again on its own
- Shader sources: 5283 of 5283 identical
- Draw submissions: 3687 of 3687 identical
- Pixels: match. 573 of 586 images are the same in every run. Nine flicker on the parent. Four glTF scenes on WebGPU differed in the full run: three made an image an earlier tree also makes, and `gltf-clear-coat-test`, 7 pixels off by 1, made the parent's image in three reruns of three
- The captures above are from the committed tree, taken on 4 December after the review changes. Both perf readings predate those changes, which only changed how the view fills its list of pipes
- Perf, WebGPU `transparency blend`: neutral, -0.20% (from -0.9% to +0.6%)
- Perf, WebGL2 `b1024-shadows`: could not tell, +0.41% (from -9.9% to +9.7%), on a busy machine
- The second commit's source diff is casts, type imports and comments, so no captures were retaken for it. `npm test` passes with 3693 tests, two more for the two-camera test. Two of its three full runs lost one test to the 15 second limit on a busy machine: the 72-frame WebGPU case in `drawListMembership.test.ts`, which takes half a second alone

### 4b: split the engine template

4b started on 4 December, after Mat passed 4a. Keep the gate of steps 1 to 3 if it can hold: every mesh shader source matches its parent byte for byte.

- [x] First piece, in the order Mat set on 4 December: a pipe compiles a template of its own through the engine's compiler, with `cameraBit` and the global bit included, so its shader reads the camera's block and declares none of it
- [x] Split the engine template into a pipe's vertex half and a shared fragment half. Mat agreed option A on 3 December: a `{{vertexSource}}` hole in the template, filled by a mesh vertex bit, one per backend. The skinning and morph bits require it. See "The split, as committed" below
- [ ] Give a pipe the call that compiles its vertex bit with a material, on the shared fragment half. Not designed yet. The plan's pick is one method on the material system that takes a material, the pass and the pipe's vertex bits
- [ ] `anisotropyBit` and `tangentNormalMappingBit` read `aTangent.w` from the mesh's vertex input, not from a local. Decide what a second pipe's vertex half supplies there
- [ ] Say what colour space a pipe's fragment code writes, with and without a `'beforeToneMapping'` effect. See the rough edges under 4a

4b's first piece, as committed:

- The renderer's material system is public, tagged `@advanced`: `MaterialSystemGpu` and `MaterialSystemGl`, both reached as `renderer.material3d`. Mat asked for this on 4 December, in place of a free function. A pipe calls `session.renderer.material3d.compileViewShader(bits, template)`, the method the sky and the fullscreen effects already use. Nothing new compiles.
- `compileViewShader` is the only public member. `batcher`, the shader cache, `computeBatchKey`, `compileShader`, `ensurePassShader`, `ensureMergedShader`, `compileIsolatedShader`, the constructor and `destroy` are `@internal`: the first six take or hold the mesh draw path's own types, no code outside the engine has a use for `compileIsolatedShader` yet, and pixi calls the last two. The docs live on `MaterialSystemGpu`, and `MaterialSystemGl` links to them.
- The compiler always adds `cameraBit` and the global bit, as it does for the sky and the effects. A pipe has no switch for either. A pipe that wants neither still has a plain pixi shader, as 4a allows.
- The pipe binds its groups itself before each draw: `session.globalBindGroup` at 0, its pass's `CameraData.bindGroup` at 1, then its own. The template lists `global` and `camera` first, and `assertBindGroups` names the fix when it doesn't.
- The global group costs a pipe's shader texture slots: it declares six sampled textures and three samplers, against WebGPU's default of sixteen of each per stage.
- The shader is for one renderer. The pipe compiles it on first draw and keeps it. Nothing caches it.
- Test: `src/core/shader/__tests__/compileViewShader.test.ts` draws a pipe from two cameras in one frame and reads the view's exposure, through `renderer.material3d`, on both backends.
- The uncommitted example uses it. `npm run test:example-shots -- shaders_custom-pipe` passes against the same reference image as before: 0 pixels on WebGPU, 0.19% on WebGL.

Gate for 4b's first piece, against `c26e2a14`:

- The four source files it changes emit the same JavaScript as their parent once comments are stripped, so no shader, draw or pixel the engine already makes can change
- `npm test`: pass, 3695 tests, two more for the new test. Its first run died in the browser tests when another workspace started a suite of its own. Lint, types, docs and the unused check had passed, and the test stage passed when run again on its own
- Shader sources: 5283 of 5283 identical. The two new tests add four keys
- Draw submissions: 3690 of 3690 identical, with the one key on the noisy list left out. The two new tests add four keys
- Pixels: match. 572 of 586 images are the same in every run, and 13 flicker on the parent. Three glTF scenes on WebGPU differed in the full run: `gltf-compare-anisotropy` made an image ten earlier captures also make, and `gltf-car-concept` and `gltf-iridescence-metallic-spheres` each made an earlier tree's image in three reruns of three
- Perf: not run. No code that runs changed, and the machine was busy

Open in this piece, for Mat:

- Whether a pipe should be able to leave the global group out, to get its texture slots back. Not built. `compileIsolatedShader` is the compile with neither engine group, and it could go public the day a pipe needs it.

The split, as committed on 4 December, after Mat reviewed its diff. His go set four things: the split alone, with no compile call for a pipe yet; `requires` stays on the skinning and morph bits; `instanceFetchBitGl` stays as it is; the instance-data check reads the hole's code. The plan page is 4b-template-split.html in the folder .pipes-proof:

- The WGSL vertex entry point left the template in `MaterialSystemGpu.ts` for `meshVertexBitGpu`, cut out as it is. The template keeps its declarations, the `{{vertexSource}}` hole and the fragment entry point. The GLSL vertex `main` left the vertex template in `MaterialSystemGl.ts` the same way, for `meshVertexBitGl`, and its hole is `{{source}}`. Each bit's text, put back in its hole, gives the old template byte for byte.
- A bit fills the hole from its `vertex.source`, by the rule every slot follows. `fillTemplateSlots` already fills slots inside a slot's code on the next pass, so no compiler code changed.
- The mesh compile, `compileShader` on each material system, adds the mesh vertex bit when the template has the hole. A template with a vertex stage of its own, as the test copies have, compiles as before. The shader cache key already holds the template's identity, so it did not change.
- The skinning and morph bits of both backends require the mesh vertex bit, since they read names only that vertex stage declares.
- `assertInstanceSlots` looks for the vertex store access slot in the template's vertex text and in each bit's `vertex.source`.
- On WebGL the mesh store read is still `instanceFetchBitGl`.
- A second pipe can't use the hole yet. Nothing public compiles a material's fragment half with a pipe's vertex bit. That is the next item.

Gate for the split, against `ec9949f5`:

- Each bit's text, put back in its hole, gives the parent's template byte for byte, on both backends
- `npm test`: all five stages pass, run one by one, 3695 tests
- Shader sources: 5286 of 5286 identical, with the same 3695 keys on both sides
- Draw submissions: 3695 of 3695 identical, none left out
- Pixels: match. 571 of 586 images are the same in every run of both trees, and 14 flicker on the parent. Three glTF scenes on WebGPU differed in the full run, and each made an earlier tree's image when run again: `gltf-chronograph-watch` and `gltf-carbon-frame-bike` in three reruns of three, `gltf-iridescence-metallic-spheres` in two of three
- Perf: not run. The shaders and the draws are the same bytes. The new work is at shader compile only: one more bit in the list and one more pass of slot filling

### 4c: GrassPipe

Outside the no-change gate, since it adds something to draw.

- [ ] GrassPipe, GPU-driven with indirect draws
- [ ] Gap 1, cull state per pipe

### 4d: a guide for pipe authors

Not started.

- [ ] A guide in `src/__docs__/concepts` on pipes, bits and the render graph, with grass as the worked example
- [ ] Point it at the benchy skill for the pixel check and the perf check

### 4e: a minimal compute hook

Not started.

- [ ] A pipe can run its own compute pass each frame, before the render submit, with the smallest public change. If a pipe can already do that safely with the device today, 4e is only a doc and an example

### Listed until a pipe needs them

- [ ] Gap 2, occlusion culling for meshlets, with last frame's depth pyramid as an input and two-phase culling
- [ ] Gap 3, one transparent queue across pipes, once a second pipe draws blended surfaces
- [ ] Settle #90, whether every pipe has to answer `renderableCount` and renderableBounds

## After 4c

Dennis's PRs wait until 4c is done, then move onto the refactor. No step above waits for them.

- [ ] Mat reviews #50 to #54
- [ ] Port #50 onto the mesh pipe: its previous-store buffer and WebGL texture in the `pipe` group, its previous-rows switch in the mesh pipe's `update`
- [ ] Port #51 on top of #50
- [ ] Rebase #52, #53 and #54
- [ ] Check the storage budget test still passes, now at 7 of 8

## Later

Known limit, written down and not to be built: transparent draws sort only inside each pipe, so draws from different pipes do not interleave. Gap 3 of step 4 is what would lift it.

- [ ] Hi-Z pass, between an early and a late opaque draw. See gap 2 of step 4
- [ ] Static mesh pipe, with baked chunks
- [ ] Meshlet pipe. See gap 2 of step 4
- [ ] Two-phase occlusion, which brings a `cull` method to the pipe. See gap 2 of step 4
- [ ] Public compute with indirect args
- [ ] Temporal targets
- [ ] An id mode bit, for picking and a visibility buffer
- [ ] Loader support for `EXT_mesh_gpu_instancing`

Follow-ups this spec adds:

- [ ] A formal compute system on top of 4e's hook, with a job queue and shared resources
- [ ] Shared GPU culling as one user of that system, for any pipe's bounds buffer
- [ ] An early or late opaque phase on the pipe, with Hi-Z, and how the late draw shares the opaque bit
- [ ] A registry for custom mode bits, built like `passBitRegistry`, with the first custom mode
- [ ] Declare the bone, morph and geometry buffers only in shaders that read them
- [ ] Rename the `batch` bind group to `material`, as its own `breaking:` PR after step 1 and before the first release: a compiler rule so fields under `material` never become the group's own uniform, `DrawCommand.batchBindGroup` renamed to materialBindGroup, and shader sources that match the parent byte for byte
