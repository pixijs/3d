# Gaussian splats: design

Written on 8 December 2026, on branch `gpu-driven-grass-pipe` at `269e5a66`. This is the plan only. Nothing here is built, and the build changes no file under `src`. What the engine lacks goes in [ENGINE-LOG.md](ENGINE-LOG.md), which the build keeps up to date.

Names in this file that have no code yet are written plain. Names in code font exist today.

On 12 December 2026 the example merged `gpu-driven-grass-pipe` again, at `be7efce9`, and moved to its pipe API. Each sort is now per pass, kept by `PipeDrawOptions.passUid` and freed in `DrawPipe.releasePass`, so the idle map of step 7 is gone. The backend halves are adaptors, `SplatAdaptorGpu` and `SplatAdaptorGl`, after the branch's `MeshAdaptor`. The cloud passes `renderPipeId` to `super` as an option. This file has the new names; the plan is otherwise as written.

## What the example is

A draw pipe for a new kind of scene node: a cloud of Gaussian splats. The example teaches three things the grass pipe and the two pipe examples don't:

- A pipe that takes scene nodes. The cloud is a `Container3D` with a `renderPipeId`, so the view hands it to the pipe's `attach`, and it moves, turns and hides like any node.
- A compute pass with several steps per camera. Each frame the pipe culls the splats and sorts the survivors back to front, in `prepare`, with a radix sort.
- A blended pipe. The splats draw in the transparent pass with one indirect draw, test the depth the meshes wrote, and write none.

The folder is examples/shaders_gaussian-splats and the pane title is "Gaussian splats". It sits beside [Your own draw pipe](../shaders_custom-pipe/README.md) and [A compute pass in your pipe](../shaders_compute-pipe/README.md).

## Decisions

1. **The asset is generated in code.** I looked for a capture with a licence that covers a public repo and found none I can stand behind. The SPZ repo from Niantic and the PlayCanvas engine repo both ship sample splats inside MIT repos, but neither states a licence for the sample files. The SPZ samples are also 17 and 23 MB, and the current SPZ format needs a zstd decoder. I found no splat sample in the Khronos sample set. So scene.ts builds a blossom tree from a seed. It costs no bytes in the repo, gives the same picture every run, and its count is a dial for the performance story.
2. **The pass is the transparent pass.** It is the engine's back to front pass, `RenderPassBit.TRANSPARENT`, and it runs after the opaque copy. The pipe draws nothing in the shadow pass.
3. **The sort is a stable radix sort on 16-bit depth keys, two passes of 8 bits.** Stable matters more than fast here. An unstable sort, such as a counting sort that claims slots with `atomicAdd`, puts splats of equal key in a different order each frame, and overlapping splats flicker. The cost is that each of the two passes runs three dispatches.
4. **A splat is 32 bytes.** Its centre, its colour and its covariance, worked out once when the cloud is made, so the vertex stage only projects.
5. **WebGL is in scope.** `examples/README.md` says an example draws the same on both backends, and `npm run test:example-shots` shoots both. WebGL has no compute, so the CPU sorts there with the same keys.
6. **One node, one draw, one sort per camera.** Several clouds each sort and draw on their own, in the order they joined. Sorting clouds against each other is not built.

## The picture and the pane

A blossom tree about 3.2 m tall stands on the theme stage's floor, on the light theme. Dark bark, a canopy of soft pink petals, petals on the floor, and a soft shadow under it. Every part is splats, the shadow too. A clay ball about 0.5 m across sits in the canopy as an ordinary `Mesh3D`. Petals in front of the ball cover it softly, and the ball hides the petals behind it. That is the shared depth buffer at work, and it is what a pipe gives splats that a separate splat viewer can't.

The tree turns slowly, so every frame sorts again. The reader orbits.

Pane rows:

- sort: a tick box. Off, each camera keeps the order of its last sort, so orbiting shows far petals drawn over near ones and the trunk through the canopy. This is the contrast the lesson rests on.
- spin: pauses the turn. With spin off and the camera still, the pipe skips the sort.
- scale: 0.1 to 1.5. Each splat's size. At 0.3 the canopy falls apart into single ellipses, which shows what a splat is.
- budget: how many splats draw, from 50,000 to the cloud's full count, in steps of 1024. The data is shuffled when it is made, so any prefix is an even sample of the tree.
- drawn: read-only. The splats the last cull kept.

## Files

Each file stays under 250 lines, as `examples/README.md` asks.

| File                 | Holds                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------- |
| index.ts             | The lesson: the view with its pipe, the cloud node, the clay ball, the pane, the clock        |
| GaussianSplats3D.ts  | The node class                                                                                |
| GaussianSplatPipe.ts | The pipe: the `DrawPipe` members, its list of clouds, each cloud's adaptor                    |
| SplatAdaptorGpu.ts   | WebGPU: one cloud's buffers, its sort per pass, its indirect draw, the read-back of the count |
| SplatSortStateGpu.ts | One pass's state for one cloud: the order buffer, the draw arguments, both bind groups        |
| splatSort.ts         | The WGSL of the sort and the function that builds its pipelines                               |
| SplatAdaptorGl.ts    | WebGL: the two data textures, the CPU sort, the instanced draw                                |
| splatBits.ts         | The draw's shader bits and template, in WGSL and GLSL                                         |
| scene.ts             | The blossom tree: the seeded generator and the packing into 32 bytes a splat                  |
| README.md            | What `examples/README.md` asks for, written last                                              |

The Gpu and Gl halves follow the grass pipe's split, `GrassAdaptorGpu`, `GrassCullStateGpu` and `GrassAdaptorGl`.

## The node and the pipe

```ts
/** What scene.ts returns and the node holds */
interface SplatData {
  /** Eight u32 a splat, in shuffled order */
  words: Uint32Array;
  count: number;
  /** A sphere round every centre, in the cloud's own space */
  center: [number, number, number];
  radius: number;
  /** The largest splat's reach, three standard deviations, which the cull adds to the frustum */
  cullMargin: number;
}

/** A cloud of Gaussian splats in the scene */
class GaussianSplats3D extends Container3D {
  public readonly data: SplatData;
  /** How many splats draw: the first `budget` of the shuffled data, a multiple of 1024 */
  public budget: number;
  /** Multiplies every splat's size */
  public splatScale = 1;

  constructor(options: Container3DOptions & { data: SplatData }) {
    super(options);
    this.data = options.data;
    this.budget = options.data.count;
    // Last, so the pipe's attach sees a finished node.
    this.renderPipeId = 'splats';
  }
}

class GaussianSplatPipe implements DrawPipe {
  public readonly id = 'splats';
  public readonly modes = DrawModeBit.SHADED;
  /** False keeps each pass's last order */
  public sort = true;
  /** Splats the last cull kept, for the pane */
  public drawnCount = 0;

  public attach(node: Container3D): void;
  public detach(node: Container3D): void;
  public init(renderer: WebGLRenderer | WebGPURenderer): void;
  public update(session: RenderSession): void;
  public hasDraws(passBit: number): boolean;
  public prepare(options: PipeDrawOptions, session: RenderSession): void;
  public draw(options: PipeDrawOptions, session: RenderSession): void;
  public releasePass(passUid: number): void;
  public drawCallCount(): number;
  public unload(): void;
}
```

What each member does:

- `attach` and `detach` keep a plain array of clouds. `attach` can run before `init`, so it only records the node. The backend half for a cloud is made on its first `update`.
- `init` picks the half by `renderer.type`, as `GrassPipe` does.
- `update` runs once a frame. For each cloud it copies `worldTransform` into the adaptor's model uniform.
- `hasDraws` answers yes for `RenderPassBit.TRANSPARENT` when a cloud is attached, so the pipe alone brings the transparent pass into the frame.
- `prepare` returns unless `options.passBit` is the transparent pass. On WebGPU it then sorts each cloud for the pass, keeping the result by `options.passUid`.
- `draw` returns unless the pass is the transparent pass. It sets groups 0 and 1 to `session.globalBindGroup` and `options.cameraData.bindGroup`, group 2 to the state's own, and draws each cloud. On WebGL it sorts first, inside `draw`, since WebGL draws at once and one order texture then serves every camera.
- `releasePass` frees each cloud's sort for a pass that went.
- `unload` frees every adaptor. The clouds stay attached, and the next frame rebuilds.

The pipe keeps no shader per pass. It compiles one with `renderer.material3d.compileViewShader` on its first draw and keeps it until `unload`.

When to sort. A camera's state keeps a copy of the `viewProjection` and the cloud's `worldTransform` it last sorted with, and the budget. `prepare` compares them, 33 numbers, and skips the sort when none changed. `CameraData` is rewritten every render, so the state copies the values.

## Splat data

Eight `u32` a splat, the same bytes on both backends:

| Words  | Holds                                                                                              |
| ------ | -------------------------------------------------------------------------------------------------- |
| 0 to 2 | The centre, in the cloud's own space, as `f32` bits                                                |
| 3      | The colour as four bytes: red, green, blue as the screen shows them, then opacity                  |
| 4 to 6 | The covariance's six different entries as half floats, two a word: xx and xy, xz and yy, yz and zz |
| 7      | Unused, which rounds a WGSL struct of a `vec3<f32>`, a `u32` and a `vec3<u32>` up to 32 bytes      |

scene.ts turns each splat's three scales and its rotation into the covariance, rotation times scale squared times the rotation's transpose, in JavaScript. The generator's splats are 3 mm to 30 cm, so their variances fit a half float with room to spare. A loader for captures would have to scale the variances first, since half floats lose precision below about 6e-5.

A splat whose opacity is under 1/255 is dropped when the cloud is made.

On WebGPU the words are one storage buffer of a Splat struct, which the bit declares in its `structs` as `src/core/shader/bits/shaderStructs.ts` does. On WebGL they are an `rgba32uint` texture 2048 texels wide, two texels a splat.

## The sort, on WebGPU

Buffers for one cloud, with n the budget rounded up to a multiple of 1024:

| Buffer      | Bytes      | One per          | Read by                                             |
| ----------- | ---------- | ---------------- | --------------------------------------------------- |
| splats      | 32 a splat | cloud            | the sort's keys, the draw                           |
| sortKeys    | 4n         | cloud            | the sort                                            |
| halfSorted  | 4n         | cloud            | the sort                                            |
| digitCounts | n + 1024   | cloud            | the sort                                            |
| sortParams  | 144        | cloud and camera | the sort                                            |
| splatOrder  | 4n         | cloud and camera | the sort writes it, the draw reads it               |
| drawArgs    | 20         | cloud and camera | the sort counts into it, the indirect draw reads it |

The three scratch buffers are shared between cameras. Each camera's sort is submitted on its own, and WebGPU runs submitted work in order, so camera B's sort starts after camera A's has finished with them. The two outputs are per camera, since every draw of the frame runs after the last sort.

The scratch buffers and drawArgs are raw GPU buffers made on `renderer.gpu.device`, since only raw WebGPU calls touch them. The splats buffer and splatOrder are each a pixi `Buffer`, since the draw's `BindGroup` holds them. They set `autoGarbageCollect` to false, so their GPU copies keep their identity and the sort's raw bind group never goes stale.

One sort is one command encoder, one compute pass and seven dispatches, submitted at once as the pipes guide says. Every pipeline shares one explicit bind group layout, so the pass sets its bind group once.

| Dispatch       | Threads          | What one thread does                                                                                                                                    |
| -------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. makeKeys    | one a splat      | Tests the centre against the six planes. Writes a 16-bit key and adds one to the draw's instance count, or writes 0xFFFF when culled                    |
| 2. countLow    | one a block      | Zeroes its row of 256 counters, then counts the low byte of its 1024 keys                                                                               |
| 3. scanDigits  | 256, one a digit | Walks its digit's column down the blocks and turns counts into first slots. After a barrier, adds up the totals of the smaller digits into one last row |
| 4. scatterLow  | one a block      | Walks its 1024 keys in order and writes each to its slot in halfSorted, as the key's high byte and the splat's index in one word                        |
| 5. countHigh   | one a block      | As 2, on the high byte in halfSorted                                                                                                                    |
| 6. scanDigits  | 256              | The same pipeline as 3                                                                                                                                  |
| 7. scatterHigh | one a block      | As 4, writing only the index, to splatOrder                                                                                                             |

Why this shape:

- A block is 1024 splats that one thread walks in order. That is what makes the scatter stable with no atomics: a thread owns its row of counters and its run of the input, and two threads never write one slot.
- The key is 0 for the farthest splat and 65534 for the nearest, so ascending order is back to front. Culled splats and the padding share 0xFFFF and sort to the end. The draw's instance count is the number kept, so the vertex stage never sees them.
- Word packing. After the first pass only the high byte of the key is still needed, so it shares a word with the 24-bit index. That halves what the second pass reads and writes, and caps a cloud at 16,777,216 splats.
- 16 bits. Over the tree's depth of about 5 m a step is under 0.1 mm. A third pass would buy 24 bits for half as much time again, and nothing here needs it.

The uniform block, filled on the CPU per pass per frame from `options.cullFrustum.planesData`, `options.cameraData.view` and the cloud's `worldTransform`:

- planes: the six frustum planes moved into the cloud's own space and normalised, so the test is one dot product a plane and needs no matrix on the GPU.
- depthRow: the third row of view times world, negated. Its dot with a centre is the distance in front of the camera.
- depthRange: the farthest depth of the cloud's sphere, and 65534 over the sphere's depth span.
- count, blocks and cullMargin.

The WGSL, as a sketch. Names avoid reserved words in both languages, as `CODING_STANDARDS.md` asks.

```wgsl
const BLOCK: u32 = 1024u;
const RADIX: u32 = 256u;

struct SortParams {
  planes: array<vec4<f32>, 6>,
  depthRow: vec4<f32>,
  depthRange: vec2<f32>,
  count: u32,
  blocks: u32,
  cullMargin: f32,
}

struct DrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
}

@group(0) @binding(0) var<uniform> params: SortParams;
@group(0) @binding(1) var<storage, read> splats: array<Splat>;
@group(0) @binding(2) var<storage, read_write> sortKeys: array<u32>;
@group(0) @binding(3) var<storage, read_write> halfSorted: array<u32>;
@group(0) @binding(4) var<storage, read_write> digitCounts: array<u32>;
@group(0) @binding(5) var<storage, read_write> splatOrder: array<u32>;
@group(0) @binding(6) var<storage, read_write> drawArgs: DrawArgs;

@compute @workgroup_size(256)
fn makeKeys(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  var key = 0xffffu;
  if (i < params.count) {
    let centre = splats[i].centre;
    var inside = true;
    for (var p = 0u; p < 6u; p++) {
      inside = inside && dot(params.planes[p].xyz, centre) + params.planes[p].w > -params.cullMargin;
    }
    if (inside) {
      let depth = dot(params.depthRow.xyz, centre) + params.depthRow.w;
      key = u32(clamp((params.depthRange.x - depth) * params.depthRange.y, 0.0, 65534.0));
      atomicAdd(&drawArgs.instanceCount, 1u);
    }
  }
  sortKeys[i] = key;
}

@compute @workgroup_size(64)
fn countLow(@builtin(global_invocation_id) id: vec3<u32>) {
  let block = id.x;
  if (block >= params.blocks) { return; }
  let row = block * RADIX;
  for (var d = 0u; d < RADIX; d++) { digitCounts[row + d] = 0u; }
  for (var j = 0u; j < BLOCK; j++) {
    digitCounts[row + (sortKeys[block * BLOCK + j] & 0xffu)] += 1u;
  }
}

var<workgroup> digitTotals: array<u32, 256>;

@compute @workgroup_size(256)
fn scanDigits(@builtin(local_invocation_index) digit: u32) {
  var running = 0u;
  for (var block = 0u; block < params.blocks; block++) {
    let at = block * RADIX + digit;
    let counted = digitCounts[at];
    digitCounts[at] = running;
    running += counted;
  }
  digitTotals[digit] = running;
  workgroupBarrier();
  var smaller = 0u;
  for (var d = 0u; d < digit; d++) { smaller += digitTotals[d]; }
  digitCounts[params.blocks * RADIX + digit] = smaller;
}

@compute @workgroup_size(64)
fn scatterLow(@builtin(global_invocation_id) id: vec3<u32>) {
  let block = id.x;
  if (block >= params.blocks) { return; }
  let row = block * RADIX;
  let lastRow = params.blocks * RADIX;
  for (var j = 0u; j < BLOCK; j++) {
    let i = block * BLOCK + j;
    let key = sortKeys[i];
    let digit = key & 0xffu;
    let slot = digitCounts[lastRow + digit] + digitCounts[row + digit];
    digitCounts[row + digit] += 1u;
    halfSorted[slot] = ((key >> 8u) << 24u) | i;
  }
}
```

countHigh and scatterHigh are the same two functions on halfSorted, with the digit as the word shifted right by 24, and scatterHigh writes the word's low 24 bits to splatOrder.

Before the pass, the pipe writes the uniform block and zeroes the instance count with `writeBuffer`, as `GrassAdaptorGpu.prepare` does.

Check the sort once while building. Read splatOrder back for a small cloud and compare it with a stable sort of the same keys in JavaScript. A wrong sort only looks slightly off, so the eye won't catch it. Delete the check once it passes.

The count for the pane. Every thirtieth sort, the encoder also copies the instance count into a small buffer the pipe maps and reads. That is the only read-back.

## The draw

Geometry: one square of four corners at plus and minus 2, six indices, drawn with `renderer.encoder.drawIndirect` and the camera's drawArgs. The state has `depthTest` on, `depthMask` off, `culling` off and `blend` on with pixi's `'normal'` mode, which is premultiplied alpha.

The shader comes from `compileViewShader` with one bit and one template. The bit declares the corner attribute, the Splat struct, and a group named splats that holds the model matrix and the scale as uniforms and the two storage buffers, tagged `'vertex'`. The vertex entry point takes `@builtin(instance_index)` as a second parameter, as the grass bit's does.

The vertex stage, for one corner of one splat:

```wgsl
let splat = uSplats[uSplatOrder[instance]];
let viewPosition = camera.uViewMatrix * (splats.uModel * vec4<f32>(splat.centre, 1.0));
let clip = camera.uProjectionMatrix * viewPosition;
let ndc = clamp(clip.xy / clip.w, vec2<f32>(-1.3), vec2<f32>(1.3));
let p = camera.uProjectionMatrix;
let halfFrame = camera.uFrameSize * 0.5;

// How a step in view space moves the splat on screen, in pixels, read off the projection itself.
let lastRow = vec3<f32>(p[0][3], p[1][3], p[2][3]);
let acrossX = (vec3<f32>(p[0][0], p[1][0], p[2][0]) - ndc.x * lastRow) * (halfFrame.x / clip.w);
let acrossY = (vec3<f32>(p[0][1], p[1][1], p[2][1]) - ndc.y * lastRow) * (halfFrame.y / clip.w);

// The same two steps in the cloud's own space, where the covariance is stored.
let localX = acrossX * viewFromLocal;
let localY = acrossY * viewFromLocal;

// The splat's footprint on screen: a 2 by 2 covariance in pixels, plus 0.3 so no splat is thinner than a pixel.
let size = splats.uSplatScale * splats.uSplatScale;
let a = dot(localX, covariance * localX) * size + 0.3;
let b = dot(localX, covariance * localY) * size;
let c = dot(localY, covariance * localY) * size + 0.3;

let middle = 0.5 * (a + c);
let spread = length(vec2<f32>(0.5 * (a - c), b));
let longAxis = normalize(vec2<f32>(b, middle + spread - a));
let longReach = min(sqrt(2.0 * (middle + spread)), 1024.0);
let shortReach = min(sqrt(2.0 * max(middle - spread, 0.1)), 1024.0);
let offset = input.aCorner.x * longReach * longAxis + input.aCorner.y * shortReach * vec2<f32>(-longAxis.y, longAxis.x);

// Depth from the splat's nearest point, never more than half way to the camera.
let reach = min(2.0 * longReach * clip.w / (abs(p[1][1]) * halfFrame.y), 0.5 * clip.w);
let nearest = p * vec4<f32>(viewPosition.xy, viewPosition.z + reach, 1.0);
output.position = vec4<f32>(clip.xy + offset / halfFrame * clip.w, nearest.z / nearest.w * clip.w, clip.w);
```

Here viewFromLocal is the upper three by three of the view matrix times the model matrix, and covariance is the splat's three by three matrix, rebuilt from its six halves.

Three things to hold to:

- The two screen steps come from the projection matrix, not from a field of view. `CameraData.projection` is flipped where the target is, remapped for WebGPU's depth and jittered, and reading its rows carries all three through with no special case. It also holds for an orthographic camera.
- The clamp on `ndc` keeps a splat near the edge of the view from stretching across it.
- The long axis needs a guard for a round splat, where both of its parts are zero.

The last three lines place the corner. Its position is the centre's clip position plus the offset over half the frame size, times `clip.w`. Its depth is not the centre's. The stage moves the centre towards the camera by the splat's reach, in view space where the camera looks down minus z, and takes that point's depth, so a flat petal lying on the floor passes the depth test across its whole face. With the centre's depth, the floor would cut every such petal in half along a line. The cost is that a splat can show through a mesh by up to its own reach, which is centimetres here.

The fragment stage: the corner's squared length is the falloff. Past 4 it discards. Otherwise alpha is the splat's opacity times `exp` of minus the falloff. It applies the stage's linear fog from `global.uFogParams` and `global.uFogColor`, and writes the colour times alpha, and alpha.

Colour. The splat colours are display values, and the pipe writes them as they are. That is right while the view has no `'beforeToneMapping'` effect. The README says so, as `GridPipe`'s header does.

## WebGL

The same picture from other parts:

- The splat words are an `rgba32uint` texture. The order is an `r32uint` texture, as grass's visible list is. The vertex stage reads both by `gl_InstanceID`, and decodes with GLSL's bit cast and half float built-ins.
- The sort runs on the CPU inside `draw`. It computes the same key per splat from the same planes and depth row, then does one counting sort over 65,536 buckets, walking the splats in index order. That is stable in the same way as the GPU's two passes, so the two backends draw the same order.
- The draw is instanced, with the kept count as `instanceCount`.
- The skip when nothing moved works the same way.

The CPU sort is the WebGL path's ceiling, and the README should say so. If it can't hold 60 fps on the phone target at the default budget, lower the default budget for both backends rather than give them different pictures.

## Performance story

What the example should be able to say, each backed by a number from the build:

1. The sort costs the same whatever the camera sees, and scales with the budget. It is seven dispatches and one extra submit a camera.
2. A still frame sorts nothing.
3. Culled splats cost nothing after the key pass. The indirect draw's count is the kept count.
4. Fragments are most of the frame. Splats overlap many deep, and every one blends. The scale row and the budget row both show it.
5. Memory is 45 bytes a splat with one camera: 32 of data, 12 for the three sort buffers and 1 for the counters. That is 13.5 MB at 300,000 splats.

Start with 600,000 splats made and a default budget of 300,000. These are guesses to start from. I have not run this sort, so take no number here as measured. My estimate is under a millisecond of GPU time for 300,000 on a desktop GPU, and the build replaces it with a reading.

How to measure, with the `benchy` skill and `bench/README.md`:

- Add a bench beside `bench/grass.bench.ts`, with a camera that circles the tree so every frame sorts.
- Variants: `none` for the stage alone, then budgets of 150,000, 300,000 and 600,000, then 300,000 with the sort off, then 300,000 with the canvas's `antialias` off.
- Read `gpu.frame` for the splats' cost and `cpu.render` for the extra submit. On WebGL `cpu.render` holds the CPU sort.
- The bench's stage makes its view, so the bench pushes the pipe into the view's pipe list as `bench/grass.bench.ts` does. That is logged.
- Try block sizes of 256 and 4096 against 1024 once, and keep the fastest.

Two calls the readings make:

- Multisampling. The template's `antialias: true` makes the scene target four samples, and splats gain nothing from it. If turning it off saves more than a millisecond at the default budget on the phone target, the example sets `antialias: false` and says why in a comment.
- The default budget, as above.

A phone reading needs Mat to scan a QR code, so the build asks for it once, at the end.

## Known limits, not built

- A blended mesh never sorts against the splats. The transparent pass draws the view's meshes first and then this pipe. The example has no blended mesh. This is gap 3 of `docs/specs/pipes.md`, and it is the first entry in the log.
- Glass does not refract the splats, since the opaque copy is taken before the transparent pass. Effects that read depth don't see them, since they write none.
- The splats cast no shadow. The tree's shadow is splats.
- No view-dependent colour. A capture's higher spherical harmonics are left out.
- Several clouds don't sort against each other.
- No loader for capture files. If Mat wants to try one locally, the antimatter15 `.splat` layout is 32 bytes a splat and about 30 lines to read, behind a URL flag. It is not part of done.

## Build steps

For the Opus task. Each step ends with something to look at. Log every wish, workaround and surprise in [ENGINE-LOG.md](ENGINE-LOG.md) as it happens, and change nothing under `src`.

1. **Set up.** Run `npm run setup`. Read `CODING_STANDARDS.md`, `examples/README.md`, `src/__docs__/concepts/pipes.md`, then `examples/shaders_compute-pipe/SwarmPipe.ts` and the files in `src/extras/grass`. Start the playground with `npm start`.
2. **The node and an empty pipe.** index.ts from the template in `examples/README.md`, a view with the pipe in its `pipes` option, a node with one hand-written splat. Check that `attach` runs and the view warns about nothing.
3. **The tree.** scene.ts: a seeded branch skeleton about six levels deep, then one splat per index, its kind picked by a hash of the index so any prefix has the same mix. About 8% bark, long thin splats along a branch. About 87% petals, flat discs in clusters round the branch tips. About 4% petals on the floor. About 1% large faint dark splats under the canopy for the shadow. Colours from the palette's pinks and a dark plum. Pack to 32 bytes.
4. **Draw without a sort, on WebGPU.** splatBits.ts and the draw half, with splatOrder filled with 0, 1, 2 and a plain instanced draw. Check that the tree shows, in the wrong order, and that the clay ball hides and is hidden. Tune the tree here until it looks designed.
5. **Keys, the cull and the indirect draw.** The first dispatch, drawArgs and `drawIndirect`. Check the drawn count falls when the tree leaves the view.
6. **The radix sort.** The other six dispatches. Run the read-back check against JavaScript, then delete it. Check that the picture is right from every side and that the sort row breaks it.
7. **State per camera.** The idle map, the skip when nothing moved, `unload`. Check with a second camera that has a render texture and a pass that names it, as the two-camera case in `src/extras/grass/__tests__/GrassPipe.test.ts` does, then remove it.
8. **WebGL.** The textures, the GLSL and the CPU sort. Check both backends side by side with the page's renderer flag.
9. **The pane, portrait, both themes, the README.** Then `npm run test:example-shots -- shaders_gaussian-splats --update`, and the same without the flag for both backends.
10. **Measure.** The bench and its variants. Put the readings in this file under a new "Measured" heading, and settle the two calls above.
11. **Checks.** `npx oxlint --deny-warnings` and `npx oxfmt --write` on the folder, `npx tsc --noEmit -p examples/tsconfig.json`, `npm run test:unused`, `npm run test:docs`. Add the example's entry to `examples/to-make.md` under "Custom shaders".
12. **Close the log.** Give every entry a final status, add what the design missed, and commit locally. Never push.

## Done means

Everything under "Done means" in `examples/README.md`, plus:

- The sort row, the scale row and the budget row each visibly change the picture, and drawn follows the camera.
- The read-back check of the sort passed before it was deleted.
- This file has measured numbers where it has guesses now.
- Every entry in the log has a status that is not "expected".
