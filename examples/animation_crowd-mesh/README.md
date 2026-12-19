# Crowd mesh

Thousands of animated characters in one draw call, each playing its own clip from its own time. Fifteen hundred
Khronos foxes (`model('gltf.Fox')` from `examples/assets/manifest.ts`) circle the floor in rings, walking, running or
standing about, and fade into the fog. `bakeCrowd` plays the fox's clips once at load into a texture of poses, and a
`CrowdMesh3D` poses every fox from it on the GPU, so the herd is one draw call, plus one in the shadow pass, however
many foxes it holds. The CPU sets each fox's clip once and moves it round its ring each frame; the legs are the GPU's.

![Rings of orange foxes on the light checker floor, seen from above and behind, walking and running anticlockwise round an open middle, thinning into the pale fog at the top; the pane in the top right shows Foxes 1500, Draws 1, Shadow draws 1, Clip mixed and crossfade 0.40](reference.png)

## API

- `bakeCrowd` from `@pixi/3d/extras`, with a `CrowdKindOptions` of `source` and `clips`: plays Survey, Walk and Run
  at 30 poses a second into one half-float texture, which every crowd made from it shares.
- `CrowdMesh3D` from `@pixi/3d/extras`, a `BatchedMesh3D`: `size` slots for the largest herd, `cull: 'gpu'` to skip the
  foxes behind the camera with bounds the bake padded to hold every pose, and `autoUpdate: false` so the frame loop's
  `update(ticker)` moves the crowd's clock. `add(source)` puts a fox in and returns its id, `remove(id)` hides its
  slot for the next `add`, and `setTransform(id, x, y, z, yaw, scale)` places it each frame. `play(id, clip, options)`
  starts a clip with a `CrowdPlayOptions` `offset`, so neighbours don't step in time, and `crossfade(id, clip,
  duration, options)` blends into the pane's clip. `materials` holds the crowd's copy of the fur.
- `Material3D`: the crowd's fur copy, set to `roughness` 1, since Fox.glb has no normals.
- `RenderGraphDebugger` from `@pixi/3d/extras`: `capture()` reads the frame drawn last, and the pane counts the draws
  whose `materialIds` include the fur's `uid`, split by the `shadow` pass.
- `DirectionalLight`: the stage's key, switched to `shadow.cascades` 2 with a `maxDistance` of 40, so the shadows
  follow the camera across a herd too big for one box.
- `Scene3DSource`, loaded once with `Assets` from `pixi.js`.
- `View3D` and its `camera`, `OrbitCamera` from `@pixi/3d/extras`, and `Application` from `pixi.js`.

## Controls

- Drag to orbit.
- Pane: `Foxes` sets the herd's size, `Draws` and `Shadow draws` read its draw calls, `Clip` crossfades every fox into
  Survey, Walk or Run (or back to a clip per ring with `mixed`), and `crossfade` sets how long that blend takes.

## Files

- `index.ts`: the lesson. The bake, the crowd, adding and removing foxes, crossfading them, and moving them each frame.
- `scene.ts`: `getHerdSeat`, the ring and starting place of each fox, and `MAX_FOXES`.
- `controls.ts`: the pane, and the draw counts read from a `RenderGraphDebugger` capture after each size change.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage` with its fog pushed back, `ThemePane`,
`LoadingScreen` and `fitPortrait`, with `THEMES` and `themeFromUrl`.

## See also

- [Crowd](../animation_crowd/README.md): a `Model3D` per fox, each with its own skeleton and player, for a few dozen
  characters you need bones on.
- [Playing clips](../animation_clips/README.md): one player's states, blended and crossfaded.
- [Instance data](../instancing_instance-data/README.md): per-slot values a shader bit reads, which a crowd's clips
  ride on.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- animation_crowd-mesh` checks the example against it on WebGPU and WebGL; add `--update`
to retake it after an intended change.
