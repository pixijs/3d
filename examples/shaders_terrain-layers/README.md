# Terrain layers

A heightmap raised into hills and painted from one 2D array texture. Grass, dirt, rock and snow sit in the four
layers of a single texture with one sampler, and the shader picks a layer for every pixel from its height and slope:
grass low down, then dirt, then rock, snow above the snow line, and rock on steep faces at any height. Declaring a bit's
slot as `texture_2d_array<f32>` gives its sample functions a layer argument, so a shader picks among many images by a
number it computes. This one blends the two layers either side of that number, so each pixel costs two samples however
many layers the array holds.

![A square of green hills over the light checker floor, with a tall ridge on the left whose steep sides are grey-lilac rock and whose crest is streaked with snow, a smaller snowy peak on the right, and brown dirt where grass meets rock; the pane in the top right shows terrainHeight 2.20, snowLine 0.50 and rockSlope 0.50](reference.png)

## API

- `ShaderBit` with `textures: [{ name: 'layers', type: 'texture_2d_array<f32>' }]`: the slot is declared as an
  array, so the bit's `sampleLayers(uv, layer)` takes the layer as an `i32` (`int` in GLSL) after the uv. A plain
  name, like the height bit's `textures: ['height']`, declares an ordinary 2D slot.
  - `heightBit` reads the heightmap in `vertex.beforeTransform` with `sampleHeightDirect`, at mip 0, since
    `sampleHeight` works only in the fragment stage. It adds the height times `material.terrainHeight` to `position.z`,
    turns `normal` to the slope, and hands the height to the fragment stage through the `vTerrainHeight` varying
    (`interStage`). Its `level: 'shape'` keeps it in the shadow pass, so the hills cast the shadow of their raised
    shape.
  - `layersBit` in the `fragment.material` slot turns height and slope into a layer number from 0 to 3, reads the
    two layers either side of it and blends them, then multiplies `albedo` by the `decodeColor` of the result.
- `BufferImageSource` with `arrayLayerCount: 4`: one source holding all four layers, their RGBA bytes one after
  another. `format: 'rgba8unorm'` matches the canvas's byte order, `autoGenerateMipmaps` gives each layer its own
  mips, `addressMode: 'repeat'` lets the layers tile and `maxAnisotropy` keeps the ground sharp at a low angle.
- `Material3D` with `extraBits: [heightBit, layersBit]` and `textures: { height, layers }`: the bits' slots join the
  lit material's, and the `textures` option fills them by name. A slot declared as an array takes only an array
  texture.
- `material.data`, typed as `Material3DData` with the bits' `TerrainData`: the pane binds `terrainHeight`,
  `snowLine` and `rockSlope` directly.
- `PlaneGeometry` with 160 segments a side, about one vertex for every texel and a half of the heightmap, turned to
  face up. `Mesh3D` puts it in the scene.
- `View3D`: the 3D scene inside pixi's stage, and its `camera`.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit, with damping and distance and angle limits.
- `Application`, `Assets` and `Texture` from `pixi.js`.

## Controls

- Drag to orbit.
- Pane: `terrainHeight` sets how tall white in the heightmap stands, in world units; `snowLine` the height, 0 to 1 of
  the heightmap, above which the ground is snow; `rockSlope` how steep ground turns to rock, from 0 for flat to 1 for
  a cliff.

## Files

- `index.ts`: the lesson. The array texture, the material with both bits, the terrain, the camera and the pane.
- `terrainBits.ts`: the two bits' shader code, WGSL and GLSL, and their `TerrainData` fields.
- `scene.ts`: reads the four ground images back through a canvas into one buffer, layer after layer.

The ground images and the heightmap are in `examples/assets/terrain/`: four tiling 256 px textures and a 256 px
greyscale heightmap, made with Playbot's asset generator, the heightmap softened with a blur afterwards.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, `ThemePane`, `LoadingScreen`, `fitPortrait`
and the palette.

## See also

- [Extra bits](../shaders_extra-bits/README.md): your own shader code added to a built-in material.
- [Your own material](../shaders_custom-material/README.md): a whole material built from your own bit on
  `BaseMaterial3D`.
- [Geometry from arrays](../geometry_custom/README.md): building a mesh's vertices yourself instead of moving them in
  the shader.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- shaders_terrain-layers` checks the example against it on WebGPU and WebGL; add
`--update` to retake it after an intended change.
