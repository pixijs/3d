# Gaussian splats

A blossom tree made of 600,000 Gaussian splats, soft coloured ellipsoids that blend into a picture, drawn by a pipe of
your own. The tree is a `GaussianSplats3D`, a scene node whose `renderPipeId` names the view's `GaussianSplatPipe`, so
it moves, turns and hides like any node. Each frame the pipe culls the splats and sorts the rest back to front in a
compute pass, then draws them in the view's transparent pass with one indirect draw. A clay ball in the canopy is an
ordinary mesh: the petals in front of it cover it softly and it hides the petals behind it, because the splats test
the depth the meshes wrote. The idea to leave with: a pipe can bring a whole renderer of its own, with its own data
and its own compute, into the view's passes and depth buffer.

![A blossom tree of soft pink and white petals on a dark plum trunk, standing on a light and lavender checker floor that fades into a pale haze, with fallen petals in a soft grey shadow round its foot; a blue clay ball sits half sunk in the right edge of the canopy, with petals in front of it covering it in patches; the pane in the top right shows the light theme, sort and spin ticked, scale 1.00, budget 300000 and drawn 300000](reference.png)

## API

- `DrawPipe`: the interface `GaussianSplatPipe` implements. `id`, `attach` and `detach` take the clouds from the
  view's scene; `init` builds the sort on WebGPU; `update` copies each cloud's place in the world once a frame;
  `prepare` sorts for each pass before it binds a target; `draw` draws; `releasePass` frees a pass's sort when the
  pass goes; `unload` frees it all.
- `Container3D` and its `renderPipeId` option: `GaussianSplats3D` extends the node and passes the pipe's id to
  `super`, so the view hands each cloud to the pipe. Its options extend `Container3DOptions` with the splat data.
- `View3D` and its `pipes` option: the view takes the pipe when it is made.
- `RenderPassBit` and `DrawModeBit`: the pipe draws in `RenderPassBit.TRANSPARENT` only, and its `modes` are
  `DrawModeBit.SHADED`, so no shadow map calls it.
- `PipeDrawOptions`: one pass's call. `options.passUid` keys each pass's sort, `options.cameraData`, a
  `CameraData`, gives the sort the camera's matrices and the shader its `bindGroup`, and `options.cullFrustum` is the
  frustum the sort culls against.
- `RenderSession`: `session.globalBindGroup`, the view's values, which the shader's fog reads, and
  `session.renderer.material3d.compileViewShader`, which compiles the pipe's bit and template with the engine's
  `global` and `camera` groups.
- `ShaderBit` and `ShaderBitTemplate`: the splat bit declares a struct, two storage buffers and the uniforms on WebGPU,
  and two integer textures on WebGL; the template holds both stages in WGSL and GLSL.
- `stateFor3D`: the draw `State`, with blending on and depth writes off.
- `Matrix4` and `Vector3`: the sort's view row in the cloud's space, and the tree's maths.
- `RendererType`, `WebGPURenderer` and `WebGLRenderer`, from `pixi.js`: `init` checks `renderer.type`, and only WebGPU
  builds the sort.
- From `pixi.js`: `Geometry` for the square drawn once a splat, `Buffer` and `BufferUsage`, `BindGroup` and
  `UniformGroup`, `Texture` with `BufferImageSource` for WebGL's integer textures, and the compiled `Shader`. The draw
  is `drawIndirect` on WebGPU's `GpuEncoderSystem` and `draw` on WebGL's `GlEncoderSystem`.
- WebGPU itself, on `renderer.gpu.device`: the sort's compute pipelines, its bind groups and buffers, its compute pass
  and its submit.
- `Mesh3D`: the clay ball, a child of the cloud so it turns with it.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit.
- `Application`, from `pixi.js`.

## Controls

- Drag to orbit.
- Pane: `Sort` off keeps each pass's last order, so orbiting draws far petals over near ones and the trunk through
  the canopy. `Spin` pauses the turn; with it off and the camera still, the pipe skips the sort. `Scale` sizes every
  splat, and at about 0.3 the canopy falls apart into single ellipses. `Budget` draws the first so many splats, from
  50,000 to all 600,000; the tree's splats are shuffled, so any first stretch is an even sample of it. `Drawn` is how
  many splats the last cull kept.

## Files

- `index.ts`: the lesson. The view with its pipe, the cloud, the clay ball and the pane.
- `GaussianSplats3D.ts`: the node, its splat data and the layout of a splat's 32 bytes.
- `GaussianSplatPipe.ts`: the pipe. The `DrawPipe` members, its clouds, and each cloud's adaptor, the pipe's half
  for the renderer.
- `SplatAdaptorGpu.ts`: one cloud on WebGPU. Its buffers, its sort per pass, the read-back of the drawn count, and
  the indirect draw.
- `SplatSortStateGpu.ts`: one pass's sort of one cloud: the order, the draw's arguments and both bind groups.
- `splatSort.ts`: the sort in WGSL, a cull and a stable radix sort of 16-bit depth keys in seven dispatches, and the
  pipelines it builds.
- `sortInputs.ts`: what a sort sees, the same on both backends: the frustum in the cloud's space, the depth row and
  range, the budget, and the test that skips a sort when nothing moved.
- `SplatAdaptorGl.ts`: one cloud on WebGL. Two integer textures and a counting sort on the CPU with the same keys.
- `splatBits.ts`: the draw's shader bits and template in WGSL and GLSL. Each splat's ellipsoid projected to an ellipse
  on screen, with fog.
- `scene.ts`: the blossom tree, grown from a seed, so it costs no bytes and draws the same every run.
- `SplatPacker.ts`: packs one splat at a time into 32 bytes and measures the cloud.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, `clayGeometry`, `clayMaterial`, `ThemePane`,
`LoadingScreen`, `fitPortrait` and the palette.

## Known limits

- A blended mesh doesn't sort against the cloud. The view's transparent pass calls the mesh pipe first, so every
  blended mesh draws before every splat.
- The splats' colours are as the screen shows them. That holds while the view has no `'beforeToneMapping'` effect.
- The splats cast no shadow, write no depth, and don't show through glass; the tree's shadow is splats too.
- Fog is linear, worked out by hand in the shader, because that is the theme stage's fog.

## See also

- [Your own draw pipe](../shaders_custom-pipe/README.md): the smallest pipe, a grid of lines in the opaque pass.
- [A compute pass in your pipe](../shaders_compute-pipe/README.md): a pipe that moves its own data on the GPU.
- [Grass](../instancing_grass/README.md): a field that the GPU culls per camera and draws with one indirect draw.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- shaders_gaussian-splats` checks the example against it on WebGPU and WebGL; add
`--update` to retake it after an intended change.
