/**
 * `meshlet-terrain`: one mesh far bigger than the screen, the case meshlets are for. Rolling ground of 2.1 million
 * triangles with the camera at a walker's eye on it, on the scene `meshletTerrain.ts` builds.
 *
 * `meshlets` is the example's `MeshletPipe`, which draws each part of the ground at the detail its own distance
 * needs, and every other arm is judged against it. `mesh` is the same single mesh in the engine's mesh pipe, which
 * can only draw all of it at its finest. `tiles` is the ground cut by hand into 64 meshes with levels picked per
 * tile, the usual way without meshlets; its tiles gap where neighbours differ in level. `walk` moves the camera round
 * a circle, so the pipe culls every frame and the tiles change level, and `drawn` draws the shadow map every frame.
 *
 * No multisampling: the scene draws under `FxaaEffect`. WebGPU only, since the meshlet pipe is.
 */

import { frame } from 'benchy';

import { meshlets } from './meshletScene.ts';
import { createTerrainScene } from './meshletTerrain.ts';

frame('meshlet-terrain', {
  variants: {
    meshlets: { draw: 'meshlets', orbit: false, shadows: 'kept' },
    mesh: { draw: 'mesh', orbit: false, shadows: 'kept' },
    tiles: { draw: 'tiles', orbit: false, shadows: 'kept' },
    'meshlets-walk': { draw: 'meshlets', orbit: true, shadows: 'kept' },
    'mesh-walk': { draw: 'mesh', orbit: true, shadows: 'kept' },
    'tiles-walk': { draw: 'tiles', orbit: true, shadows: 'kept' },
    'meshlets-walk-drawn': { draw: 'meshlets', orbit: true, shadows: 'drawn' },
    'mesh-walk-drawn': { draw: 'mesh', orbit: true, shadows: 'drawn' },
    'tiles-walk-drawn': { draw: 'tiles', orbit: true, shadows: 'drawn' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createTerrainScene,
});
