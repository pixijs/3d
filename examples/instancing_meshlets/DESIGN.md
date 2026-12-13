# Meshlets: design

Design only, written on 8 December 2026 against `269e5a66`, the head of `gpu-driven-grass-pipe` (draft PR pixijs/3d#96). Nothing here is built. An Opus task builds it from this file and keeps [ENGINE-LOG.md](ENGINE-LOG.md) as it goes.

The goal is Mat's: build a meshlet renderer as a decent-looking example on the draw-pipe API, and write down what it wished the engine had. The example is the test. The log is the result.

**13 December 2026.** This file is the first design, kept as the record of where the example started. The pipe has since been rebuilt, and three things below no longer hold. It builds a cluster hierarchy and picks detail per cluster on the GPU, where this design picks a fixed level per object. It has an occlusion test, against a depth it draws itself. And it takes any mesh, textured ones included, where this design is stones only. [README.md](README.md) says what the pipe does now, and the last section of [ENGINE-LOG.md](ENGINE-LOG.md) what the rebuild asked of the engine.

Names in this file that are not in backticks don't exist yet. `npm run test:docs` checks every backticked name against the source, so give them backticks only once the code is there.

## What it is

A draw pipe from outside the engine, MeshletPipe, with the `id` `'meshlets'`. The view hands it every `Mesh3D` whose `renderPipeId` is `'meshlets'`. The pipe cuts each geometry into meshlets of 64 triangles once, keeps every geometry in one pair of GPU buffers, and each frame:

1. culls meshlets on the GPU, in a compute pass per camera, in `prepare`
2. draws what is left with one indirect draw per material, in `draw`

The materials are ordinary `Material3D`s compiled through compileMaterialShader, so the stones are lit, shadowed, fogged and tone mapped like any mesh, and they cast shadows through `DrawModeBit.DEPTH`.

This is the shape the earlier study pointed at for Pixi3D, "Spawn's middle path": fixed levels of detail picked per object on the GPU, plus culling in small chunks. It is the same shape as three.js r187's meshlet pipeline. It is not Nanite. There is no cluster hierarchy, no streaming and no occlusion culling.

## The picture

Rings of carved clay standing stones on the theme kit's floor, one tall stone in the middle, fading into the stage's fog. The rings cycle through six palette colours, so the scene has six materials. The stones are high-poly on purpose: grooves and bumps that need the triangles.

The pane tells the perf story with numbers the reader can check against the picture:

- `drawn by`: meshlets or meshes. It sets every stone's `renderPipeId` to `'meshlets'` or `'mesh'`, so the same nodes draw through the meshlet pipe or the engine's own mesh pipe.
- `show`: the materials, or each meshlet in its own colour. The second is the only way to see a meshlet at all.
- `freeze cull`: pins the camera the cull tests against. The reader then orbits away and sees what the cull kept: a wedge of stones, each missing its far side. A `FrustumHelper` from the theme kit marks the pinned camera.
- `cone cull`: turns the facing test off and on, which shows in the frozen view and in the counts.
- `detail`: the size on screen at which a stone drops a level. Phase 2.
- Read-only rows: meshlets drawn of meshlets in the scene, triangles drawn of triangles in the scene, and draw calls.

It opens on the light theme, shaded, drawn by meshlets, nothing frozen.

## Decisions

| Question                    | Decision                                                                                                   | Why                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| What is a scene node        | A plain `Mesh3D` with `renderPipeId: 'meshlets'`                                                           | It is the documented route, it already carries geometry, material and transform, and switching the id gives the A/B for free     |
| Meshlet size                | 64 triangles, fixed                                                                                        | three.js uses 64. A fixed size makes every meshlet one instance of a 192-vertex draw                                             |
| How a meshlet draws         | Vertex pulling: no vertex buffer, the vertex stage reads indices and vertices from storage buffers         | WebGPU has no multi-draw, so one instanced draw has to cover meshlets with different triangles                                   |
| Materials                   | One indirect draw per material, each with its own range of the visible list                                | compileMaterialShader on WebGPU compiles one material per draw. See entry 1 of the log                                           |
| Geometry store              | The pipe's own: one vertex buffer, one index buffer, one bounds buffer for every geometry                  | The engine's atlas feeds vertex attributes, and a pipe from outside can't reach it                                               |
| Material store              | The engine's, through compileMaterialShader and `bindMaterial`                                             | Material values and textures then update with no code in the pipe                                                                |
| Cull state                  | One per PipeDraw.cameraData, culled once a frame, freed after 120 frames unused                            | As `GrassPipe` does. Every cascade is a camera                                                                                   |
| Building meshlets           | In the example, on the CPU, when a geometry is first attached. Sort triangles by Morton code, cut every 64 | Examples import only the public API, so no meshoptimizer. About 40 lines, and good enough for culling                            |
| WebGL                       | The stones draw through the engine's mesh pipe                                                             | WebGL has no compute and no storage buffers. three.js does the same. A CPU cull of 400,000 meshlets per camera is not a fallback |
| Levels of detail            | Phase 2: four levels per stone shape, picked per mesh in the compute pass                                  | Without levels a far stone costs as much as a near one, and no meshlet renderer ships that way                                   |
| Occlusion culling           | Not built                                                                                                  | A pipe can't read the depth pyramid. Gap 2 of `docs/specs/pipes.md`                                                              |
| Engine changes in the build | None. A gap gets a workaround and a log entry                                                              | The log is the point                                                                                                             |

## A frame

The order is the view's (`docs/architecture.md`, "A frame"), with what the pipe does at each call:

| Call                                     | When                                             | The pipe                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attach`, `detach`                       | A node joins or leaves, possibly before `init`   | Adds or removes the mesh in a CPU list and marks the store dirty. Touches no GPU object                                                                  |
| `init`                                   | First render, and the first after an unload      | Makes the compute pipeline and the GPU buffers                                                                                                           |
| `update`                                 | Once a frame, after the scene update             | Builds meshlets for new geometries, rebuilds the buffers when the store is dirty, copies each mesh's `worldTransform`, counts the frame for idle cameras |
| `prepare`                                | Before each pass binds its target                | Culls for `draw.cameraData`, unless it already has this frame. One encoder, submitted at once                                                            |
| `draw`                                   | Inside each forward pass and each shadow cascade | In the opaque pass and the shadow pass: one `drawIndirect` per material from that camera's cull                                                          |
| `hasDraws`                               | Every pass, every frame                          | True for `RenderPassBit.OPAQUE` and `RenderPassBit.SHADOW` while it holds a mesh                                                                         |
| `renderableCount` and `renderableBounds` | The directional light's shadow fit               | The mesh count, and one box around every mesh's sphere, kept by `update`                                                                                 |
| `onShaderSettingsChanged`                | Fog, lights, shadows or the tone curve changed   | Drops its compiled shaders                                                                                                                               |
| `unload`                                 | The view unloads                                 | Frees GPU buffers, the pipeline and the shaders. Keeps the CPU meshlets                                                                                  |

## Data

All of it is the pipe's own, in pixi `Buffer`s, so pixi binds them for the draw and `renderer.buffer.getGPUBuffer` hands them to the compute pass, as `GrassCullStateGpu` does.

Static, rebuilt when a mesh attaches, detaches or swaps its geometry or material:

| Buffer         | One entry per            | Bytes | Holds                                                                                                   |
| -------------- | ------------------------ | ----- | ------------------------------------------------------------------------------------------------------- |
| vertices       | vertex of every geometry | 16    | Position, and the normal packed into the fourth float as two signed 16-bit numbers                      |
| indices        | corner of every meshlet  | 4     | 192 per meshlet, as indices into vertices. A short meshlet repeats its last corner, which draws nothing |
| meshlet bounds | meshlet                  | 32    | A sphere, then a cone axis and cutoff, in the geometry's space. meshoptimizer's names                   |
| meshes         | attached mesh            | 80    | World matrix, largest scale, which material draw it belongs to, hidden or not                           |
| items          | meshlet of every mesh    | 4     | The mesh's row and the meshlet's index in one `u32`: 14 bits and 18 bits. Phase 1 only                  |

Per camera, made on the camera's first cull:

| Buffer    | Bytes           | Holds                                                                                                                      |
| --------- | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| cull      | 128             | Six planes, the eye, the item count, the flags                                                                             |
| draw args | 16 per material | `drawIndirect`'s four numbers. The cull adds to each instance count. `firstInstance` is where that material's range starts |
| visible   | 4 per item      | The items that passed, each material's in its own range                                                                    |
| work      | 4 per item      | Phase 2: the items of the level each visible mesh picked                                                                   |

A geometry shared by many meshes is stored once. A material's range is as long as the meshlets of its meshes, so it can never overflow.

Limits, stated once in the pipe's doc: 16,384 meshes and 262,144 meshlets, which is 16.7 million stored triangles.

## Building meshlets

A pure function, buildMeshlets, from a geometry's positions, normals and indices to vertices, corner indices and bounds:

1. Give each triangle the Morton code of its centre, in the geometry's box. Sort.
2. Every 64 triangles in that order is a meshlet. Neighbours in Morton order are neighbours in space, so the meshlets come out compact.
3. Sphere: the centre of the meshlet's corners and the furthest corner from it.
4. Cone: the axis is the normalised sum of the triangle normals. With `d` the smallest dot of the axis with any of them, the cutoff is `sqrt(1 - d * d)`, or 1 when `d` is under 0.1, which never culls.

It runs once per geometry and takes a few milliseconds for 50,000 triangles. The example builds every shape behind the loading screen.

## The cull

One compute shader, one thread per item. Phase 1:

```wgsl
struct DrawArgs { vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32 };

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= cull.counts.x) { return; }

  let item = items[id.x];
  let mesh = meshes[item >> MESHLET_BITS];
  let bounds = meshletBounds[item & MESHLET_MASK];
  if (mesh.info.z == 0.0) { return; }

  let centre = (mesh.world * vec4<f32>(bounds.sphere.xyz, 1.0)).xyz;
  let radius = bounds.sphere.w * mesh.info.x;

  for (var p = 0u; p < 6u; p = p + 1u) {
    if (dot(cull.planes[p].xyz, centre) + cull.planes[p].w < -radius) { return; }
  }

  let axis = normalize((mesh.world * vec4<f32>(bounds.cone.xyz, 0.0)).xyz);
  let toMeshlet = centre - cull.eye.xyz;
  let facesAway = dot(toMeshlet, axis) >= bounds.cone.w * length(toMeshlet) + radius;
  if (cull.eye.w > 0.0 && facesAway) { return; }

  let drawIndex = select(u32(mesh.info.y), 0u, cull.counts.y == 1u);
  let slot = drawArgs[drawIndex].firstInstance + atomicAdd(&drawArgs[drawIndex].instanceCount, 1u);
  visible[slot] = item;
}
```

- The facing test is meshoptimizer's, for a cone with no apex.
- Before each cull the pipe writes the camera's planes and eye, and writes the draw args back from a CPU copy with zero counts. Both are `queue.writeBuffer` calls ahead of the submit, as grass does.
- A shadow cascade skips the facing test, since the depth state draws both faces. It also puts every survivor in draw 0 when no material's shadow shader reads its material, so a cascade is one draw.
- While `freeze cull` is on, the pipe keeps the planes and the eye it last wrote for the view's main camera and still culls every frame, so the other rows keep working.
- For the read-only rows, every tenth frame the main camera's cull also copies its draw args into a buffer the pipe maps and reads. The numbers arrive a few frames late.

## The draw

One bit fills the engine template's vertex hole, as `grassBitGpu` does. It declares no attribute:

```wgsl
@vertex
fn mainVertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) slot: u32) -> VertexOutput {
  var output: VertexOutput;

  let item = uMeshletVisible[slot];
  let mesh = uMeshletMeshes[item >> MESHLET_BITS];
  let stored = uMeshletVertices[uMeshletIndices[(item & MESHLET_MASK) * MESHLET_CORNERS + corner]];

  var position = vec4<f32>(stored.xyz, 1.0);
  var normal = meshletNormal(bitcast<u32>(stored.w));
  var tangent = vec3<f32>(0.0);
  var uv = vec2<f32>(0.0);
  var modelMatrix = mesh.world;

  {{vertexInput}}
  {{vertexBeforeTransform}}

  var worldPosition = modelMatrix * position;
  let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
  var worldNormal = modelMatrix3 * normal;
  var clipPosition = camera.uViewProjectionMatrix * worldPosition;

  {{vertexAfterTransform}}
  {{vertexEnd}}

  output.position = clipPosition;
  output.vPosition = worldPosition.xyz;
  output.vNormal = worldNormal;
  output.vUV = uv;

  return output;
}
```

- `instance_index` counts from `firstInstance` in WebGPU, so `slot` indexes the visible list with no offset uniform. That needs the `'indirect-first-instance'` feature, which the engine's own mesh pipe needs too.
- The `pipe` group holds four storage buffers, all read in the vertex stage: visible, meshes, indices, vertices. The limit is 8 per stage.
- The group is one per camera, because the visible list is. It repeats the three static buffers.
- Per pass, per material: compileMaterialShader(material, draw.passBit, session, bits) once, kept in a map until `onShaderSettingsChanged`. Then `bindMaterial`, groups 0, 1 and 2, and `renderer.encoder.drawIndirect` with the offset of that material's args. No `MaterialShaderInputs`: the vertex stage sets every local itself.
- The geometry passed to `drawIndirect` has no attribute and no index buffer. Step 1 of the build checks that pixi and the compiler take that. If either refuses, the fallback is a 192-entry `uint32` corner attribute.
- `show: meshlets` draws the same visible list through a second shader from `compileViewShader`: a colour hashed from the item, shaded by the normal against a fixed light. It skips the materials, so it is one draw. Check first whether a bit's fragment slot can tint the material shader instead, which would keep fog and shadows in that view.

## Shadows

The pipe's `modes` is `DrawModeBit.SHADED | DrawModeBit.DEPTH`. Each cascade is a `cameraData` of its own, so it gets its own cull state: with four cascades that is five culls a frame and five submits. The shadow pass uses a `State` from `stateFor3D` with culling off, as grass does.

`renderableBounds` returns one box around every mesh. Check what the light's fit does with more than 256 casters before relying on it (`docs/specs/pipes.md`, the note on #90).

## Phase 2: levels

Each stone shape comes in four levels, each a quarter of the triangles of the one before. The scene builds them from the same formula at fewer segments, as Spawn's procedural geometry does. The pipe takes them as an option, a map from a mesh's geometry to its coarser levels.

The cull becomes three dispatches in one compute pass:

1. One thread per mesh. Test the mesh's sphere against the planes. Work out its radius in pixels from its distance to the eye, the projection and the viewport height. Level 0 draws while that is over `detail`, and each level after takes over at half the size before. Claim that level's meshlet count in the work list with `atomicAdd`, and write its items there.
2. One thread. Turn the work count into the workgroup count for the next dispatch.
3. The phase 1 shader, reading the work list, sized by the indirect dispatch call of the compute pass.

The static items buffer goes. A shadow cascade picks levels from the view's main camera, as grass thins its shadows from it, so a stone's shadow matches its picture.

The mesh path needs the same levels to stay a fair comparison and to run on WebGL. The scene picks each stone's level in JavaScript with the same formula and sets `Mesh3D.geometry`, which is the policy `examples/instancing_lod` teaches. That code runs only while the stones draw as meshes.

Levels switch at once, with no fade. If the pop shows at the default `detail`, raise the default before adding a fade.

## Scene size

- Four stone shapes. Level 0 is 192 by 128 segments, 49,152 triangles and 768 meshlets.
- Phase 1, no levels: five rings, 121 stones, 5.9 million triangles, 93,000 items. Both paths can draw this at full detail, so WebGL works from the first step.
- Phase 2: eleven rings, 529 stones, 26 million triangles at level 0, 406,000 items at most. Raise it only if both paths hold frame rate with levels on.
- Memory in phase 2: about 2 MB of vertices and 3 MB of indices for the four shapes at every level, and 3.3 MB per camera for the visible and work lists.

## Files

```
examples/instancing_meshlets/
  index.ts            the lesson: the pipe, the view that takes it, the stones and their renderPipeId, the pane, the loop
  MeshletPipe.ts      the DrawPipe: attach and detach, init, update, prepare, draw, unload
  MeshletStore.ts     the static buffers: geometries, meshes, items, material ranges
  buildMeshlets.ts    geometry in, meshlets out; no GPU
  MeshletCull.ts      the compute pipeline, its WGSL, and the cull for one camera
  MeshletCullState.ts one camera's buffers and bind groups
  meshletBits.ts      the vertex stage for compileMaterialShader, and the bit and template of the meshlet colours
  scene.ts            the stone shapes and their levels, the rings, the materials
  controls.ts         the pane
  visuals.ts          the pinned camera's FrustumHelper
  README.md, reference.png
```

No file passes 250 lines, and each class has its own file (`examples/README.md`, `CODING_STANDARDS.md`). If MeshletPipe.ts goes over, the per-frame mesh copy moves into the store.

## What I expect it to cost

Arithmetic, not a measurement. The build measures it.

- CPU: nothing per mesh but one matrix copy. Per camera, two `writeBuffer` calls, one submit and one draw per material. Grass measured its submit at about 37 µs.
- Vertex stage: a meshlet draw has no index buffer, so it shades 3 vertices per triangle. An indexed mesh shades about 0.6. A meshlet draw has to draw under a fifth of the triangles to shade fewer vertices.
- Phase 1 in the default view: frustum and facing tests keep roughly a sixth to a quarter of the meshlets. I expect the two paths to be close on GPU time, and the mesh path to win when the camera pulls back and everything is in view.
- Phase 2: both paths have levels. The meshlet path still culls half of each stone and part of each stone at the screen edge. The mesh path still shades a fifth of the vertices per triangle. I don't know which wins, and the README must say what was measured, not what I hoped.
- Where meshlets should win clearly is object count: at 529 stones the mesh path runs a level pick per stone in JavaScript and the meshlet path runs none.

If the meshlet path loses on GPU time, that is a finding for the log. The two things that would change it are occlusion culling and an index buffer per visible meshlet, and both need the engine.

## Not in this example

- Occlusion culling, for the reason above
- A cluster hierarchy, simplification of loaded models, streaming
- Skinning, morphs, vertex colours, UVs and textures on the stones
- Blended materials. The pipe draws in the opaque pass only
- A WebGL meshlet path

## Build steps

Each step ends with the example running in the playground and a local commit. Add to [ENGINE-LOG.md](ENGINE-LOG.md) the moment something is missing, awkward or surprisingly fine, not at the end.

0. **Set up.** `npm run setup`, since this worktree has no `node_modules`. Read `examples/README.md`, `src/__docs__/concepts/pipes.md`, `src/extras/grass/GrassPipe.ts` and src/extras/grass/GrassDrawGpu.ts. Run `examples/instancing_grass` to see a pipe working.
1. **Prove the draw.** One stone, one material, no cull. The pipe takes the node in `attach`, builds meshlets, fills the visible list on the CPU and draws with `drawIndirect` through compileMaterialShader. This settles the three unknowns: a geometry with no attributes, `vertex_index` in a pipe's vertex stage, and four storage buffers in the `pipe` group. Check the stone against the same node drawn with `renderPipeId: 'mesh'`: same shape, lighting, fog and received shadow.
2. **The store.** Many stones, four shapes, six materials, one draw per material. Detach, re-attach and the `drawn by` row. WebGL starts with every stone on `'mesh'` and no meshlet pipe in the view.
3. **The cull.** The compute pass per camera, cull state per `cameraData` with idle freeing, the frustum and facing tests, `freeze cull`, `cone cull`, and the read-back counts.
4. **Shadows.** `DrawModeBit.DEPTH`, a cull per cascade, one depth draw, the count and bounds for the fit.
5. **The example.** The rings, the pane, the pinned camera's helper, `show: meshlets`, the README and the reference shots on both backends. Run the checks in `examples/README.md`, "Passes the checks", and `npm run test:example-shots -- instancing_meshlets`.
6. **Levels.** The three-dispatch cull, four levels per shape, the JavaScript pick for the mesh path, the `detail` row, then the larger scene.
7. **Measure and close.** With the benchy skill (`bench/README.md`): meshlets against meshes, on `gpu.frame` and `cpu.render`, at the default camera and with the whole scene in view, before and after levels. Put the numbers in the README and the log. Call `view3d.unload()` and render again to check the pipe comes back. Then read the log top to bottom and mark each entry met, not met or fine.

A stop after step 5 still leaves a complete example. Step 6 is what makes it a fair meshlet renderer.

## Check first

Things I read but did not run:

- Whether pixi's `Geometry` and the engine's shader compiler accept a draw with no vertex attribute. An empty vertex input struct is not valid WGSL, so the compiler may need one.
- Whether the shadow pass's shader for an opaque material leaves the material group unset, which the single depth draw relies on.
- Whether the read-back makes the reference shot unstable. The shot test runs on a fake clock and the read-back does not. Round the rows if it does.
- Whether a `Mesh3D` held by another pipe still answers pointer events and bounds queries. It should, since the view registers it for picking whatever its pipe.
