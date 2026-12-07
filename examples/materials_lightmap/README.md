# Light map

Lighting a room with light baked in Blender, and no lights at all. `examples/assets/lightmap-room/bake.py` builds the
room in Blender from the theme kit's clay shapes, unwraps every surface into one shared atlas on a second UV set, bakes
the sun and sky with Cycles, and exports `room.glb` and the bake beside it. Each of the room's materials gets the bake
as a `Material3D` `lightMap` on the second UV set, while the floor's checks tile on the first. The view has no lights and
no environment, so the sun patch from the window, the wall's shadow across the back wall, the soft shadows and the pink
bounce under the sphere are all the bake. Full sun passes 1, which a PNG can't hold, so the bake stores every light at
half strength, and at intensity `2 * Math.PI` the room shows as Cycles renders it.

![A cutaway room on a white plinth against the light theme's pale backdrop: a white wall on the left with a round-cornered window, a white back wall crossed by the left wall's diagonal shadow, and a floor of lavender checks inside a white rim; sunlight through the window lays a bright skewed patch on the floor in front of a pink sphere, with a lilac octahedron in the shaded back corner, a purple cube topped by an orange pyramid in the far right corner, and a sky-blue torus in front casting a soft shadow; the pane in the top right shows Intensity 6.28 and Base colour on](reference.png)

## API

- `Assets.load`: the room's `Scene3DSource` and the bake's `Texture`. The glTF loader reads Blender's second UV map
  from `TEXCOORD_1` as the geometry's second UV set. Blender's exporter doesn't write the light map itself, so the code
  hands it to each material.
- `Model3D` `materials`: a function that gives this model a copy of each of the source's materials, made by
  `material.clone({ lightMap })`.
- `Material3D` `lightMap`: `{ texture: { texture, uvSet: 1 }, intensity }` turns the light map on. The pair puts the
  texture on the second UV set; a plain texture would read the first. The baked light adds to the light from the
  surroundings, so occlusion darkens it and it doesn't light metal. The bake is Cycles' Diffuse pass with Direct and
  Indirect on and Color off, stored linear, which is how the light map reads a texel. A full-strength bake shows as
  Cycles renders it at intensity `Math.PI`; this one holds half the light, so it opens at `2 * Math.PI`.
- `material.lightMap.intensity`: written by the pane, without rebuilding the shader.
- `material.baseColor` and `material.textures.baseColor`: swapped for white by the pane, so the bake shows alone.
- `View3D`, with its `environment` cleared so only the bake lights the room.
- `OrbitCamera` from `@pixi/3d/extras`: drag to orbit, kept in front of the walls and above the floor.
- `Application`, `Assets` and `Texture` from `pixi.js`.

## Controls

- Drag to orbit.
- Pane: `Intensity` sets the light map's intensity on every material, from 0 (dark) to 4π; `Base colour` off swaps the
  checks and clay colours for white, so only the baked light shows.

## Files

- `index.ts`: the lesson. Loading the room and the bake, the materials' light maps, and the pane.
- `examples/assets/lightmap-room/bake.py`: the Blender script that makes `room.glb` and its bake. Run it with
  Blender 5.1 or later after changing the room or its lights; its header gives the command.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage` (with `lights: false`, its floor hidden),
`ThemePane`, `LoadingScreen`, `fitPortrait`, and `THEMES` and `themeFromUrl` from the palette.

## See also

- [UV transform](../materials_uv-transform/README.md): moving the first UV set, which leaves the second alone.
- [Materials per model](../assets_model-materials/README.md): giving one model its own copies of a file's materials.
- [Shadows](../shadows_basics/README.md): real-time shadows from real lights, which a bake replaces.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- materials_lightmap` checks the example against it on WebGPU and WebGL; add `--update` to
retake it after an intended change.
