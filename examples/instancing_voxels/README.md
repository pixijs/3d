# Voxels

A `DrawPipe` of your own that draws an editable island of blocks, with no mesh for any chunk. The island is one
`VoxelVolume` node of 8 × 2 × 8 chunks, each 32 blocks a side; two clouds are two more volumes, drifting over it.
`VoxelPipe` turns each chunk into quads of 8 bytes, stored in pages shared by every volume, and draws every page a
camera can see in one draw per camera: a compute cull and an indirect draw on WebGPU, a cull on the CPU and an
instanced draw on WebGL. The blocks wear an ordinary clay material, so they are lit, shadowed and fogged like any mesh.
A tap digs or builds a ball of blocks, and only the chunks it touched are meshed again; a drifting cloud costs one
matrix a frame and no meshing at all.

![An island of small blocks on the light checker floor: lilac terraced hills over an amber sandy shore, two peaks with pale blue rock bands and white snow caps, pink balls of leaves on short purple trunks scattered across it, the pink PixiJS logo floating above the middle, and two flat white block clouds in the sky; the pane in the top right shows the brush, a Scene folder with 2 clouds, corner shading 1.00 and Merge faces on, a Culling folder, and a Numbers folder with 132 chunks, 63886 quads, 2175 pages, 68% of pages drawn, 1.07 MB of GPU memory and 2 voxel draws](reference.png)

## API

- `DrawPipe`: the contract `VoxelPipe` keeps. `id` and the nodes' `renderPipeId` route each `VoxelVolume` to it
  through `attach` and `detach`; `modes` with `DrawModeBit` `SHADED` and `DEPTH` put it in the opaque pass and every
  shadow cascade; `update` meshes what changed and uploads it once a frame; `prepare` runs the WebGPU cull before a
  pass begins; `draw` draws a pass; `hasDraws`, `renderableCount` and `renderableBounds` let the shadow fit include
  the volumes; `releasePass` frees the WebGPU cull state of a pass that went; `drawCallCount`,
  `onShaderSettingsChanged` and `unload` round it out.
- `PipeDrawOptions`: one pass's call. Its `passBit` and `RenderPassBit` pick the pass, `mode` tells the colour pass
  from a depth pass, `cullFrustum` gives the planes, `cameraData` the camera's bind group, and `passUid`, the same
  every frame for one pass or one shadow cascade, keys the WebGPU cull state. A camera's draws carry its
  `Camera3D.cullFrustum`, so the pipe's `mainCamera` picks out the one Freeze cull holds and the pane counts.
- `RenderSession` and `renderer.material3d`: `compilePassShader` builds the clay material's shader for the pass that
  `View3D.passByBit` names, around the pipe's own `ShaderBit`s, and `bindMaterial` binds it. The vertex bit's `fetch`
  reads quads, page headers and volume rows from storage buffers on WebGPU and data textures on WebGL, so no vertex
  comes from a geometry, and its `afterTransform` turns the normal by the volume's inverse. A second bit carries the
  block colour and the corner shading to the fragment stage; it goes in as `shapeBits` in `MaterialShaderInputs`,
  which a pass with a level filters, so the shadow pass, which stops at cutout, compiles without it.
- `BaseMaterial3D`: what the blocks draw with, here white clay, so the palette's colours baked into the quads are the
  colours you see. Its `state` draws the colour pass, and the shadow pass's own state, on its `descriptor`, draws the
  depth pass with the right winding on each backend. The pipe joins its `users` as a `MaterialUser`, which drops the
  shaders when the material's shader changes, and `materialStoreBuffer.register` gives it a row in `init`.
- `Container3D` and `Container3DOptions`: `VoxelVolume` is a plain node holding a box of blocks, one byte each. It
  passes `renderPipeId` to its base as an option and holds back `parent` until its sizes are set, because a node made
  with a `parent` joins the scene, and reaches the pipe's `attach`, inside the base's constructor.
- `IHitVolume3D`, `Ray` and `HitResult3D`: the volume's `hitVolume` walks the pointer's ray block by block and
  reports the face it entered through. `Pointer3DEvent` hands the hit to the listeners as `hit3D`, with `localPoint`
  in the volume's own space.
- `Buffer`, `BufferUsage`, `BindGroup`, `UniformGroup`, `Geometry`, `Shader` and `State` from `pixi.js`: the
  storage buffers, the indirect draw's arguments, the bind groups and the one-quad geometry every instance draws.
  `BufferImageSource` holds the WebGL data textures, uploaded in the ranges that changed.
- `GpuEncoderSystem` and `GlEncoderSystem`: `drawIndirect` on WebGPU and an instanced `draw` on WebGL, with
  `WebGPURenderer`, `WebGLRenderer` and `RendererType` choosing between them in `init`.
- `Box`: the volumes' bounds for the shadow fit, and the wire box's frame. `PointData3D` places the props.
- `Matrix4`: each volume row's matrix, with `getMaxSingularValueSq` for a chunk's radius and `getInverse` for the
  inverse that takes the eye into blocks for the facing test and turns the normals.
- `View3D` with its `pipes` option, `OrbitCamera` from `@pixi/3d/extras`, and `Application` from `pixi.js`.

## Controls

- Tap a block to dig or build; drag to orbit. The wire box frames every block a tap would change.
- Pane: Tool, dig or build; Brush radius in blocks; Block, the colour to build with.
- Scene: Clouds adds and removes cloud volumes, 0 to 6; Corner shading darkens the corners where blocks meet; Merge
  faces joins alike faces into one quad, or gives every face a quad of its own.
- Culling: Freeze cull keeps the main camera's last cull while you orbit, so the pages it dropped show as holes; Tint
  chunks colours each chunk.
- Numbers: chunks, quads, pages, the share of pages the main camera drew (read back from the GPU a few frames late on
  WebGPU), GPU memory, the last remesh, and the pipe's draw calls. Rebuild island puts the island back as it began.

## Files

- `index.ts`: the lesson. The pipe and the view it joins, the island and its hit volume, the clouds and the frame loop.
- `VoxelPipe.ts`: the `DrawPipe`: routing, the frame's update, the shaders and the passes.
- `VolumeTable.ts`: the pipe's CPU side: the volumes, their rows, their page lists and the meshing.
- `VoxelPages.ts`: the page store: quads, page headers, the free stack and the dirty ranges.
- `meshChunk.ts`: one chunk's blocks to quads, with corner shading and greedy merging.
- `VoxelVolume.ts`: the scene node: blocks, edits and dirty chunks.
- `VoxelHitVolume.ts`: the ray walk a pointer picks a block with.
- `VoxelAdaptorGpu.ts`, `VoxelCullStateGpu.ts` and `voxelCullWgsl.ts`: the pipe's WebGPU half: the buffers, each
  pass's cull state, the compute cull and the indirect draw.
- `VoxelAdaptorGl.ts`: the pipe's WebGL half: the data textures, the CPU cull and the instanced draw.
- `voxelBitGpu.ts`, `voxelBitGl.ts` and `voxelColorBit.ts`: the shader bits.
- `voxelFaces.ts`: the face table and the constants the shaders share.
- `terrain.ts`: the seeded island and clouds. `scene.ts`: the palette, the camera and where the props stand.
- `controls.ts`: the pane and the pointer. `visuals.ts`: the wire box.
- `DESIGN.md` and `ENGINE-LOG.md`: the plan the example was built from, its measured results, and what it wished the
  engine had.
- `bench/voxels.bench.ts`, at the repository's root: the pipe against a `Mesh3D` per chunk from the same mesher, with
  shadows, and with an edit every frame. `benchy bench/voxels.bench.ts` runs it.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, whose key light casts the shadows,
`createClayMaterial`, `DARK_ORANGE`, `BoxHelper`, `loadPixiLogo`, `ThemePane`, `LoadingScreen` and `fitPortrait`.

## See also

- [Your own draw pipe](../shaders_custom-pipe/README.md): the smallest `DrawPipe`, before culling and pages.
- [A compute pass in your pipe](../shaders_compute-pipe/README.md): a pipe that runs its own GPU work each frame.
- [Grass](../instancing_grass/README.md): a pipe the engine ships, culled per patch on the GPU and drawn indirect.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up. The
test's fake clock stops `performance.now()`, so the remesh row reads 0.0 ms there; the first mesh of the island takes
about 50 ms in a real run. `npm run test:example-shots -- instancing_voxels` checks the example against it on WebGPU
and WebGL; add `--update` to retake it after an intended change.
