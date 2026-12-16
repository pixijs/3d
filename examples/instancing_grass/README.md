# Grass

A field of 20,000 grass blades that the GPU places, culls and sways, drawn by a pipe beside the view's meshes.
`GrassPipe` joins the view through its `pipes` option and draws in the view's own passes: the opaque pass and each
cascade of the key light's shadow map. The blades wear an ordinary `Material3D` with a `'mask'` texture, so each blade
is cut to a point, lit like any mesh, shadowed by the logo above it, and casts blade-shaped shadows of its own. Lower
`drawDistance` and whole patches of the far field go at once: the cull keeps or drops a patch about 4 metres across,
never a single blade.

![A field of lilac grass blades leaning in the wind across the light checker floor, with the pink PixiJS logo floating above it and its shadow darkening the blades below; the pane in the top right shows a wind folder with strength 0.30, direction 20 and sway on, drawDistance 30 and 20000 blades](reference.png)

## API

- `GrassPipe` from `@pixi/3d/extras`: the field, built from `size`, `density`, `bladeHeight` and `bladeWidth`, and its
  `material`. `castShadow` is fixed at construction, since the view reads which passes a pipe draws in only once.
  Every shadow cascade draws the field again. `wind` holds a `direction` and a `strength` the pipe reads every frame,
  `time` is the seconds of wind the app advances, and `drawDistance` is how far from the camera a patch still draws.
  Past `thinDistance`, 10 metres unless set, blades fade out one by one and the rest widen to cover the same ground,
  so far grass costs less without bare patches. `bladeCount` is the field's size in blades. On WebGPU a compute pass
  culls the patches for each camera and the blades draw with one indirect draw; on WebGL the CPU culls and the blades
  draw instanced.
- `View3D` with its `pipes` option: the view calls each pipe after its meshes, in every pass whose mode the pipe has.
  Grass draws nothing in the transparent pass, where its `hasDraws` answers no.
- `Material3D` with `baseColorTexture`, `alphaMode: 'mask'` and `doubleSided`: the mask cuts each blade's outline from
  the texture's alpha in the colour pass and the shadow map alike. A `'blend'` material throws, since the blades
  aren't sorted back to front.
- `BufferImageSource` and `Texture` from `pixi.js`: the blade texture, written as premultiplied pixels. `Color` turns
  the palette's root and tip colours into bytes.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit, kept above the blades' tips.
- `Application` from `pixi.js`.

## Controls

- Drag to orbit.
- Pane: the `wind` folder sets `strength`, the wind's direction in degrees, and stops the sway; `drawDistance` drops
  far patches; `Blades` shows `bladeCount`.

## Files

- `index.ts`: the lesson. The blade material, the grass pipe and the view it joins, the wind and the pane.
- `scene.ts`: the blade texture, a pointed blade in the palette's purples.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, whose key light casts the shadows, `loadPixiLogo`,
`ThemePane`, `LoadingScreen` and `fitPortrait`.

## See also

- [Alpha](../materials_alpha/README.md): the `'mask'` alpha mode on ordinary meshes.
- [Shadows](../shadows_basics/README.md): the shadow flags and the shadow map the grass draws into.
- [Batching](../instancing_batching/README.md): many meshes in a few draws, culled on the CPU or the GPU.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- instancing_grass` checks the example against it on WebGPU and WebGL; add `--update` to
retake it after an intended change.
