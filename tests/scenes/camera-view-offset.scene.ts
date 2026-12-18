import type { TestScene } from '@test-utils';
import { Graphics } from 'pixi.js';

import { SsaoEffect } from '~/extras/post-processing/effects/SsaoEffect';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const PANEL_WIDTH = 160;
const BAR_HEIGHT = 96;

export const scene: TestScene = {
  app: {
    backgroundColor: 0x000000,
  },
  delay: 120,
  create: async (app) => {
    const { width, height } = app.screen;
    const sky = { skyColor: 0x8fb8e8, groundColor: 0x3a3226 };
    const view3d = new View3D({
      width,
      height,
      environment: sky,
      background: sky,
      passes: [new SsaoEffect({ radius: 0.8, intensity: 2, samples: 24 })],
    });
    app.stage.addChild(view3d);

    const ground = new Mesh3D({
      geometry: new PlaneGeometry({ width: 60, height: 60 }),
      material: new Material3D({ baseColor: 0x6b7a5a, roughness: 0.9 }),
      castShadow: false,
    });
    ground.rotation.x = -Math.PI / 2;
    view3d.root.addChild(ground);

    const ball = new Mesh3D({
      geometry: new SphereGeometry({ radius: 1 }),
      material: new Material3D({ baseColor: 0xd2544b, roughness: 0.6 }),
    });
    ball.position.set(0, 1, 0);
    view3d.root.addChild(ball);

    const cube = new CubeGeometry({ width: 1, height: 1, depth: 1 });
    const colors = [0x4a76d2, 0x4fae5b, 0xd9a02c, 0x9b59b6];
    for (let row = 0; row < 6; row++) {
      for (let column = -3; column <= 3; column++) {
        if (row === 0 && Math.abs(column) < 2) continue;
        const box = new Mesh3D({
          geometry: cube,
          material: new Material3D({ baseColor: colors[(row + column + 4) % 4], roughness: 0.6 }),
        });
        box.position.set(column * 3, 0.5, 1 - row * 4);
        view3d.root.addChild(box);
      }
    }

    const sun = new DirectionalLight({ intensity: 3, castShadow: true, shadow: { cascades: 3, maxDistance: 30 } });
    sun.position.set(3, 6, 4);
    sun.lookAt({ x: 0, y: 0, z: 0 });
    view3d.root.addChild(sun);

    const camera = view3d.camera;
    camera.fov = 50;
    camera.position.set(0, 4, 9);
    camera.lookAt({ x: 0, y: 1, z: 0 });
    camera.viewOffset.set(PANEL_WIDTH / 2 / width, -BAR_HEIGHT / 2 / height);

    app.stage.addChild(
      new Graphics()
        .rect(0, 0, PANEL_WIDTH, height)
        .rect(0, height - BAR_HEIGHT, width, BAR_HEIGHT)
        .fill({ color: 0x14181f, alpha: 0.6 }),
    );
  },
};
