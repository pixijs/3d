# Your own draw pipe

A draw pipe of your own: draws that aren't meshes, made with your own geometry and shader inside the view's passes.
`GridPipe` draws a square grid of lines on the ground, and a clay cube, an ordinary `Mesh3D`, stands on it. The view
calls the pipe from its opaque pass, after its meshes, with the same camera and the same depth buffer, so the cube
hides the lines behind it as you orbit. The idea to leave with: a pipe adds draws to the view's passes, it says which
passes through `modes` and `hasDraws`, and its shader reads each pass's camera from the engine's own bind group.

![A pink clay cube with rounded edges standing at the centre of a square grid of thin purple lines, eight cells a side, seen from above and to the right against a pale lavender backdrop with no floor; the lines behind the cube stop at its edges; the pane in the top right shows enabled ticked and color 0x8b5cf6](reference.png)

## API

- `DrawPipe`: the interface `GridPipe` implements. `modes`, `hasDraws` and `draw` are the three members every pipe has.
  The grid casts no shadow, so it leaves out `renderableCount` and `renderableBounds`, which a directional light's shadow
  fit reads.
- `View3D` and its `pipes` option: `new View3D({ pipes: [grid] })` gives the view its pipes for its whole life. It draws
  its meshes first, then each pipe in order.
- `DrawModeBit`: `modes` is `DrawModeBit.SHADED`, a pass that draws colour and depth. Without `DrawModeBit.DEPTH`, no
  shadow map calls the pipe.
- `RenderPassBit`: `hasDraws` answers yes for `RenderPassBit.OPAQUE` only, and `draw` checks `options.passBit` again,
  since every shaded pass calls it.
- `session.renderer.material3d.compileViewShader`: the engine's compiler, which turns the pipe's template and bit into
  a `Shader`. It adds the `global` and `camera` bind groups, so the grid's code reads `uViewProjectionMatrix` and
  declares no camera. The pipe compiles on its first draw and keeps the shader.
- `ShaderBitTemplate`: the shader's entry points in WGSL and GLSL, and its bind groups in order: the engine's `global`
  and `camera`, then the grid's own.
- `ShaderBit`: what the grid's shader declares, its `aPosition` attribute and its `uColor` uniform.
- `PipeDrawOptions`: what `draw` receives for one pass. `options.cameraData.bindGroup` is the pass's camera as a shader
  binds it, and the pipe sets it on its shader before it draws, so any camera in the frame draws the grid from where
  it is.
- `RenderSession`: the frame. `session.globalBindGroup` is the view's values, the shader's first group, and
  `session.renderer` is pixi's renderer, whose `encoder.draw` draws the geometry with the shader and the state.
- `Geometry`, `BindGroup`, `UniformGroup` and `State`, from `pixi.js`: the lines (`topology: 'line-list'`), the grid's
  own bind group and the uniform in it, and `depthTest`, which is what lets a mesh in front hide a line.
- `Color` and `ColorSource`, from `pixi.js`: the `color` setter's conversion into the uniform's three floats.
- `Mesh3D`: the cube, on the kit's clay cube geometry, turning slowly so lines pass behind its edges.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit, with damping and distance and angle limits.
- `Application`, from `pixi.js`.

## Controls

- Drag to orbit; the cube keeps hiding the lines behind it.
- Pane: `enabled` turns the pipe off without taking it out of the view; `color` sets the lines' colour.

## Files

- `index.ts`: the lesson. The pipe, the view that takes it, the cube and the pane.
- `GridPipe.ts`: the pipe. Its geometry, the `DrawPipe` members, and its shader's bit and template in both languages.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage` with its floor hidden, `clayGeometry`,
`clayMaterial`, `ThemePane`, `LoadingScreen`, `fitPortrait` and the palette.

## See also

- [Your own material](../shaders_custom-material/README.md): a shader of your own on a mesh, which keeps the engine's
  draw path.
- [Custom mesh pass](../post_custom-mesh-pass/README.md): a pass of your own, which chooses what the view's meshes
  draw into.
- [Lines and points](../geometry_lines-and-points/README.md): lines as meshes, with the engine's materials.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- shaders_custom-pipe` checks the example against it on WebGPU and WebGL; add `--update`
to retake it after an intended change.
