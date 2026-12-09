import type { TestScene } from '@test-utils';
import { BufferImageSource, Texture } from 'pixi.js';

import { GrassPipe } from '~/extras/grass/GrassPipe';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const BLADE_TEXTURE_WIDTH = 16;
const BLADE_TEXTURE_HEIGHT = 64;

function bladeTexture(): Texture {
  const pixels = new Uint8Array(BLADE_TEXTURE_WIDTH * BLADE_TEXTURE_HEIGHT * 4);

  for (let y = 0; y < BLADE_TEXTURE_HEIGHT; y++) {
    const up = 1 - y / (BLADE_TEXTURE_HEIGHT - 1);
    const halfWidth = Math.pow(1 - up, 0.6);

    for (let x = 0; x < BLADE_TEXTURE_WIDTH; x++) {
      const across = Math.abs((x + 0.5) / BLADE_TEXTURE_WIDTH - 0.5) * 2;
      const i = (y * BLADE_TEXTURE_WIDTH + x) * 4;

      if (across >= halfWidth) continue;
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

export const scene: TestScene = {
  app: { backgroundColor: 0x9cc4e4 },
  create: async (app) => {
    const grass = new GrassPipe({
      material: new Material3D({
        baseColor: 0x6aa84f,
        baseColorTexture: bladeTexture(),
        alphaMode: 'mask',
        doubleSided: true,
        roughness: 0.8,
      }),
      size: 8,
      density: 60,
      bladeHeight: 0.6,
      bladeWidth: 0.1,
      wind: { direction: [1, 0, 0.3], strength: 0.3 },
      castShadow: true,
    });
    grass.time = 1.3;

    const view3d = new View3D({
      width: app.screen.width,
      height: app.screen.height,
      shadowQuality: 'medium',
      pipes: [grass],
    });
    app.stage.addChild(view3d);

    const ground = new Mesh3D({
      geometry: new PlaneGeometry({ width: 12, height: 12 }),
      material: new Material3D({ baseColor: 0x6b5a3a, roughness: 1 }),
      castShadow: false,
    });
    ground.rotation.set(-Math.PI / 2, 0, 0);

    const block = new Mesh3D({
      geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
      material: new Material3D({ baseColor: 0xd9c7a7, roughness: 0.6 }),
    });
    block.position.set(0.6, 0.5, 0.4);
    block.rotation.y = 0.5;

    const sun = new DirectionalLight({ color: 0xfff4e0, intensity: 4, castShadow: true });
    sun.rotation.set((-35 * Math.PI) / 180, (40 * Math.PI) / 180, 0);

    view3d.root.addChild(ground, block, sun, new AmbientLight({ intensity: 0.6 }));
    view3d.camera.fov = 45;
    view3d.camera.position.set(0, 2.2, 5);
    view3d.camera.lookAt({ x: 0, y: 0, z: 0 });
  },
};
