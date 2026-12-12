# Pipes: to do

**Status, 7 December 2026.** Steps 1 to 4b are on branch `pixijs-pipes-bind-groups`, as the table below says. This copy is on branch `gpu-driven-grass-pipe`, in the worktree `pixijs-grass-pipe-8709d7fb`, local only: nothing is pushed and no PR is open. On top of `5c522032` it holds the review diff, the batching move into the mesh pipe, the grass pipe and its distance thinning, the guide, the GridPipe example, the shader-settings hook that replaced PipeShaderCache, five fixes from the audit, and 4e's guide section and example, one commit each. They are reviewed commit by commit. Their benchmarks wait for a quiet machine, at the end. Next: a read of 4c to 4e, and an answer on [mesh-pipe-state.md](mesh-pipe-state.md), the design for "the mesh pipe owns its state" (the audit's items 4 to 7, and culling). No code for it starts before that answer. PRs #50 to #54 wait until after 4c. What is not closed is under "Open".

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
| 4b     | `ec9949f5`, `5c522032`                  | `c26e2a14`    |

`c1836c86`, between step 1's two commits, only adds the `b256-shadows` and `b64-shadows` bench variants. Neither gives a clean reading on WebGPU. It stays for now, as of 3 December.

The capture harness for the shader, draw and pixel comparisons is in the folder .pipes-proof at the root of the `refactor-pipe-bind-groups` worktree: its patch, its tools, its README and the captures of steps 1 to 4b. This worktree's .pipes-proof holds the captures of 4c and the batching move only. Git does not track either. The main checkout's .git/info/exclude lists it, so it is on this machine only. 4b and 4c use it to show the mesh pipe unchanged.

## Open

- [ ] Before push: benchy over every bench in `bench/` (batches, grass, empty view and the rest), this branch's head against `78f973b2` (main at the base), on WebGPU and WebGL2, on a quiet machine, with an A/A run first. Report neutral/regression per bench with the interval.

1. **Step 3's WebGPU reading is loose.** `transparency blend` against `4e42c9b3` could not tell in two runs on a busy machine: -1.17% (from -6.7% to +4.4%) at 8 blocks, and +0.66% (from -3.3% to +5.9%) at 16. WebGL2 `b1024-shadows` passed: -0.63% (from -33% to +0.5%), neutral. It needs one rerun on a quiet machine.
2. **Step 2's WebGL2 reading is loose.** Three runs on a busy machine: 16 blocks said neutral (+1.5%, from -1.9% to +6.7%), 8 blocks could not tell, and 12 blocks said slower (+10.7%, at 25% resolution). The gate wants no "slower" and no "could not tell", so it needs one rerun on a quiet machine.
3. **4a's WebGL2 reading is loose.** `b1024-shadows` against `d1339561` could not tell: +0.41% (from -9.9% to +9.7%), on a busy machine. WebGPU passed. Both readings predate the review changes of 4 December. It needs one rerun of both on a quiet machine.
4. **The WebGPU perf gate can't run as written.** `b1024-shadows` takes about 530 ms of GPU time a frame on WebGPU, on the parent too, and the bench aborts. Steps 1 and 2 measured `transparency blend` there, as agreed for step 2. `pipes.md` still names `b1024-shadows` on both backends. The Chrome indirect-draw fix is not approved and not done.
5. **CI has not run on any step.** Nothing is pushed. The spec wants one PR per step, and all three sit in order on this one branch. When step 1 becomes a PR, `a43c0a4a` squashes into `c81096cb`.

## Before

- [x] Land the combined scene with its references on both backends: a skinned mesh, a morphed mesh, a `BatchedMesh3D` with instance data, shadows, and velocity shown after motion. It is `mesh-store-readers`. Velocity shows camera motion only until #50 lands
- [x] Add the `b1024-shadows` variant to `batches.bench.ts`: 1024 batches in the shadow pass, the sun casting four cascades

## Step 1: bind groups (`breaking:`)

- [x] Add the `pipe` group at 2 and move `batch` to 3 in both engine templates
- [x] Move the five storage bindings out of `globalBitGpu` into a mesh pipe bit
- [x] Move `uInstanceStorage` to `pipe` in `instanceAccessPlugin`, still declared only where a shader reads it
- [x] Move their WebGL twins out of `globalBitGl.ts`, instanceFetchBitGl and `instanceAccessPluginGl`
- [x] Add the pipe `BindGroup` to `View3DGlobalData`, and write to it from `bindBatchStorage` and both `execute` methods. Step 2 then moved it onto the mesh pipe
- [x] Bind through `PIPE_GROUP` and `MATERIAL_GROUP` in `DrawCommandList` and `Mesh3DBatcherGl`
- [x] Add `pipe` to `ENGINE_BIND_GROUPS`
- [x] Count storage buffers in `assertStageBindingBudget`
- [x] Update the custom shader docs and the skill reference
- [x] Add `'pipe'` to the mesh templates in `engineTemplateCopy.ts`, `portalBit.test.ts`, `passLevel.test.ts` and `BatchedMesh3D.instanceData.test.ts`. `portalBit.test.ts` needed none
- [x] Point the slot checks at the pipe group in `globalUniformBlockGl.test.ts`, `shadowCascadeBonePitRebind.test.ts`, `shadowMapSlotGl.test.ts` and `BatchedMesh3D.instanceData.test.ts`
- [x] New tests: eight storage buffers compile and a ninth throws, no storage in sky and effect shaders, missing `'pipe'` throws, pipe group released
- [x] Review the step's shader diff once and accept it. Step 1 was approved on 3 December with the diff summarised: the stores move from group 0 to group 2, the material group moves from 2 to 3, and sky and effect shaders lose the store declarations

## Step 2: draw pipes (`chore:`)

- [x] Add `DrawPipe` and `PipeDrawOptions` in `src/core`, with the pass's bit named `passBit`
- [x] Add `DrawModeBit`, with `DEPTH` at `1 << 0` and `SHADED` at `1 << 1`, and `PipeDrawOptions.mode`: `renderForward` fills `SHADED`, the shadow passes fill `DEPTH`, and the mesh pipe picks its `cpuSubmissionLimit` key from it
- [x] Add `MeshAdaptorGpu` and `MeshAdaptorGl` from the forward files, the shadow loops and `bindBatchStorage`
- [x] Move the pipe `BindGroup` off `View3DGlobalData` onto `MeshAdaptorGpu` and `MeshAdaptorGl`, released in the pipe's `unload` and `destroy`, and drop the pipeBindGroup field and the lookups of it through `getGlobalGpuData` and `getGlobalGlData`
- [x] Point the six tests that read the pipe group from the view's global data at the mesh pipe, each keeping its check
- [x] Move the mesh half of `updateView3DScene` and the store rebinds into `update`. The code stays in that file as updateView3DMeshes, which `update` calls. The batching move of 5 December put it in `MeshPipe.update`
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

No visual change, so it passes the gate of steps 1 to 3. It was reviewed on 4 December, with word to commit it without the example. It is two commits: a pipe from outside, then the camera's bind group.

- [x] Make `DrawPipe` public, with the types its methods take: `PipeDrawOptions`, `DrawModeBit` and `CameraData`
- [x] Let code outside the engine give a view its pipes: the `pipes` option of `View3D`
- [x] Revisit the "no meshes" early return in both `execute` methods: it now returns only when the mesh pipe is the view's only pipe
- [x] Tests: `src/scene/__tests__/view3DPipes.test.ts` draws a triangle from an added pipe in a view with no meshes, through unload too, on both backends
- [x] Make `CameraData.bindGroup` public, with its first four fields in order, and say in the docs of `PipeDrawOptions` and `DrawPipe` that every pipe gets it. `view3DPipes.test.ts` binds it and draws two cameras in one frame, each from its own camera, on both backends
- [x] Type `RenderSession.renderer` as `WebGLRenderer | WebGPURenderer`, so a pipe reaches `encoder.draw` with no cast

What 4a decided, for the review:

- Pipes are fixed at construction, as `graph` is: `new View3D({ pipes })`, with no setter and no public list. This was agreed in review on 4 December. A pipe with nothing to draw says so through `hasDraws`, and it reads its view from `session.view3d`.
- The view keeps one list, `view3d._pipes`: its mesh pipe first, then the option's pipes. The same review asked for one list. `View3D._ensureInitialized` puts the mesh pipe first and `View3D.unload` takes it out. `View3D.unload` calls `unload` on a pipe from the option and keeps it, and destroys only the mesh pipe.
- Only `modes`, `hasDraws`, `draw`, `renderableCount` and `renderableBounds` are required. `update`, `prepare`, `invalidateDrawCaches`, `invalidateBundleCaches` and `unload` are optional, and `destroy` left the interface.
- `renderableCount` and `renderableBounds` stay required and keep their pointer to #90.
- `CameraData` shows `position`, `view`, `projection`, `viewProjection` and `bindGroup`. The rest stays internal. The docs list the block's first four fields, the ones a pipe reads; the six after them are for the engine's own shaders.
- `PipeDrawOptions` hides cullResults and cullIndex, the mesh pipe's cull state, until gap 1. Step 9 of [mesh-pipe-state.md](mesh-pipe-state.md) replaced both with one field, now `PipeDrawOptions.passUid`.
- A pipe draws with pixi's own `renderer.encoder` and its own shader. It can't use the engine's materials or lighting until 4b.
- No guide yet. That is 4d.

The example, shaders_custom-pipe under examples, is written and not committed. The review said twice on 4 December to commit without it, for 4a and for 4b's first piece. It compiles its shader with that piece, so it reads the camera from the engine's own block and copies no matrix. It goes in its own commit on the reviewer's go. Its pipe draws a grid of lines under a clay cube, which hides the lines behind it. It is the first use of 4a from outside `src`, and `npm run test:example-shots -- shaders_custom-pipe` passes on WebGPU and WebGL.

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

4b started on 4 December, after 4a passed review. Keep the gate of steps 1 to 3 if it can hold: every mesh shader source matches its parent byte for byte.

- [x] First piece, in the order set in review on 4 December: a pipe compiles a template of its own through the engine's compiler, with `cameraBit` and the global bit included, so its shader reads the camera's block and declares none of it
- [x] Split the engine template into a pipe's vertex half and a shared fragment half. Option A was agreed on 3 December: a `{{vertexSource}}` hole in the template, filled by a mesh vertex bit, one per backend. The skinning and morph bits require it. See "The split, as committed" below
- [x] Give a pipe the call that compiles its vertex bit with a material, on the shared fragment half. Built on 4 December as renderer.material3d.compileMeshShader, reviewed, and committed on 7 December as `a0c083bf` on `gpu-driven-grass-pipe`. See "The compile call" below
- [x] `anisotropyBit` and `tangentNormalMappingBit` read `aTangent.w` from the mesh's vertex input, not from a local. Decide what a second pipe's vertex half supplies there. Picked with the compile call and committed with it: nothing. A pipe's shader takes the forms that need no vertex tangent
- [x] Say what colour space a pipe's fragment code writes, with and without a `'beforeToneMapping'` effect. See the rough edges under 4a. Picked with the compile call and committed with it: see "The compile call" below

4b's first piece, as committed:

- The renderer's material system is public, tagged `@advanced`: `MaterialSystemGpu` and `MaterialSystemGl`, both reached as `renderer.material3d`. The review asked for this on 4 December, in place of a free function. A pipe calls `session.renderer.material3d.compileViewShader(bits, template)`, the method the sky and the fullscreen effects already use. Nothing new compiles.
- `compileViewShader` is the only public member. `batcher`, the shader cache, `computeBatchKey`, `compileShader`, ensurePassShader, ensureMergedShader, `compileIsolatedShader`, the constructor and `destroy` are `@internal`: the first six take or hold the mesh draw path's own types, no code outside the engine has a use for `compileIsolatedShader` yet, and pixi calls the last two. The docs live on `MaterialSystemGpu`, and `MaterialSystemGl` links to them. (11 December: the public members are `compileViewShader`, `compilePassShader`, `bindMaterial` and `materialStoreBuffer`.)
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

Open in this piece, for review:

- Whether a pipe should be able to leave the global group out, to get its texture slots back. Not built. `compileIsolatedShader` is the compile with neither engine group, and it could go public the day a pipe needs it.

The split, as committed on 4 December, after its diff was reviewed. The go set four things: the split alone, with no compile call for a pipe yet; `requires` stays on the skinning and morph bits; instanceFetchBitGl stays as it is; the instance-data check reads the hole's code. The plan page is 4b-template-split.html in the folder .pipes-proof:

- The WGSL vertex entry point left the template in `MaterialSystemGpu.ts` for `meshPipeVertexBitGpu`, cut out as it is. The template keeps its declarations, the `{{vertexSource}}` hole and the fragment entry point. The GLSL vertex `main` left the vertex template in `MaterialSystemGl.ts` the same way, for meshPipeVertexBitGl, and its hole is `{{source}}`. Each bit's text, put back in its hole, gives the old template byte for byte.
- A bit fills the hole from its `vertex.source`, by the rule every slot follows. `fillTemplateSlots` already fills slots inside a slot's code on the next pass, so no compiler code changed.
- The mesh compile, `compileShader` on each material system, adds the mesh vertex bit when the template has the hole. A template with a vertex stage of its own, as the test copies have, compiles as before. The shader cache key already holds the template's identity, so it did not change.
- The skinning and morph bits of both backends require the mesh vertex bit, since they read names only that vertex stage declares.
- `assertInstanceSlots` looks for the vertex store access slot in the template's vertex text and in each bit's `vertex.source`.
- On WebGL the mesh store read is still instanceFetchBitGl. (12 December: it is `meshPipeVertexBitGl`, one of the mesh pipe's own bits in `meshShaderBitsGl`, so a pass's own template gets it without listing it, and the public bit went.)
- A second pipe can't use the hole yet. Nothing public compiles a material's fragment half with a pipe's vertex bit. That is the next item.

Gate for the split, against `ec9949f5`:

- Each bit's text, put back in its hole, gives the parent's template byte for byte, on both backends
- `npm test`: all five stages pass, run one by one, 3695 tests
- Shader sources: 5286 of 5286 identical, with the same 3695 keys on both sides
- Draw submissions: 3695 of 3695 identical, none left out
- Pixels: match. 571 of 586 images are the same in every run of both trees, and 14 flicker on the parent. Three glTF scenes on WebGPU differed in the full run, and each made an earlier tree's image when run again: `gltf-chronograph-watch` and `gltf-carbon-frame-bike` in three reruns of three, `gltf-iridescence-metallic-spheres` in two of three
- Perf: not run. The shaders and the draws are the same bytes. The new work is at shader compile only: one more bit in the list and one more pass of slot filling

The compile call, built on 4 December, reviewed, and committed on 7 December as `a0c083bf`, the first commit of `gpu-driven-grass-pipe`. Commit `7424e049` later took out its cache: the pipe keeps its shader and calls `bindMaterial`. The review set its first change, that the pipe supplies its own bits, and asked for one public method, the rename and the error wording. The open points were left to pick, and the picks are listed.

- The pipe supplies its bits. `compileShader` on each material system takes the pipe's bits as its first argument and lists them first. It no longer adds the mesh pipe's two bits itself and no longer looks at the template for the hole. The mesh draw path passes `meshShaderBitsGpu` or `meshShaderBitsGl`: the stores bit, then the vertex bit. The pipe bits' names lead the shader cache key, and each is checked by `assertBitIdentity`, as every bit in a key is.
- `compileShader` takes the material and no mesh. See "The mesh pipe picks what a mesh needs" below for what replaced the mesh and the batch.
- A template with a vertex stage of its own has no hole, so it takes no pipe's vertex source. The two slot plugins drop a bit's `vertex.source` for such a template before they look for unused slots, so no warning fires. `assertInstanceSlots` counts a bit's `vertex.source` only when the template has the hole. The one hole check `compileShader` had became these three small ones. The third is a change to that check beyond its wording: without it the mesh path's vertex bit, now always passed, would hide a custom template's missing slot.
- The rename. The mesh pipe's vertex bits are `meshPipeVertexBitGpu` and meshPipeVertexBitGl, in files of those names, beside `meshPipeBitGpu` and `meshPipeBitGl` for its stores. Their `name` fields are `'meshPipeVertex'` and 'meshPipeVertexGl'. The old names, meshVertex and meshVertexGl, already followed the convention: the WebGPU bit takes the plain name and its WebGL twin adds `Gl`, as `'meshPipe'` and `'meshPipeGl'` do. So only the stem changed.
- `assertInstanceSlots` says the shader has no slot "in its template or its pipe's vertex bit".
- The call on 4 December: no flag on a bit that says it supplies instance data.
- Later, on 11 December, the template took its vertex `main` back on both backends, with the transform and one new slot at the top, `fetch`, where a pipe sets `position`, `normal`, `tangent`, `uv` and `modelMatrix`. The hole, the slot plugins' drop of `vertex.source` and meshPipeVertexBitGl went: WebGL's mesh fetch already sat in instanceFetchMaterialBitGl's `input` code. `meshPipeVertexBitGpu` is the mesh's fetch, and grass keeps only its blade code. The meshlet and voxel pipes on their example branches fit the same slot.

The public method, on both material systems:

```ts
renderer.material3d.compileMeshShader(material, passBit, session, bits, inputs?): Shader
```

- A pipe calls it before each draw, with the same `bits` array and the same `inputs` object. Its bits hold its vertex stage as a `vertex.source`, its attributes and its own values in the `pipe` group. The shader comes back with the material bound at `MATERIAL_GROUP`. The pipe sets groups 0 to 2, as with `compileViewShader`, and draws at once.
- It compiles on the first call for a material and a pass, and again when the material's descriptor or the view's shader version changes. Those are the two things a mesh's shader goes stale on. A different `bits` array or `inputs` object compiles again too. PipeShaderCache keeps the shader per material and pass. A call that finds it does one lookup and five comparisons, then binds the material. (7 December: the cache is gone. The pipe keeps its shader, drops it on `onShaderSettingsChanged`, and calls `bindMaterial` before each draw.)
- The first call registers the material with the view's material store and uploads its row, since no mesh may draw it.
- On WebGPU the shader is the direct form: the material's own bind group, with its row as a uniform. On WebGL it is the merged form. A bit of the engine's, materialRowBitGl, takes the place of the mesh's fetch and reads the row from a plain uniform, uMaterialRow. The method binds the program and sets it, as `Mesh3DBatcherGl` sets `uInstanceBase`. So the pipe's author plumbs no row on either backend. (11 December: WebGL compiles the direct form too, as WebGPU does, and the row bit and its uniform are gone. The merged form was the only one on WebGL when this was written; #84 added the direct form there on another line.)
- `session` is an argument because the method needs the view, and the WebGL system holds no renderer. (11 December: the call takes `view3d`, and both systems hold the renderer.)

Picks, the simplest that fit:

- `aTangent.w`: a pipe whose geometry has `aTangent` says so in its `inputs`, and its shader then reads it as a mesh's does. Without it the shader takes the normal map form that builds the tangent frame from derivatives, and the anisotropy form without vertex tangents. Both exist for meshes with no `aTangent`.
- Colour space: a material compiled for a pipe writes what it writes for a mesh. That is display colour after the view's tone curve, or linear light when a `'beforeToneMapping'` effect moves the curve to the output pass. The same `selectColorSpaceBit` picks it. A pipe with a template of its own, from `compileViewShader`, writes the target's values as they are: display colour with no such effect, linear light with one. No new API. The guide in 4d says so.
- A pipe's shader has no instance data. Vertex colours, a billboard mode and not receiving shadows are in its `inputs`. With none it has no vertex colours and no billboard, and it receives shadows whenever the view casts them.
- The pipe draws with `material.state`.
- A material or a pass whose shader brings a template with a vertex stage of its own draws that stage, not the pipe's.

Test: `src/core/shader/__tests__/compilePassShader.test.ts`, compileMeshShader.test.ts then, on both backends. A pipe draws a tilted quad with a lit, textured `Material3D` through the call, and a mesh draws the same quad with an equal material. The pipe's vertex stage sets no normal and no UV: its `inputs` name both, so the engine's bits read them from its geometry. The two frames match within one level in every channel. They still match after a colour change, and after the view turns fog on, which compiles the shader again.

For the doc check, which reads `git ls-files`, the two renames and the two new source files are in the index: the old paths removed, the new ones added with no content staged.

Gate for the compile call, against `5c522032`, on the uncommitted tree:

- `npm test`: all five stages pass, 3697 tests, two more for the new test. The browser stage took three runs. The first lost one test to the 15 second limit on a busy machine: the 72-frame WebGPU case in `drawListMembership.test.ts`, which takes a third of a second alone. The second hung in the browser with two files unreported, and both pass alone. The third passed
- Shader sources: 5285 of 5285 pairs identical, with the same 3695 keys on both sides. The new test adds two keys. One scene, `edit-new-kinds` on WebGPU, compiled one shader where the parent's capture has two. The parent's run drew 205 frames of it and this run 18, and only the long runs reach the frame that takes the merged form: the captures of 64 and 205 frames have it, and the seven of 10 to 25 frames don't
- Draw submissions: 3694 of 3694 identical, with the one key on the noisy list left out. The new test adds two keys
- Pixels: match. 570 of 586 images are the same in every run of both trees, and 15 flicker on the parent. `gltf-buggy` on WebGL differed by 2 pixels in the full run and made the parent's image in three reruns of three
- Perf: not run. The mesh shaders and the draws are the same bytes, and the new work for a mesh is at shader compile only
- Not tested: a pipe that draws a material in the shadow pass or the transparent pass. The call runs the same code for them, and nothing draws through it there yet. 4c's grass does

The mesh pipe picks what a mesh needs, in the working tree since 4 December, on top of the compile call. Not committed. The review asked for it on 4 December: what is mesh-related belongs in the mesh pipe, not in the material system.

- `compileShader` on each material system takes no mesh and no batch. Its arguments are the pipe's bits, the descriptor, the material, the pipe's bits after the material, the instance data layout and the form (the GLSL options on WebGL). Later, on 11 December, the bits after the material went, as the next point says.
- The mesh pipe picks the position, morph and skinning bits for one mesh, in meshPipeBitsAfterMaterialGpu and meshPipeBitsAfterMaterialGl, beside `meshShaderBitsGpu` and `meshShaderBitsGl`. They are a second list because they must stay last. In the pipe's first list the position bit's line would move ahead of the normal and UV lines in the vertex input slot, and the attribute order would change, so no mesh shader would keep its bytes. Skinning would also run before a material's own vertex bits. With the second list every mesh shader is the same text. Later, on 11 December, both engine templates took a `deform` slot between `storeAccess` and `beforeTransform`, morph and skinning moved into it, and the position, morph and skinning bits joined the pipe's one list, `meshShaderBitsGpu(mesh)` and `meshShaderBitsGl(mesh)`. The template now fixes the order: skinning still runs after the material's attribute reads and before its own vertex bits. The position bit's line leads the vertex input slot, so the mesh shaders' text changed.
- `MaterialShaderInputs` is new and public: `normal`, `uv` (the attribute's format), `tangent`, `color`, `billboard` and `receiveShadow`, all optional. It says which standard attributes a pipe's geometry carries and how it draws. _passShaderDescriptor reads it where it read the mesh, and picks the same bits from it. The mesh pipe fills one from a mesh in `meshShaderInputs`, in `src/pipes/mesh/MeshPipe.ts`, then named MeshPipeBase.ts.
- compileMeshShader takes it as an optional fifth argument, so a pipe from outside names its attributes the same way. The engine's bits then declare and read them, and the pipe's vertex stage leaves those locals alone. With none the shader is what it was before the argument, but for one thing: it reads a normal map only when `inputs.uv` is set, as a mesh's shader reads one only when its geometry has UVs. PipeShaderCache compares the object, as it compares the `bits` array.
- On WebGL _passShaderDescriptor also takes the bit that tells the vertex stage its material row. The mesh draw path passes instanceFetchMaterialBitGl and compileMeshShader passed materialRowBitGl. It stays in the same place in the list. (11 December: compileMeshShader passes `null`, since its shader binds the material's own row. Later that day compileMeshShader went into `compilePassShader`, which leaves the bit out unless the mesh pipe passes it, and the option is meshFetchBitGl. 12 December: the fetch moved into the mesh pipe's bits, so the option is `materialRowBitGl` and its bit only sets `vMaterialIndex`.)
- The shader cache key changed in text only: the two morph bits join it by their names, and each bit after the material goes through `assertBitIdentity`.
- Not moved: ensurePassShader, ensureMergedShader, `computeBatchKey` and the `batcher` are still on each material system. They are the mesh draw path's own, so by the same rule they belong with the mesh pipe. They are per renderer and the mesh pipe is per view, so they need a home first, and the scene update, a pass's dirty hook, the batcher and five test files call them. That is a step of its own, with its own gate. It was agreed on 5 December as the step after the grass: see "After the grass: batching moves into the mesh pipe".

Gate for the move, on the uncommitted tree, against the compile call's tree and against `5c522032`:

- `npm test`: all five stages pass, 3697 tests. The browser stage passed in one run
- Shader sources: 5285 of 5285 pairs identical against both, with the same 3695 keys on both sides. The compile call's test has a new title, since its pipe now names its normal and UV through `inputs`, so its two keys pair with nothing and its two shaders are not compared. They are the only shaders meant to change
- Draw submissions: 3695 of 3695 identical against the compile call's tree. Against `5c522032`, 3694 of 3694, with the one key on the noisy list left out
- Pixels: match. 569 of 586 images are the same in every run of both trees, and 16 flicker on the parent. Four differed in the full run, and each made a parent's image in three reruns of three: `shadow-cull-gpu` on WebGL, by 1 pixel, and `gltf-car-concept`, `gltf-anisotropy-strength-test` and `gltf-iridescence-metallic-spheres` on WebGPU
- Perf: not run. The shaders and the draws are the same bytes. The changed work is at shader resolve only: one scratch object and one scratch array filled per mesh, where the code read the mesh in place

### 4c: GrassPipe

Outside the no-change gate, since it adds something to draw.

The plan is the page 4c-grass-pipe.html in the folder .pipes-proof. On 5 December the word was to build it with the page's pick for each of its nine open calls. It is built in the worktree `pixijs-grass-pipe-8709d7fb`, on `5c522032` with the review diff above applied and not committed, and nothing of it is committed either. The boxes stay open until review.

- [ ] GrassPipe, GPU-driven with indirect draws
- [ ] Gap 1, cull state per pipe

What is in it:

- `GrassPipe` in `src/extras/grass`, shipped from `@pixi/3d/extras` in the new doc category `extras:grass`. It uses public API only, but for `_pipes` in its bench (below). A square field centred on the origin, in patches about 4 metres across, with seeded blades. Options: `material`, `size`, `density`, `bladeHeight`, `bladeWidth`, `wind`, `drawDistance`, `thinDistance` (added later, below) and `castShadow`, with `GrassPipe.defaultOptions`. `wind` and `drawDistance` change at any time; `time` is the seconds of wind, which the app advances, so tests and example shots stand still.
- It draws its material through renderer.material3d.compileMeshShader, with its own vertex bit and `{ uv: 'float32x2' }` as its `MaterialShaderInputs`. It draws in the opaque pass and, when `castShadow` is set, in each shadow cascade, through the pass's level, so a `'mask'` material cuts the blades in the shadow map too. It never draws in the transparent pass. A `'blend'` material throws, naming `'mask'`.
- WebGPU: in `prepare`, a compute pass culls the patches against the draw's frustum and the draw distance, on its own command encoder, submitted at once. It writes the survivors' list and the instance count of one indirect draw. WebGL: the CPU runs the same test before each draw, writes the list into a small `r32uint` texture and draws instanced. The blades are a storage buffer on WebGPU and an `rgba32float` texture on WebGL.
- Gap 1: each `GrassAdaptorGpu` keeps a `GrassCullStateGpu` per `PipeDrawOptions.cameraData`, which holds the draw arguments, the visible list, the cull uniforms and both bind groups. `update` frees one no camera has drawn with for 120 frames, and `unload` and `destroy` free them all. A count of frames, not seconds, so tests are deterministic. WebGL draws at once, so its one list serves every camera. Later the state moved to a key of `PipeDrawOptions.passUid`, freed in `DrawPipe.releasePass`.
- `PipeDrawOptions.cameraData` now promises it is the same object from frame to frame for one camera or one cascade, so a pipe can key state by it. That is the one change in `src/core`.
- Its own depth state in the shadow pass, with culling off, so both faces of a blade cast. `renderableCount` answers 1 in the shadow pass, and `renderableBounds` the field's box grown by a blade's height.
- The draw distance is measured from the view's camera in the shadow pass too, so grass that doesn't draw casts no shadow.

Tests and scenes:

- `src/extras/grass/__tests__/GrassPipe.test.ts`, 12 tests, on both backends: the field in view and none past its draw distance; two cameras in one frame, each from its own cull; the shadow in every cascade, and on WebGPU one cull state each for the camera and the two cascades; a mask cutting the blades and their shadows; `unload` freeing the buffers and textures, and the next frame the same picture; `destroy` twice; on WebGPU, an idle camera's state freed; `'blend'` throwing. Sharing one cull state between cameras turns the camera, cascade and idle tests red.
- `tests/scenes/grass-field.scene.ts`, with snapshots on both backends: a masked field with a block, grass shadows on the ground and the block's shadow on the grass.
- The example `examples/instancing_grass`, a lilac meadow under the floating logo: wind strength and direction, sway, draw distance and the blade count in the pane. Its WebGL shot is 0.35% off the WebGPU reference, under the 0.5% limit.

Gate, on the uncommitted tree against the review diff's tree (`5c522032` with it applied), each captured once:

- Shader sources: 5295 of 5295 pairs identical, with the same 3697 keys on both sides. The grass tests and scene add 14 keys
- Draw submissions: 3697 of 3697 identical in collapsed mode, with the noisy list left out. The same 14 keys added
- Pixels: match. 580 of 580 images are identical with the noisy list left out, and 6 on that list differ. The two grass images are new
- `npm test`: all five stages pass, 3711 tests, the parent's 3697 and 14 for the grass. The browser stage passed in one run
- The capture run lost 11 tests on WebGPU to the browser dropping its WebGPU instance ("No GPU adapter was returned"), each the only failure in its file and all long before the grass tests ran. The 11 files passed when run again into the same capture

Perf, with benchy, on the bench `bench/grass.bench.ts`: a 40 metre field of 48,000 blades under a circling camera, with a sun that casts in every variant. M3 Max, Chrome 158, MSAA 4, 6 blocks a side, the tree dirty. Against no grass, on `gpu.frame`:

- WebGPU: grass +152.8% (CI +151.8 to +155.3, p 0.0022), 223 to 563 µs. With its shadow +208.1% (CI +204.9 to +212.0), to 683 µs. Session `2026-12-05T10-14-57-314-grass-chrome-5ca3`
- WebGL2: grass +63.7% (CI +59.4 to +65.7, p 0.0022), 473 to 774 µs. With its shadow +117.7% (CI +111.9 to +121.7), to 1029 µs. Session `2026-12-05T10-17-04-595-grass-chrome-abc7`
- `cpu.render` on WebGPU goes from 0.06 to 0.27 ms, but a profile puts most of that in getCurrentTexture, waiting on the GPU. The grass's own CPU cost is its extra `queue.submit`, about 37 µs a frame, and about 13 µs of script. On WebGL `cpu.render` stays at 0.02 to 0.03 ms
- No A/A: `HEAD` has no `GrassPipe`, so the bench can't run there. The variants ran in one session, interleaved

Found while building it:

- The plan's sketch names a variable `patch`, which is a reserved word in WGSL and in GLSL ES. The shaders say `patchIndex`
- A `Camera3D` with a `renderTexture` draws only when a pass names it, `new MeshPass({ name: 'opaque', camera })`. The two-camera test does that
- The blade normal tips towards the side of the blade the camera sees, per vertex, so a double-sided material's flip turns it up. A side picked once per blade, as first written, drew dark lines along bent blades seen edge on
- A straight-alpha `BufferImageSource` draws differently on the two backends under a PBR material: WebGL premultiplies it on upload and WebGPU doesn't, and the material divides by alpha, so its cut edges came out up to twice as bright on WebGPU. The grass textures are written premultiplied, and the materials guide now says to do the same
- A bench's stage makes its view, and a view takes pipes only at construction, so the bench pushes the pipe into `view._pipes`. Adding pipes after construction goes into step 2 of the batching move below, with `init`. Later the pipes were fixed at construction, and the bench builds a view of its own per rung

Picks for the open points, recorded on 5 December, which review may override:

- The separate submit stays until 4e. It is grass's main CPU cost on WebGPU, one a camera and cascade, and a compute hook that records into the frame's own encoder would save it
- Adding pipes after construction goes into step 2 of the batching move below, with `init`
- `GrassPipe.castShadow` stays fixed at construction, and its doc says so. The view reads `modes` once
- The example's grass stays lilac, from the palette
- 4d: grass's shadow pass keeps its own depth state with culling off. The guide should say a pipe brings its own state for a depth pass

Distance thinning, added on 5 December on the reviewer's word, in the same worktree and not committed:

- [ ] Distance thinning, on both backends

- `thinDistance`, an option and a property beside `drawDistance`, 10 metres by default; `Infinity` draws every blade, as before. Past it a blade of rank `r` (its place in its patch, 0 to 1) draws whole out to `thinDistance / r` and shrinks to nothing by 1.5 times that, so about `thinDistance / d` of the blades are left at a distance `d`. The ones left widen by `d / (1.25 × thinDistance)`, which keeps the ground they cover the same. A patch's blades are in random order already, so its first blades are a fair sample of it.
- The culls work in chunks: a patch's blades split into at most 32 runs of the same size. A patch past the thin distance keeps the chunks that hold every blade its nearest point still draws, so a chunk only goes once all of its blades have shrunk to nothing, and nothing pops. The vertex stage reads its chunk from the visible list and does the shrinking and widening per blade, from that blade's own distance to the eye. WebGPU's compute pass and WebGL's CPU cull run the same test.
- The eye: on WebGPU the draw binds the camera's cull buffer, a pixi `Buffer` now, as a read-only storage buffer and reads the eye from it, so each camera thins from its own eye. WebGL sets a `uGrassEye` uniform group before each draw. The shadow pass thins from the view's camera, as its draw distance does
- The patch's bounding radius grows by how much the farthest blades widen
- Test: `thins a far field and keeps its ground covered`, on both backends: a field 22 m off with `thinDistance` 4 draws other pixels than with `Infinity` and covers 0.95 as much of the view. The unload test now checks the visible list and cull buffer are freed too. 14 tests pass
- The grass scene and its snapshots didn't change: its field is within 10 m of its camera
- The example's reference shot changed: 1.79% of its pixels, all in the back of the field, which now thins. Its WebGL shot is 0.35% off the new reference

Perf, the portals comparison again (`.temp/grass-compare/grass-compare.bench.ts`, 64 m meadow, the demo's walk), M3 Max, Chrome 158, 1920×1080, MSAA 4, 6 blocks, busy machine. Grass alone is `gpu.frame` minus `none`. Every `pipe` row without `-thin` sets `thinDistance: Infinity`:

| variant                | WebGPU before | WebGPU thinned (10 m) | WebGL before | WebGL thinned (10 m) |
| ---------------------- | ------------- | --------------------- | ------------ | -------------------- |
| `pipe`, 148 a m²       | 1.14          | 0.86                  | 1.66         | 1.06                 |
| `pipe-tris`, 367 a m²  | 2.50          | 1.75                  | not timed    | not timed            |
| `pipe-dense`, 591 a m² | 3.86          | 2.66 (3.63 from 20 m) | not timed    | not timed            |
| `demo-og`              | 6.19          |                       | 14.48        |                      |

- Thinning off costs what the field did before chunks: `pipe` 1.14 ms against 1.16 this morning on WebGPU, 1.66 against 1.72 on WebGL
- WebGL's GPU timer can't time the `tris` and `dense` rows, thinned or not: the GPU runs their frames into each other, as this morning. WebGL's `cpu.render`, which holds its CPU cull, stays at 0.03 ms with the chunks
- Fragments are most of a field's cost (`pipe-hair` this morning: 0.50 of 1.16 ms with no fragments), and thinning keeps the covered area the same, so it cuts the vertex half: about a quarter to a third of the grass's time here. The meadow ends 42 m from the eye at most, so a bigger field gains more
- Sessions: WebGPU `2026-12-05T16-09-11-832-grass-compare-chrome-b7dc`, WebGL `2026-12-05T16-17-29-316-grass-compare-chrome-708e`

### After the grass: batching moves into the mesh pipe

Planned on 5 December. The word was to build it the same day, in the grass worktree on top of the review diff and the grass, each step gated on its own and nothing committed. Both steps are built, with the lint rule below. The boxes stay open until review.

Goal: batching is the mesh pipe's data. `View3D` and the material system stop holding it.

- [ ] Step 1, small: the batcher and the per-mesh shader resolve leave the material system
- [ ] Step 2, medium: the mesh batches leave `View3D`

Gate for each step: shader sources, draw submissions and pixels match the parent, as in steps 1 to 3, and the public API does not change, but for the optional `init` that step 2 adds to `DrawPipe`.

Step 1, about ten source files and the tests that call the moved methods. Built on 5 December, as written here but for the notes after the list:

- The batcher, `Mesh3DBatcherGpu` on WebGPU and `Mesh3DBatcherGl` on WebGL, moves from `renderer.material3d` to the view pipe, `renderer.renderPipes.view3d`. There is one per renderer, as today.
- `computeBatchKey`, ensurePassShader and ensureMergedShader move from `MaterialSystemGpu` and `MaterialSystemGl` into `MeshAdaptorGpu` and `MeshAdaptorGl`. They call `material3d.compileShader`. (11 December: the compile and merged-shader methods moved back onto each material system, as `compilePassShader` and ensurePassMergedShader. They take the view, and the mesh pipe passes its bits, plugins and inputs, so the material system still knows no mesh pipe bit. `MeshAdaptorGpu` and `MeshAdaptorGl` keep a `compilePassShader` that hands over their bits, and `Mesh3DBatcherGpu` and `Mesh3DBatcherGl` take the material system in their constructors. Later that day the material system's compile calls became one public `compilePassShader(material, pass, view3d, pipeBits, options)`, which takes no mesh or batch: the mesh pipe passes `bind: false`, its plugins and its instance layout, and the batchers keep a run's merged shader on the pass entry themselves, from the same call with `form: 'merged'`.)
- _passShaderDescriptor stays on the material system, beside `compileShader`, and the mesh pipe calls it. compileMeshShader calls it too, and since the move of 4 December it reads no mesh. (11 December: it is `_buildPassDescriptor`, which also returns the material's or the pass's own shader when that has a template, the step both callers repeated.)
- The material system keeps `compileShader`, _passShaderDescriptor, its shader cache and its public compile methods.
- Callers to change:
  - `src/core/render-passes/RenderPass.ts`, line 287, calls `computeBatchKey`
  - `src/pipes/mesh/gpu/MeshAdaptorGpu.ts`, lines 54 and 131, and `src/pipes/mesh/gl/MeshAdaptorGl.ts`, line 47, read the batcher
  - `src/pipes/mesh/gl/bits/meshPipeBitGl.ts`, line 71, reads the batcher's `batchTransform`
  - `src/scene/utils/updateView3DScene.ts`, lines 122 and 185, call ensurePassShader
  - `Mesh3DBatcherGpu` takes the material system in its constructor, to call ensureMergedShader

What step 1 did beyond the list, and its gate:

- The mesh pipe is per view, so the moved methods take no `view3d`. The mesh pipe's base class, MeshPipeBase then, declares `computeBatchKey` and ensurePassShader, and WebGPU's `MeshAdaptorGpu` adds ensureMergedShader; WebGL has none, as before. Step 2 moved the two declarations to MeshPipeBackend, `MeshAdaptor` since 11 December
- `Mesh3DBatcherGpu` has no constructor now. Its render options carry the mesh pipe, which builds a run's merged shader
- The mesh half of the scene update, updateView3DMeshes then, takes the mesh pipe, and RenderPass.onRenderableDirty took it too, to ask it for the key; on 7 December that method moved into the mesh pipe as _rekeyInPass, named `_updateInDrawList` since 11 December
- The thrown "no template" errors keep their `[MaterialSystemGpu]` and `[MaterialSystemGl]` prefix: the error is about compiling the material, and `renderer.material3d` is the name a user knows. (On 7 December the check moved into the mesh pipe, with a [MeshPipe] prefix. On 11 December it went back into each material system's `compilePassShader`, where the pass descriptor is built on a cache miss, so every pipe gets it, with the prefixes above.)
- Tests changed: the material-texture-access test asks the mesh pipe for the merged shader, two GL tests reach the batcher through `renderer.renderPipes.view3d`, and the merged-run test spies on MeshAdaptorGpu.prototype.ensureMergedShader and restores it, since the mesh pipe doesn't exist until the first render
- Gate, against the grass capture s4c-a, captured as b1-a in the proof folder: shader sources 5330 of 5330 pairs identical, same 3711 keys; draws identical in collapsed mode, noisy list left out; pixels 579 identical and 2 different, `gltf-anisotropy-rotation-test` and `gltf-commercial-refrigerator` on WebGPU (53 px at delta 3, 132 px at delta 1), both on record as varying between two parent runs. Captured twice more with step 1's code, both were byte-identical to `s4c-a`. `npm test` passed, 3711 tests; the grass tests passed, 14 of 14

Step 2, built on 5 December, as written here but for the notes after the list:

- These move from `View3D` into the mesh pipe's backend-neutral part, described below: the scene batch, the batch list and its dirty id, the mesh slots, the skinned and morphed lists, and the lines that keep each geometry's and each material's list of its meshes.
- `View3D._attach` and `View3D._detach` keep the tree walk, the lights and picking. They pass a `Mesh3D` or a `BatchedMesh3D` straight to the mesh pipe, which gets an attach and a detach method.
- `DrawPipe` gets an optional `init(renderer, view3d)`. A pipe is made without a renderer and passed to the view. The view calls `init` on its first render, before `update`, and the pipe makes there what needs the renderer.
- A view takes pipes after construction too, which `init` makes safe: a pipe added later gets its `init` on the next render. Today a view takes pipes only from its `pipes` option, so `bench/grass.bench.ts` pushes its pipe into `view._pipes`. Added with the grass, on 5 December. Later dropped: a view's pipes are fixed at construction, `_pipes` is a `readonly DrawPipe[]`, and a pipe with nothing to draw idles.
- `init` runs once per load, not once per pipe. `View3D.unload` frees what `init` made, and the next render may be another renderer's, so the view calls `init` again on the first render after an `unload`. The pipe's own `unload` is its counterpart.
- The mesh pipe splits in two. A backend-neutral part is made with the view: the batches, the mesh lists, attach and detach. MeshPipeBase becomes that part, so attach and detach pass straight through from the start and nothing walks the tree. A WebGPU or WebGL part is made in `init`: the bind group, its use of the batcher and the draw. `MeshAdaptorGpu` and `MeshAdaptorGl` become that part, held by the neutral one and no longer its subclasses. `unload` frees only that part.
- The view throws when it would call `init` on a pipe that another view already holds. The engine has no dev-only switch today, so the check always runs. It is one lookup per `init`. A pipe without `init` is not checked, so one that keeps nothing per view still serves two views.
- Other readers:
  - `View3DPipeGpu` and `View3DPipeGl` return early when the view has no meshes and no other pipe. They ask the pipes' `hasDraws`
  - `CullResults` keeps state per batch and sweeps it on the batch list's dirty id. It moves into the mesh pipe
  - `src/scene/Mesh3D.ts`, lines 659 and 678, reads the view's scene batch. The mesh keeps a reference to its batch, set on attach
  - `src/extras/debug/GraphDebugSnapshot.ts` walks the view's batches. It asks the mesh pipe
  - updateView3DMeshes, the mesh half of `src/scene/utils/updateView3DScene.ts`, moves into the mesh pipe

What step 2 did beyond the list, and its gate:

- The neutral part is `MeshPipe`, in `src/pipes/mesh/MeshPipe.ts`. It is MeshPipeBase.ts renamed, since nothing subclasses it now, and `@internal` as that was, so no public name changes. The rename is the one choice here review may want back. The other half is the MeshPipeBackend interface, `MeshAdaptor` since 11 December and held as `MeshPipe.adaptor`, which `MeshAdaptorGpu` and `MeshAdaptorGl` implement: `bindGroup`, `computeBatchKey`, ensurePassShader, `update`, `prepare`, `draw` and `destroy`. `MeshPipe.init` asks `renderer.renderPipes.view3d.createMeshAdaptor` for it, which now takes the neutral part
- The moved fields lose the view's prefix: `MeshPipe.sceneBatch`, `batches`, `batchesDirtyId`, `meshSlots`, `skinnedMeshes` and `morphedMeshes`. The view reaches them through `view3d._meshPipe`, now `readonly` and made in its field. The view keeps `meshes`, the dense list its shader invalidation walks, the update queue and the bone pit; the mesh pipe reads the last two through the view
- `MeshPipe.attach` and `detach` take a `Mesh3D` or a `BatchedMesh3D`. `View3D._attach` and `_detach` call them, and add and remove a mesh in `meshes` themselves
- The early return in both `execute` methods asks `MeshPipe.isEmpty`, no mesh slot and no user batch, when the mesh pipe is the view's only pipe: the test it made before, moved. Not `hasDraws`, as the list says. The draw lists fill in `update`, after the early return, so `hasDraws` would answer no on a view's first frame with meshes, as step 2 of the pipe plan found
- `View3D._ensureInitialized` runs `init` every frame on each pipe that has one and hasn't had it since the last `unload`, which clears that set. So a pipe pushed onto `_pipes` gets `init` on the next render. Nothing public adds a pipe after construction: that would change the public API, which this step's gate holds. `view._pipes.push`, as the grass bench does, is the way for now. A public way to add one is open for review. Later closed: the pipes are fixed at construction, and the grass bench builds a view of its own per rung
- The one-view check is a module `WeakMap` from pipe to view. `init` throws when another view that isn't destroyed already ran it, and `View3D.destroy` drops its own entries. A view that is only unloaded still holds its pipes
- `View3D.destroy` destroys the mesh pipe after pixi's own `destroy`, since that calls `View3D.unload` a second time before it sets `destroyed`. The first capture destroyed it before, and 569 tests failed
- `GrassPipe.init` makes its WebGPU or WebGL part, and `update` no longer does that on its first frame. `GrassPipe.unload` is `@ignore` now, as its other pipe methods are: called directly, it would leave the grass with nothing to draw until the view's next `unload`. Its test unloads through the view
- Each `Mesh3D` holds its scene batch in `_sceneBatch`, set on attach and cleared on detach, and for a mesh root by `View3D.destroy`
- Two orders changed. The mesh pipe's bind group goes in the pipes' `unload` loop, before the lights and the graph, not after them; nothing between reads it. And the mesh pipe is in `_pipes` before the first render, where it joined on the first render before, so the view's invalidate calls reach its batches then too; they only bump dirty ids
- `docs/architecture.md` describes the split. It also still said the material system's ensurePassShader resolves a mesh's shader, which step 1 made wrong; it says the mesh pipe's now
- Tests: about 45 test files read the moved fields through `view3d._meshPipe`, a rename and nothing else, and the cull-results and debugger tests fake a mesh pipe in place of a view. Two new tests in `src/scene/__tests__/view3DPipes.test.ts`, on both backends: a pipe pushed after the first render gets `init` before its `update`, and again after an `unload`; and a pipe with `init` throws in a second view while the first lives, but not once it is destroyed, where a pipe without `init` draws in two views
- Gate, against step 1's capture b1-a, captured as b2-b in the proof folder: shader sources 5330 of 5330 pairs identical over the same 3711 keys, and draws 3711 of 3711 identical in collapsed mode, noisy list left out. The two new tests add 4 keys to each and are the only failures of either compare. Pixels: 578 identical and 5 different outside the noisy list. Retaken twice: `gltf-buggy` on WebGL and `gltf-specular-test` on WebGPU were byte-identical to `b1-a` both times, `gltf-anisotropy-rotation-test` on WebGPU byte-identical to `s4c-a` both times, and `gltf-commercial-refrigerator` on WebGPU flipped between `s4c-a`'s image and another between the two retakes. `gltf-anisotropy-strength-test` on WebGPU differed from `b1-a` in all three runs, but its two retakes are byte-identical to three of the parent captures of `5c522032` in the review worktree, and that image has 10 different outputs across 47 captures of unchanged code. `npm test` passed, all five stages, 3715 tests: step 1's 3711 and the 4 new. Its first run hung on `materialClone.render.test.ts`, with 11 tests failing one each in unrelated files, all of which passed in the capture on the same code minutes before; it was stopped and run again. The grass tests passed, 14 of 14

Lint, added with step 2 on the reviewer's word of 5 December, beside the split above: in engine code, a file outside a `gl` or `gpu` folder imports from one with `import type` only. `src/init.ts` loads the backends by dynamic import and has its own rule, and the backends' own entry files are inside their folders. `src/extras` is exempt, as a user's pipe is: an extra may import both of its own backend parts, as `GrassPipe` imports `GrassAdaptorGpu` and `GrassAdaptorGl`. `oxlint.config.ts` already held this for `core/gl` and `core/gpu`, extras included. It now matches a `gl` or `gpu` folder at any depth and leaves `src/extras` out. It flagged nothing. Probe files confirmed it flags a value import of a backend file from `src/scene` and from a `gl` folder nested under `src/materials`, and passes a type-only import and the same value import from `src/extras`.

What grass's other backend costs, measured with esbuild, minified, pixi.js and the engine left external: both parts 16,007 bytes (5,562 gzipped). A WebGL app carries the WebGPU part, `GrassAdaptorGpu`, `GrassCullStateGpu` and the WGSL, for 4,962 bytes (1,566 gzipped); a WebGPU app carries the WebGL part for 1,635 bytes (514 gzipped). The parts import from pixi.js only `Buffer`, `BufferUsage`, `BindGroup`, `BufferImageSource` and `Texture`, which both renderers share, and renderer and encoder types as types. With pixi.js bundled in, the WebGPU part adds no pixi module to the WebGL part alone, and the WebGL part none to the WebGPU part. Any import from pixi.js's main entry brings both of pixi's renderers, about 730 modules, as one import of `definedProps` alone does, so neither grass part brings a renderer of its own.

Picks recorded on 5 December, which review may override: where _passShaderDescriptor lives and the size of step 1. `init` and the split of the mesh pipe were agreed on 5 December. That `init` runs again after an `unload`, and that its check always runs, come from the code and are open for him.

Decisions, agreed on 5 December:

- `BatchedMesh3D` works only with the default mesh pipe. Materials still customise how it draws.
- The batch machinery is exported as a helper that other pipes can use.
- `DrawPipe` gets no general attach and detach until a second pipe needs scene nodes.

Renamed on 11 December after a naming sweep, with no logic change. The mesh pipe's drawing halves, MeshPipeGpu and MeshPipeGl, are `MeshAdaptorGpu` and `MeshAdaptorGl`, made by `createMeshAdaptor`, and the batchers took them as backend (later that day they take `material3d`). `PipeDrawOptions.cacheable` was cache, and `MaterialShaderInputs.billboardBit` was billboard. `Mesh3D._updateQueue` was _renderQueue. Later that day compileMeshShader was compileMaterialShader, `compileShader`'s pipeBitsAfterMaterial was pipeTrailingBits, and meshPipeBitsAfterMaterialGpu and meshPipeBitsAfterMaterialGl were meshPipeTrailingBitsGpu and meshPipeTrailingBitsGl. The specs above use the new names. Later still that day the three went, as 4b's notes on `meshShaderBitsGpu` say. Then MeshPipeBackend became `MeshAdaptor`, MeshPipe.backend became `MeshPipe.adaptor`, and the WebGL option materialRowBit became meshFetchBitGl, since it is the mesh pipe's whole fetch, not only the row. On 12 December meshPipeBitsGpu and meshPipeBitsGl became `meshShaderBitsGpu` and `meshShaderBitsGl`, to pair with `meshShaderInputs`, since each returns one mesh's shader bits and not the pipe's.

### 4d: a guide for pipe authors

Written on 7 December as `src/__docs__/concepts/pipes.md`, with grass as the worked example, and committed for review. The boxes stay open until then.

- [ ] A guide in `src/__docs__/concepts` on pipes, bits and the render graph, with grass as the worked example
- [ ] Point it at the benchy skill for the pixel check and the perf check
- [ ] Point the agent skill, `skills/pixijs-3d`, at pipes. Today it names neither `GrassPipe` nor `DrawPipe`, and shows only a sway bit on a `Mesh3D`. Add a short reference: `GrassPipe` for a field of many blades, a sway bit for a few plants. For a pipe of your own, such as other grass, read and copy `dist/extras/grass/` and the pipes guide, `src/__docs__/concepts/pipes.md`

### 4e: a minimal compute hook

No public change is needed. A pipe already runs its own compute pass on pixi's device, in `update` for work done once a frame and in `prepare` for work per camera, as grass culls. On 7 December the guide got a section on it, "A compute pass of your own": submit straight away, keep one output buffer per camera, and call a changed pixi `Buffer`'s `update()` before submitting, which uploads it at once. The example is `examples/shaders_compute-pipe`, also 7 December: a swarm that a compute pass in `update` moves, and the CPU on WebGL. The box stays open until review.

- [ ] A pipe can run its own compute pass each frame, before the render submit, with the smallest public change. If a pipe can already do that safely with the device today, 4e is only a doc and an example

### Listed until a pipe needs them

- [ ] Gap 2, occlusion culling for meshlets, with last frame's depth pyramid as an input and two-phase culling
- [ ] Gap 3, one transparent queue across pipes, once a second pipe draws blended surfaces
- [ ] Settle #90, whether every pipe has to answer `renderableCount` and renderableBounds

## After 4c

PRs #50 to #54 wait until 4c is done, then move onto the refactor. No step above waits for them.

- [ ] Review #50 to #54
- [ ] Port #50 onto the mesh pipe: its previous-store buffer and WebGL texture in the `pipe` group, its previous-rows switch in the mesh pipe's `update`
- [ ] Port #51 on top of #50
- [ ] Rebase #52, #53 and #54
- [ ] Check the storage budget test still passes, now at 7 of 8

## Later

Known limit, written down and not to be built: transparent draws sort only inside each pipe, so draws from different pipes do not interleave. Gap 3 of step 4 is what would lift it.

Once we're happy with the design, one optimisation pass goes over everything.

- [ ] Hi-Z pass, between an early and a late opaque draw. See gap 2 of step 4
- [ ] Static mesh pipe, with baked chunks
- [ ] Meshlet pipe. See gap 2 of step 4
- [ ] Two-phase occlusion, which brings a `cull` method to the pipe. See gap 2 of step 4
- [ ] Public compute with indirect args
- [ ] Temporal targets
- [ ] An id mode bit, for picking and a visibility buffer
- [ ] Loader support for `EXT_mesh_gpu_instancing`
- [ ] Fold `updateView3DScene` into the shared base for `View3DPipeGl` and `View3DPipeGpu`, which is deferred. The file is 24 lines now, 219 on main: it settles the transforms, prepares and checks the view camera, and syncs shadow sampling, and the mesh work moved to `MeshPipe`. So its name no longer fits, and `scene/index.ts:36` exports it though it's `@internal`. When the base lands, make it a method there, delete the file and drop the export
- [ ] World-scale grass. Not planned; it can be built on today's public API when someone needs it. `GrassPipe` stores every blade, 16 bytes each, so 1 km² at the default density of 30 is about 480 MB, on one flat square. Instead, make each blade on the GPU from a hash of its cell, in tiles that follow the camera, with no stored blade buffer. Add a heightmap and a density map, fewer bands far away, and cards at long range. Only the blade source changes: `grassField` and the start of the cull shader. `GrassPipe`, the two drawers and the cull state stay
- [ ] After this branch, rename the module-level `scratch<Name>` reuse objects to `temp<Name>`, as pixi names its own; pixi has no scratch. A pure rename of the 16 in `src`, in `CameraData`, `View3DPipeGpu` and `View3DPipeGl`, `MaterialSystemGpu` and `MaterialSystemGl`, `ColorOutputDraw` and `MeshPipe`; this branch added 5 of them, in `MeshPipe` and `View3DPipeGl`. `temp` means a module-level object whose contents mean nothing between calls. So leave the `_<name>` fields alone (about 85), including the `_scratch<Name>` fields of `EventBoundary3D` and `AnimationState`, and per-instance fields such as `_drawOptions`

Follow-ups this spec adds:

- [ ] A formal compute system on top of 4e's hook, with a job queue and shared resources
- [ ] Shared GPU culling as one user of that system, for any pipe's bounds buffer
- [ ] An early or late opaque phase on the pipe, with Hi-Z, and how the late draw shares the opaque bit
- [ ] A registry for custom mode bits, built like `passBitRegistry`, with the first custom mode
- [ ] Declare the bone, morph and geometry buffers only in shaders that read them
- [ ] WebGL: measure the `camera` group as a uniform block (`ubo: true`) on a shadow-heavy scene, and switch if it wins
- [ ] Drop `ubo` from templates for the four engine groups, since `ENGINE_BIND_GROUPS` fixes it; keep it for a custom pipe's own groups
- [ ] Rename the `batch` bind group to `material`, as its own `breaking:` PR after step 1 and before the first release: a compiler rule so fields under `material` never become the group's own uniform, `DrawCommand.batchBindGroup` renamed to materialBindGroup, and shader sources that match the parent byte for byte

## After the refactor: measure agent fit with creation-evals

The pipe API should be flexible and great for agents. Once the refactor lands, measure what helps agents rather than guess.

Ideas to test:

- [ ] One obvious route per job, with a named escape hatch: unlit, write your own shader; part of the scene, a material plus your own vertex bit
- [ ] Errors that name the fix
- [ ] The `DrawPipe` contract carried by its types
- [ ] A per-pipe stats call on the view, such as view.stats(), with draws, instances and passes, so an agent can check what it drew
- [ ] No internal words in the public API
- [ ] Small runnable examples, whose doc snippets compile

Method:

- Add two or three tasks to the creation-evals project: a ground grid, grass in a scene, an outline pipe
- Pack pixi3d as it is, then again with one idea applied
- Compare the pass rate, the cost per success, src_lines and page errors

Docs, asked for on 7 December:

- [ ] The guide page `src/__docs__/concepts/pipes.md`, a child of "How a frame renders": the three steps in a table, one example each, and how every pipe picks its passes. Committed, waiting for review. Its five snippets compile under `npm run test:docs`

Task set: one pipe per step, so agents show they can use all three. Each task prompt says what to draw and never names the step; the run records which step the agent picked, and the expected one is beside each task:

- [ ] Raw: a pipe that draws a gizmo of three coloured axis lines at the origin with a pixi `Shader` the agent writes. Correct when the lines draw in the opaque pass, move with the camera because the shader binds the pass's camera rather than a copied matrix, and a cube in front hides them
- [ ] View shader: a ground grid that fades with distance, unlit, through `compileViewShader`. Correct when the grid draws on both backends, a cube standing on it hides the lines behind it, and changing the view's exposure changes the grid as the code reading `global` expects
- [ ] Material shader: a field of instanced quads or ribbons drawn with a `Material3D` through `compilePassShader`. Correct when turning the sun changes their shading, a cube's shadow falls on them, they cast shadows of their own (the depth mode, `hasDraws` true for the shadow pass, and a count and bounds for the light's fit), and fog covers them
- [ ] Every task also checks the pass rule: the pipe draws nothing in a pass it doesn't belong to, such as the transparent pass, and a pass that only this pipe would fill doesn't run once its `hasDraws` answers false
- Scored on the pass rate (no page errors, every check above met, on WebGPU and WebGL) and correctness per check, with the cost per success and src_lines beside them. Run it on the API as it is first, then with each idea above, one at a time

The custom-pipe example. Proposed, open for review:

- GridPipe stays on its own shader
- It sets its bind groups directly on the shader
- No worldPositionBit until several pipes need it
- Once agreed, the example's README gets one line: "unlit → own shader; part of the scene → material + your vertex bit". Not added yet
