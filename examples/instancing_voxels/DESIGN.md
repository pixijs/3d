# Voxels: design

Design only, written on 8 December 2026. Nothing is built yet. This branch starts from `269e5a66`, the head of gpu-driven-grass-pipe (draft PR pixijs/3d#96).

Nothing here was run. This worktree has no installed packages, so every claim comes from reading the source at that commit and pixi.js 8.23.0's types. "Check first" near the end lists what the build has to confirm before it leans on it.

The build task follows "Build steps" and keeps [ENGINE-LOG.md](ENGINE-LOG.md) up to date as it goes. No engine change is part of this example. Where the engine is short, the example works around it and the log says so.

## What it is

An editable voxel island drawn by a `DrawPipe` that lives in the example folder. No chunk has a `Mesh3D`. The folder is `examples/instancing_voxels/`, beside `examples/instancing_grass/`, and the pane's title is 'Voxels'.

The lesson: a scene node can be drawn by a pipe of your own. Give a node the pipe's id as its `renderPipeId` and the view hands it to the pipe's `attach`. The pipe keeps its own compact data for the node, culls it per camera, and draws all of it with one draw.

What the frame shows:

- An island of clay-coloured blocks, 32 m square and up to 8 m tall, that runs off into the fog. Blocks are 12.5 cm, so the near ones are about 15 pixels across at 720p.
- The PixiJS logo floating over it. It is the one `Mesh3D`. Its shadow falls on the blocks and the hills hide it, which shows the pipe sharing the view's depth buffer and shadow maps with the meshes.
- Two small white clouds of blocks that drift. Each is a second scene node on the same pipe. They show that moving a node costs one matrix and no new mesh.
- A wire box round the blocks a tap would change, under the pointer. A tap digs or builds there.

## The plan in short

```mermaid
flowchart LR
  edit[tap: fill a sphere] --> dirty[chunks marked dirty]
  dirty --> mesh[remesh those chunks on the CPU]
  mesh --> pages[write their quads into pages]
  pages --> upload[upload only the changed ranges]
  upload --> cull[cull pages per camera]
  cull --> draw[one draw per camera]
```

- Voxels are bytes on the CPU, one per block, in chunks of 32 × 32 × 32.
- A chunk's visible faces become quads of 8 bytes each. No vertices are stored. The vertex stage builds each corner from the quad's bits.
- Quads live in one buffer, handed out in pages of 32 quads. A page belongs to one chunk and one face direction.
- An edit remeshes only the chunks it touched and uploads the page ranges that changed. Past 32 separate ranges they merge, and the span that holds them all goes up instead.
- Each camera culls pages. It tests the chunk against the frustum and the face direction against where the camera is. WebGPU does it in a compute pass in `prepare`. WebGL does it on the CPU before the draw.
- Each camera then draws every surviving page with one instanced draw, which is an indirect draw on WebGPU.

Grass is the model throughout. Where this design says "as grass does", read `src/extras/grass/GrassPipe.ts`, `src/extras/grass/GrassAdaptorGpu.ts` and `src/extras/grass/GrassAdaptorGl.ts`.

One naming note. Grass calls its fixed run of blades a chunk. Here a chunk is a 32-block cube of voxels, as every voxel engine uses the word, so the fixed run of quads is a page.

## Scene nodes and routing

Two classes carry the routing, and the example teaches both.

**VoxelVolume, the scene node.** It extends `Container3D` and passes 'voxels' to its base as the `renderPipeId` option. It holds back its `parent` until its sizes are set, since joining the scene hands it to the pipe at once. It holds CPU data only:

- its size in chunks and its block size in metres
- the voxels, a `Uint8Array`, 0 for empty and 1 to 255 for a block type
- get, set and fillSphere, which write voxels and mark chunks dirty
- a queue of dirty chunks, kept as a typed array and a flag per chunk, so an edit allocates nothing
- its hit volume, described under "Picking and editing"

A write on a chunk's border also marks the neighbour chunks, up to eight at a corner, because faces and corner shading read the blocks next door.

**VoxelPipe, the `DrawPipe`.** Its `id` is 'voxels' and its `modes` are `DrawModeBit.SHADED`, plus `DrawModeBit.DEPTH` when its castShadow option is on. That option is fixed when the pipe is made, as grass's is, because the view reads `modes` once. Review fix: the view asks for `modes` at each pass, so `modes` is always both, and `castShadow` is a flag the pipe reads each frame (ENGINE-LOG entry 13).

- `attach(node)`: gives the volume a row in the volume table and marks every chunk dirty. It can run before `init`, so it touches no GPU object.
- `detach(node)`: returns every page of the volume to the free list and clears its row.
- `init(renderer)`: makes the pipe's WebGPU or WebGL half, its adaptor. It joins the material's `users` and gives the material its row in the material store.
- `update(session)`: writes each volume's matrix, remeshes dirty chunks, uploads changed ranges.
- `hasDraws(passBit)`: true for `RenderPassBit.OPAQUE`, and for `RenderPassBit.SHADOW` with castShadow, while any page is in use.
- `prepare(options, session)`: WebGPU only. Culls for one pass into buffers kept by `options.passUid`.
- `draw(options, session)`: binds and draws. WebGL culls here.
- `releasePass(passUid)`: frees the cull buffers of a pass or shadow cascade that went.
- `renderableCount` and `renderableBounds`: one caster per volume, and the union of the volumes' boxes in world space through `Box.applyMatrix4`.
- `onShaderSettingsChanged`, and `onMaterialShaderChanged` as the material's `MaterialUser`: drop the kept shaders.
- `drawCallCount`, `unload`, and a destroy the app calls after the view's.

Chunks are not scene nodes. A volume is one node however many chunks it has, so the scene graph and the transform pass see two or three nodes for the whole world.

The pipe reads `node.worldTransform` and `node.worldVisible` in `update`, which runs after the scene update. A hidden volume keeps its pages and is skipped by the cull.

## Data

### Sizes

| Name           | Value            | Why                                                                                  |
| -------------- | ---------------- | ------------------------------------------------------------------------------------ |
| Chunk          | 32 blocks        | A local coordinate fits 5 bits. At 12.5 cm a chunk is 4 m, the size of a grass patch |
| Block size     | 0.125 m          | Near blocks read as blocks at the opening camera                                     |
| Island         | 8 × 2 × 8 chunks | 256 × 64 × 256 blocks, 4.2 MB of voxels on the CPU, 128 chunks                       |
| Quads per page | 32               | Step 9 measured 16, 32 and 64, and kept 32                                           |
| Volumes        | up to 64         | One row each in a fixed table                                                        |

### A quad, 8 bytes

Two `u32` words.

| Word | Bits     | Field                                                               |
| ---- | -------- | ------------------------------------------------------------------- |
| 0    | 0 to 4   | x in the chunk                                                      |
| 0    | 5 to 9   | y in the chunk                                                      |
| 0    | 10 to 14 | z in the chunk                                                      |
| 0    | 15 to 19 | width minus 1, along the face's first axis                          |
| 0    | 20 to 24 | height minus 1, along the face's second axis                        |
| 0    | 25       | flip the diagonal, so the corner shading interpolates the right way |
| 1    | 0 to 23  | colour, 8 bits each of red, green and blue, as the screen shows it  |
| 1    | 24 to 31 | corner shading, 2 bits a corner                                     |

The face direction is not in the quad. It is in the page's header, since a page holds one direction.

Colour is per quad, baked at mesh time from the pipe's palette of block types. The vertex stage turns it into linear light.

### A page header, 8 bytes

| Word | Bits     | Field                                   |
| ---- | -------- | --------------------------------------- |
| 0    | 0 to 9   | chunk x                                 |
| 0    | 10 to 15 | chunk y                                 |
| 0    | 16 to 25 | chunk z                                 |
| 0    | 26 to 28 | face direction, 0 to 5                  |
| 1    | 0 to 7   | volume row                              |
| 1    | 8 to 15  | quads in use, 0 to 32; 0 is a free page |

### A volume row, 128 bytes

Eight `vec4`s: the four columns of the node's world matrix with the block size multiplied in, so shaders work in block units; then the radius of a chunk's bounding sphere in world units and a visible flag; then the first three rows of the matrix's inverse. The radius comes from the matrix's largest singular value, not its longest column, so a scaled parent over a turned volume can't shrink it. The inverse takes the eye into block units for the face-direction test, and its rows are the columns of the normal matrix the lighting needs.

Review fix: the row began as five `vec4`s, with half a chunk's side in world units for a face test in world space. Under a parent scaled (4, 1, 1) over a volume turned 45°, that test dropped faces that faced the camera, and the radius missed the chunk's far corners (80.8 against 91.9).

### The face table

One table in TypeScript drives the mesher and both shaders. The WGSL and GLSL constants are generated from it, so the three can't drift.

| Face | Normal | First axis | Second axis |
| ---- | ------ | ---------- | ----------- |
| 0    | +x     | y          | z           |
| 1    | -x     | z          | y           |
| 2    | +y     | z          | x           |
| 3    | -y     | x          | z           |
| 4    | +z     | x          | y           |
| 5    | -z     | y          | x           |

First axis cross second axis is the normal, so corners (0,0), (1,0), (1,1), (0,1) run counter-clockwise seen from outside.

### The page store

VoxelPages is the backend-neutral store. It holds the quad words, the header words, a stack of free pages, and the dirty ranges waiting for upload. Each chunk keeps its pages per face direction as a linked list through one next-page array, so an edit allocates no arrays.

When the store runs out of pages it doubles. The typed arrays are remade, the backend makes new buffers or textures, and every per-camera state is dropped. That is the one path where GPU objects change identity, and a version counter on the store tells the backend.

## Meshing and edits

meshChunk fills one scratch result per call. For each face direction and each slice of the chunk it builds a 32 × 32 mask of visible faces: the block is solid and its neighbour in that direction is empty. Neighbours across a chunk border come from the volume. Outside the volume counts as empty, except below it, so the island has no underside.

Each face gets corner shading from the three blocks that touch each corner in the layer in front: both sides solid gives 0, otherwise 3 minus the count of solid ones. The diagonal flips when corners 0 and 2 are darker than 1 and 3.

The build starts with one quad per face. Step 9 adds greedy merging: two faces merge when they have the same colour and the same corner shading, and a face grows only along an axis its shading doesn't change along, so interpolation stays correct. A face shaded differently along both axes stays 1 × 1. The first rule tried, all four corners alike, cut only 16% of the quads; see "Results".

Writing a chunk's result into pages: for each face direction, reuse the pages the chunk already has, take more from the free stack, or give back the extra. Each page written joins the dirty ranges.

An edit, end to end:

1. fillSphere writes voxels and marks one to eight chunks dirty.
2. The next `update` remeshes every dirty chunk. There is no per-frame budget: a chunk takes about 0.4 to 0.6 ms, and the biggest brush, radius 8, touches about 4 chunks, so a tap costs a frame about 2 ms.
3. The pipe uploads the dirty ranges: `Buffer.update` with a size and an offset on WebGPU, `BufferImageSource.update` with a texel range on WebGL. Both are public pixi calls.

Meshing in a worker is out of scope.

## Culling

The unit is a page. The test uses its chunk's bounds and its face direction, from the header.

1. Frustum. The chunk's centre goes through the volume's matrix, and the sphere is tested against the six planes of `draw.cullFrustum`.
2. Face direction. A page whose faces all point away from the camera is dropped: cull when `dot(normal, eye - centre) < -h`, with `h` half a chunk's side, the furthest any face of the chunk sits from its centre along its normal. The test runs in block units, with the eye taken there by the row's inverse, where faces stay square to the axes however the volume is scaled or sheared, and `h` is 16. With the frustum test it leaves 68% of the pages at the opening view, 44% zoomed in.

The eye is a `vec4`. For a perspective camera it is the position with w 1. For an orthographic one, such as a directional light's cascade, it is the direction towards the camera with w 0, and the test becomes `dot(normal, direction) < 0`. The pipe reads which from `draw.cameraData`'s projection.

**WebGPU.** One compute thread per page. A survivor adds 32 to the instance count of the camera's indirect draw args with `atomicAdd` and writes its page number into the camera's visible list. The pass runs on its own command encoder and is submitted at once, as grass does and as the guide's "A compute pass of your own" section says.

**WebGL.** The CPU runs the same test, but walks chunks and then each visible chunk's pages, since it has the lists. It writes the visible list into an `r32uint` texture and uploads it before the draw.

State per pass on WebGPU: the draw args, the visible list, the cull uniforms and the two bind groups. It is keyed by `PipeDrawOptions.passUid`, the same from frame to frame for one pass or one shadow cascade, and freed in `releasePass` when the pass goes. Pipes-branch port: before it, the state was keyed by the camera's data and freed after 120 frames unused, by a map of the example's own (ENGINE-LOG entry 5).

Not in this example: occlusion culling and levels of detail. Both are in the engine log as wishes.

## Drawing

The geometry is one quad: four vertices with a corner number, `aCorner`, and six indices. It draws instanced, 32 instances per visible page.

The vertex stage, in both languages:

1. Instance number over 32 picks an entry of the visible list, which is the page.
2. The header gives the chunk, the face direction, the volume and the quads in use.
3. An instance past the quads in use collapses to nothing.
4. The quad's two words give the position in the chunk, the size, the colour and the shading.
5. The corner number, turned by the flip bit, picks the corner on the face from the face table.
6. It sets the locals the engine's vertex stage goes on from: `position` in block units, `normal` from the face table, and `modelMatrix` from the volume's row. `uv` and `tangent` keep their zero start.
7. After the transform it sets `worldNormal` again, turned by the inverse's transpose from the volume's row.

Steps 1 to 6 are the pass shader's `fetch` slot and step 7 its `afterTransform` slot. Pipes-branch port: the bit wrote the whole vertex `main` in a `source` slot, transform included, which the pass template no longer has. The engine's own normal, the matrix's columns each divided by their squared length, is right for a turn and a scale along the volume's axes but not for a volume whose non-uniformly scaled parent turns it, so the bit keeps its own.

Where the data lives:

| Data         | WebGPU                                | WebGL                                          |
| ------------ | ------------------------------------- | ---------------------------------------------- |
| Quads        | storage buffer of `u32`               | `rg32uint` texture, one texel a quad           |
| Page headers | storage buffer of `u32`               | `rg32uint` texture, one texel a page           |
| Volume rows  | storage buffer of `vec4`              | `rgba32float` texture, eight texels a row      |
| Visible list | storage buffer per pass               | `r32uint` texture, rewritten per draw          |
| Draw         | `renderer.encoder.drawIndirect`, once | `renderer.encoder.draw` with an instance count |

All of the pipe's own bindings sit in the `pipe` group, bound at group 2 after `session.globalBindGroup` and the camera's `bindGroup`.

### The shader

The pipe compiles through `renderer.material3d.compilePassShader`, for the pass `view3d.passByBit` names, so the blocks get the material's lighting, the view's shadows, fog and tone mapping, and each pass's output, with no fragment code for any of that. The material is the kit's clay in white.

Two bits per backend:

- The vertex bit: the bindings, the face table, the vertex stage above.
- The colour bit: two varyings, the tint and the position in block units, a line in the vertex `end` slot that writes them, and a line in the fragment `material` slot that multiplies `albedo` by the tint and by a small per-block brightness change. The brightness comes from hashing the floor of the block position, so a merged quad still shows each block.

The forward passes compile with both bits. The shadow pass compiles with the vertex bit alone. Review fix: the build picked the bits by the draw's `mode`, thinking the engine doesn't filter a pipe's bits by the pass's level. It does filter `shapeBits`, so the pipe passes the colour bit there and the shadow pass drops it (ENGINE-LOG entry 3). The pipe keeps one shader per pass and drops them in `onShaderSettingsChanged`.

The shadow pass draws with the state that pass keeps on its `descriptor`, which culls the faces the light can't see with the right winding on each backend; the colour pass draws with the material's. Pipes-branch port: before it, the pipe made a `stateFor3D()` state of its own, first with counter-clockwise fronts on both backends, which the review caught on WebGL, then with the WebGL winding set by hand (ENGINE-LOG entry 8).

## Picking and editing

The volume is its own hit volume. It sets `hitVolume` to an `IHitVolume3D` whose `raycast` first clips the ray to the volume's box and then steps block by block along it until it meets a solid one. That is at most a few hundred steps, once per pointer event.

On a hit it fills `out.point` and `out.distance`, sets `out.normal` to the face it entered through, and sets `out.triangleIndex` to the face direction. Without a triangle index the engine reports the normal as zero. See the engine log.

A tap edits and a drag orbits, so there is no mode switch and touch works:

- `pointermove` on the volume moves the wire box to the blocks the brush would change round the block under the pointer.
- `pointerup` within 5 pixels of its `pointerdown` applies the brush: dig removes a sphere of blocks centred on the hit block, build adds one centred on the block in front of the hit face.
- Nothing stops propagation, so `OrbitCamera` sees every drag.

## The scene and the pane

The stage is `ThemeStage` with its fog moved out to suit a 32 m island, and the checker floor as sea level around it. The island fades down to nothing before the edge of its square, so no straight edge shows.

Terrain comes from a seeded value noise in the example, a few octaves with a falloff towards the edges. No random numbers at run time, so two runs draw the same island. Block types by height and slope, in palette colours: orange sand at the shore, lilac on top, purple soil under it, pale sky and white rock on the peaks, and a few pink blobs as trees.

Pane rows, in controls.ts:

- Tool: dig or build. Brush radius, 1 to 8 blocks. Block: the colour to build with.
- Scene folder: Clouds, 0 to 6, which adds and removes volume nodes. Corner shading, 0 to 1. Merge faces, on by default, to compare quads and pages with one quad per face.
- Culling folder: Freeze cull keeps the main camera's last cull while you orbit, so the dropped pages show as holes. Tint chunks colours each chunk.
- Numbers folder, read-only: chunks, quads, pages, the share of pages the main camera drew, GPU memory, the last remesh in chunks and milliseconds, and the pipe's draw calls.
- A button that rebuilds the island.

It opens on the light theme.

## The perf story

What the example claims, and how each claim gets a number. The build fills in "Results" at the end of this file.

| Claim                                              | Arithmetic                                                                                   | Measured by                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| A face costs 8 bytes                               | A `Mesh3D` face is 4 vertices of position, normal and colour plus 6 indices, about 170 bytes | The pane's GPU memory row, and the bench's mesh variant |
| One draw per camera, however many chunks           | 1 for the opaque pass, 1 per shadow cascade                                                  | The pane's draw calls row                               |
| The face-direction test drops about half the pages | At most 3 of 6 directions face a camera outside a chunk                                      | The pane's share drawn row, with Freeze cull to see it  |
| An edit touches only its chunks                    | 1 to 8 chunks remeshed, their page ranges uploaded                                           | The pane's last remesh row                              |
| Moving a volume costs one matrix                   | 128 bytes written, no remesh                                                                 | Clouds drift with the remesh row at zero                |
| Greedy merging cuts quads                          | Flat ground merges, shaded edges don't                                                       | Quads before and after step 9                           |
| The pipe beats a mesh per chunk, or doesn't        | Not argued                                                                                   | The bench in step 12                                    |

The last row is the honest one. The engine's mesh pipe already batches and culls on the GPU, so a `Mesh3D` per chunk is not a weak baseline here. If the bench says the mesh pipe keeps up, that is a finding for the engine log, not a failure of the example.

Per frame on WebGPU, with the key light's one shadow map: two culls, each two small buffer writes and one submit, and two indirect draws. Four cascades would make it five of each. None of it grows with the chunk count on the CPU.

## Files

All new, all in the example's folder. `index.ts` aims for 150 lines and no file passes 250, as `examples/README.md` asks.

```text
index.ts             the lesson: the pipe, the view, the volumes, the frame loop
VoxelVolume.ts       the scene node: voxels, edits, dirty chunks
VoxelHitVolume.ts    the ray march the node is picked with
VoxelPipe.ts         the DrawPipe: routing, update, shaders, passes
VolumeTable.ts       the pipe's CPU side: volumes, their rows, their page lists, the meshing
VoxelPages.ts        the page store: quads, headers, free pages, dirty ranges
meshChunk.ts         one chunk's voxels to quads
voxelFaces.ts        the face table, and the shader constants made from it
VoxelAdaptorGpu.ts   the pipe's WebGPU half: buffers, the compute cull, the indirect draw
VoxelCullStateGpu.ts WebGPU: one pass's args, visible list and bind groups
voxelCullWgsl.ts     the compute shader
VoxelAdaptorGl.ts    the pipe's WebGL half: textures, the CPU cull, the instanced draw
voxelBitGpu.ts       the WGSL vertex bit
voxelBitGl.ts        the GLSL vertex bit
voxelColorBit.ts     the tint, both languages
terrain.ts           fills the island and the clouds
scene.ts             the palette, the camera, and where the logo and clouds stand
controls.ts          the pane and the pointer
visuals.ts           the wire box round the blocks a tap would change
README.md, reference.png
```

## Build steps

Before step 1: run `npm run setup`, then `npm start`, and read `examples/README.md`, `src/__docs__/concepts/pipes.md` and the grass files named above. Work through "Check first" as each step reaches it.

Each step ends with something to look at, and a local commit. Never push. Change nothing under `src/`. When the engine is in the way, write it in the engine log, work around it in the example, and carry on. If no workaround exists, stop and report.

1. **Data and mesher, no drawing.** The volume, the terrain, the face table, the mesher with one quad per face, the page store. Check with throwaway logs, deleted after: one block gives 6 quads, a full chunk gives 6 × 32 × 32.
2. **Draw on WebGPU without culling.** Buffers, the vertex bit, the colour bit, the material shader, a visible list the CPU fills with every page, a plain instanced draw in the opaque pass. Look for: the island lit and fogged, the logo's shadow on it.
3. **The WebGL twin.** Textures, the GLSL vertex bit, the CPU cull. Look for: the same picture with `?renderer=webgl`.
4. **The compute cull and the indirect draw.** The per-camera state with its idle free, the cull shader, `drawIndirect`. Add Freeze cull. Look for: holes where the frustum and the face test dropped pages, the same on both backends.
5. **Shadows.** The depth mode, the vertex bit alone for the shadow pass, the pipe's own state, the count and the bounds. Look for: the island shading itself on both backends, and a cull state per cascade on WebGPU.
6. **Edits.** The hit volume, the tap, the brush, dirty chunks, range uploads, pages reused, freed and grown. Measure one chunk's remesh. Look for: dig and build on both backends, and the page count back near zero after digging everything away.
7. **Routing.** The clouds: added and removed from the pane, drifting, hidden. Look for: a removed cloud's pages back on the free stack, and the remesh row at zero while they move.
8. **The look.** Palette, corner shading and the diagonal flip, the per-block brightness, Tint chunks, the wire box, framing, `fitPortrait`, both themes.
9. **Greedy merging.** Then measure quads, pages, remesh time and frame time before and after, and try 16 and 64 quads a page.
10. **Share drawn on WebGPU.** Copy the instance count out after the cull and read it back, a few frames late, for the pane.
11. **The example's own files.** README in the shape `examples/README.md` gives, the reference image with `npm run test:example-shots -- instancing_voxels --update`, an entry in `examples/to-make.md`, then `npx oxlint --deny-warnings`, `npx oxfmt --write`, `npx tsc --noEmit -p examples/tsconfig.json`, `npm run test:unused` and `npm run test:docs`.
12. **The bench.** A voxels bench with the variants pipe, pipe with shadows, a `Mesh3D` per chunk from the same mesher, and one that edits every frame. Read `bench/README.md` and use the benchy skill. Put the verdicts under "Results".
13. **Close the log.** Mark every entry in the engine log as hit, not hit or new, with what happened. Then hunt for leftovers: stale lines in this file, dead options, checks nothing needs.

Steps 1 to 8 and 11 are the example. Steps 9, 10 and 12 are the numbers. If time runs short, cut 10 before 9, and never 12.

## Check first

Things this design assumes from reading, in the order the build meets them:

- A pipe's bit can add a varying and a fragment `material` line through `compilePassShader`, on both backends. `vertexColorBit` does the same from inside the engine.
- The binding types a `ShaderBit` accepts cover a `u32` storage buffer and a `texture_2d<u32>` on an `rg32uint` texture. Grass uses both shapes with `r32uint`.
- A material shader's vertex stage has room for four storage buffers of the pipe's on WebGPU. `assertStageBindingBudget` throws by name if not.
- `Buffer.update` with an offset can run several times in one frame without one range replacing another. `src/core/buffers/DataStoreBuffer.ts` is the engine's own user of ranged uploads: copy how it calls them.
- Which way front faces wind in the shadow pass. If the island casts no shadow or the wrong faces, flip the state's culling there, and flip the sign of the face-direction test for depth draws with it.
- A `Container3D` subclass with an `IHitVolume3D` gets pointer events, and a hit with a triangle index of 0 to 5 reaches the event with its normal.
- A bench file can import the pipe from the example folder.

## Out of scope

- Occlusion culling. Hills hide whole chunks, and a pipe can't read last frame's depth. Gap 2 in `docs/specs/pipes.md`.
- Transparent blocks such as water or glass. Gap 3 in the same file.
- Levels of detail for far chunks.
- Meshing in a worker.
- Textured blocks.
- Saving and loading a world.

## Results

Filled in by the build: quads and pages before and after merging, one chunk's remesh time, bytes on the GPU, the bench verdicts with their session ids, and the machine.

### Merging (step 9)

On an M-series Mac in Chrome, WebGPU and WebGL alike. Two merge rules, each measured against one quad per face on the same blocks:

| Blocks                 | Meshing                                    | Quads  | Pages | Remesh, 128 chunks |
| ---------------------- | ------------------------------------------ | ------ | ----- | ------------------ |
| Island and two clouds  | One quad per face                          | 89,492 | 2,984 | 45.0 ms            |
| Island and two clouds  | Merged, all four corners shaded alike only | 75,203 | 2,527 | 62.6 ms            |
| Island alone           | One quad per face                          | 84,438 | 2,811 | 45.8 ms            |
| Island alone (shipped) | Merged along any axis shading is flat on   | 61,043 | 2,075 | 63.9 ms            |

The first rule, as the design pictured it, joined only faces with all four corners shaded alike, and cut quads by 16%. Almost every face on this terrain sits on a one-block terrace, so its shading changes across it. The rule that shipped lets a face grow along any axis its shading doesn't change along, which joins the shaded strip at the foot of each step into one long quad: 28% fewer quads and 26% fewer pages, for 40% more remesh time (0.36 to 0.50 ms a chunk). Page fill stays at 92 to 94%. Merged and unmerged frames differ in 135 of 2.88 million pixels (76 on WebGL), single pixels on the seams where a merged quad meets smaller ones.

Frame time, rendered and waited on with `onSubmittedWorkDone`, 2560 × 1440: 1.77 ms unmerged and 1.66 ms merged in one run, so about 6%. Runs of the same setting after a reload spread from 1.66 to 1.89 ms, so that is a hint, not a verdict. The bench in step 12 measures the merged island only.

Page size, merged, with two clouds (63,886 quads):

| Quads a page | Pages | Fill | GPU memory | Frame   |
| ------------ | ----- | ---- | ---------- | ------- |
| 16           | 4,167 | 96%  | 1,157 KB   | 1.67 ms |
| 32           | 2,175 | 92%  | 1,093 KB   | 1.89 ms |
| 64           | 1,196 | 84%  | 1,061 KB   | 1.70 ms |

The frame times sit inside the reload spread, so page size doesn't show in frame time at this scale. 32 stays: half the pages of 16 for the cull to walk, and 8 points fuller than 64.

### The bench (step 12)

`bench/voxels.bench.ts`, on an Apple M3 Max, macOS 27.2, Chrome 158.0.8127.108, WebGPU, 1920 × 1080 device pixels with 4× MSAA, 8 blocks a bench. The island and two drifting clouds, the camera circling at the example's opening distance, the sun's one shadow map. Sessions `2026-12-08T02-18-58-400-voxels-chrome-5a96` and `2026-12-08T02-21-12-357-voxels-edit-chrome-48f2`.

| Bench         | Variant     | GPU frame | CPU frame | Shift on the primary, 95% CI | Verdict           |
| ------------- | ----------- | --------- | --------- | ---------------------------- | ----------------- |
| `voxels`      | pipe        | 187.7 µs  | 0.147 ms  | baseline                     |                   |
| `voxels`      | pipe-shadow | 362.9 µs  | 0.324 ms  | +93.2% (+92.9 to +93.7)      | slower            |
| `voxels`      | mesh        | 184.7 µs  | 0.099 ms  | −1.6% (−1.8 to −1.4)         | neutral, under 5% |
| `voxels edit` | pipe        | 187.5 µs  | 0.063 ms  | baseline                     |                   |
| `voxels edit` | pipe-edit   | 696.2 µs  | 1.599 ms  | +2,424% (+2,360 to +2,493)   | slower            |

`voxels` is judged on GPU frame time and `voxels edit` on CPU frame time.

- **The pipe against a `Mesh3D` per chunk: a tie on frame time.** The same quads, as 72 meshes (one per chunk that has blocks), cost the same GPU time within 2%. benchy reads both arms as GPU-bound, so the meshes' 32% less CPU time is frames waiting on the GPU, not a verdict. The review found three things this run didn't control: 72 meshes are under the 128 from which the engine culls on the GPU (`src/pipes/mesh/cull.ts:15`), so the mesh arm culled on the CPU; the pipe's open corners shaded at 1.02 where the mesh's table says 1.00; and the pipe read its drawn count back from the GPU every few frames. "After the review" below reruns it with the last two fixed and the first in the arm's name.
- **Memory.** benchy's probe recorded a peak of 1,386,324 bytes of GPU buffers for `pipe` against 8,720,516 for `mesh`, with textures equal at 66,371,640: 7.3 MB less. That is the number to quote. The earlier comparison here, 1.07 MB against about 6.9 MB, set the pipe's own buffers against an estimate of the mesh geometry with 16-bit indices, while the engine's geometry atlas holds 32-bit indices (`src/geometry/GeometryAtlas.ts:116`) and reserves room. The JS heap at the window's end, 22 MB against 45 MB, is the whole page, not what each arm keeps. The mesh variant doesn't edit, so what rebuilding a chunk's geometry costs is not measured.
- **Shadows nearly double the GPU time.** The sun's default is one shadow map, so a frame is two culls and two draws, not the five the perf story pictured with four cascades. The example's key light casts one map too: the pane's draw row reads 2. The 93% is the whole shadowed frame, the shadow map's draw and the lighting that reads it, not the cost of one more submit.
- **An edit costs its remesh.** Each frame of `pipe-edit` puts the last ball of radius 4 back and digs a new one, 2.7 chunks remeshed and about 34 KB of pages uploaded on average (replayed in Node with the same path), so 1.54 ms of CPU a frame is about 0.57 ms a chunk, as the pane's remesh row says. That is a budget for this pattern of edits, not the mesher timed alone or a tap measured end to end. The GPU's rise to 696 µs is mostly not the edit: a probe that spent 1.5 ms of CPU a frame with no edit read 719 µs (`2026-12-08T02-23-31-645-voxels-probe-chrome-5d13`, 4 blocks, a scratch file not kept), so frames further apart reproduce the rise. That doesn't show the uploads cost the GPU nothing.

The A/A controls (`--aa`, 4 blocks):

- WebGPU: speed neutral, +0.1% (−0.2 to +0.7) for `pipe` at a resolution of 0.3%, and +0.9% (−6.3 to +5.6) for `pipe-edit`, but the pixel gate failed: 470 and 447 single pixels (0.02% of the frame) moved, up to 13 and 41 steps, on seams all over the island and the clouds (`2026-12-08T01-49-53-963-voxels-chrome-16ac`, `2026-12-08T01-51-38-616-voxels-edit-chrome-0c07`). A likely cause, not a proven one: the compute cull appends each visible page with an atomic, so the pages draw in a different order each run, and where a merged quad meets smaller ones (a T-junction) a sample on the seam is covered twice, and which page wins the depth tie depends on that order. Step 9's 135 pixels between merged and unmerged frames sit on the same kind of seam.
- WebGL2, whose cull walks the pages in order on the CPU: neutral and not one pixel changed, +3.3% (−6.4 to +11.4) and −1.8% (−7.1 to +3.4) (`2026-12-08T02-16-57-830-voxels-chrome-eb5e`, `2026-12-08T02-17-47-568-voxels-edit-chrome-4514`). Both ran `pipe`: the edit bench's control ran its first variant, not `pipe-edit`. So the unedited frame is deterministic once the order is, and the WebGPU verdicts above rest on speed, which the A/A shows is steady. A pipe that needs the same pixels every run on WebGPU would compact its survivors in page order, with a prefix sum rather than an atomic; the engine's own GPU cull has the same trait, and benches of meshes turn it off with `cull: 'cpu'`.

### After the review

The same bench after the review's fixes. Both arms shade corners from one table, `OCCLUSION`, which the shader now takes as literals. The pipe has no main camera, so it reads nothing back. The mesh arm is named `mesh-cpu-cull`. The pipe reaches the view through the bench's `options.pipes`, and on the mesh arm it has no volumes and makes no GPU memory. Same machine, browser and frame as above, 8 blocks a bench, through benchy's GPU queue. Session `2026-12-08T11-07-49-004-voxels-chrome-c9c9`.

Something outside benchy's lock used the GPU throughout, most likely other agents' pages and tests. The GPU canary scattered 2.6 to 12.6% within its runs, against 0.4% at 02:18, and read 891 to 1,131 µs against 879. benchy didn't flag the session as unstable, but its times compare only with each other, not with the table above.

| Bench    | Variant       | GPU frame | CPU frame | Shift on the primary, 95% CI | Verdict                 |
| -------- | ------------- | --------- | --------- | ---------------------------- | ----------------------- |
| `voxels` | pipe          | 207.8 µs  | 0.064 ms  | baseline                     |                         |
| `voxels` | pipe-shadow   | 392.7 µs  | 0.207 ms  | +97.8% (+81.1 to +109.3)     | slower                  |
| `voxels` | mesh-cpu-cull | 206.8 µs  | 0.087 ms  | +1.5% (−7.9 to +11.0)        | neutral, could not tell |

- **The pipe against a `Mesh3D` per chunk: still no difference shown, but only to about ±10% this time.** The noise put the resolution at 12.8%, above the 5% benchy needs, so a shift that size could hide in these blocks. The 02:18 run resolved 0.3% and read −1.6%. Whether the shading and the read-back were that 1.6% needs a quiet GPU and 12 blocks or more.
- **The read-back looks like most of the pipe's CPU time.** With it off, the pipe's CPU frame fell from 0.147 to 0.064 ms, while the mesh arm's fell only from 0.099 to 0.087. benchy reads both arms as GPU-bound, so CPU frame time isn't a verdict here, as before.
- **Memory: the same 7.3 MB less.** The probe's peak GPU buffer bytes were 1,389,392 for `pipe` against 8,720,516 for `mesh-cpu-cull`, with textures equal at 66,371,640. The pipe's 3,068 bytes more than before are the volume rows, which grew from 5 to 8 vec4s for the inverse rows (64 volumes × 48 bytes), less the 4-byte read-back buffer. The mesh arm's figure is unchanged to the byte.
- **Shadows: about double, as before.** +97.8%, with an interval that holds the earlier +93.2%.
- **An edit: not measured again.** Three runs of `voxels edit` after the review came back unstable, their canaries drifting 22 to 47% across the blocks as other work slowed the CPU or the GPU (`2026-12-08T11-34-23-331-voxels-edit-chrome-1cb3`, `2026-12-08T11-36-41-783-voxels-edit-chrome-e5bd`, `2026-12-08T11-40-06-003-voxels-edit-chrome-037d`). A fourth stopped at its 20-minute deadline, queueing for the GPU between blocks (`2026-12-08T11-13-38-638-voxels-edit-chrome-b198`). None is cited. The 02:21 figure above stands: of the review's fixes, only the mesher's check for black faces is on the edit path.
