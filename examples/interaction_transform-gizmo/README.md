# Transform gizmo

Moving, turning and stretching a shape with the handles of a `TransformGizmo`, as in an editor. The picture shows three
clay shapes on the floor with the gizmo on the orange cube, turned 30°, in three.js's colours: pure red, green and blue
arrows along the world's axes, a see-through square for each pair of axes and a faint white ball in the middle. The
handles keep their size on screen at any distance, draw over the cube and take no light from the scene. A press on a
handle belongs to the gizmo, so the camera stays still while it's held; a press anywhere else still selects or orbits.

![Three clay shapes on the light checker floor seen from above and to the right: a sky pyramid on the left, a lilac torus on the right, and in the middle an orange cube turned 30° carrying the gizmo, a red arrow pointing right, a green arrow up and a blue arrow toward the viewer, with small see-through red, green and blue squares between them and a faint white ball at the cube's centre; the pane in the top right shows mode translate, space world, snap off, fixedSize on and size 100](reference.png)

## API

- `TransformGizmo` from `@pixi/3d/extras`, built with `view` and `target`: it adds its handles to `view3d.root`, listens
  on the view and places itself from `Ticker.shared` each frame. `update()` places it once by hand, for the first
  frame before the ticker runs.
- `mode` (`TransformGizmoMode`): `'translate'` moves the shape with an arrow, a square or the centre; `'rotate'` turns
  it with a ring or the outer ring that faces the camera; `'scale'` stretches it with a handle and grows it evenly with
  the centre. W, E and R set it from the keyboard.
- `space`: `'world'` handles follow the world's axes, `'local'` the shape's own, which differ on the turned cube.
  `'scale'` always follows the shape's own.
- `translationSnap`, `rotationSnap` and `scaleSnap`: steps of half a unit, 15° and a quarter, or `null` for none.
- `size` and `fixedSize`: the length of an arrow, in pixels while `fixedSize` keeps the gizmo one size on screen, or in
  world units with it off, so the gizmo grows and shrinks on screen as the camera zooms. When `fixedSize` goes off, the
  pane sets `size` to 0.8, the cube's height, and hides the pixel slider.
- `target`: the shape the gizmo edits, or `null` to hide it. The view's `pointertap` listener sets it from
  `e.target3D`, and skips the tap that ends an orbit drag, which pixi sends too.
- The `'start'` and `'end'` events: a ghost of the shape shows its pose from the press until the release. `'start'`
  comes before the shape changes, where an editor would note the pose for undo.
- `cancel()`: Escape mid-drag puts the shape back on its ghost and ends the drag.
- `Mesh3D` with `eventMode: 'static'` and `hitVolume: 'geometry'`: each shape takes taps, picked by its triangles.
  `Container3D` types the shapes' parent.
- `View3D` from `@pixi/3d`, and `OrbitCamera` from `@pixi/3d/extras`: drag anywhere off the handles to orbit, damped.
- `Application` from `pixi.js`.

## Controls

- Drag a handle to move, turn or stretch the selected shape; a hovered handle turns yellow, with the arrows a square
  moves along. Escape mid-drag puts the shape back. Tap a shape to select it, tap the floor to clear the selection, and
  drag anywhere else to orbit. W, E and R pick translate, rotate and scale.
- Pane: `mode`, `space`, `Snap` (half a unit, 15° and a quarter, all at once), `fixedSize` and `size` (60 to 160 px,
  shown while `fixedSize` is on).

## Files

- `index.ts`: the lesson. The gizmo, its events, tap to select, the keys and the pane.
- `scene.ts`: the three clay shapes and where they stand; the cube is turned so its axes differ from the world's.
- `visuals.ts`: a ghost per shape, shown at the pose a drag started from.

From the theme kit (`examples/shared/theme/README.md`): `ThemeStage`, `clayGeometry` and `clayMaterial`,
`GhostHelper`, `ThemePane`, `LoadingScreen` and `fitPortrait`.

## See also

- [Dragging objects](../interaction_drag/README.md): the drag plane under a move, written by hand.
- [Event propagation](../interaction_event-flow/README.md): how a stopped press keeps the camera still.
- [Transforms](../scene_transforms/README.md): the transform the gizmo writes.

## Reference image

`reference.png` is the page at 1280 × 720 on WebGPU and the light theme, 30 frames (0.48 s) after it comes up.
`npm run test:example-shots -- interaction_transform-gizmo` checks the example against it on WebGPU and WebGL; add
`--update` to retake it after an intended change.
