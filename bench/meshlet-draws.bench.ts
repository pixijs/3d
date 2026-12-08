/**
 * `meshlet-draws`: the ways a pipe can draw meshlets on WebGPU, which has no mesh shaders, each against the meshlet
 * pipe's instance per meshlet and the engine's mesh path, on the scene `meshletScene.ts` builds
 *
 * `meshlets` draws an instance per meshlet, 192 corners each, pulling each corner's vertex through the visible list
 * and the corner list; `meshes` is the mesh path. `indexed` has the cull copy each visible meshlet's corners into an
 * index buffer, the mesh's row over the vertex's number, and draws each material as one indexed draw, as a mesh draws.
 * `shadow-cone` runs the facing test in the shadow map too, along the sun's direction. `corner-vertices` gives each
 * meshlet's corners their own copies of their vertices, so the instance draw reads a corner's vertex with no corner
 * list between. `triangles` leaves out of the index buffer each triangle that faces away; `all` is `indexed` with the
 * shadow cone and the triangle test. A `change` joins its parts with `+`.
 *
 * The opening view comes first; then the same without the shadow map, the whole scene, and the opening view at full
 * detail, where the shadow map sees more meshlets than the index buffer holds and the rest draw an instance each.
 * WebGPU only, since the meshlet pipe is.
 */

import { frame } from 'benchy';

import { createMeshletScene, meshlets } from './meshletScene.ts';

frame('meshlet-draws', {
  variants: {
    meshlets: { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'none' },
    meshes: { pipe: 'mesh', detail: 60, whole: false, shadows: true, change: 'none' },
    indexed: { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'indexed' },
    'shadow-cone': { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'shadow-cone' },
    'corner-vertices': { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'corner-vertices' },
    'indexed-shadow-cone': { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'indexed+shadow-cone' },
    'indexed-triangles': { pipe: 'meshlets', detail: 60, whole: false, shadows: true, change: 'indexed+triangles' },
    'indexed-all': {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone+triangles',
    },
    'meshlets-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'none' },
    'meshes-noshadow': { pipe: 'mesh', detail: 60, whole: false, shadows: false, change: 'none' },
    'indexed-noshadow': { pipe: 'meshlets', detail: 60, whole: false, shadows: false, change: 'indexed' },
    'indexed-triangles-noshadow': {
      pipe: 'meshlets',
      detail: 60,
      whole: false,
      shadows: false,
      change: 'indexed+triangles',
    },
    'meshlets-whole': { pipe: 'meshlets', detail: 60, whole: true, shadows: true, change: 'none' },
    'meshes-whole': { pipe: 'mesh', detail: 60, whole: true, shadows: true, change: 'none' },
    'indexed-whole': { pipe: 'meshlets', detail: 60, whole: true, shadows: true, change: 'indexed' },
    'indexed-all-whole': {
      pipe: 'meshlets',
      detail: 60,
      whole: true,
      shadows: true,
      change: 'indexed+shadow-cone+triangles',
    },
    'meshlets-full': { pipe: 'meshlets', detail: 0, whole: false, shadows: true, change: 'none' },
    'meshes-full': { pipe: 'mesh', detail: 0, whole: false, shadows: true, change: 'none' },
    'indexed-full': { pipe: 'meshlets', detail: 0, whole: false, shadows: true, change: 'indexed' },
    'indexed-all-full': {
      pipe: 'meshlets',
      detail: 0,
      whole: false,
      shadows: true,
      change: 'indexed+shadow-cone+triangles',
    },
  },
  primary: 'gpu.frame',
  backends: ['webgpu'],
  options: { pipes: [meshlets] },
  create: createMeshletScene,
});
