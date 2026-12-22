---
title: Interaction
description: Pointer events on 3D objects, hit volumes, propagation, dragging and picking without events.
category: events
---

# Interaction

3D nodes, the counterpart of 2D containers, take PixiJS's own pointer events. Set a node's {@link Container3D#eventMode | eventMode} and listen on it as you would on a 2D container. The event names, the capture and bubble phases and `cursor` are the same.

```ts
const button = new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D({ baseColor: 0x3399ff }) });
view3d.root.addChild(button);

button.eventMode = 'static';
button.cursor = 'pointer';
button.on('pointertap', () => console.log('clicked the cube'));
```

To PixiJS, a {@link View3D} is one 2D object. When the pointer is over it, the view casts a ray, a line from the camera through the pointer, into the scene. It finds the closest node the ray hits and sends the event to that node through its 3D parents. Finding that node is called picking.

[Pointer events](/3d/examples?example=interaction_pointer-events) shows hover, taps and the mouse wheel on 3D shapes.

## Event modes

`eventMode` takes the same values as in 2D, and every 3D node starts as `'passive'`:

- `'static'`: the view hit-tests the node, and the node fires its listeners.
- `'dynamic'`: like `'static'`, and the view also tests again while the mouse or pen stays still, so a node that moves under the pointer gets its enter and leave events.
- `'passive'`: the node fires no listeners. Under an interactive ancestor, the view still hit-tests it and sends the hit to that ancestor. So setting a model or group to `'static'` makes every mesh in it clickable.
- `'none'`: picking skips the node and everything under it.

The renderer's `eventMode` option sets the default only for 2D containers, so 3D nodes stay `'passive'` until you set them. Each pick tests every node that takes part, so set the mode only on the nodes and groups that need it.

## Hit volumes

The view hit-tests a node against its {@link Container3D#hitVolume | hitVolume}, the 3D version of `hitArea`. Left unset, a {@link Mesh3D} uses its geometry's bounding box, the smallest box that holds all its vertices. A plain {@link Container3D} has no shape of its own, so it gets events only through its children.

```ts
mesh.hitVolume = 'box'; // the bounding box, the default for a mesh
mesh.hitVolume = 'geometry'; // every triangle
mesh.hitVolume = new Sphere(new Vector3(0, 0, 0), 0.5); // a shape you choose, in the node's own space
mesh.hitVolume = new CapsuleGeometry(); // a simpler stand-in mesh, tested per triangle
```

- The bounding box is cheap, but around a round object its empty corners count as hits.
- `'geometry'` is exact, but it's the most work per pick. On a mesh of 64 triangles or more, as {@link HitVolume3DInput} says, the first ray to reach it builds a {@link Geometry3D#bvh | bvh}, a tree of boxes around its triangles, so later picks stay fast. Call {@link Geometry3D#buildBvh | buildBvh} while loading to keep that build out of the first click. After you edit the arrays in place, call {@link Geometry3D#unload | unload} so picking sees the edit, as [Unloading geometry](../../geometry/__docs__/geometry.md#unloading-geometry) explains. Picking skips the tree on a {@link Geometry3DOptions#dynamic | dynamic} geometry and tests every triangle on each pick. [Querying a mesh's triangles](../../geometry/__docs__/geometry.md#querying-a-meshs-triangles) gives the build's cost and shows how to run your own queries on the tree.
- A {@link Box} or {@link Sphere} you make can fit the object better, and is as cheap to test as the bounding box.

[Hit volumes](/3d/examples?example=interaction_hit-volumes) outlines each shape's volume and lets you switch it.

Per-triangle tests only work on ordinary triangle meshes with float positions. By default, gltfpack [quantizes](../../assets/__docs__/compression.md#mesh-quantization) a model's positions to integers. Such a model never hits per triangle, so give it the bounding box or a stand-in. {@link HitVolume3DInput} lists the other limits.

Skinning and morph targets are the ways a model changes shape as it animates. Picking reads a mesh's vertices as stored, so neither one moves what the ray hits or the default bounding box. Give an animated character a `Box` or `Sphere` that covers it in every pose.

A {@link Sprite3D}, like any mesh whose {@link Mesh3D#billboardMode | billboardMode} isn't `'none'`, turns to face the camera only when it's drawn. Picking still tests the unturned quad, which thins to an edge when seen from the side. Give it a `Sphere` too. A sphere set on a `Sprite3D` itself comes out squashed or stretched, so put the sphere on a group that holds the sprite instead. Set the group's `interactiveChildren` to `false` as below, and listen on the group.

Setting {@link Container3D#interactiveChildren | interactiveChildren} to `false` takes everything below a node out of picking, so the view tests the node's own hit volume in place of its children's. One box on a group then covers all its meshes, with one test instead of one per mesh:

```ts
target.eventMode = 'static';
target.hitVolume = 'box'; // on a group, it fits around the children once, when you set it
target.interactiveChildren = false;
```

## 3D event fields

A pointer listener on a 3D node gets a {@link Pointer3DEvent}, PixiJS's own event object with three {@link Event3DFields} added:

- {@link Event3DFields#hit3D | hit3D}: what the ray hit, as a {@link RaycastHit3D}, or `null` on a miss. Its `point` is in world space, the scene's own coordinates. A per-triangle hit also has the `normal`, the direction the surface faces, and `uv`, the texture coordinate under the pointer. Box and sphere hits report zeros for both. On a model whose texture coordinates are [quantized](../../assets/__docs__/compression.md#mesh-quantization), stored as integers, {@link RaycastHit3D#uv | uv} holds the hit's place in its triangle instead, so the painting below doesn't work there.
- {@link Event3DFields#target3D | target3D}: the 3D node the event is about. That's usually the node the ray hit or, when that node is `'passive'`, its nearest interactive ancestor. When you listen on a model, {@link RaycastHit3D#node | hit3D.node} is the mesh the ray hit.
- {@link Event3DFields#currentTarget3D | currentTarget3D}: the node whose listeners are running now.

With `uv`, painting on a mesh takes a few lines. Here the mesh shows a canvas as its texture, and each move with a button or finger down draws into it:

```ts
easel.eventMode = 'static';
easel.hitVolume = 'geometry';
easel.on('pointermove', (e) => {
  if (!e.hit3D || !e.buttons) return;
  context.fillRect(e.hit3D.uv.x * canvas.width, e.hit3D.uv.y * canvas.height, 8, 8);
  texture.source.update();
});
```

[Painting on a mesh](/3d/examples?example=interaction_paint) paints a ball this way. It sends the canvas to the GPU at most once a frame rather than on every move.

PixiJS reuses event objects, so `hit3D` and its vectors change with the next event. Copy any value you keep, as in `saved.copyFrom(e.hit3D.point)`.

## Propagation

An event travels through the 3D hierarchy the same way it does through the 2D one. Capture listeners such as `pointerdowncapture` run on the way down, and plain listeners run on the way back up. An `on*` handler property such as `onpointerdown` runs once per event, with the plain listeners. So a parent's handler runs after its child's, and a child's `stopPropagation()` stops it. To act on a parent first, use a capture listener.

[Event propagation](/3d/examples?example=interaction_event-flow) logs every node a press reaches on its way through a table, a tray and the shapes on the tray, and lets you choose which listener calls `stopPropagation()`.

`stopPropagation()` stops the event at the current node, and the view's plain `on()` listeners don't get it either. An {@link OrbitCamera} listens on the view, so stopping a press on an object keeps the drag from turning the camera, as [Dragging](#dragging) shows.

Plain `view3d.on()` listeners run after the 3D listeners and can read the 3D fields. On empty space, `target3D` is `null`. The view takes pointer events by default, so you don't need to set its `eventMode`.

A view's capture listeners, such as `view3d.on('pointerdowncapture', …)`, run before any 3D listener. Call `stopPropagation()` there, and no 3D node or plain view listener gets the event. A {@link TransformGizmo} does this with a press on one of its handles, so neither the scene nor an {@link OrbitCamera} sees it. The view's `on*` handler properties, such as `view3d.onpointerdown`, run before its capture listeners, and `stopPropagation()` in one has the same effect. `wheel` isn't covered: it still reaches the scene and the view's plain listeners, so an {@link OrbitCamera} still zooms.

## Clicks, hover and cursors

These work as in 2D:

- A press and release on the same node counts as a tap, however far the pointer moved. So a drag that orbits the camera and ends on the view taps the view. It taps the model too when it started and ended on one.
- A hovered node that you remove from the scene, or set to `'passive'` or `'none'`, gets no `pointerout` or `pointerleave`. Reset its hover look when you remove or disable it.

To act only on real clicks, ignore a tap that ends more than a few pixels from where the press began. These listeners on the view do that and select the clicked node, or nothing on empty space:

```ts
const pressedAt = new Point();

view3d.on('pointerdowncapture', (e) => pressedAt.copyFrom(e.global)); // runs even when a 3D listener stops the press
view3d.on('pointertap', (e) => {
  if (Math.hypot(e.global.x - pressedAt.x, e.global.y - pressedAt.y) > 8) return; // the user dragged the camera
  select(e.target3D); // null on empty space
});
```

Only the target's {@link Container3D#cursor | cursor} counts, so set it on the node that becomes `target3D`, even when your listener is on the view. Over empty space, and over a target without one, the view's own {@link IView3DEvents#cursor | cursor} shows.

A {@link Mesh3D} takes its colour from its material, so show hover and selection there: [swap materials](../../scene/__docs__/meshes.md#swapping-geometry-and-material), set `baseColor` on a material only that mesh uses, or [outline it](../../extras/__docs__/custom-materials.md#outlines). A model's meshes share their materials with every model built from the same file, so setting `baseColor` on one of those materials changes every model. To highlight one of a model's meshes, copy its material once with {@link BaseMaterial3D#clone | clone}, such as `mesh.material.clone({ baseColor: 0xffe08a })`, and swap the mesh to the copy and back. The copy keeps the mesh's textures.

## Dragging

A drag has to keep going after the pointer leaves the object, so listen for `globalpointermove`, which fires on every move anywhere on the page. Add the listener when the drag starts, and remove it on both `pointerup` and `pointerupoutside`. The node you pressed gets `pointerupoutside` when you release anywhere else. Each finger on a touch screen is its own pointer, so compare `pointerId` to keep two drags apart.

`e.global` is still the pointer's 2D position. To slide a crate across the floor, use {@link View3D#screenToWorld | screenToWorld} to find where the pointer's ray meets the floor's {@link Plane}. Keep the crate's offset from the point you grabbed:

```ts
const floor = new Plane(new Vector3(0, 1, 0), 0);
const point = new Vector3();

crate.eventMode = 'static';
crate.on('pointerdown', (e) => {
  e.stopPropagation(); // an orbit camera on the view never sees this press
  if (!view3d.screenToWorld(e.global, floor, point)) return;
  const id = e.pointerId; // e is reused, so copy what the listeners below need
  const dx = crate.position.x - point.x;
  const dz = crate.position.z - point.z;

  const onMove = (move: Pointer3DEvent): void => {
    if (move.pointerId === id && view3d.screenToWorld(move.global, floor, point)) {
      crate.position.set(point.x + dx, crate.position.y, point.z + dz);
    }
  };
  const onEnd = (end: Pointer3DEvent): void => {
    if (end.pointerId !== id) return;
    crate.off('globalpointermove', onMove);
    crate.off('pointerup', onEnd);
    crate.off('pointerupoutside', onEnd);
  };

  crate.on('globalpointermove', onMove);
  crate.on('pointerup', onEnd);
  crate.on('pointerupoutside', onEnd);
});
```

[Dragging objects](/3d/examples?example=interaction_drag) drags shapes across a level plane, holding each by the point you grab.

To move, turn and scale a node with handles, as in a 3D editor, use {@link TransformGizmo} from `@pixi/3d/extras`. Set its {@link TransformGizmo#target | target} to the node to edit. To record an undo step, save the node's `position`, `quaternion` and `scale` on the gizmo's `start` event. A turn writes the {@link Container3D#quaternion | quaternion} and leaves `rotation` as it was ([Rotation and quaternion](../../__docs__/concepts/scene-graph.md#rotation-and-quaternion)). [Transform gizmo](/3d/examples?example=interaction_transform-gizmo) selects a shape with a tap and moves, turns or scales it.

## Picking without events

{@link View3D#raycast | raycast} casts the same ray through any point in global coordinates and returns the closest hit, without an event. Use it where no pointer event gives you the point, such as aiming from the middle of the screen in a first-person game. Pass it a hit from {@link createRaycastHit3D} to fill, so a pick on every frame makes no garbage:

```ts
const aim = createRaycastHit3D();
const middle = { x: 0, y: 0 };

app.ticker.add(() => {
  middle.x = app.screen.width / 2;
  middle.y = app.screen.height / 2;
  crosshair.tint = view3d.raycast(middle, aim) ? 0xff4444 : 0xffffff;
});
```

On a hit, {@link RaycastHit3D#target | aim.target} is the node an event would go to, the same node as `target3D`. A raycast tests the same nodes that events do, so in a scene with nothing interactive it always misses.

`raycast` always casts from the camera and stops at the nearest hit. {@link View3D#raycastAll | raycastAll} takes any ray in world space and tests the triangles of every visible mesh, whatever its `eventMode`. It skips {@link BatchedMesh3D} slots, {@link ParticleContainer3D | particles}, and any mesh whose `billboardMode` isn't `'none'`, such as a {@link Sprite3D}. Like a `'geometry'` [hit volume](#hit-volumes), it never hits a model with quantized positions. It writes every triangle the ray crosses into an array, nearest first, and returns how many. A closed mesh appears twice, where the ray goes in and where it comes out. A level editor uses it to select the next object back each time you click the same spot:

```ts
const ray = new Ray();
const hits: RaycastHit3D[] = [];
const order: Container3D[] = []; // each mesh once, nearest first
let selected: Container3D | null = null;

view3d.on('pointertap', (e) => {
  const count = view3d.raycastAll(view3d.screenToRay(e.global, ray), hits);
  order.length = 0;
  for (let i = 0; i < count; i++) if (!order.includes(hits[i].node)) order.push(hits[i].node);
  const at = selected ? order.indexOf(selected) : -1;
  selected = order.length > 0 ? order[(at + 1) % order.length] : null;
});
```

`raycastAll` never shortens the array, so the entries past `count` are left from earlier calls. Read only the first `count`. To skip some meshes, put them on a {@link Mesh3D#layers | layers} bit of their own and leave that bit out of the `layers` option. {@link Raycast3DOptions} also takes a filter and a maximum distance. For a ray against one mesh in its own space, use {@link TriangleBvh#raycast} on its {@link Geometry3D#bvh | geometry.bvh}, as [Querying a mesh's triangles](../../geometry/__docs__/geometry.md#querying-a-meshs-triangles) shows.

## 2D content and the view

The view's {@link IView3DEvents#containsPoint | containsPoint} returns `true` anywhere in its rectangle. That's why a click on empty space still reaches the view, and also why interactive 2D content behind the view never gets the pointer. There are three ways around this:

- Put the 2D content above the view in the display list. It draws on top, and a press on it never reaches the view or an `OrbitCamera` on it.
- Give the view a {@link IView3DEvents#hitArea | hitArea} that covers only part of it. Outside that area, events reach what's behind the view.
- Set the view's `eventMode` to `'none'` when its scene needs no pointer at all.

## Next steps

- [View3D and 2D content](../../__docs__/concepts/view3d.md): converting between screen and world positions.
- [Camera controls](../../extras/__docs__/camera-controls.md): the orbit and first-person controllers.
