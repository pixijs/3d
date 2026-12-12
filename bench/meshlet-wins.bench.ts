/**
 * `meshlet-wins`: what other meshlet renderers do that the example's pipe didn't, each against the example's default
 * on the scene `meshletScene.ts` builds
 *
 * `default` is the pipe as the example ships it, and `meshes` the engine's mesh path on the same stones. Each other
 * arm changes one thing, and its `meshes` twin shows what the same change gives a plain mesh:
 *
 * - `triangles` leaves out of the index buffer each triangle the rasterizer would drop: one that faces away, sits off
 *   screen or covers no sample.
 * - `cached-shadow` sets the sun's `shadow.update` to `'manual'`, so the shadow map draws once and the frames after
 *   only read it. Nothing in the scene moves, so the picture is the same.
 *
 * `meshlet-wins-fxaa` is the same arms on a canvas with no multisampling, smoothed by `FxaaEffect` instead. The two
 * benches are two configurations, so their numbers sit side by side with no verdict between them.
 *
 * WebGPU only, since the meshlet pipe is.
 */

import { FxaaEffect } from '@pixi/3d/extras';
import { frame } from 'benchy';

import { createMeshletScene, meshlets } from './meshletScene.ts';
import type { MeshletKnobs } from './meshletScene.ts';
import type { PixiStage } from './stage.ts';

/** A type, not an interface, so it meets benchy's `Knobs` record */
type WinKnobs = MeshletKnobs & {
  /** Whether the shadow map draws once and is read after, or draws every frame */
  cached: boolean;
};

/** The scene for one arm; a canvas with no multisampling gets `FxaaEffect` in its place */
function createWinScene(stage: PixiStage, { cached, ...knobs }: WinKnobs) {
  const scene = createMeshletScene(stage, knobs);
  const fxaa = stage.antialias ? null : new FxaaEffect();

  stage.lights.sun.shadow.update = cached ? 'manual' : 1;
  if (fxaa) stage.view.passes = [fxaa];

  return {
    simulate: () => scene.simulate(),
    update: () => scene.update(),
    destroy() {
      scene.destroy();
      fxaa?.destroy();
    },
  };
}

frame('meshlet-wins', {
  variants: {
    default: {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone',
      cached: false,
    },
    meshes: { pipe: 'mesh', detail: 60, whole: false, shadows: true, change: 'none', cached: false },
    triangles: {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone+triangles',
      cached: false,
    },
    'cached-shadow': {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone',
      cached: true,
    },
    'meshes-cached-shadow': { pipe: 'mesh', detail: 60, whole: false, shadows: true, change: 'none', cached: true },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  options: { pipes: [meshlets] },
  create: createWinScene,
});

frame('meshlet-wins-fxaa', {
  variants: {
    default: {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone',
      cached: false,
    },
    meshes: { pipe: 'mesh', detail: 60, whole: false, shadows: true, change: 'none', cached: false },
    triangles: {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone+triangles',
      cached: false,
    },
    'cached-shadow': {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone',
      cached: true,
    },
    'meshes-cached-shadow': { pipe: 'mesh', detail: 60, whole: false, shadows: true, change: 'none', cached: true },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  antialias: false,
  options: { pipes: [meshlets] },
  create: createWinScene,
});
