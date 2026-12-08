/**
 * `meshlets`: the meshlet example's 529 carved stones, drawn by its `MeshletPipe` or by the engine's mesh pipe, on the
 * scene `meshletScene.ts` builds. Each pair is meshlets against meshes on one view. The meshlet arms draw an instance
 * per meshlet, the pipe's draw before its index buffer and shadow cone became the example's default.
 *
 * The plain pair is the example's opening view; `whole` stands back until every ring is on screen. `full` sets
 * `detail` to 0, so every stone draws at its finest: the scene before levels. Otherwise both paths drop a level under
 * 60 pixels of radius on screen: the example's 40 on its 720-pixel-high view, scaled to the 1080 pixels benchy
 * renders. `noshadow` turns the sun's shadow off, to split the shadow map's share of the frame.
 * The rest change one thing, named by `change`, to split the gap. `meshes-full-unindexed` draws each finest geometry
 * with its index buffer expanded away, three vertices a triangle, as the meshlet pipe draws them: the vertex reuse an
 * index buffer gives. With no shadow map, `ground-noshadow` has no stones, `meshlets-cull-noshadow` runs the cull and
 * draws nothing, and `meshlets-nocone-noshadow` drops the facing test, to price what it saves. `meshlets-bothfaces`
 * draws both faces into the shadow map, as the pipe did until it matched the engine's shadow pass.
 *
 * WebGPU only, since the meshlet pipe is. `meshlet-draws.bench.ts` measures the ways of drawing meshlets.
 */

import { frame } from 'benchy';

import { createMeshletScene, meshlets } from './meshletScene.ts';

frame('meshlets', {
  variants: {
    meshlets: { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'none' },
    meshes: { pipe: 'mesh', detail: 60, whole: false, shadows: true, change: 'none' },
    'meshlets-whole': { pipe: 'meshlets', detail: 60, whole: true, shadows: true, change: 'none' },
    'meshes-whole': { pipe: 'mesh', detail: 60, whole: true, shadows: true, change: 'none' },
    'meshlets-full': { pipe: 'meshlets', detail: 0, whole: false, shadows: true, change: 'none' },
    'meshes-full': { pipe: 'mesh', detail: 0, whole: false, shadows: true, change: 'none' },
    'meshlets-whole-full': { pipe: 'meshlets', detail: 0, whole: true, shadows: true, change: 'none' },
    'meshes-whole-full': { pipe: 'mesh', detail: 0, whole: true, shadows: true, change: 'none' },
    'meshlets-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'none' },
    'meshes-noshadow': { pipe: 'mesh', detail: 60, whole: false, shadows: false, change: 'none' },
    'meshes-full-unindexed': { pipe: 'mesh', detail: 0, whole: false, shadows: true, change: 'unindexed' },
    'ground-noshadow': { pipe: 'none', detail: 60, whole: false, shadows: false, change: 'none' },
    'meshlets-cull-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'cull-only' },
    'meshlets-nocone-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'no-cone' },
    'meshlets-bothfaces': { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'both-faces' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  options: { pipes: [meshlets] },
  create: createMeshletScene,
});
