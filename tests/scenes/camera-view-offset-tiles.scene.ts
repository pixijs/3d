import type { TestScene } from '@test-utils';

import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

function tile(size: number, column: number, row: number): View3D {
  const sky = { skyColor: 0x8fb8e8, groundColor: 0x3a3226 };
  const view3d = new View3D({ width: size, height: size, environment: sky, background: sky });
  view3d.position.set(column * size, row * size);

  const ground = new Mesh3D({
    geometry: new PlaneGeometry({ width: 80, height: 80 }),
    material: new Material3D({ baseColor: 0xc9c2b0, roughness: 0.9 }),
    castShadow: false,
  });
  ground.rotation.x = -Math.PI / 2;
  view3d.root.addChild(ground);

  const cube = new CubeGeometry({ width: 1, height: 3, depth: 1 });
  const material = new Material3D({ baseColor: 0x4a76d2, roughness: 0.6 });
  for (let z = 0; z < 11; z++) {
    for (let x = -6; x <= 6; x++) {
      const post = new Mesh3D({ geometry: cube, material });
      post.position.set(x * 2.5, 1.5, 7 - z * 3);
      view3d.root.addChild(post);
    }
  }

  const sun = new DirectionalLight({ intensity: 3, castShadow: true, shadow: { cascades: 3, maxDistance: 30 } });
  sun.position.set(-4, 6, 3);
  sun.lookAt({ x: 0, y: 0, z: 0 });
  view3d.root.addChild(sun);

  const camera = view3d.camera;
  camera.fov = 60;
  camera.position.set(0, 5, 10);
  camera.lookAt({ x: 0, y: 0, z: -4 });
  camera.zoom = 2;
  camera.viewOffset.set(0.5 - column, 0.5 - row);

  return view3d;
}

export const scene: TestScene = {
  create: async (app) => {
    const size = app.screen.width / 2;

    for (let row = 0; row < 2; row++) {
      for (let column = 0; column < 2; column++) app.stage.addChild(tile(size, column, row));
    }
  },
};
