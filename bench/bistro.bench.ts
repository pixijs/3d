/**
 * Amazon Lumberyard Bistro, a scene renderers are benchmarked on, drawn by the meshlet example's `MeshletPipe` or by
 * the engine's mesh pipe, on the scene `bistroScene.ts` builds. In every bench the first arm is the pipe as the
 * example ships it, and the others are judged against it. `data/bistro.ts` says where the scene comes from, its
 * credit, and how to serve it: the benches fail with that pointer when it isn't served.
 *
 * - `bistro`: the camera stands still, in the street, over the crossing and above the whole scene, with the sun's
 *   shadow map kept.
 * - `bistro-move`: the camera travels along the street and back, and round the scene from above, so the pipe culls
 *   every frame; `-drawn` arms draw the shadow map every frame too, as a scene with anything moving has to.
 *
 * No multisampling: the scene draws under `FxaaEffect`. WebGPU only, since the meshlet pipe is.
 */

import { frame } from 'benchy';

import { createBistroScene, meshlets, MOVE_SECONDS } from './bistroScene.ts';

frame('bistro', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'street', move: false, shadows: 'kept' },
    meshes: { pipe: 'mesh', error: 1, view: 'street', move: false, shadows: 'kept' },
    'meshlets-full': { pipe: 'meshlets', error: 0, view: 'street', move: false, shadows: 'kept' },
    'meshlets-square': { pipe: 'meshlets', error: 1, view: 'square', move: false, shadows: 'kept' },
    'meshes-square': { pipe: 'mesh', error: 1, view: 'square', move: false, shadows: 'kept' },
    'meshlets-above': { pipe: 'meshlets', error: 1, view: 'above', move: false, shadows: 'kept' },
    'meshes-above': { pipe: 'mesh', error: 1, view: 'above', move: false, shadows: 'kept' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createBistroScene,
});

frame('bistro-move', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'street', move: true, shadows: 'kept' },
    meshes: { pipe: 'mesh', error: 1, view: 'street', move: true, shadows: 'kept' },
    'meshlets-drawn': { pipe: 'meshlets', error: 1, view: 'street', move: true, shadows: 'drawn' },
    'meshes-drawn': { pipe: 'mesh', error: 1, view: 'street', move: true, shadows: 'drawn' },
    'meshlets-above': { pipe: 'meshlets', error: 1, view: 'above', move: true, shadows: 'kept' },
    'meshes-above': { pipe: 'mesh', error: 1, view: 'above', move: true, shadows: 'kept' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  duration: 20,
  options: { pipes: [meshlets] },
  create: createBistroScene,
});

// The bench's `duration` is a literal benchy reads without running the file, so this checks it against the path.
if (MOVE_SECONDS !== 20) throw new Error('bistro-move: duration must be the camera path’s period');
