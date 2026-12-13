# Meshlets

A draw pipe of your own that takes over drawing for the nodes you hand it: here, a meshlet renderer. Eleven rings of
carved clay stones and a ring of eight textured helmets, 25.5 million triangles at full detail, are ordinary `Mesh3D`s
made with `renderPipeId: 'meshlets'`, so the view gives them to `MeshletPipe` instead of its own mesh pipe. The pipe
takes any mesh, with UVs or without, and any material. It cuts each geometry into clusters of 64 triangles, then builds
every coarser level of detail itself: it groups neighbouring clusters, simplifies each group to half its triangles with
meshoptimizer and cuts the result into clusters again, until one cluster is left. Each cluster knows how far its
surface sits from the original.

Every frame, for each pass, a compute pass draws each part of each mesh at the coarsest clusters whose error stays
under a pixel of that pass's target, and drops the clusters the camera can't see, that face away, or that last frame's
triangles hide. It writes what survived into an index buffer, leaving out each triangle the rasterizer would drop, and
draws it with one indexed draw per material, as a mesh draws, through the material's own shader: the stones and the
helmets are lit, shadowed, fogged and textured like any mesh. Near parts of a mesh draw finer than far parts, and
neighbouring parts at different levels meet with no crack. The shadow map picks its detail in its own texels, so it is
right from wherever the camera stands, and the lesson draws it once and keeps it. While the camera and the meshes
hold still the cull's last result still holds, so the pipe leaves the cull out and the frame is its draws alone.

Switch `drawn by` to meshes and the same meshes, made again with the mesh pipe's id, go to the engine's mesh pipe,
which can only swap a whole geometry, so the lesson simplifies each geometry into whole levels and picks one per mesh
in JavaScript. On WebGL there is no meshlet pipe, and the meshes are drawn that way.

![Rings of carved standing stones in orange, purple and sky blue on the light checker floor around a tall pink stone, with a ring of eight grey helmets round it, seen from above and in front, their shadows falling forward and the far rings fading into the haze; the pane in the top right shows drawn by meshlets, show materials, pixel error 1.00 and shadow error 1.00, a draw folder with indexed draw on, a cull folder with freeze cull off and cone cull, shadow cone, triangle cull and occlusion on, and a drawn folder with the clusters and triangles drawn of all in the scene and 14 draw calls](reference.png)

## API

- `DrawPipe`: the pipe. `id` is the `renderPipeId` it takes; `modes` is `DrawModeBit` `SHADED` and `DEPTH`, the colour
  pass and the shadow maps; `attach` and `detach` hand it each `Mesh3D` as the node joins or leaves; `init` gives it the
  renderer; `update` runs once a frame; `hasDraws` says which passes it draws in; `usesDepthPyramid` opts the opaque
  pass into two-phase occlusion culling against the engine's `DepthPyramid`; `prepare` runs the cull for each pass
  before any pass draws (and Phase 2 re-tests occluded clusters after the engine builds the fresh depth pyramid);
  `draw` issues the draws; `releasePass` frees a pass's cull when the pass goes. `renderableCount` and
  `renderableBounds` tell the light's shadow fit where its casters are; `drawCallCount` feeds the pane;
  `onShaderSettingsChanged` and `unload` drop what it compiled and made.
- `View3D` with `pipes`: the view that takes the pipe, and its `passByBit` for the pass a draw is in. `Mesh3D` with
  the `renderPipeId` option, fixed once the mesh is made, and `castShadow`, on shared `Geometry3D`s, whose positions,
  normals and UVs the pipe reads once with `getAttributeData`. For the mesh path the lesson makes a `Geometry3D` per
  level and swaps `Mesh3D.geometry` to the level it picks from the mesh's `boundsSphere`, a `Sphere` moved into the
  world once with `getGlobalTransform`, and the camera's world `Matrix4`.
- `Assets` loads the helmet's file as a `Scene3DSource`, and a `Model3D` made from it gives the lesson the file's
  geometry and material. A model makes its meshes for the mesh pipe, so each helmet is a `Mesh3D` of the lesson's own,
  placed with the `Container3DOptions` it shares with the stones, turned with a `Quaternion`.
- `PipeDrawOptions`: what each pass hands the pipe. `passUid` names the pass, each shadow cascade apart, so the pipe
  keeps a cull per pass; `cameraData` is the camera (with `isOrthographic` telling shadow cascades apart from
  perspective views); `cullFrustum` the planes to cull against; `passBit` the pass, `RenderPassBit` `OPAQUE` or
  `SHADOW`; `phase` (`'early'` or `'late'`) and `depthPyramid` (`DepthPyramid`) drive two-phase occlusion culling in
  the opaque pass. The camera's `projection` and `frameSize` say how many pixels, or texels of a shadow map, a metre
  covers, which is what an error is measured against. `RenderSession` brings the renderer, the view, the global bind
  group, and `acquireComputeEncoder`, the shared pre-pass WebGPU command encoder submitted once before any pass draws.
- `compilePassShader`, `compileViewShader` and `bindMaterial` on `renderer.material3d`: a `BaseMaterial3D`'s whole
  shader around the pipe's vertex fetch, a `ShaderBit` whose `vertex.fetch` reads every vertex from storage buffers by
  `vertexIndex` and `instanceIndex`; `bindsMaterial` says whether a shadow map's shader reads the material at all.
  Single-draw opaque shadow maps compile a position-only `ShaderBitTemplate` through `compileViewShader` with no
  normal unpack or varyings. A `MaterialShaderInputs` with `pipeUv` says the fetch sets `uv` itself, so a material's
  normal map is read. A second bit colours each cluster: a pipe's bits run before the material's, which multiplies
  `albedo` by its base colour.
- `materialStoreBuffer.register` gives each material its row before the frame uploads the store, and `material.users`
  takes a `MaterialUser` per material, which drops the pipe's shaders when the material's shader changes.
- The shadow pass's `descriptor.state`: the shadow map draws with it, front faces only, as the pass draws a mesh.
- A light's `shadow.update` set to `'manual'` keeps its shadow map between frames, and `refreshShadows` draws it
  again: after `drawn by`, after `shadow error`, and on the mesh path whenever a mesh changes level.
- `FxaaEffect` from `@pixi/3d/extras` in the view's `passes`, with the canvas's `antialias` left off: one sample a
  pixel, smoothed after.
- `Camera3D` `cullFrustum`: `freeze cull` assigns a copy of the camera's `frustum`, and both pipes cull against it.
  `fov`, with `DEG_TO_RAD`, sizes a mesh on screen for the mesh path.
- `Box`: the casters' bounds. `Container3D` is what `attach` is typed to take.
- From `pixi.js`: `Buffer` with `BufferUsage` `STORAGE`, `INDIRECT` and `INDEX`, a `BindGroup` per pass, a
  `Geometry` with one unread attribute, a `Shader`, and `GpuEncoderSystem`'s `drawIndirect`, which draws indexed when
  the geometry has an index buffer. The cull itself is raw WebGPU on the `WebGPURenderer`'s device: a compute pass of
  three dispatches, five with `indexed`, the third sized by the second and the fifth by the fourth with
  `dispatchWorkgroupsIndirect`, and, with `occlusion`, a second-phase cull and draw against the engine's `DepthPyramid`
  after the opaque pass builds it. A `State`, its `culling` and `clockwiseFrontFace`, says whether a pass shows front
  faces only, which `triangleCull` needs. `WebGLRenderer` is the other type `init` can be given. `Application` and
  `RendererType`.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit.
- `meshoptimizer`, the one import from outside the engine and pixi: its simplifier builds the pipe's levels and the
  mesh path's. The engine already depends on it, for compressed glTF.

## Controls

- Drag to orbit.
- Pane: `drawn by` makes the meshes again for the other pipe, the meshlet pipe or the mesh pipe; `show` gives each
  cluster its own colour under its mesh's, which shows the far stones' bigger clusters; `pixel error` is how far, in
  pixels on screen, a drawn surface may sit from the full-detail one, and 0 draws every mesh at full detail;
  `shadow error` is the same in texels of the shadow map.
- The `draw` folder: `indexed draw` draws from the index buffer the cull fills, or with it off an instance per
  cluster. It doesn't change the picture, only the frame time.
- The `cull` folder: `freeze cull` pins the cull to what the camera sees now, so orbit away to see what it kept;
  `cone cull` turns the facing test off and on; `shadow cone` runs it in the shadow map too; `triangle cull` drops each
  triangle the rasterizer would, one that faces away, sits off screen or covers no sample, before it reaches the index
  buffer; `occlusion` drops what the camera's own triangles hide. Orbit down among the stones and the counts fall to a
  fifth; from above little hides little, and the test rests.
- The `drawn` folder counts the clusters and triangles the cull kept, of all in the scene at full detail, and the
  pipe's draw calls a frame. The triangles are the kept clusters' own, before `triangle cull`.
- On WebGL the view has no meshlet pipe: the meshes are drawn by the mesh pipe and the meshlet rows are greyed out.

## Measured

`bench/meshlets.bench.ts` and `bench/meshlet-terrain.bench.ts` on an M3 Max in Chrome, WebGPU, 1920 × 1080, one
sample a pixel under `FxaaEffect`. Every number is GPU time a frame in microseconds, the median of four blocks. The
stones' bench has the 529 stones without the helmets, 25.8 million triangles at full detail. Both paths draw the
coarsest detail whose error stays under a pixel, the pipe per cluster and the mesh path per stone, and `full detail`
is `pixel error` 0. A frame with no stones, the ground, the sky and the FXAA pass, takes 236.

The camera still and the shadow map kept, as the example opens
(`2026-12-13T00-24-12-132-meshlets-chrome-379d`). Other work on the machine slowed the last two blocks by a tenth, so
the last column is the ratio inside each block:

| View                      | Meshlets | Meshes | Meshlets ÷ meshes |
| ------------------------- | -------- | ------ | ----------------- |
| Opening view              | 449      | 466    | 0.91 to 1.03      |
| Whole scene               | 328      | 342    | 0.91 to 1.02      |
| Opening view, full detail | 1,361    | 2,482  | 0.52 to 0.58      |

The camera circling the stones once in 40 seconds, so the pipe culls every frame
(`2026-12-13T15-21-31-869-meshlets-orbit-chrome-0f1c`, every arm steady within 1%):

| Shadow map                     | Meshlets | Meshes | Meshlets ÷ meshes |
| ------------------------------ | -------- | ------ | ----------------- |
| Kept                           | 586      | 567    | 1.03              |
| Drawn every frame              | 604      | 585    | 1.03              |
| Kept, full detail              | 2,679    | 2,546  | 1.05              |
| Drawn every frame, full detail | 2,744    | 6,012  | 0.46              |

Where stones hide stones, a few metres up (`low`) and at a walker's eye among the outer rings (`ground`), with the
map kept and two-phase occlusion against the engine's `DepthPyramid`
(`2026-12-13T15-16-08-432-meshlets-low-chrome-ce1c`, `2026-12-13T15-12-21-161-meshlets-ground-chrome-8ef1`):

| View             | Meshlets | Meshlets, no `occlusion` | Meshes |
| ---------------- | -------- | ------------------------ | ------ |
| Low, still       | 375      | 382                      | 403    |
| Low, circling    | 529      | 530                      | 574    |
| Ground, still    | 314      | 364                      | 402    |
| Ground, circling | 442      | 507                      | 564    |

The pipe's steps, with the camera circling and the map drawn every frame
(`2026-12-13T00-36-28-595-meshlets-steps-chrome-77e8`):

| Arm                  | Frame | Against the pipe |
| -------------------- | ----- | ---------------- |
| The pipe as it ships | 593   |                  |
| No `triangle cull`   | 677   | +14.1%           |
| No `indexed draw`    | 789   | +32.9%           |
| No `cone cull`       | 609   | +2.5%            |
| The cull and no draw | 367   |                  |
| No stones            | 236   |                  |

One mesh far bigger than the screen: rolling ground 160 m a side, 2.1 million triangles, from a walker's eye
(`2026-12-13T00-56-18-748-meshlet-terrain-chrome-0733`). The mesh column is the same single mesh in the mesh pipe,
which can only draw all of it. The tiles column is the ground cut by hand into 64 meshes with levels picked per tile,
whose edges gap where neighbours differ in level:

| Camera                         | Meshlets | Mesh | Tiles |
| ------------------------------ | -------- | ---- | ----- |
| Still                          | 206      | 576  | 237   |
| Walking                        | 366      | 587  | 246   |
| Walking, map drawn every frame | 432      | 891  | 346   |

- While nothing moves the pipe's frame is its draws alone, and it matches the mesh path at a pixel of error. At full
  detail it takes a little over half the mesh path's time, because its index buffer holds only the triangles the
  rasterizer would draw.
- A cull costs about 0.13 ms at a pixel of error, and that is what the pipe loses by when the camera moves over
  these stones: each is small on screen, so a level per stone fits it about as well as a level per cluster, and the
  two paths' draws cost the same, 0.20 and 0.21 ms. Half the cull is its first three dispatches, which pick and test
  the clusters, and half the two that write the index buffer. At full detail the cull is 1.2 ms, 1.0 of it the index
  buffer, and it halves the draw, 1.1 ms against the mesh path's 2.2, so the two paths meet (`ENGINE-LOG.md`,
  entry 38).
- A shadow map drawn every frame is where the mesh path pays: its casters draw at the level the camera picked, the
  pipe's at the detail the map's own texels need, and the map's cull is left out while the light and the casters
  hold still. At a pixel of error the two paths meet, and at full detail the pipe takes half the time.
- `indexed draw` takes a quarter off the frame and `triangle cull` an eighth. `cone cull` takes 2.5%: the triangle
  cull would drop the same triangles later.
- `occlusion` takes 2% off the still frame a few metres up and nothing off the circling one, where it rests. At a
  walker's eye it takes 14% off the still frame and 13% off the circling one (-13.3% HL), and there the pipe beats the
  mesh path by 22% either way.
- The single big mesh is the case the mesh pipe has no answer to: the pipe takes between a third and two thirds of
  its time. Tiles cut by hand are slower than the pipe while the camera stands and faster while it walks, when the
  pipe's cull adds 0.16 ms a frame, and their edges gap, which the pipe's clusters don't.
- The index buffer starts at 12 MiB a pass and follows what the pass draws. At full detail the camera's grows to
  192 MiB and the sun's to 256 MiB, the most one buffer holds on pixi's device.

## Files

- `index.ts`: the lesson. The pipe, the view that takes it, the meshes and their `renderPipeId`, the kept shadow map,
  the mesh path's level pick, the pane's actions.
- `MeshletPipe.ts`: the `DrawPipe`. A cull per pass in `prepare`, freed in `releasePass`, with an index buffer that
  follows what the pass draws; `draw` hands the pass to `MeshletDraws`.
- `MeshletDraws.ts`: one draw per material, indexed or not, the shaders each pass compiles, and a `MaterialUser` per
  material that drops them.
- `clusterDag.ts`: geometry in, every level of detail out as one list of clusters, each with its error and its
  parent's. No GPU.
- `clusterTriangles.ts`: cuts triangles into clusters of 64 with a sphere and a normal cone each.
  `clusterGroups.ts`: groups neighbouring clusters and marks the vertices on a border between two groups.
  `GroupSimplifier.ts`: simplifies one group with meshoptimizer and cuts it into clusters again.
- `meshletLayout.ts`: the numbers the builders, the buffers and the shaders share. `meshletPack.ts`: a cluster's
  bounds and the packed vertices.
- `MeshletGeometries.ts`: every geometry's vertices, UVs and clusters, once each, in four storage buffers.
- `MeshletStore.ts`: a row per mesh, each mesh's spheres and where its clusters are, the casters' box; copies each
  mesh's transform every frame.
- `MeshletCull.ts`: the cull for one pass: its inputs, the occluders, the dispatches, when its counts are read, and
  when it can be left out. `CullInputs.ts`: the camera, the error allowed and the switches, as the cull's shader
  reads them.
- `cullShader.ts`: the cull's WGSL: pick the clusters of each mesh that could show, size the work, then keep each
  cluster at the right detail that the camera can see. `cullPipelines.ts`: its three compute pipelines.
- `MeshletCullState.ts`: one pass's buffers, its work list among them, and bind groups. `CullCounts.ts`: what the
  pass's cull counted, read back every few frames: the pane's numbers, the index buffer's size, and whether the
  occlusion test pays.
- `MeshletOccluders.ts`: tracks whether two-phase occlusion is hiding enough clusters to pay, and probes every 120
  frames while resting. `occlusionTest.ts`: the sphere test against the engine's `DepthPyramid` and Phase 2's
  `sizeRetest` and `cullLate` dispatches.
- `indexShader.ts`: the indexed draw's WGSL, which fills each pass's index buffer from its visible list.
  `indexPipelines.ts`: its pipelines and bind groups. `expandCulled.ts`: the expand `triangleCull` runs, which leaves
  out each triangle the rasterizer would drop.
- `meshletBits.ts`: the vertex fetch, and the bit that colours each cluster.
- `simplifyLevels.ts`: the mesh path's whole levels, from the same simplifier. `levelPick.ts`: its pick per mesh, by
  the same error on screen.
- `scene.ts`: the four stone shapes and the rings. `helmets.ts`: the helmets, from a file.
- `controls.ts`: the pane. `visuals.ts`: the pinned camera's frustum.
- `ENGINE-LOG.md`: what the example wished the engine had, and what was fine. `DESIGN.md`: the first design, before
  the rebuild.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, `ThemePane`, `LoadingScreen`, `clayMaterial` and
`FrustumHelper`.

## See also

- [Grass](../instancing_grass/README.md): a pipe inside the engine that places and culls blades on the GPU.
- [Batching](../instancing_batching/README.md): `cullFrustum` borrowed from a second camera, culling whole meshes.
- [Level of detail](../instancing_lod/README.md): fewer triangles for meshes far away.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- instancing_meshlets` checks the example against it on WebGPU and WebGL; add `--update`
to retake it after an intended change.
