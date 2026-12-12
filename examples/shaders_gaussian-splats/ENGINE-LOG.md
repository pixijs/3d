# Gaussian splats: engine log

What this example wished the engine had, what it worked round, and what it expects the engine to change. Started with the design on 8 December 2026, against `gpu-driven-grass-pipe` at `269e5a66`. The plan is in [DESIGN.md](DESIGN.md). On 12 December the example merged that branch again, at `be7efce9`, and moved to its pipe API: entries 9, 11 and 15 are lifted, and entry 2 has the hook it asked for, not yet used.

Every entry so far is an expectation from reading the code. Nothing has run. The build sets each entry's status to one of these and adds what the design missed:

- expected: written at design time, not yet met in code
- hit: the build met it, and the entry says what it cost
- wrong: the build did not meet it, and the entry says why
- lifted: an engine change removed it

Each entry has a kind:

- engine change: the example can't do the right thing until the engine changes
- wish: the example works, with more code or a worse result than it should need
- workaround: a small thing the example does by hand
- nothing needed: checked, and the engine already covers it

## Summary

| No. | Entry                                                   | Kind           | Weight |
| --- | ------------------------------------------------------- | -------------- | ------ |
| 1   | Blended draws from two pipes can't sort together        | engine change  | high   |
| 2   | A pipe can't choose its target's samples or size        | wish           | high   |
| 3   | A pipe can't tell what colour space its pass wants      | wish           | medium |
| 4   | Compute is raw WebGPU, with a submit of its own         | wish           | medium |
| 5   | Two data paths, one a backend                           | wish           | medium |
| 6   | No timing and no counts for a pipe                      | wish           | medium |
| 7   | The frame size in the camera block isn't offered        | wish           | small  |
| 8   | Fog in a view shader is written by hand                 | wish           | small  |
| 9   | State per camera needs a hand-made idle map             | wish           | small  |
| 10  | A pipe polls its nodes for changes                      | workaround     | small  |
| 11  | A node of your own takes its pipe id after construction | workaround     | small  |
| 12  | The pass check is written twice                         | workaround     | small  |
| 13  | A bench can't add a pipe to a view that exists          | workaround     | small  |
| 14  | Glass, depth effects and shadows don't see the splats   | nothing needed | none   |
| 15  | Resource users                                          | nothing needed | none   |
| 16  | The draw itself                                         | nothing needed | none   |
| 17  | pixi binds a lone vertex attribute by layout, not name  | workaround     | small  |

## 1. Blended draws from two pipes can't sort together

Kind: engine change. Status: expected.

The transparent pass calls every pipe in list order, the mesh pipe first: the loop in `renderForward`, `src/core/gpu/View3DPipeGpu.ts`, line 117, and its twin in `src/core/gl/View3DPipeGl.ts`. So every blended mesh draws before every splat, whatever their depths. A glass pane in front of the tree gets the tree's petals painted over it.

`PipeDrawOptions.sort` asks each pipe to sort its own draws, back to front in a blended pass, and nothing more. `docs/specs/pipes.md` lists this as gap 3, line 283, to be built "once a second pipe draws blended surfaces". This is that pipe.

What the example does: it has no blended mesh. The README says a blended mesh won't sort against the cloud.

What would lift it: the spec's own answer is one transparent queue a pass, which every pipe adds items to and the pass sorts and replays. For splats an item would be a whole cloud, so a mesh sorts against the cloud's centre, not against single splats. That is the usual trade and it is good enough for a mesh in front of or behind a cloud. A mesh inside a cloud needs the splats to write depth, which they can't.

A smaller first step: let a pipe say where in the pass it draws, before or after the meshes. It would not fix the order, but a scene could pick the less wrong one.

## 2. A pipe can't choose its target's samples or size

Kind: wish. Status: expected.

A pipe draws into whatever the pass bound. `DrawPipe.draw` says it "must not bind another target or end the GPU pass", `src/core/DrawPipe.ts`, line 181. Splats are bound by fill: many layers of blending on every pixel. Two things every splat renderer reaches for are closed here:

- Drawing single-sample while the meshes keep their antialiasing. With the canvas's `antialias` on, the scene target has four samples, and each blended splat pays for all four. Splats have soft edges and gain nothing.
- Drawing at half size into a target of its own and compositing it over the scene with the scene's depth.

A pipe is not a pass and can't declare a graph texture. The spec says the same about a pipe reading the depth pyramid, gap 2 in `docs/specs/pipes.md`.

What the example does: it measures the frame with `antialias` on and off and picks one for the whole page.

What would lift it: a way for a pipe to bring a pass of its own, or to ask the graph for a texture it draws into and a step that composites it. Not tried: a custom `Pass3D` that calls into the pipe might already do it from outside, and the build should say if it looks possible.

Since the merge: `DrawPipe.passes` lets a pipe bring passes of its own, which the view adds to its graph, `src/core/DrawPipe.ts`. That is the first half of the lift. This example doesn't use it yet.

## 3. A pipe can't tell what colour space its pass wants

Kind: wish. Status: expected.

Splat colours are display values. In a plain view the pass takes display values and the pipe writes them as they are. Once the view has a `'beforeToneMapping'` effect the scene is linear, and the same shader draws too bright. `docs/specs/pipes-TODO.md` measured this for the grid pipe, line 126.

Nothing public tells a pipe which case it is in. `RenderGraph.sceneIsLinear` is on the graph, `src/core/render-graph/RenderGraph.ts`, line 240, and the view's `_toneMappingBit` is internal, `src/scene/View3D.ts`, line 701. `onShaderSettingsChanged` fires when it changes but carries no value.

What the example does: its view has no such effect, and the README says the pipe writes display colour.

What would lift it: a field on `RenderSession` that says the scene is linear, or a bit a view shader can end with that does what the engine's own shaders do. `decodeToLinearBit` and `srgbEncodeBit` are already exported, so the missing part is only knowing which to use.

One more thing for splats, which no flag fixes: captures are trained to blend in display space. In a linear scene the blend itself is different, and a capture looks slightly wrong even with its colours converted.

## 4. Compute is raw WebGPU, with a submit of its own

Kind: wish. Status: hit.

Build: as predicted, and about 90 lines of plumbing round 100 lines of WGSL. `buildSortPipelines` in `splatSort.ts` writes the bind group layout by hand and builds six pipelines from one module. `SplatSortStateGpu.ts` makes a raw bind group of seven buffers per pass; two of them are pixi `Buffer`s with `autoGarbageCollect` off, and the other five are raw buffers it destroys itself. `SplatAdaptorGpu.prepare` makes an encoder, a compute pass and a submit per pass per frame, and skips all three when neither the camera nor the cloud moved. Nothing surprised; the guide's section was enough.

The guide's section "A compute pass of your own" in `src/__docs__/concepts/pipes.md` is accurate and enough to build on. What it costs a pipe that does more than one dispatch:

- Pipelines, an explicit bind group layout and bind groups, all by hand on `renderer.gpu.device`.
- A raw bind group goes stale when pixi gives a `Buffer` a new GPU copy. Grass checks three buffers before every cull, `computeBindGroup` in `src/extras/grass/GrassCullStateGpu.ts`, line 60. The design sidesteps it by setting `autoGarbageCollect` to false on the two pixi buffers the sort binds, and keeping the rest as raw GPU buffers.
- One extra `queue.submit` a camera a frame. `docs/specs/pipes-TODO.md` measured grass's at about 37 µs, line 290, and line 303 leaves it until a compute hook exists.
- Raw GPU buffers the pipe must destroy itself in `unload`.

What the example does: all of the above, about 60 lines.

What would lift it: the follow-up the spec already lists, a compute system on top of the hook. The sort is a second user with a different shape from grass's cull: seven dispatches in one pass over shared buffers. Two smaller things would already help. One is a way to record compute into the frame's own encoder before the first render pass, which saves the submit. The other is a helper that keeps a raw bind group in step with pixi buffers.

## 5. Two data paths, one a backend

Kind: wish. Status: hit.

Build: `SplatAdaptorGl.ts` is 173 lines, and the GLSL twin of the vertex and fragment stages in `splatBits.ts` about 70: the integer textures, a texel fetch for each read, the half floats unpacked by hand and the colour's bytes shifted out. The CPU sort reads the same `fillSortParams` as the GPU and is a single stable counting sort over the 16-bit keys. Both backends draw the same picture to within 1.2% of pixels, by at most 13 steps of 255, at 300,000 splats. On the host, a WebGL frame with a fresh sort of 300,000 splats took about 3.8 ms.

WebGL has no storage buffers, so the splat data and the sorted order are a storage buffer each on WebGPU and a texture each on WebGL, with a second vertex stage that reads them by texel. Grass does the same, `src/extras/grass/GrassAdaptorGpu.ts` against `src/extras/grass/GrassAdaptorGl.ts`, and so do the engine's own mesh stores.

What the example does: one packer writes the same 32 bytes for both, then each backend wraps them its own way. The projection maths is written twice, in WGSL and GLSL.

What would lift it: a public store type that is a storage buffer on WebGPU and a texture on WebGL, with a read function the shader compiler writes for each, as the engine does for its own stores. Then a pipe's bit reads `splat(index)` in both languages. Sharing the maths between the languages is a larger question and not one this example can answer.

## 6. No timing and no counts for a pipe

Kind: wish. Status: hit.

Build: the drawn count is a copy out of the draw arguments every thirtieth sort, a 4-byte mapped buffer, a promise and a guard for a state freed while the read is on its way, `copyCount` and `readCount` in `SplatSortStateGpu.ts`, about 25 lines. Checking the sort itself took more: the sort's buffers need `COPY_SRC` to be read back, which the example's own buffers don't carry, so step 6's check against JavaScript added the flag for the check and took it out again. The check found the order equal to a stable sort of the GPU's keys at every budget, and the keys equal to JavaScript's in float32 but for a step of 1 in about one splat in a thousand.

A performance story needs numbers, and a pipe can get few of them:

- No GPU timing of its own compute pass. That needs the `timestamp-query` feature, and pixi's device request asks for a fixed list that leaves it out: `GpuDeviceSystem` in pixi.js 8.23.0. An app can't add a feature.
- The drawn count lives on the GPU, in the indirect draw's arguments. Reading it takes a copy, a mapped buffer and a promise, by hand.
- `DrawPipe.drawCallCount` is the only number a pipe reports, `src/core/DrawPipe.ts`, line 227.

What the example does: it reads the count back every thirtieth sort for the pane, and times whole frames with benchy, with the sort on and off.

What would lift it: the stats call per pipe that `docs/specs/pipes-TODO.md` lists, line 472, with room for a pipe's own numbers. And a way to ask pixi for an optional device feature. That second one is a pixi change, not a pixi 3D one.

## 7. The frame size in the camera block isn't offered

Kind: wish. Status: hit.

Build: `splatBits.ts` reads `camera.uFrameSize` in both languages, with a comment in its header that says why it is safe. It cost the comment. Since the design, `CameraData.frameSize` has gained a line saying the engine's `ribbonBit` reads it, `src/core/CameraData.ts`, line 130, so the engine already leans on it from a bit; the docs on `bindGroup`, line 88, still say the rest of the block is the engine's.

A splat's footprint is worked out in pixels, so the vertex stage needs the target's size. The camera block has it, `uFrameSize` in `src/core/shader/bits/cameraBit.ts`, line 18, and a view shader can read it with no declaration. But the docs on `CameraData.bindGroup` give a pipe the first four fields and say the rest "are for the engine's own shaders", `src/core/CameraData.ts`, line 88. The field `CameraData.frameSize` carries no `@internal` tag either way, line 130.

A uniform of the pipe's own would be wrong on WebGPU for the reason the guide gives for matrices: every camera of the frame would read the last size written.

What the example does: it reads `camera.uFrameSize` and says so in a comment.

What would lift it: document it as the fifth public field. Say that it is in logical pixels. The 0.3 pixel floor under each splat is meant in real pixels, so exact work also needs the target's resolution, and that isn't in the block.

## 8. Fog in a view shader is written by hand

Kind: wish. Status: hit.

Build: three lines in each language, `splatBits.ts`, and two things the design didn't see:

- The view writes `uFogParams` and `uFogColor` only while it has fog, `src/core/gpu/View3DPipeGpu.ts`, line 390, and `src/core/gl/View3DPipeGl.ts`, line 335. A view that never had fog leaves them at 0, where linear fog's `smoothstep(0, 0, d)` fogs everything. The splats test the far distance before they fog; benchy's stage, which has no fog, is where it would have shown. A view whose fog is taken away keeps the old values, so the splats stay fogged while the meshes clear. The example never takes its fog away.
- `uFogColor` is linear light times the exposure, so the mix is done in linear light and the result encoded again, per splat in the vertex stage.

The theme stage has linear fog. The engine's fog bits fill slots of the engine's own template, such as `src/core/shader/bits/fog/linearFogBit.ts`, so a view shader with a template of its own can't list one. It reads `global.uFogParams` and `global.uFogColor` itself. It also can't tell which of the three fog kinds the view has, or whether it has any.

What the example does: three lines of linear fog, which is right only because the stage's fog is linear.

What would lift it: a fog function the compiler gives a view shader, picked by the view, so one call with a colour and a depth is right for any view. This goes with entry 3: both are the engine's last steps on a colour, and a view shader has neither.

## 9. State per camera needs a hand-made idle map

Kind: wish. Status: lifted.

Build, before the merge: 12 lines. The sort's outputs were per camera, keyed by the pass's camera data, and the pipe heard nothing when a camera went away. So the adaptor stamped each state with a frame in `prepare` and freed it after 120 idle frames in `update`. The engine's own tool for this, IdleFreeMap, was internal. Checked with a second camera drawing into a render texture: two states, then one, 120 frames after its pass was taken away.

Lifted by the merge. Each pass has a `passUid`, the same every frame, and a pass that goes calls `DrawPipe.releasePass` with it, `src/core/DrawPipe.ts`. `SplatAdaptorGpu.ts` keeps each pass's sort by `passUid` and frees it in `releasePass`, as `src/extras/grass/GrassAdaptorGpu.ts` does. The frame counter and the idle map are gone, and so is IdleFreeMap from the engine. Two passes from one camera now get a sort each, which is also right.

## 10. A pipe polls its nodes for changes

Kind: workaround. Status: expected.

`attach` and `detach` are all a pipe hears about a node. To know the cloud moved, the pipe compares its `worldTransform` with a copy each frame. The counter that would make that one compare, `_worldTransformId`, is internal, `src/scene/Container3D.ts`, line 517. The mesh pipe has its own update queue, which `docs/architecture.md` says a pipe from outside doesn't get.

What the example does: compares 16 numbers a cloud a frame, and gives the node a counter of its own for its budget and scale.

What would lift it: nothing needed at this size. A pipe with thousands of nodes would want the queue, or a public change counter on the node.

## 11. A node of your own takes its pipe id after construction

Kind: workaround. Status: lifted.

Build, before the merge: `GaussianSplats3D.ts` set `renderPipeId` as the last line of its constructor, after `super`, because the option was on meshes only. It cost one line and one comment.

Lifted by the merge. `renderPipeId` is an option on `Container3DOptions` and read-only after, `src/scene/Container3D.ts`, so the cloud passes it to `super`. As this entry warned, the view then hands the node to the pipe's `attach` inside `super` when the options give a `parent` in a view's scene, before the subclass has set its own fields. That is harmless here, since `attach` only keeps the node and the pipe reads it from its next `update`. The pipes guide doesn't say it yet, and a pipe that reads its node in `attach` would meet it.

`attach` still takes a `Container3D`, `src/core/DrawPipe.ts`, so the pipe casts to its own node class.

## 12. The pass check is written twice

Kind: workaround. Status: hit.

Build: `GaussianSplatPipe.ts` checks for `RenderPassBit.TRANSPARENT` in `hasDraws`, `prepare` and `draw`. It cost two one-line returns.

Every forward pass calls `draw` and `prepare` whatever `hasDraws` answered, so the pipe checks for the transparent pass in all three. `docs/specs/pipes-TODO.md` already lists it, line 125.

What the example does: three one-line checks.

What would lift it: let a pipe name its passes once, as a mask beside `modes`.

## 13. A bench can't add a pipe to a view that exists

Kind: workaround. Status: expected.

A view takes pipes only when it is made. A bench's stage makes its view, so the splat bench pushes the pipe into the view's list as `bench/grass.bench.ts` does. `docs/specs/pipes-TODO.md` has it open for review, line 390. The example itself is fine: it makes its pipe first and passes it in.

## 14. Glass, depth effects and shadows don't see the splats

Kind: nothing needed. Status: expected.

- The opaque copy is taken before the transparent pass, `src/scene/utils/createDefaultGraph3D.ts`, lines 194 to 198, so a transmissive mesh doesn't refract the splats. The same is true of any blended mesh.
- The splats write no depth, so depth of field, ambient occlusion and anything else that reads depth pass over them.
- The pipe could cast shadows through `DrawModeBit.DEPTH` with a cut-out disc for each splat. The API allows it. The example doesn't, and draws the tree's shadow as splats.

These follow from blending. No engine change is asked for.

## 15. Resource users

Kind: nothing needed. Status: lifted.

Before the merge, a material and a geometry told what draws them when they change through an internal list, which a pipe from outside couldn't join. The splat pipe draws no material and no `Geometry3D`, so it missed nothing. Its own data lives on its node, which it polls, as in entry 10.

Since the merge, the list is public: `material.users` takes a `MaterialUser` and `geometry.users` a `GeometryUser`, and the pipes guide shows a pipe joining both. A pipe that draws a material through `compilePassShader` adds itself there. The splat pipe still draws neither.

## 16. The draw itself

Kind: nothing needed. Status: hit.

Build: `renderer.encoder.drawIndirect` drew from a raw `GPUBuffer` of arguments that a compute pass filled, with the indexed square, and the drawn count fell to 0 as the tree left the view. The instance index reached the vertex stage as a second parameter. On WebGL, pixi uploaded the `rgba32uint` and `r32uint` textures from `BufferImageSource` and bound them as `texture_2d<u32>` with no help.

Checked by reading, to confirm in the build:

- `renderer.encoder.drawIndirect` takes a raw GPU buffer and an indexed geometry. It is pixi's, and grass already uses it.
- A view shader's template is the pipe's own text, so its vertex entry point takes the instance index as a second parameter with no help from the compiler.
- A bit declares a storage buffer of a struct with `storage<...>` and `structs`, and tags it for one stage.
- A view that attaches scene outputs gives the transparent pass more than one colour target. Pixi masks off the targets a shader doesn't write, so a pipe that writes colour alone still draws.
- `renderPipeId` routing, `init`, `unload` and the one-view rule all fit as they are.
- Both integer texture formats the WebGL path needs are in pixi's WebGL format tables.

## 17. pixi binds a lone vertex attribute by layout, not name

Kind: workaround. Status: hit. Found in step 4; not predicted.

The first frame threw `Cannot read properties of undefined (reading 'buffer')` in pixi's `GpuEncoderSystem.setGeometry`. `PipelineSystem.getBufferNamesToBind` (pixi.js 8.23.0, lib/rendering/renderers/gpu/pipeline/PipelineSystem.mjs, line 322) caches which attribute to bind to each vertex buffer under a key made of the geometry's layout (offset, format, stride, instancing) and the program's attribute locations. Attribute names aren't in the key. So the splat square, one `float32x2` at location 0 named `aCorner`, got the cached answer for an earlier geometry of the same shape, which was named `aPosition`, and pixi looked up `geometry.attributes.aPosition`.

What the example does: names the corner `aPosition`, with a comment saying why, `GaussianSplatPipe.ts`. That only works because the first geometry of that shape is named `aPosition`. Any pipe whose geometry matches the layout of an earlier one under other names meets this. It cost about 15 minutes to find.

What would lift it: a pixi fix, putting the attribute names in the key or keying the cache by geometry and program objects. That is upstream. Nothing in pixi 3D can lift it, but the pipes guide could say to name a lone position attribute `aPosition`.

## How to add an entry

Copy this and fill it in. Keep file references as a path and a line.

```md
## 18. One line that says what was missing

Kind: engine change, wish, workaround or nothing needed. Status: hit.

What happened, and where in the engine: a path and a line.

What the example does: the code it took.

What would lift it: the smallest engine change that would.
```
