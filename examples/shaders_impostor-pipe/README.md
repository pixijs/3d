# Sphere impostors in your pipe

A draw pipe that draws flat discs, which a material shades as spheres. `BallPipe` draws a pyramid of 139 clay balls,
each as one flat disc that faces the camera, with the clay material's own shader. Its fragment `fetch` runs first at
every pixel. It writes the point on the ball that shows there, and the normal at that point, for the material to read.
The material then lights and shadows the disc as a ball. The ball on top is a real `Mesh3D` with the same material,
and you can't tell it from the rest. WebGL has no fragment `fetch`, so there the pipe's balls stay flat discs. The
idea to leave with: a pipe can work out what a material shades at each pixel, and the material then treats that pixel
as it treats a mesh's.

![A square pyramid of pink clay balls, seven a side at its base and one on top, standing on a light and lavender checker floor that fades into a pale haze; every ball is round and shaded, the balls on the right face lie partly in each other's shadow, and the pyramid casts a soft shadow on the floor to its right; the pane in the top right shows fragmentFetch ticked](reference.png)

## API

- `ShaderBit` and its fragment `fetch` slot: `gpu.fragment.fetch` is code that runs before any of the material's, and
  it may write `input`, the varyings that code reads. `ballFetchBit` writes `input.vPosition` and `input.vNormal`. They
  arrive as the vertex stage left them, the disc's. The fetch finds where the pixel's view ray first meets the sphere,
  and writes that point and the sphere's normal there. The lighting reads the normal, and the shadow lookup and the
  view direction read the position. Only WebGPU has the slot. It writes no depth: a pixel keeps the disc's depth, so
  balls may touch but not overlap.
- `ShaderBit`'s vertex `fetch`, `interStage`, `attributes` and `bindings`: `ballBit` builds the disc in WGSL and GLSL.
  Its vertex `fetch` turns the disc to face the camera and sets the engine's `position` and `normal` locals.
  `interStage` passes `vBallAcross`, the pixel's offset from the ball's centre in radii, on to the fragment stage.
  `attributes` declares the geometry's `aDisc` and `aBall`, and `bindings.pipe` declares the radius.
- `uViewMatrix`, `uCameraPosition` and `uProjectionMatrix`: the pass's camera, which the bits read without declaring,
  through `camera` in WGSL. A perspective camera sees each ball from its own direction, and an orthographic one, such
  as a directional light's shadow map, sees every ball from one direction. `uProjectionMatrix[3][3]`, 0 for
  perspective and 1 for orthographic, picks which way each disc faces and which way each view ray runs.
- `session.renderer.material3d.compilePassShader`: compiles the material's shader for one pass around the pipe's bits.
  The opaque pass gets the whole material; a shadow map gets only what a depth needs. The pipe keeps one shader per
  pass and compiles on that pass's first draw.
- `session.renderer.material3d.bindMaterial`: binds the material to the shader before each draw, since materials of
  one kind share a shader.
- `BaseMaterial3D` and `MaterialUser`: the pipe takes any material. The discs carry no UVs, so a texture on the
  material draws as one flat colour, and a normal map is left out. The pipe joins `material.users` in `init` and
  leaves in `unload`, so `onMaterialShaderChanged` tells it to drop its shaders when the material's shader changes.
  `onMaterialPassesChanged` is empty, since `hasDraws` picks the pipe's passes.
- `renderer.material3d.materialStoreBuffer.register`: gives the material its row in the renderer's material store in
  `init`, before the first frame uploads the store.
- `DrawPipe`: the interface `BallPipe` implements. `onShaderSettingsChanged` drops the shaders when the view's fog,
  lights or shadows change. `renderableCount` and `renderableBounds` tell a directional light's shadow fit that the pipe
  casts shadows, and where. Here `stage.shadowOverFloor` sets the key light's `shadow.bounds`, so nothing calls them.
- `DrawModeBit` and `RenderPassBit`: `modes` is `SHADED | DEPTH`, and `hasDraws` answers yes for
  `RenderPassBit.OPAQUE` and `RenderPassBit.SHADOW`, so the balls draw with the solid meshes and into every shadow
  map. The disc faces the camera of whichever pass draws it, so in a shadow map it faces the light.
- `PipeDrawOptions` and `RenderSession`: what `draw` receives. The shader's first group is `session.globalBindGroup`,
  the view's values, and its second is `options.cameraData.bindGroup`, the pass's camera.
  `session.view3d.passByBit[options.passBit]` is the pass, and a shadow map draws with its `descriptor.state`.
- `Box`: the pipe's `bounds`, grown round every ball with `expandByPoint`. `index.ts` passes it to
  `stage.shadowOverFloor`, and `renderableBounds` adds it with `union` to the box a light fits by itself.
- `Geometry`, from `pixi.js`: a fan of 32 triangles for the disc, drawn once per ball, with the centres as an
  `instance` attribute.
- `BindGroup` and `UniformGroup`, from `pixi.js`: the group named `pipe`, a material shader's third, with the radius.
- `Shader`, `WebGLRenderer` and `WebGPURenderer`, from `pixi.js`: the compiled shader's type, and what `init` receives.
- `RendererType`, from `pixi.js`: `index.ts` checks `app.renderer.type`. On WebGL the pipe starts without the fetch,
  so the balls draw as flat discs, and the pane's box is greyed.
- `View3D` and its `pipes` option: `new View3D({ pipes: [balls] })` gives the view its pipe for its whole life.
- `Mesh3D`: the top ball, on the kit's clay sphere geometry and the same material as the pipe.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit, with damping and distance and angle limits.
- `Application`, from `pixi.js`.

## Controls

- Drag to orbit; the discs turn to face the camera, and the shading stays that of spheres.
- Pane: `fragmentFetch` takes the fetch out of the pipe's shaders. Every ball but the top one turns into the flat
  disc it is, lit as one flat face and cut in two by its own shadow. WebGL has no fragment fetch, so there
  `fragmentFetch` is unticked and greyed, and the pipe's balls stay flat discs.

## Files

- `index.ts`: the lesson. The pyramid's centres, the pipe, the view that takes it, the mesh on top and the pane.
- `BallPipe.ts`: the pipe. Its disc geometry, the `DrawPipe` and `MaterialUser` members, and its two bits: the disc
  in both languages and the fragment fetch in WGSL.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage` with `shadowOverFloor`, `clayGeometry`,
`clayMaterial`, `ThemePane`, `LoadingScreen`, `fitPortrait` and the palette.

## See also

- [Your own draw pipe](../shaders_custom-pipe/README.md): a pipe with a whole shader of its own, and no material.
- [Grass](../instancing_grass/README.md): `GrassPipe` draws with a material too, through a vertex `fetch` alone.
- [Extra bits](../shaders_extra-bits/README.md): bits on a mesh's material, in its other slots.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- shaders_impostor-pipe` checks the example against it on WebGPU; add `--update` to
retake it after an intended change. WebGL draws flat discs on purpose, so the check there is only that the page logs
no error or warning.
