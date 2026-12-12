# Meshlets

A draw pipe of your own that takes over drawing for the nodes you hand it. Eleven rings of 529 carved clay stones, 25.8
million triangles at full detail, are ordinary `Mesh3D`s made with `renderPipeId: 'meshlets'`, so the view gives them
to `MeshletPipe` instead of its own mesh pipe. Each stone shape comes at four levels of detail, and the pipe cuts every
level into meshlets, patches of 64 triangles, once. Every frame, for each pass, the view's and the key light's shadow
map, the pipe picks each stone's level from its size on screen and culls the level's patches on the GPU. It writes
what survived into an index buffer and draws it with one indexed draw per material, as a mesh draws, through the
material's own shader: the stones are lit, shadowed and fogged like any mesh. A patch whose every triangle faces away
from the eye, or in the shadow map from the sun, is dropped too, which a cull of whole meshes can't do. Switch `drawn by` to meshes and the same stones, made again with the mesh pipe's id, go to the engine's mesh pipe, with
the same levels picked in JavaScript; the picture doesn't change.

![Eleven rings of carved standing stones in orange, purple and sky blue on the light checker floor around a tall pink stone, seen from above and in front, with their shadows falling forward and the far rings fading into the haze; the pane in the top right shows drawn by meshlets, show materials, detail 40, a draw folder with indexed draw on and corner vertices off, a cull folder with freeze cull off, cone cull and shadow cone on and triangle cull off, and a drawn folder with 14 draw calls and dashes for the meshlet and triangle counts, which come back from the GPU a few frames later](reference.png)

## API

- `DrawPipe`: the pipe. `id` is the `renderPipeId` it takes; `modes` is `DrawModeBit` `SHADED` and `DEPTH`, the colour
  pass and the shadow maps; `attach` and `detach` hand it each `Mesh3D` as the node joins or leaves; `init` gives it the
  renderer; `update` runs once a frame; `hasDraws` says which passes it draws in; `prepare` picks the levels and runs
  the cull for each pass before any pass draws; `draw` issues the draws; `releasePass` frees a pass's cull when the pass
  goes. `renderableCount` and `renderableBounds` tell the light's shadow fit where its casters are; `drawCallCount`
  feeds the pane; `onShaderSettingsChanged` and `unload` drop what it compiled and made.
- `View3D` with `pipes`: the view that takes the pipe, its `passByBit` for the pass a draw is in, and its `height` for
  a stone's size on screen. `Mesh3D` with the `renderPipeId` option, fixed once the stone is made, and `castShadow`, on four shared `Geometry3D`s read once with `getAttributeData`, each with three
  coarser levels. The mesh path swaps `Mesh3D.geometry` to the level it picks from the stone's `boundsSphere`, a
  `Sphere` moved into the world once with `getGlobalTransform`, and the camera's world `Matrix4`.
- `PipeDrawOptions`: what each pass hands the pipe. `passUid` names the pass, each shadow cascade apart, so the pipe
  keeps a cull per pass; `cameraData` is the camera; `cullFrustum` the planes to cull against; `passBit` the pass,
  `RenderPassBit` `OPAQUE` or `SHADOW`. `RenderSession` brings the renderer, the view and the global bind group.
- `compilePassShader` and `bindMaterial` on `renderer.material3d`: a `BaseMaterial3D`'s whole shader around the
  pipe's vertex fetch, a `ShaderBit` whose `vertex.fetch` reads every vertex from storage buffers by `vertexIndex` and
  `instanceIndex`; `bindsMaterial` says whether a shadow map's shader reads the material at all. A second bit colours
  each meshlet: a pipe's bits run before the material's, which multiplies `albedo` by its base colour.
- `materialStoreBuffer.register` gives each material its row before the frame uploads the store, and `material.users`
  takes a `MaterialUser` per material, which drops the pipe's shaders when the material's shader changes.
- The shadow pass's `descriptor.state`: the shadow map draws with it, front faces only, as the pass draws a mesh.
- `Camera3D` `cullFrustum`: `freeze cull` assigns a copy of the camera's `frustum`, and both pipes cull against it.
  `fov`, with `DEG_TO_RAD`, sizes a stone on screen.
- `Box`: the casters' bounds. `Container3D` is what `attach` is typed to take.
- From `pixi.js`: `Buffer` with `BufferUsage` `STORAGE`, `INDIRECT` and `INDEX`, a `BindGroup` per pass, a
  `Geometry` with one unread attribute, a `Shader`, and `GpuEncoderSystem`'s `drawIndirect`, which draws indexed when
  the geometry has an index buffer; the cull itself is a compute pass of three dispatches on the `WebGPURenderer`'s
  device, five with `indexed`, the third sized by the second and the fifth by the fourth with
  `dispatchWorkgroupsIndirect`. A `State`, its `culling` and `clockwiseFrontFace`, says whether a pass shows front
  faces only, which `triangleCull` needs. `WebGLRenderer` is the other type `init` can be given.
  `Application` and `RendererType`.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit.

## Controls

- Drag to orbit.
- Pane: `drawn by` makes the stones again for the other pipe, the meshlet pipe or the mesh pipe; `show` gives each meshlet its own
  colour under its stone's, which shows the coarser levels' bigger patches; `detail` is the radius on screen, in
  pixels, under which a stone drops a level, and 0 draws every stone at full detail.
- The `draw` folder: `indexed draw` draws from the index buffer the cull fills, or with it off an instance per
  meshlet. On, each material draws twice, the second time for what didn't fit the buffer, which at the example's
  detail is nothing. `corner vertices` gives the instance draw each corner's own copy of its vertex. Neither changes
  the picture, only the frame time (Measured, below).
- The `cull` folder: `freeze cull` pins the cull to what the camera sees now, so orbit away to see what it kept;
  `cone cull` turns the facing test off and on; `shadow cone` runs it in the shadow map too; `triangle cull` drops each
  triangle the rasterizer would, one that faces away, sits off screen or covers no sample, before it reaches the index
  buffer.
- The `drawn` folder counts the meshlets and triangles the cull kept, of all in the scene at full detail, and the
  pipe's draw calls a frame. The triangles are the kept meshlets' own, before `triangle cull`.
- On WebGL the view has no meshlet pipe: the stones are drawn as meshes and the meshlet rows are greyed out.

## Measured

`bench/meshlets.bench.ts` on an M3 Max in Chrome, WebGPU, 1920 × 1080 with 4× MSAA, GPU time a frame. The times are from
a quiet machine, before the shadow fix below. `levels` is `detail` 60, the example's 40 scaled to 1080 pixels, and
`finest` is `detail` 0. Later runs shared the machine with other work, which stretched every time 1.7 to 2.3 times, so
they are read as ratios, each taken within a block, where both arms run side by side.

| View                 | Meshlets | Meshes  | Meshlets ÷ meshes, later runs |
| -------------------- | -------- | ------- | ----------------------------- |
| Opening view, levels | 9.29 ms  | 4.19 ms | 1.87 to 2.19                  |
| Opening view, finest | 14.06 ms | 6.31 ms | 1.83 to 2.15                  |
| Whole scene, levels  | 2.08 ms  | 1.09 ms | 1.74 to 2.18                  |
| Whole scene, finest  | 16.63 ms | 6.45 ms | 2.24 to 2.44                  |

- The meshlet path draws fewer triangles and still takes about twice as long. At the opening view it draws 87,989
  meshlets, 5.6 million triangles, and the mesh path 7.8 million. Each triangle costs the meshlet draw about twice as
  much, and 2.5 times in the shadow map, which draws depth only.
- The gap isn't the cull, which takes 0.08 ms, or the vertex reuse an index buffer gives: the mesh path with its index
  buffer expanded away is within 8% of the indexed one, either way. The facing test saves 12% of the meshlet frame.
  What's left is the draw itself, an instance per meshlet that pulls its corners' vertices from storage, since WebGPU
  has no mesh shaders. The workarounds below point at the instance per meshlet rather than the reads (`ENGINE-LOG.md`,
  entry 27).
- Levels take about a third off both paths: the finest draw is 1.3 to 1.7 times the levelled one on each, in every run.
- Both faces in the shadow map, as the pipe drew them before step 7, cost 13% of the meshlet frame.
- The meshlet path would break even drawing about half the mesh path's triangles, and it draws 72%. Occlusion culling,
  which a pipe can't do today (`ENGINE-LOG.md`, entry 6), is what would close that.

### Workarounds

What the pipe can do about the gap today, each a property of `MeshletPipe` and an arm of
`bench/meshlet-draws.bench.ts` against the meshlet path above and the mesh path. `indexed` and `shadowCone` together
were the example's default when these were measured; `triangleCull` has joined them since, and `cornerVertices` is
off. Same machine and settings, the median of four
blocks, from session `2026-12-08T10-00-23-519-meshlet-draws-chrome-f17a`. The machine was busy, but the canary, a fixed
draw timed between blocks, held within 7% of its quiet time, so the ratios, each taken within a block, are the numbers
to read.

| View                     | Meshes  | Meshlets | Indexed  | Indexed ÷ meshlets | Indexed ÷ meshes |
| ------------------------ | ------- | -------- | -------- | ------------------ | ---------------- |
| Opening view, levels     | 5.70 ms | 11.46 ms | 7.59 ms  | 0.64 to 0.70       | 1.32 to 1.45     |
| Opening view, no shadows | 2.47 ms | 4.21 ms  | 2.60 ms  | 0.59 to 0.64       | 1.03 to 1.06     |
| Whole scene, levels      | 1.32 ms | 2.36 ms  | 1.86 ms  | 0.73 to 0.80       | 1.38 to 1.42     |
| Opening view, finest     | 8.09 ms | 16.56 ms | 11.54 ms | 0.68 to 0.70       | 1.40 to 1.48     |

- `indexed`: the cull writes the visible meshlets' corners into one index buffer per camera, and each material draws
  them as one indexed draw, as a mesh draws. It takes about a third off the frame. Without the shadow map it is within
  6% of the mesh path, so drawing an instance per meshlet was most of the gap. What's left is the shadow map, where the
  pipe draws every meshlet the light sees. The buffer is 256 MiB a camera, the most pixi's device allows; at `detail` 0
  the sun sees more than that holds, and the rest draws the old way (`ENGINE-LOG.md`, entry 28).
- `meshlets-full` crashed Chrome in the first block, so its row is the other three.

Every arm at the opening view, levels, in the same session:

| Arm                                   | Frame    | ÷ meshlets   | ÷ meshes     |
| ------------------------------------- | -------- | ------------ | ------------ |
| Meshes                                | 5.70 ms  |              |              |
| Meshlets                              | 11.46 ms |              | 1.91 to 2.21 |
| `indexed`                             | 7.59 ms  | 0.64 to 0.70 | 1.32 to 1.45 |
| `shadowCone`                          | 11.03 ms | 0.95 to 0.96 | 1.83 to 2.11 |
| `indexed` + `shadowCone`, the default | 7.08 ms  | 0.59 to 0.66 | 1.18 to 1.41 |
| `cornerVertices`                      | 11.58 ms | 0.98 to 1.03 | 1.97 to 2.17 |

- `shadowCone`: the facing test in the shadow maps too, along a sun's direction, since its map is orthographic and has
  no eye. It drops only what the shadow pass's back-face cull would, so the picture doesn't change, but before the
  vertex stage: 4% off the frame, and 6% off the indexed one (`ENGINE-LOG.md`, entry 29).
- `cornerVertices`: each meshlet's corners get their own copies of their vertices, 3 KB a meshlet, so the instance
  draw reads a corner's vertex with no corner list between. One read fewer a corner is worth nothing measurable, with
  the shadow map or without (0.96 to 1.02), so the chain of reads wasn't the instance draw's cost (`ENGINE-LOG.md`,
  entry 27).
- `triangleCull`: with `indexed`, the expand leaves out of the index buffer each triangle the rasterizer would drop,
  so its vertices are never shaded and its indices never written. The first version tested facing alone, a triangle
  at a time in the world, and no steady session could measure it. The one in `expandCulled.ts` moves each meshlet's 64
  vertices to the screen once, into memory its workgroup shares, and drops a triangle that faces away, sits off screen
  or falls between sample centres; in the shadow map, where most triangles are smaller than a texel, that is most of
  them. It applies only where every draw of the pass shows front faces only. On by default: 0.73 to 0.81 of the
  default frame before it, 5.15 ms against 6.57 ms, and under the mesh path's 5.43 ms for the first time
  (`2026-12-12T22-17-08-161-meshlet-wins-chrome-bf5d`, `bench/meshlet-wins.bench.ts`, four blocks on a busy machine).
- The triangle cull's first expand read each material's run start, which sits among the atomics it adds to, in every
  thread. That took the indexed frame from 0.65 to 1.14 of the meshlet frame, the indexed path's whole gain and more;
  one thread a meshlet reads it now, and the indexed frame is back at 0.62 to 0.71.

## Files

- `index.ts`: the lesson. The pipe, the view that takes it, the stones and their `renderPipeId`, the mesh path's level
  pick, the pane's actions.
- `MeshletPipe.ts`: the `DrawPipe`. A cull per pass in `prepare`, freed in `releasePass`; `draw` hands the pass to
  `MeshletDraws`.
- `MeshletDraws.ts`: one draw per material, indexed or not, the shaders each pass compiles, and a `MaterialUser` per
  material that drops them.
- `indexShader.ts`: the indexed draw's dispatches, which fill each pass's index buffer from its visible list.
- `expandCulled.ts`: the expand `triangleCull` runs, which leaves out each triangle the rasterizer would drop.
- `MeshletStore.ts`: a row per mesh, each mesh's sphere and its levels' meshlets, the casters' box; copies each mesh's
  transform every frame.
- `MeshletGeometries.ts`: every geometry's vertices, corners and meshlet bounds, at every level, once each, in three
  storage buffers.
- `buildMeshlets.ts`: geometry in, meshlets out, with each meshlet's bounding sphere and normal cone. No GPU.
- `MeshletCull.ts`: the cull for one pass: its inputs, its three dispatches, the read-back.
- `cullShader.ts`: the cull's WGSL and its three compute pipelines: pick each mesh's level, size the work, cull the
  meshlets.
- `MeshletCullState.ts`: one pass's buffers, its work list among them, and bind groups.
- `meshletBits.ts`: the vertex fetch, and the bit that colours each meshlet.
- `levelPick.ts`: the mesh path's level pick, the cull's formula in JavaScript.
- `scene.ts`: the four stone shapes at four levels each, and the rings.
- `controls.ts`: the pane. `visuals.ts`: the pinned camera's frustum.
- `ENGINE-LOG.md`: what the example wished the engine had, and what was fine.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, `ThemePane`, `LoadingScreen`, `clayMaterial` and
`FrustumHelper`.

## See also

- [Grass](../instancing_grass/README.md): a pipe inside the engine that places and culls blades on the GPU.
- [Batching](../instancing_batching/README.md): `cullFrustum` borrowed from a second camera, culling whole meshes.
- [Level of detail](../instancing_lod/README.md): fewer triangles for meshes far away.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up. The
counts read back from the GPU haven't landed by then, so their rows show dashes; the draw calls are counted on the CPU.
`npm run test:example-shots -- instancing_meshlets` checks the example against it on WebGPU and WebGL; add `--update`
to retake it after an intended change.
