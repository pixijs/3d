# Pipes: to do

**Status, 3 December 2026.** Branch `pixijs-pipes-bind-groups`, local only: nothing is pushed and no PR is open. Head is the commit that last changed this file. The last code commit is `d1339561`. Done: both "Before" items and steps 1 to 3. Next: step 4a, which Mat reviews before 4b starts, then 4b to 4e. Dennis's PRs wait until after 4c. What is not closed is under "Open".

Read this file first at the start of a step. Update it in the same commit as each change. A tick means done and committed on this branch.

The steps of [pipes.md](pipes.md). Each step is one PR, compared with its pinned parent commit. Steps 1 to 3 each pass the gate below. Each part of step 4 says how much of it applies.

## Where each step is

| Step   | Commits                                 | Compared with |
| ------ | --------------------------------------- | ------------- |
| Before | `54be3853`, `e2341644`                  | `27e48479`    |
| 1      | `c81096cb`, `a43c0a4a`                  | `e2341644`    |
| 2      | `5a4aa901` to `4e42c9b3`, eight commits | `a43c0a4a`    |
| 3      | `f2d005b5` to `d1339561`, three commits | `4e42c9b3`    |

`c1836c86`, between step 1's two commits, only adds bench variants.

## Open

1. **Step 3's WebGPU reading is loose.** `transparency blend` against `4e42c9b3` could not tell in two runs on a busy machine: -1.17% (from -6.7% to +4.4%) at 8 blocks, and +0.66% (from -3.3% to +5.9%) at 16. WebGL2 `b1024-shadows` passed: -0.63% (from -33% to +0.5%), neutral. It needs one rerun on a quiet machine.
2. **Step 2's WebGL2 reading is loose.** Three runs on a busy machine: 16 blocks said neutral (+1.5%, from -1.9% to +6.7%), 8 blocks could not tell, and 12 blocks said slower (+10.7%, at 25% resolution). The gate wants no "slower" and no "could not tell", so it needs one rerun on a quiet machine.
3. **The WebGPU perf gate can't run as written.** `b1024-shadows` takes about 530 ms of GPU time a frame on WebGPU, on the parent too, and the bench aborts. Steps 1 and 2 measured `transparency blend` there, which Mat agreed for step 2. `pipes.md` still names `b1024-shadows` on both backends. The Chrome indirect-draw fix is not approved and not done.
4. **CI has not run on any step.** Nothing is pushed. The spec wants one PR per step, and all three sit in order on this one branch. When step 1 becomes a PR, `a43c0a4a` squashes into `c81096cb`.
5. **Keep or drop `c1836c86`.** It adds the `b256-shadows` and `b64-shadows` bench variants. Neither gives a clean reading on WebGPU.
6. **The capture harness is not in the repo.** The shader, draw and pixel comparisons run from `/tmp/claude-501/pipes-proof` (`harness.patch` and its tools folder), which a restart clears. Step 4 needs it again to show the mesh pipe unchanged.
7. **Where the code has moved past the text of `pipes.md`.** The spec is not edited yet.
   - Section 3's list of vertex locals lacks `modelMatrix3`, which two bits read. The list beside the template has it.
   - Step 1: `portalBit.test.ts` needs no `'pipe'`, since it compiles without the mesh path.
   - Step 2: `CullResults` did change. `trim(count)` replaces `remove(batch, index)`.
   - Step 2: the mesh half of the scene update stays in `updateView3DScene.ts` as `updateView3DMeshes`, which the pipes' `update` calls.
   - Step 2: a view destroys its pipes in `unload`, since it can render on another renderer afterwards.
   - Step 3: a pass skips a pipe for `hasDraws`, `renderableCount` and `renderableBounds` as well as for `prepare` and `draw`.
   - Its steps list has step 4 as one step and moves Dennis's PRs onto the refactor after step 3. This file has the order Mat set on 3 December: 4a, 4b, 4c, then Dennis's PRs.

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

No visual change, so it passes the gate of steps 1 to 3.

- [ ] Make `DrawPipe` public, with the types its methods take
- [ ] Make the view's pipe list public as `view3d.pipes`, so code outside the engine can add a pipe
- [ ] Revisit the "no meshes" early return in both `execute` methods

### 4b: split the engine template

Starts only after Mat has reviewed 4a. Keep the gate of steps 1 to 3 if it can hold: every mesh shader source matches its parent byte for byte.

- [ ] Split the engine template into a pipe's vertex half and a shared fragment half. Mat agreed option A on 3 December: a {{vertexSource}} hole in the template, filled by a meshVertexBit, one per backend. The skinning and morph bits require it
- [ ] `anisotropyBit` and `tangentNormalMappingBit` read `aTangent.w` from the mesh's vertex input, not from a local. Decide what a second pipe's vertex half supplies there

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
