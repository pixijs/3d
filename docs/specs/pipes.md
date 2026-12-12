# Pipes

A refactor of the renderer in three steps, then a fourth step that adds a second pipe. The three add no feature and change no pixel. They give the mesh draw path one owner behind one interface, so a second kind of draw source can sit beside it.

- Before and after, drawn: [pipes.html](pipes.html)
- Checklist: [pipes-TODO.md](pipes-TODO.md)

Checked against `main` at `27e48479` and pixi.js 8.23.0.

## Today

One draw path draws every mesh. `Mesh3D`, `Sprite3D`, `ParticleContainer3D` and each `BatchedMesh3D` slot land in a `Mesh3DBatch` in `view3d._meshBatches`. The batcher, `Mesh3DBatcherGpu` on WebGPU and `Mesh3DBatcherGl` on WebGL, turns each batch's `DrawList` into a `DrawCommandList`. Nothing owns that path as a whole. Its code is in five places:

- renderForwardBatchesGpu.ts and renderForwardBatchesGl.ts, which forward passes reach through `View3DPipe.prepareForward` and `renderForward`
- `ShadowRenderPassGpu` and `ShadowRenderPassGl`, which loop the batches and call the batcher themselves
- `updateView3DScene`, which uploads the mesh stores and builds each mesh's pass shaders
- `View3DPipeGpu.execute` and `View3DPipeGl.execute`, which bind the shared stores and return early when the view has no meshes
- `RenderGraph.ts`, which re-records one pass's bundles when a texture that pass samples changes. Where it binds a pass's sampled textures, it loops `view3d._meshBatches` and bumps `bundleDirtyId` on each batch's draw list for the pass's bit

The sky, the depth clear, the copies and the fullscreen effects draw outside it.

## 1. Bind groups

| Group      | Today                                                                                                                                                           | After                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 0 `global` | One per view. The `global` block (lights, fog, exposure, shadow data), the environment, BRDF, shadow and opaque-copy textures, `uMaterialStorage`, and the six. | The same without the six      |
| 1 `camera` | `CameraData.bindGroup`, a camera's or a shadow cascade's                                                                                                        | Unchanged                     |
| 2          | `batch`, the material's group. A draw that reads no material binds nothing here.                                                                                | `pipe`, the six               |
| 3          | Unused by mesh draws                                                                                                                                            | `batch`, the material's group |

The six are the vertex storage buffers of the mesh draw path. On WebGL they are textures.

| WebGPU                       | WebGL                                 | One per                 |
| ---------------------------- | ------------------------------------- | ----------------------- |
| `uRenderableStorage`         | `uMeshStoreTexture`, `batchTransform` | batch                   |
| `uRenderableInstanceStorage` | `uRenderInstanceTexture`              | batch, pass and cascade |
| `uInstanceStorage`           | `uInstanceStoreTexture`               | batch                   |
| `uBonePitStorage`            | `uBonePitTexture`                     | view                    |
| `uMorphStorage`              | `uMorphTexture`                       | renderer                |
| `uGeometryStorage`           | `uGeometryTexture`                    | renderer                |

Why move them:

- Group 0 is rewritten per batch today. `bindBatchStorage` sets three of its slots for every batch of every pass and cascade. After the move no draw path writes group 0. The render graph still sets its texture slots, the shadow map and the two opaque copies.
- Every shader that includes `globalBitGpu` declares five of the six, read or not. That covers `BackgroundPass` and every `FullscreenPass`. WebGPU counts storage buffers per stage across all groups, so a group number frees nothing. Taking the declarations out of the global bit does. A new pipe's shader then starts at zero.
- Each pipe gets a group whose layout it owns.

The agreed order was material at 2 and pipe at 3. The code says swap them. A draw that reads no material binds no material group. Its `MeshPassCache.bindsMaterial` is false and its `DrawCommand.batchBindGroup` is undefined. Plain shadow casters draw that way, and so does an outline unless the material's own `'shape'` bits read its fields. With the pipe at 3 those shaders have groups 0, 1 and 3, and pixi passes the gap on to the device as a hole in the layout list (`program.gpuLayout.map` in its `GpuShaderSystem`). I have not verified that every target browser accepts a hole there. With the optional group last, no layout has one. The order also runs from least to most often rebound.

The names stay `global`, `camera` and `batch`. They are public keys in `ShaderBitTemplate.bindGroups` and `ShaderBit.bindings`, and `material` is already taken there for a material's own fields. "Frame", "view" and "material" describe the roles. Only `pipe` is new. Renaming `batch` to `material` is a follow-up in [the checklist](pipes-TODO.md), and it needs a compiler rule first, because `material` is already the key for a material's own fields and a template that listed it would turn them into the group's own uniform.

Limits. pixi's device request raises the texture and sampler limits and leaves the rest at the WebGPU defaults. A device gets 4 bind groups and 8 storage buffers per stage, whatever the adapter offers. `FullscreenPass` uses all four groups (`global`, `camera`, `fx`, `fxh`). It never draws through a pipe, so nothing collides.

Storage buffers in the vertex stage. The fragment stage has none, since all six are tagged `'vertex'`.

| Shader                              | Today | After step 1    | After #50 is ported |
| ----------------------------------- | ----- | --------------- | ------------------- |
| Mesh                                | 5     | 5               | 5                   |
| Mesh that reads batch instance data | 6     | 6               | 6                   |
| Either, writing velocity (opaque)   | 5, 6  | 5, 6            | 6, 7                |
| Sky, fullscreen effect              | 5     | 0               | 0                   |
| A later pipe                        |       | 0, plus its own | 0, plus its own     |

The worst case is 6 of 8, and 7 once #50 is ported. Nothing checks it today, since `assertStageBindingBudget` counts textures and samplers only. Step 1 keeps all five declared in every mesh shader, as today. Declaring bones, morphs and geometry only where a shader reads them would cut a plain mesh to 2, but it multiplies group layouts, so it waits.

Changes:

- `globalBitGpu.ts` drops the five bindings and the four structs they use. `getGlobalGpuData` drops six resources.
- A new mesh pipe bit declares the five under `pipe`, tagged `'vertex'`. `instanceAccessPlugin` moves `uInstanceStorage` there. The skinning and morph bits declare theirs under `pipe` too.
- `globalBitGl.ts`, instanceFetchBitGl, `instanceAccessPluginGl` and the WebGL skinning and morph bits move the twins the same way.
- The engine templates in `MaterialSystemGpu.ts` and `MaterialSystemGl.ts` list `global`, `camera`, `pipe`, `batch`.
- `ENGINE_BIND_GROUPS` in `bitRegistry.ts` gains `pipe`, so `assertBindGroups` names the fix when a mesh template leaves it out.
- One pipe `BindGroup` per view and renderer, on `View3DGlobalData` until step 2. `bindBatchStorage` on both backends and the store rebinds in both `execute` methods write to it.
- `DrawCommandList.replay`, `replayDirect` and `Mesh3DBatcherGl.draw` bind it at 2 and the material at 3, through `PIPE_GROUP` and `MATERIAL_GROUP`.
- `assertStageBindingBudget` counts storage buffers too.

This breaks one public contract. A custom template that draws meshes must list `'pipe'` after `'camera'`. The same change updates the JSDoc of `ShaderBitTemplate` and `ShaderBit`, `src/extras/__docs__/custom-materials.md`, `skills/pixijs-3d/references/custom-shaders.md`, and the mesh templates in the tests, listed under proof.

WebGL parity holds. GLSL has no group numbers. A group is only the `BindGroup` object that holds a slot, and pixi matches slots to uniforms by name, so the move changes which object holds each texture. A shader uses as many texture units as before, and WebGL has no cap on groups. Keep one rule. pixi builds a program's sync function from the first groups it sees, so every `BindGroup` bound as `pipe` must have the same slots.

## 2. Draw pipes

A draw pipe is one source of draws. The mesh draw path becomes the first and only one.

The word is taken. `View3DPipe`, `View3DPipeGpu`, `View3DPipeGl` and `RenderPass.pipe` already mean pixi's render pipe for the view, and they keep their names. The new type is `DrawPipe`. This spec writes "view pipe" for the old meaning.

```ts
/** @internal One bit per mode, as RenderPassBit has one per pass */
const DrawModeBit = { DEPTH: 1 << 0, SHADED: 1 << 1 } as const;

/**
 * What one draw of one pass from one camera needs; the caller makes one and refills it per call
 * @internal
 */
interface PipeDrawOptions {
  /** Picks each pipe's draw data for the pass */
  passBit: number;
  /** One `DrawModeBit`: `DEPTH` for a shadow map, `SHADED` for a forward pass. On the type from step 2 */
  mode: number;
  /** A camera's or a shadow cascade's; its bind group goes at group 1 */
  cameraData: CameraData;
  /** The camera's `cullFrustum`, which a user may have replaced, or the cascade's own */
  cullFrustum: Frustum;
  /** A unique id for the pass that asks: a forward pass, or one shadow cascade. A pipe keys what it keeps per pass by it, such as cull state */
  passUid: number;
  /** `'distance'` sorts back to front from `cameraData.position` every frame */
  sort: 'key' | 'distance';
  /** Whether the pipe may keep draw work between frames */
  cacheable: boolean;
}

/**
 * One source of draws in a view
 * @internal
 */
interface DrawPipe {
  /** `DrawModeBit` values ORed together; arrives in step 3, with the rule that skips a pipe lacking the mode */
  readonly modes: number;

  /** Uploads and rebuilds what changed since last frame; nothing is bound yet */
  update(session: RenderSession): void;

  /** Whether anything is in the pass, hidden or not; cheap, since every pass asks every frame */
  hasDraws(passBit: number): boolean;

  /** Work that must finish before a target is bound, such as a cull compute; may do nothing */
  prepare(options: PipeDrawOptions, session: RenderSession): void;

  /** Draws into the bound target; must not bind a target or end the GPU pass */
  draw(options: PipeDrawOptions, session: RenderSession): void;

  /**
   * How many renderables the pipe draws in the pass, among what is visible
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   */
  renderableCount(passBit: number): number;

  /**
   * Grows `out` to hold what the pipe draws in the pass, in world space; may walk every renderable
   *
   * TODO: goes with shadow auto-fit, its one caller, https://github.com/pixijs/3d/issues/90
   */
  renderableBounds(passBit: number, out: Box): void;

  /** Rebuilds every pass's draw data next frame, since something it bakes was reallocated */
  invalidateDrawCaches(): void;

  /** Re-records what replays and keeps the draw data; one pass's, or every pass's with no bit */
  invalidateBundleCaches(passBit?: number): void;

  /** Frees GPU memory and recorded draws, keeps CPU data; the next `update` rebuilds */
  unload(): void;

  destroy(): void;
}
```

The pass's bit is `passBit` throughout, the name the batcher and `Mesh3D` already use.

`mode` is on `PipeDrawOptions` from step 2. Once the forward files and the shadow loops live in the mesh pipe, it has to tell a shadow draw from a forward draw to pick its `cpuSubmissionLimit` key. So `DrawModeBit` arrives with the pipe, `renderForward` fills `SHADED` and the shadow passes fill `DEPTH`. `DrawPipe.modes` and the rule that skips a pipe wait for step 3.

`renderableCount` and renderableBounds serve the directional light's auto-fit and nothing else. The shadow pass passes the shadow bit to both. Step 2 changes no behaviour there: auto-fit, the 256 rule, its warning and `fitShadowBounds()` all stay. [#90](https://github.com/pixijs/3d/issues/90) tracks removing the two methods, and each carries a TODO that points at it.

`cullFrustum` is a `Frustum`, not its planes. `Mesh3DBatcherGl.draw` takes one. A user can also point a camera's `cullFrustum` at a frustum of their own, so the camera data's frustum is no substitute. WebGPU reads `planesData` from it.

There is no `cull` method. Culling is not a phase in the code. A cached WebGPU pass culls in `prepare` (computeForwardBatchesGpu), an uncached one inside its draw, and WebGL culls while `Mesh3DBatcherGl.draw` compacts its index texture. A separate hook arrives with two-phase occlusion.

Where each method's code comes from:

| Method                            | Today                                                                                                |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- |
| update                            | The mesh half of `updateView3DScene`, the store rebinds and the store growth check in `execute`      |
| hasDraws                          | `ForwardRenderPass.condition` and the shadow pass's `_hasCasters`                                    |
| prepare                           | prepareForwardBatchesGpu, computeForwardBatchesGpu, `ShadowRenderPassGpu.prepare`. Nothing on WebGL. |
| draw                              | renderForwardBatchesGpu, renderForwardBatchesGl, the per-cascade loops of both shadow passes         |
| renderableCount                   | `_countSceneCasters` in `ShadowRenderPassBase`                                                       |
| renderableBounds                  | `_ensureSceneCasterBounds` in `ShadowRenderPassBase`                                                 |
| invalidateBundleCaches, one pass  | The loop in `RenderGraph.ts` that bumps `bundleDirtyId` for a pass whose sampled texture changed     |
| the other invalidates, and unload | The loops over `_meshBatches` in `View3D`                                                            |

Changes:

- The interface goes in `src/core`, with one class per backend in `src/core/gpu` and `src/core/gl`, named `MeshAdaptorGpu` and `MeshAdaptorGl`. They take over the two forward files, the shadow loops and `bindBatchStorage`, and own the pipe `BindGroup` from step 1.
- `View3D._ensureInitialized` fills `view3d._pipes` where it builds the graph. The list holds one renderer's objects, and a view can render on another renderer after an unload. So `View3D.unload` calls `unload` on its pipes, then destroys them and empties the list, and the next render makes new ones.
- The mesh half of the scene update stays in `updateView3DScene.ts`, as updateView3DMeshes. Each mesh pipe's `update` calls it. The batching move of 5 December put it in `MeshPipe.update`.
- `prepareForward` and `renderForward` stay on `View3DPipe` and loop the pipes. Custom passes reach them through `RenderPass.pipe`, three tests spy on `renderForward`, and `GraphDebugSnapshot` reads `_forward` to recognise a forward pass. So ForwardRenderPass, _forward and RenderForwardDescriptor stay as they are, and step 2 breaks nothing public. Each view pipe refills one `PipeDrawOptions` from the descriptor, as _forwardOptions does today. Later the relays went: the pass, renamed `ShadedRenderPass`, keeps its own `PipeDrawOptions` and loops the pipes, as the shadow passes do.
- The shadow passes loop `view3d._pipes` themselves, with one `PipeDrawOptions` refilled per cascade. They keep cascade fitting, slots, `uShadowData`, layer binds, the colour mask and the `uShadowMap` swap.
- The "no meshes" early return in both `execute` methods stays as written. It runs before `updateView3DScene` fills the draw lists, so a check of pass membership can't answer it. A newly attached mesh has no list yet, and an attached batch with no active slot still lets the sky draw.
- The shadow fit asks for the count before the bounds, and skips the walk over every renderable once a large scene's box is frozen. Two methods keep that.
- The render graph's loop over `_meshBatches` becomes `invalidateBundleCaches(pass.bit)` on each pipe.
- Scene membership stays on `View3D`: the scene batch, the batch list, the mesh slots, the skinned and morphed lists, and the bone pit. The mesh pipe reads them. The batching move of 5 December put all but the bone pit in `MeshPipe`, and step 1 of [mesh-pipe-state.md](mesh-pipe-state.md) moved the bone pit too. `Mesh3DBatch`, `DrawList`, `DrawCommandList` and both batchers keep their code. `CullResults` changes in one place: `trim(count)` replaces `remove(batch, index)`.

`view3d._pipes` stays `@internal`, in this step and after it. 4a makes `DrawPipe` public, with docs and an example, and lets a view take pipes through an option.

## 3. Modes

A mode says which targets a draw writes. It does not say how much of the material runs. `RenderPass.level` already says that, and a pass has both.

Modes are bits, as passes are. `DrawModeBit` holds the built-in ones, as `RenderPassBit` does for passes. It arrives in step 2 with `PipeDrawOptions.mode`, since the mesh pipe needs the mode by then. Step 3 adds `DrawPipe.modes`, the rule that skips a pipe, the list of names below and the stub-pipe test.

- `DrawModeBit.DEPTH`, `1 << 0`, writes the depth attachment only. The shadow pass is the one user, at level `'cutout'`.
- `DrawModeBit.SHADED`, `1 << 1`, writes colour and the pass's `attachedOutputs`, and tests or writes depth. `renderForward` asks for it, so every `ForwardRenderPass` does, including a `MeshPass` that draws flat colour at level `'shape'`.

`DrawPipe.modes` is those bits ORed together. A caller skips a pipe when `pipe.modes & mode` is zero. That holds for every call a pass makes: `prepare` and `draw`, and also `hasDraws`, `renderableCount` and `renderableBounds`. So a pipe the pass would skip can't make the pass run, and the shadow fit leaves out a pipe without the depth bit. The mesh pipe sets both bits, so nothing is skipped. The mesh pipe reads the mode for one thing, the `cpuSubmissionLimit` key. Later the view built one list per mode once, `View3D._pipesByMode`, and a pass loops its own list, so no call tests the bit.

Later modes, for ids and a G-buffer, take bits of their own and are not in this step. A registry that gives a custom mode its bit by name, as `passBitRegistry` does for passes, waits for the first custom mode.

"The view carries bias" does not match the code. A depth draw has no bias. `ShadowDataList` writes each cascade's bias and normal bias into `uShadowData` in group 0, and the receiving surface applies them when it samples the map (`shadowBitGpu.ts`). A depth view is a `CameraData`, a cull frustum and a target layer.

"The pipe owns the vertex half" was not a split the code had at this step. The engine template held both stages in one source and the bits filled both. What a second pipe must supply is the set of names the shared bits read. This step wrote that list down next to the template:

- Vertex locals: `position`, `normal`, `tangent`, `uv`, `modelMatrix`, `modelMatrix3`, `worldPosition`, `worldNormal`. WGSL adds `clipPosition`, `inst` and `renderable`, where GLSL writes `gl_Position`.
- Varyings: `vPosition`, `vNormal`, `vUV`, `vMaterialIndex`.

A scene output's bit reads the same names. `velocityBit` reads the clip and world positions. Once #50 is ported it also needs the mesh's previous model matrix, which comes from a bit that reads the mesh store. That bit belongs to the mesh pipe, its buffer goes in the `pipe` group, and the switch that keeps previous rows lives in the mesh pipe's `update`. That is the pass asking for an output and the pipe supplying what it needs. 4b splits the template itself: the vertex stage is a hole that the mesh pipe's vertex bit fills, and the list of names sits on the template as the rule for whatever fills it.

## 4. Opaque phase

Deferred. An early or late phase on the pipe has nothing to read it until a late draw exists, so it lands with Hi-Z. Gap 2 of step 4 is the pipe that needs it.

One thing for that step to settle. The late draw can't be a second `OpaqueRenderPass`. `View3D._ensureInitialized` throws when two passes without a camera share a bit, and `passByBit` keeps one owner per bit.

## 5. What stays

- `Pass3D` with its five stages and `build(graph, ctx)`, `MeshPass`, `PostEffect`, `createDefaultGraph3D` and the `graph` option.
- `RenderPass` with `name`, `descriptor`, `level`, `camera` and `attachedOutputs`. `ForwardRenderPass` stays public and constructible.
- `RenderPass.pipe`, with `prepareForward` and `renderForward` on it.
- A material's `passes` option, `enablePass`, and `Mesh3D.enablePass`.
- `SceneOutput` and `requiredOutputs`.
- `RenderSession.globalBindGroup`, which custom passes set at group 0.

## Steps

Each step is one PR, compared with its pinned parent commit. The same PR updates `docs/architecture.md`.

0. The combined scene, in its own PR, before any binding moves. See the new tests.
1. Bind groups, as `breaking:`. Section 1.
2. Draw pipes, as `chore:`. Section 2. No shader changes and no public change. It brings `DrawModeBit` and `PipeDrawOptions.mode`.
3. Modes, as `chore:`. Section 3. It brings `DrawPipe.modes` and the rule that skips a pipe.
4. A second pipe, in five parts, 4a to 4e, each its own PR. See "Step 4: a second pipe" below. 4a is held to the no-change proof, 4b keeps it if it can, and the parts from 4c on are outside it.

No step waits for PRs #50 to #54. They move onto the refactor after 4c.

## After 4c: PRs #50 to #54

The refactor lands first, up to 4c. #50 to #54 move onto it afterwards, once they are reviewed. 4b splits the engine template before they move, so a line one of them adds to the template's vertex stage goes into the mesh's vertex bit by then. All five branch from `8dab2a21`, ten commits behind `main`, and conflict with `main` already.

| PR  | What                        | What it needs on the refactor                                                                                                         |
| --- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| #50 | Velocity per mesh           | A port. Step 1 moves the bindings it adds. Step 2 moves the two forward files into the mesh pipe and splits the scene update it edits |
| #51 | Skin and morph velocity     | A port on top of #50. It adds no buffer                                                                                               |
| #52 | Camera history              | A rebase. It conflicts in `docs/architecture.md` only                                                                                 |
| #53 | Reprojection velocity       | A rebase, in the same one file                                                                                                        |
| #54 | A mesh index in vertex code | A rebase. One line in the WGSL template, one in instanceFetchBitGl, and the custom materials guide                                    |

Order:

1. Port #50 onto the mesh pipe. Its previous-store buffer, and the WebGL texture that twins it, go in the `pipe` group, set where the mesh pipe binds a batch's storage. The switch that keeps previous rows lives in the mesh pipe's `update`. Its store code carries over as written.
2. Port #51 on top of #50. Previous bones are a second range in the bone pit and previous weights a second half of each morph slot.
3. Rebase #52, #53 and #54. #54 adds a mesh index to the vertex locals of section 3.

The cost to those branches is that #50 and #51 become a port by hand, not a rebase, since the files that hold their wiring have moved, while #52, #53 and #54 keep the small conflicts they have today.

After #50 the worst mesh shader holds 7 of 8 vertex storage buffers, which the budget test from step 1 guards.

## Step 4: a second pipe

Steps 1 to 3 leave one pipe behind an interface that only that pipe has tested. Step 4 adds a real second pipe and fixes what it shows. Grass comes first. It is GPU-driven, draws indirect and has no meshes, so it shares nothing with the mesh pipe but the interface. Meshlets come later.

It lands in five parts, each its own PR. In every scene without grass, the mesh pipe's pixels, shader sources and draw submissions still match their parent.

- **4a, a pipe from outside.** `DrawPipe` becomes public with the types its methods take, a view takes pipes through its `pipes` option, fixed at construction, and the "no meshes" early return in both `execute` methods is revisited. The camera's bind group is public too, so a pipe's shader draws each camera of a frame from that camera. Nothing changes on screen, so it is held to the no-change proof.
- **4b, split the engine template.** It starts with a public `compileViewShader` on the renderer's material system, `renderer.material3d`: a pipe compiles a template of its own through the engine's compiler, which adds the `global` and `camera` bind groups, so its code reads the camera and declares none of it. Then the template's vertex stage becomes a hole, `{{vertexSource}}` in WGSL and `{{source}}` in the GLSL vertex template, and a mesh vertex bit per backend, `meshPipeVertexBitGpu` and meshPipeVertexBitGl, fills it with the vertex code the template held. The pipe that draws supplies the bits: the mesh draw path passes its stores bit and its vertex bit, and a second pipe fills the hole with its own through renderer.material3d.compileMeshShader, now `compilePassShader`, which compiles a material's pass shader with the pipe's bits in place of the mesh's. The material system compiles without a mesh: the mesh pipe picks each mesh's position, morph and skinning bits, and describes its attributes in a `MaterialShaderInputs`, which a second pipe can pass too. The skinning and morph bits require the mesh's bit. It keeps the no-change proof if it can: every mesh shader source matches its parent byte for byte. Later the template took its vertex `main` back, with a `fetch` slot at the top that a pipe's bit fills, and the hole went.
- **4c, the grass pipe.** GPU-driven, with indirect draws. It brings gap 1 below, cull state per pipe. It is outside the no-change proof, since it adds something to draw.
- **4d, a guide for pipe authors.** In `src/__docs__/concepts`, on pipes, bits and the render graph, with grass as the worked example. It points at the benchy skill for the pixel check and the perf check.
- **4e, a minimal compute hook.** A pipe can run its own compute pass each frame, before the render submit, with the smallest public change. If a pipe can already do that safely with the device today, 4e is only a doc and an example. A formal compute system on top of the hook, with a job queue and shared resources, is a follow-up. So is shared GPU culling as one user of that system, for any pipe's bounds buffer.

Three gaps are known already. Gap 1 lands with 4c. Gaps 2 and 3 stay listed until a pipe needs them, and none is designed here.

1. **Cull state per pipe.** `PipeDrawOptions.cullResults` is a `CullResults`, which is the mesh pipe's type. It holds `CullResult`s by `Mesh3DBatch`, and the caller owns it: a forward pass keeps one, and a light keeps one for its cascades. A pipe with no batches can't use it. Another pipe needs a slot of its own, such as state it keeps itself and keys by `cameraData` and cullIndex. Whatever holds that state must free it when the pass or the light goes, as `ForwardRenderPass.destroy` and releaseShadowCascades free a `CullResults` today. A GPU-driven grass pipe culls per camera, so it meets this gap first. 4c closes it in the pipe: `GrassPipe` keeps its cull state itself, keyed by `PipeDrawOptions.cameraData`, which is the same object from frame to frame for one camera or one cascade, and frees what no camera has drawn with for 120 frames. The mesh pipe later did the same: its WebGPU half keeps its cull results by `PipeDrawOptions.passUid`, and cullResults and cullIndex left `PipeDrawOptions` (step 9 of `mesh-pipe-state.md`). Later `DrawPipe.releasePass` replaced the 120 frames for both pipes, and grass keyed its cull by `passUid` too.
2. **Occlusion culling for meshlets.** It needs two things the interface lacks. One is an input: last frame's depth pyramid. That is a graph texture, and a pipe is not a pass, so it can't declare the read itself. The other is two-phase culling. The pipe draws what was visible last frame, the pyramid is rebuilt from that depth, then the pipe tests the rest and draws what turned visible. So the graph calls the pipe twice in one pass. This is the early and late opaque draw of section 4, and the `cull` method section 2 leaves out.
3. **Transparent order across pipes.** Today a `'distance'` pass sorts inside each batch and draws the batches in list order, so two batches never sort against each other. With several pipes, each pipe would draw all its blended items before the next pipe starts. Sorting them together takes one transparent queue per pass, which every pipe adds its items to and the pass sorts and replays. It matters once a second pipe draws blended surfaces. Grass drawn as a cutout doesn't need it. Until then it is a known limit and is not to be built: transparent draws sort only inside each pipe, so draws from different pipes do not interleave.

One more thing to settle, once a pipe needs it. `renderableCount` and renderableBounds exist only for the directional light's auto-fit. Both are optional, and a pipe that casts no shadows leaves them out. The 256 rule behind the count stands for the cost of walking every mesh, which a grass pipe doesn't have. [#90](https://github.com/pixijs/3d/issues/90) has the options.

Already waiting for the second pipe elsewhere in this spec:

- Splitting the engine template into a pipe's vertex half and a shared fragment half. Section 3. It is 4b.
- Making `DrawPipe` public and letting a view take pipes from outside. Section 2. It is 4a.
- The "no meshes" early return in both `execute` methods. Section 2. It is 4a. It went on 7 December: a view with no meshes runs its frame, and its background draws.

## Proof that nothing changed

Steps 1 to 3 and 4a are held to this. The rest of step 4 is not, beyond what its own section says. On each of the four:

- `npm test` passes, and so does CI. CI draws both backends, since `tests/test-utils.ts` asserts the renderer each case got. The 341 scene files give 302 WebGPU and 282 WebGL cases after skips. The PR changes no file under `tests/snapshots` and raises no `pixelMatch`.
- The tests CI skips pass locally. They are the shadow suites that check `isCI`, under `src/core/render-passes/shadow`, and `shadow-config.test.ts`.
- CPU frame time does not regress. See the performance gate below.

Performance gate, on each of the four, measured with the `benchy` skill against the step's parent:

- Scene. `batches.bench.ts` gains a variant, `b1024-shadows`: its 1024 batches, with every slot also in the shadow pass and the sun casting four cascades. Each batch then draws in the opaque pass and in every cascade, one draw command each time, so per-batch and per-draw code both scale with it. No bench has many batches with shadows on today. The variant lands with the combined scene.
- Run. `benchy batches --variant b1024-shadows --against <parent>`, once with `--backend webgpu` and once with `--backend webgl2`, at the default 8 blocks. Run it with `--aa` first, in the same sitting, and expect `neutral`.
- Read. The verdict rests on `cpu.render`, where the engine's per-batch work is. Read `cpu.frame` beside it, in the verdict's secondary metrics.
- Pass. `faster`, or `neutral` with a resolution under the 5 % minimum delta, on both backends and both metrics, with the bench's strict pixel gate passed. `slower`, `unstable` and "could not tell" are not a pass, so add blocks or quieten the machine. A `gpu-bound` warning means the time read is the GPU's queue, and that run doesn't count.
- Also read `transparency.bench.ts`, variant `blend`, on WebGPU. Its pass replays every draw command each frame, where a cached pass replays a bundle.

Where each step touches that code:

- Step 1, per batch. `bindBatchStorage` writes its three slots to the pipe group, not group 0, for every batch of every pass and cascade.
- Step 1, per draw. Each command sets one more group. WebGPU pays that when it records a bundle and on each tail or uncached replay. WebGL pays it on every draw, since `Mesh3DBatcherGl.draw` syncs the shader's groups per command.
- Step 2, per pass. One loop over `view3d._pipes` in each `prepareForward` and `renderForward` call and for each shadow cascade. The per-batch loops move without change.
- Step 3, per pass. One `pipe.modes & mode` test per pipe. Later none: the view builds one list per mode once, at construction.

Three one-off comparisons with the parent commit, on one machine, not committed:

- Pixels. The suite can't prove an exact match. Five scenes set their own tolerance, and `compare-command.mts` gives pixelmatch a colour threshold of 0.1. So render every case on the parent and on the step, decode both images, and require the same size and the same RGBA bytes. Run the parent against itself first to find the cases that are noisy anyway.
- Shader sources. Capture both compile paths. `compileShader` fills `_shaderCache`. `compileViewShader`, which the sky and the fullscreen effects use, caches nothing. Step 1 differs from its parent in three known ways: the six move to the `pipe` group, the material's declarations move from group 2 to 3, and sky and effect shaders lose five declarations. Review that diff once and accept it. Steps 2 and 3 must match their parent byte for byte.
- Draw submissions. Count draws per pass and per cascade as the GPU receives them, including the draws inside a bundle each time it replays. `drawCallCount` in `GraphDebugSnapshot` won't do, since it counts a retained command once however many cascades replay it.

Existing tests that cover what moves and must stay green as written:

- Layout and compile: `bindingParity.test.ts`, `bindingVisibility.test.ts`, `bitRegistry.test.ts`, `compileWgslSource.test.ts`, `materialTextureAccess.test.ts`, `materialTextureBudget.test.ts`, `uniformBlockGroups.test.ts`.
- Draw path: `drawListEquivalence.test.ts`, `drawListBundles.test.ts`, `drawListMembership.test.ts`, `cpuSubmission.test.ts`, `gpuCullMin.test.ts`, `transparentCullOrder.test.ts`, `weave.test.ts`, `mergedRun.test.ts`, `cameraPerPass.test.ts`, `shadowPassLevel.test.ts`, `instanceIndexCompactionGate.test.ts`.
- Plug-in points: `createDefaultGraph3D.stages.test.ts`, `View3D.customGraph.test.ts`, `PortalPass.test.ts`, `cameraRenderTexture.test.ts`, `opaqueCopyAfterCameraPass.test.ts`, `passExtraBits.test.ts`, `perMaterialPassShader.test.ts`, `sceneOutputs.test.ts`, `velocityOutput.test.ts`.
- Lifetime: `sceneUnload.test.ts`, `View3D.destroy.test.ts`, `releaseShadow.test.ts` (releaseShadowCascades.test.ts until 12 December, when the function became the shadow pass's own).

Tests step 1 edits. Each keeps its check:

- `globalUniformBlockGl.test.ts` lists six slot names that move.
- `shadowCascadeBonePitRebind.test.ts` and `shadowMapSlotGl.test.ts` read the bone slot from the global group.
- `BatchedMesh3D.instanceData.test.ts` reads the instance store from the global group, and has a mesh template that must list `'pipe'`.
- `passLevel.test.ts` and `tests/scenes/helpers/engineTemplateCopy.ts` have mesh templates that must list `'pipe'`. `portalBit.test.ts` needs no edit, since it compiles without the mesh path.

Tests step 2 edits. Step 1 leaves the pipe `BindGroup` on `View3DGlobalData`, and six tests read it from there. Step 2 moves it onto the mesh pipe and points them at it. Each keeps its check:

- `rendererGc.test.ts` and `view3DUnload.test.ts`, for its release and rebuild.
- `globalUniformBlockGl.test.ts`, `shadowMapSlotGl.test.ts`, `shadowCascadeBonePitRebind.test.ts` and `BatchedMesh3D.instanceData.test.ts`, for its slots.

New tests:

- The combined scene, landed before step 1 with its references on both backends. CI rejects a missing reference and the gate forbids adding one, so it can't arrive with the move. It holds every reader of the pipe group in one frame, as separate meshes, since a batch slot can't be skinned or morphed: a skinned mesh, a morphed mesh and a `BatchedMesh3D` with instance data, under a light that casts shadows. It renders twice with motion between and shows `velocityOutput` through `VelocityViewer`, so the velocity pixels are in the image.
- Storage budget, beside `materialTextureBudget.test.ts`. A shader with eight vertex storage buffers compiles. A ninth throws before WebGPU sees the layout.
- A sky shader and a fullscreen effect declare no storage buffer.
- A mesh template without `'pipe'` throws from `assertBindGroups`, in `bitRegistry.test.ts`.
- The pipe `BindGroup` is released on unload and destroy, in `view3DUnload.test.ts` and `rendererGc.test.ts`.
- A caller skips a pipe that lacks its mode bit, in `drawPipeModes.test.ts`. A stub pipe with only the shaded bit gets no call from the shadow pass, whether for `hasDraws`, a draw, the count or the bounds. One with only the depth bit gets none from a forward pass.

## Where the code disagreed with the agreed design

1. Pipe at group 2, material at 3. The material group is optional per draw, so it goes last.
2. The group names stay `global`, `camera`, `batch`. Only `pipe` is new.
3. `globalBitGpu` declares five storage buffers, not six. `instanceAccessPlugin` declares `uInstanceStorage`, and only in shaders that read it.
4. Moving groups frees no storage budget. Dropping the declarations from the global bit does.
5. Group 0 is rewritten per batch today. The move is what stops that.
6. "Pipe" already names the view pipe. The new type is `DrawPipe`, and the view pipe keeps its name.
7. The contract is `prepare` and `draw`. A `cull` phase does not exist on either backend.
8. Forward passes already go through `View3DPipe`, and custom passes and tests use that path. It stays, and loops the pipes. The shadow passes are the ones that call the batcher directly.
9. A mode is a target contract, held as a bit. `level` stays beside it.
10. A depth view carries no bias. Bias lives in `uShadowData` and the receiver applies it.
11. The vertex and fragment halves share one template. This step lists the shared names and leaves the split for 4b.
12. `view3d._pipes` is internal for now.
13. The opaque phase waits for a late draw. That draw can't be a second pass on the opaque bit.
14. The mesh pipe needs the mode in step 2, not step 3. It has to tell a shadow draw from a forward draw to pick its `cpuSubmissionLimit` key, so `DrawModeBit` and `PipeDrawOptions.mode` arrive with the pipe.
15. The mesh draw path has a fifth place. `RenderGraph.ts` re-records one pass's bundles when a texture the pass samples changes, so `invalidateBundleCaches` takes an optional pass bit.

## Open question

Does a layout with a hole at group 2 work on every target browser? Only worth an answer if material at 2 matters to someone.
