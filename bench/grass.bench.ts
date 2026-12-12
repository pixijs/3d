/**
 * `grass`: what a `GrassPipe` field costs to draw. A 40 m square of blades, 30 to the square metre (48,000 blades in
 * 100 patches), cut from a `'mask'` texture, under a camera that circles it at 12 m and 2.5 m up, so every frame
 * culls again for a new view. The ladder: `none` (the ground and one caster, no grass), `grass` (the field in the
 * opaque pass) and `grass-shadow` (the field in the sun's shadow map too). The sun casts on every rung, so each step
 * up is the grass alone: its cull, its draw, and on the last rung its draw into the shadow map.
 *
 * On WebGPU a compute pass culls the patches for each camera and one indirect draw draws the survivors; on WebGL the
 * CPU culls before each draw, so `cpu.render` carries the cull there. Both thin patches past the default 10 m
 * `thinDistance`. The wind sways the blades on the bench's clock.
 */

import { CubeGeometry, Material3D, Mesh3D, PlaneGeometry, View3D } from '@pixi/3d';
import { GrassPipe } from '@pixi/3d/extras';
import { frame } from 'benchy';
import { BufferImageSource, Texture } from 'pixi.js';

import type { PixiStage } from './stage.ts';

const BLADE_TEXTURE_WIDTH = 16;
const BLADE_TEXTURE_HEIGHT = 64;

/** A pointed blade, opaque inside and clear black outside, so the mask cuts its edges */
function bladeTexture(): Texture {
  const pixels = new Uint8Array(BLADE_TEXTURE_WIDTH * BLADE_TEXTURE_HEIGHT * 4);

  for (let y = 0; y < BLADE_TEXTURE_HEIGHT; y++) {
    const up = 1 - y / (BLADE_TEXTURE_HEIGHT - 1);
    const halfWidth = Math.pow(1 - up, 0.6);

    for (let x = 0; x < BLADE_TEXTURE_WIDTH; x++) {
      const i = (y * BLADE_TEXTURE_WIDTH + x) * 4;

      if (Math.abs((x + 0.5) / BLADE_TEXTURE_WIDTH - 0.5) * 2 >= halfWidth) continue;
      pixels[i] = 90 + 120 * up;
      pixels[i + 1] = 150 + 90 * up;
      pixels[i + 2] = 60 + 30 * up;
      pixels[i + 3] = 255;
    }
  }

  return new Texture({
    source: new BufferImageSource({
      resource: pixels,
      width: BLADE_TEXTURE_WIDTH,
      height: BLADE_TEXTURE_HEIGHT,
      format: 'rgba8unorm',
      alphaMode: 'premultiplied-alpha',
    }),
  });
}

frame('grass', {
  variants: {
    none: { grass: false, castShadow: false },
    grass: { grass: true, castShadow: false },
    'grass-shadow': { grass: true, castShadow: true },
  },
  primary: 'gpu.frame',
  create(stage: PixiStage, { grass: hasGrass, castShadow }: { grass: boolean; castShadow: boolean }) {
    const texture = bladeTexture();
    const grass = hasGrass
      ? new GrassPipe({
          material: new Material3D({ baseColorTexture: texture, alphaMode: 'mask', doubleSided: true, roughness: 0.8 }),
          size: 40,
          density: 30,
          bladeHeight: 0.6,
          bladeWidth: 0.08,
          wind: { direction: [1, 0, 0.3], strength: 0.3 },
          castShadow,
        })
      : null;

    // A view takes its pipes at construction, and the stage made its view before this rung's field existed, so every
    // rung draws a view of its own in the stage's place, at its size, tone mapping, exposure, camera and lights. The
    // stage still destroys it with its container, before `destroy` below destroys the grass.
    const { view: stageView, lights } = stage;
    const view = new View3D({
      width: stageView.width,
      height: stageView.height,
      toneMapping: stageView.toneMapping,
      exposure: stageView.exposure,
      shadowQuality: 'medium',
      shadowFilter: 'pcf',
      pipes: grass ? [grass] : [],
    });

    stageView.visible = false;
    stageView.parent!.addChild(view);
    view.camera.fov = stageView.camera.fov;
    view.camera.near = stageView.camera.near;
    view.camera.far = stageView.camera.far;
    view.root.addChild(lights.ambient, lights.sun);

    lights.sun.castShadow = true;
    lights.sun.position.set(-20, 30, 10);
    lights.sun.lookAt({ x: 0, y: 0, z: 0 });

    const ground = new Mesh3D({
      geometry: new PlaneGeometry({ width: 60, height: 60 }),
      material: new Material3D({ baseColor: 0x6b5a3a, roughness: 1 }),
      castShadow: false,
    });
    const block = new Mesh3D({
      geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
      material: new Material3D({ baseColor: 0xd9c7a7 }),
    });

    ground.rotation.x = -Math.PI / 2;
    block.position.set(0, 0.5, 0);
    view.root.addChild(ground, block);

    return {
      simulate(seconds: number) {
        const angle = seconds * 0.4;

        if (grass) grass.time = seconds;
        view.camera.position.set(Math.sin(angle) * 12, 2.5, Math.cos(angle) * 12);
        view.camera.lookAt({ x: 0, y: 0.5, z: 0 });
      },
      update() {},
      destroy() {
        if (grass) {
          grass.material.destroy();
          grass.destroy();
        }
        texture.destroy(true);
      },
    };
  },
});
