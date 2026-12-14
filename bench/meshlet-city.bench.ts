/**
 * A city's worth of instances through the meshlet example's `MeshletPipe` or the engine's mesh pipe, on the scene
 * `meshletCity.ts` builds: 13,075 meshes a copy, of 122 designs, 34.8 million triangles as placed. In every bench
 * the first arm is the pipe as the example ships it, and the others are judged against it.
 *
 * - `meshlet-city`: the camera stands still, over the river, in a street and straight above, over one city and
 *   over four.
 * - `meshlet-city-move`: the camera flies down the river and along an avenue of four cities, so the pipe culls
 *   every frame, with its occlusion test and without.
 *
 * `cpu.frame` matters here as much as `gpu.frame`: with this many meshes the frame is mostly what JavaScript does
 * for each of them. No multisampling. WebGPU only, since the meshlet pipe is.
 */

import { frame } from 'benchy';

import { CITY_SECONDS, createCityScene, meshlets } from './meshletCity.ts';

frame('meshlet-city', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'flight', move: false, copies: 4, change: 'none' },
    meshes: { pipe: 'mesh', error: 1, view: 'flight', move: false, copies: 4, change: 'none' },
    'meshlets-street': { pipe: 'meshlets', error: 1, view: 'street', move: false, copies: 4, change: 'none' },
    'meshes-street': { pipe: 'mesh', error: 1, view: 'street', move: false, copies: 4, change: 'none' },
    'meshlets-top': { pipe: 'meshlets', error: 1, view: 'top', move: false, copies: 4, change: 'none' },
    'meshes-top': { pipe: 'mesh', error: 1, view: 'top', move: false, copies: 4, change: 'none' },
    'meshlets-one': { pipe: 'meshlets', error: 1, view: 'flight', move: false, copies: 1, change: 'none' },
    'meshes-one': { pipe: 'mesh', error: 1, view: 'flight', move: false, copies: 1, change: 'none' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createCityScene,
});

frame('meshlet-city-move', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'flight', move: true, copies: 4, change: 'none' },
    meshes: { pipe: 'mesh', error: 1, view: 'flight', move: true, copies: 4, change: 'none' },
    'no-occlusion': { pipe: 'meshlets', error: 1, view: 'flight', move: true, copies: 4, change: 'no-occlusion' },
    'meshlets-street': { pipe: 'meshlets', error: 1, view: 'street', move: true, copies: 4, change: 'none' },
    'meshes-street': { pipe: 'mesh', error: 1, view: 'street', move: true, copies: 4, change: 'none' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  duration: 20,
  options: { pipes: [meshlets] },
  create: createCityScene,
});

// The bench's `duration` is a literal benchy reads without running the file, so this checks it against the path.
if (CITY_SECONDS !== 20) throw new Error('meshlet-city-move: duration must be the camera path’s period');
