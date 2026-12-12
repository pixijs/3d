/**
 * `brdf-lut`: what baking the BRDF lookup table costs. The renderer's `environment3d` system bakes it once per
 * renderer, inside the first frame that has a view with an environment, so every app with an environment pays it in its
 * first frame. This bench drops the system's table before every frame, so every frame bakes it again: `gpu.frame` is
 * that bake plus one sphere lit by a hemisphere environment. The table lives in a private field of the system, which
 * `update` clears. It also drops the view's recorded WebGPU bundles, which baked the old table's bind group, and
 * destroys the dropped table a frame later, once the render that baked its replacement has bound that one instead.
 */

import { Material3D, Mesh3D, SphereGeometry } from '@pixi/3d';
import { frame } from 'benchy';
import type { Texture } from 'pixi.js';

import type { PixiStage } from './stage.ts';

/** The private field of the `environment3d` system that holds the baked table. */
interface SystemWithLut {
  _brdfLutTexture?: Texture;
}

frame('brdf-lut', {
  primary: 'gpu.frame',
  antialias: false,
  create(stage: PixiStage) {
    const { renderer, view } = stage;
    view.environment = { skyColor: 0xffffff, groundColor: 0x404040 };
    const geometry = new SphereGeometry({ radius: 8 });
    const material = new Material3D({ baseColor: 0xffffff, metallic: 1, roughness: 0.3 });
    view.root.addChild(new Mesh3D({ geometry, material, castShadow: false, receiveShadow: false }));
    const system = (renderer as unknown as Record<string, SystemWithLut | undefined>).environment3d;
    if (!system) throw new Error('brdf-lut: the renderer has no environment3d system');
    let previous: Texture | undefined;
    return {
      update() {
        previous?.destroy(true);
        previous = system._brdfLutTexture;
        system._brdfLutTexture = undefined;
        view._invalidateBundleCaches();
      },
      destroy() {
        previous?.destroy(true);
        geometry.destroy(true);
        material.destroy();
      },
    };
  },
});
