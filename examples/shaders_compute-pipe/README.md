# A compute pass in your pipe

A draw pipe that moves its own data on the GPU. `SwarmPipe` keeps 2048 dot positions in one buffer. Each frame its
`update` runs a compute pass that writes every position, and its `draw` then draws one round dot per position in the
opaque pass, around a clay cube that hides the dots behind it. The idea to leave with: a pipe can run its own GPU work
on the device pixi already holds, as long as it submits that work before the frame's draws, and `update` is the place
for work done once a frame.

![About two thousand small purple dots in a wide ring-shaped cloud around a pink clay cube with rounded edges, which stands on a light and lavender checker floor that fades into a pale haze; dots in front of the cube cover it, and the cube hides the dots behind it; the pane in the top right shows paused unticked and moved by GPU compute pass](reference.png)

## API

- `DrawPipe`: the interface `SwarmPipe` implements. Beside `modes`, `hasDraws` and `draw`, which every pipe has, it
  uses three optional members: `init`, which builds the compute pipeline once the renderer is known, `update`, which
  runs the compute pass once a frame before any pass, and `unload`, which drops the pipeline and the bind group with
  the renderer.
- `View3D` and its `pipes` option: `new View3D({ pipes: [swarm] })` gives the view its pipe for its whole life.
- `DrawModeBit` and `RenderPassBit`: `modes` is `DrawModeBit.SHADED`, and `hasDraws` answers yes for
  `RenderPassBit.OPAQUE` only, so the dots draw with the solid meshes and cast no shadow.
- `RendererType`, from `pixi.js`: `init` checks `renderer.type`. Only WebGPU has compute, so on WebGL the CPU writes
  the same buffer with the same formula, and the pane says which side moved the dots.
- `WebGPURenderer` and `WebGLRenderer`, from `pixi.js`: `renderer.gpu.device` is the device the compute pass runs on,
  and `renderer.buffer.getGPUBuffer` gives a pixi `Buffer`'s GPU copy to the pass's bind group, so pixi and the pass
  share one buffer. pixi's garbage collector frees a GPU copy nothing has used for a minute, such as while the view is
  hidden, so `update` asks for both copies each frame and makes the bind group again when one is new.
- `Buffer` and `BufferUsage`, from `pixi.js`: the dot buffer is `STORAGE` for the compute pass and `VERTEX` for the
  draw. The pass's inputs, the time and the radius, are a `UNIFORM` buffer; `update()` uploads it at once, so the time
  lands before the pass runs.
- `Geometry`, from `pixi.js`: a square of four corners, drawn once per dot, with the dot buffer as an `instance`
  attribute.
- `session.renderer.material3d.compileViewShader`: the engine's compiler, as in the custom-pipe example. Its shader
  reads the camera's view and projection matrices without declaring them and turns each square to face the camera.
- `ShaderBit` and `ShaderBitTemplate`: what the draw's shader declares (the corner, the dot, the colour and size, and
  the corner passed on to the fragment stage, which cuts the square round) and its entry points in WGSL and GLSL.
- `PipeDrawOptions` and `RenderSession`: what `draw` and `update` receive. `options.cameraData.bindGroup` is the
  pass's camera; `session.globalBindGroup` is the view's values.
- `BindGroup`, `UniformGroup`, `State`, `Color`, `ColorSource` and `Shader`, from `pixi.js`: the draw's own bind group
  and its uniforms, the depth test that lets the cube hide the dots, the colour's conversion, and the compiled shader.
- `Mesh3D`: the cube, on the kit's clay cube geometry.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit, with damping and distance and angle limits.
- `Application`, from `pixi.js`.

## Controls

- Drag to orbit; the cube keeps hiding the dots behind it.
- Pane: `paused` holds the swarm's time, so the pass writes the same positions each frame; `moved by` says whether a
  GPU compute pass or the CPU moved the dots.

## Files

- `index.ts`: the lesson. The pipe, the view that takes it, the cube, the pane and the clock.
- `SwarmPipe.ts`: the pipe. Its buffers, the compute pass and its WGSL, the CPU move for WebGL, the `DrawPipe` members,
  and the draw's bit and template in both languages.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, `clayGeometry`, `clayMaterial`, `ThemePane`,
`LoadingScreen`, `fitPortrait` and the palette.

## See also

- [Your own draw pipe](../shaders_custom-pipe/README.md): the same kind of pipe with no compute, a grid of lines.
- [Grass](../instancing_grass/README.md): `GrassPipe` culls its patches in a compute pass per pass, in `prepare`, and
  frees each pass's buffers in `releasePass`.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- shaders_compute-pipe` checks the example against it on WebGPU and WebGL; add `--update`
to retake it after an intended change.
