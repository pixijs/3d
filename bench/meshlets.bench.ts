/**
 * The meshlet example's 529 carved stones, drawn by its `MeshletPipe` or by the engine's mesh pipe, on the scene
 * `meshletScene.ts` builds. In every bench the first arm is the pipe as the example ships it, and the others are
 * judged against it.
 *
 * Both paths draw the coarsest detail whose error stays under a pixel: the pipe per cluster, the mesh path per stone
 * from levels the same simplifier made. The example keeps its shadow map, since nothing in it moves, and so do the
 * arms unless they say `drawn`, which draws the map every frame, as a scene with anything moving has to.
 *
 * - `meshlets`: the camera stands still, at the opening view, back where every ring is on screen (`whole`), and with
 *   no error allowed, so every stone draws at its finest (`full`).
 * - `meshlets-orbit`: the camera circles the stones, so the pipe culls every frame, and the mesh path's stones change
 *   level, which draws its kept shadow map again.
 * - `meshlets-steps`: the pipe's steps priced, with the camera circling and the map drawn every frame so each step
 *   runs in both passes. The `no-` arms turn one step off, `cull-only` runs the cull and draws nothing, and `empty`
 *   has no stones at all: the ground, the sky and the empty shadow map, which every arm pays.
 * - `meshlets-low` and `meshlets-ground`: the views where stones hide stones, a few metres up and at a walker's eye,
 *   still and circling: the pipe with its occlusion test, without it, and the mesh path, which has none.
 *
 * No multisampling: the scene draws under `FxaaEffect`, as the example does. WebGPU only, since the meshlet pipe is.
 */

import { frame } from 'benchy';

import { createMeshletScene, meshlets } from './meshletScene.ts';

frame('meshlets', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'near', orbit: false, shadows: 'kept', change: 'none' },
    meshes: { pipe: 'mesh', error: 1, view: 'near', orbit: false, shadows: 'kept', change: 'none' },
    'meshlets-whole': { pipe: 'meshlets', error: 1, view: 'whole', orbit: false, shadows: 'kept', change: 'none' },
    'meshes-whole': { pipe: 'mesh', error: 1, view: 'whole', orbit: false, shadows: 'kept', change: 'none' },
    'meshlets-full': { pipe: 'meshlets', error: 0, view: 'near', orbit: false, shadows: 'kept', change: 'none' },
    'meshes-full': { pipe: 'mesh', error: 0, view: 'near', orbit: false, shadows: 'kept', change: 'none' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createMeshletScene,
});

frame('meshlets-orbit', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'near', orbit: true, shadows: 'kept', change: 'none' },
    meshes: { pipe: 'mesh', error: 1, view: 'near', orbit: true, shadows: 'kept', change: 'none' },
    'meshlets-drawn': { pipe: 'meshlets', error: 1, view: 'near', orbit: true, shadows: 'drawn', change: 'none' },
    'meshes-drawn': { pipe: 'mesh', error: 1, view: 'near', orbit: true, shadows: 'drawn', change: 'none' },
    'meshlets-full': { pipe: 'meshlets', error: 0, view: 'near', orbit: true, shadows: 'kept', change: 'none' },
    'meshes-full': { pipe: 'mesh', error: 0, view: 'near', orbit: true, shadows: 'kept', change: 'none' },
    'meshlets-full-drawn': { pipe: 'meshlets', error: 0, view: 'near', orbit: true, shadows: 'drawn', change: 'none' },
    'meshes-full-drawn': { pipe: 'mesh', error: 0, view: 'near', orbit: true, shadows: 'drawn', change: 'none' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createMeshletScene,
});

frame('meshlets-steps', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'near', orbit: true, shadows: 'drawn', change: 'none' },
    'no-triangles': { pipe: 'meshlets', error: 1, view: 'near', orbit: true, shadows: 'drawn', change: 'no-triangles' },
    'no-index': { pipe: 'meshlets', error: 1, view: 'near', orbit: true, shadows: 'drawn', change: 'no-index' },
    'no-cone': {
      pipe: 'meshlets',
      error: 1,
      view: 'near',
      orbit: true,
      shadows: 'drawn',
      change: 'no-cone+no-shadow-cone',
    },
    'cull-only': { pipe: 'meshlets', error: 1, view: 'near', orbit: true, shadows: 'drawn', change: 'cull-only' },
    empty: { pipe: 'none', error: 1, view: 'near', orbit: true, shadows: 'drawn', change: 'none' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createMeshletScene,
});

frame('meshlets-low', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'low', orbit: false, shadows: 'kept', change: 'none' },
    'no-occlusion': { pipe: 'meshlets', error: 1, view: 'low', orbit: false, shadows: 'kept', change: 'no-occlusion' },
    meshes: { pipe: 'mesh', error: 1, view: 'low', orbit: false, shadows: 'kept', change: 'none' },
    'meshlets-orbit': { pipe: 'meshlets', error: 1, view: 'low', orbit: true, shadows: 'kept', change: 'none' },
    'no-occlusion-orbit': {
      pipe: 'meshlets',
      error: 1,
      view: 'low',
      orbit: true,
      shadows: 'kept',
      change: 'no-occlusion',
    },
    'meshes-orbit': { pipe: 'mesh', error: 1, view: 'low', orbit: true, shadows: 'kept', change: 'none' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createMeshletScene,
});

frame('meshlets-ground', {
  variants: {
    meshlets: { pipe: 'meshlets', error: 1, view: 'ground', orbit: false, shadows: 'kept', change: 'none' },
    'no-occlusion': {
      pipe: 'meshlets',
      error: 1,
      view: 'ground',
      orbit: false,
      shadows: 'kept',
      change: 'no-occlusion',
    },
    meshes: { pipe: 'mesh', error: 1, view: 'ground', orbit: false, shadows: 'kept', change: 'none' },
    'meshlets-orbit': { pipe: 'meshlets', error: 1, view: 'ground', orbit: true, shadows: 'kept', change: 'none' },
    'no-occlusion-orbit': {
      pipe: 'meshlets',
      error: 1,
      view: 'ground',
      orbit: true,
      shadows: 'kept',
      change: 'no-occlusion',
    },
    'meshes-orbit': { pipe: 'mesh', error: 1, view: 'ground', orbit: true, shadows: 'kept', change: 'none' },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createMeshletScene,
});
