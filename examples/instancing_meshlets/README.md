# Meshlets

A draw pipe of your own that takes over drawing for the nodes you hand it. Eleven rings of 529 carved clay stones, 25.8
million triangles at full detail, are ordinary `Mesh3D`s whose `renderPipeId` is `'meshlets'`, so the view gives them
to `MeshletPipe` instead of its own mesh pipe. Each stone shape comes at four levels of detail, and the pipe cuts every
level into meshlets, patches of 64 triangles, once. Every frame, for each camera, the view's and the key light's shadow
map, the pipe picks each stone's level from its size on screen and culls the level's patches on the GPU. It draws what
survived with one indirect draw per material, through the material's own shader: the stones are lit, shadowed and
fogged like any mesh. A patch whose every triangle faces away from the eye is dropped too, which a cull of whole meshes
can't do. Switch `drawn by` to meshes and the same nodes go back to the engine's mesh pipe, with the same levels picked
in JavaScript; the picture doesn't change.

![Eleven rings of carved standing stones in orange, purple and sky blue on the light checker floor around a tall pink stone, seen from above and in front, with their shadows falling forward and the far rings fading into the haze; the pane in the top right shows drawn by meshlets, show materials, detail 40, a cull folder with freeze cull off and cone cull on, and a drawn folder with 7 draw calls and dashes for the meshlet and triangle counts, which come back from the GPU a few frames later](reference.png)

## API

- `DrawPipe`: the pipe. `id` is the `renderPipeId` it takes; `attach` and `detach` hand it each `Mesh3D` as the node
  joins or leaves; `init` gives it the renderer; `update` runs once a frame; `hasDraws` says which passes it draws in;
  `prepare` picks the levels and runs the cull for each camera before any pass draws; `draw` issues the draws. `renderableCount` and
  `renderableBounds` tell the light's shadow fit where its casters are; `drawCallCount` feeds the pane;
  `onShaderSettingsChanged` and `unload` drop what it compiled and made.
- `View3D` with `pipes`: the view that takes the pipe, and its `height` for a stone's size on screen. `Mesh3D` with
  `renderPipeId` and `castShadow`, on four shared `Geometry3D`s read once with `getAttributeData`, each with three
  coarser levels. The mesh path swaps `Mesh3D.geometry` to the level it picks from the stone's `boundsSphere`, a
  `Sphere` moved into the world once with `getGlobalTransform`, and the camera's world `Matrix4`.
- `PipeDraw`: what each pass hands the pipe. `cameraData` is the camera, a `CameraData` that stays the same object
  frame to frame, so the pipe keeps a cull per camera; `cullFrustum` the planes to cull against; `passBit` the pass,
  `RenderPassBit` `OPAQUE` or `SHADOW`; `mode` the `DrawModeBit`. `RenderSession` brings the view and the global bind
  group.
- `compileMaterialShader` and `bindMaterial` on `renderer.material3d`: a `BaseMaterial3D`'s whole shader around the
  pipe's own vertex stage, a `ShaderBit` that reads every vertex from storage buffers by `vertex_index` and
  `instance_index`. A second bit colours each meshlet: a pipe's bits run before the material's, which multiplies
  `albedo` by its base colour.
- `stateFor3D`: the shadow map's depth state, drawing both faces.
- `Camera3D` `cullFrustum`: `freeze cull` assigns a copy of the camera's `frustum`, and both pipes cull against it.
  `fov`, with `DEG_TO_RAD`, sizes a stone on screen.
- `Box`: the casters' bounds. `Container3D` is what `attach` is typed to take.
- From `pixi.js`: `Buffer` with `BufferUsage` `STORAGE` and `INDIRECT`, a `BindGroup` per camera, a `Geometry` with
  one unread attribute, a `Shader`, and `GpuEncoderSystem`'s `drawIndirect`; the cull itself is a compute pass of
  three dispatches on the `WebGPURenderer`'s device, the last sized by the second with `dispatchWorkgroupsIndirect`. `WebGLRenderer` is the other type `init` can be given. `Application` and `RendererType`.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit.

## Controls

- Drag to orbit.
- Pane: `drawn by` moves every stone between the meshlet pipe and the mesh pipe; `show` gives each meshlet its own
  colour under its stone's, which shows the coarser levels' bigger patches; `detail` is the radius on screen, in
  pixels, under which a stone drops a level, and 0 draws every stone at full detail; in the `cull` folder, `freeze cull` pins the cull to what the camera sees now, so orbit
  away to see what it kept, and `cone cull` turns the facing test off and on; the `drawn` folder counts the meshlets
  and triangles the cull kept, of all in the scene at full detail, and the pipe's draw calls a frame.
- On WebGL the view has no meshlet pipe: the stones are drawn as meshes and the meshlet rows are greyed out.

## Files

- `index.ts`: the lesson. The pipe, the view that takes it, the stones and their `renderPipeId`, the mesh path's level
  pick, the pane's actions.
- `MeshletPipe.ts`: the `DrawPipe`. A cull per camera in `prepare`, one draw per material in `draw`.
- `MeshletStore.ts`: a row per mesh, each mesh's sphere and its levels' meshlets, the casters' box; copies each mesh's
  transform every frame.
- `MeshletGeometries.ts`: every geometry's vertices, corners and meshlet bounds, at every level, once each, in three
  storage buffers.
- `buildMeshlets.ts`: geometry in, meshlets out, with each meshlet's bounding sphere and normal cone. No GPU.
- `MeshletCull.ts`: the cull for one camera: its inputs, its three dispatches, the read-back.
- `cullShader.ts`: the cull's WGSL and its three compute pipelines: pick each mesh's level, size the work, cull the
  meshlets.
- `MeshletCullState.ts`: one camera's buffers, its work list among them, and bind groups.
- `meshletBits.ts`: the vertex stage, and the bit that colours each meshlet.
- `IdleFreeMap.ts`: frees a camera's cull when the camera stops drawing.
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
