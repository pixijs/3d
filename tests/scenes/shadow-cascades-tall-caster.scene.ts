import type { TestScene } from '@test-utils';

import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

export const scene: TestScene = {
  app: { backgroundColor: 0x9fc4e8 },
  create: async (app) => {
    const view3d = new View3D({ width: app.screen.width, height: app.screen.height, shadowQuality: 'medium' });

    app.stage.addChild(view3d);

    const ground = new Mesh3D({
      geometry: new PlaneGeometry({ width: 2000, height: 2000 }),
      material: new Material3D({ baseColor: 0xd8d2c4, roughness: 0.95 }),
      castShadow: false,
    });

    ground.rotation.set(-Math.PI / 2, 0, 0);
    view3d.root.addChild(ground);

    const tower = new Mesh3D({
      geometry: new CubeGeometry({ width: 30, height: 300, depth: 30 }),
      material: new Material3D({ baseColor: 0x6b7a99, roughness: 0.8 }),
    });

    tower.position.set(0, 150, 0);
    view3d.root.addChild(tower);

    const sun = new DirectionalLight({
      intensity: 4,
      castShadow: true,
      shadow: { cascades: 4, maxDistance: 500, lambda: 0.9 },
    });
    const elevation = (40 * Math.PI) / 180;

    sun.position.set(0, Math.sin(elevation) * 400, Math.cos(elevation) * 400);
    sun.lookAt({ x: 0, y: 0, z: 0 });
    view3d.root.addChild(sun);

    view3d.camera.near = 0.3;
    view3d.camera.far = 2000;
    view3d.camera.position.set(6, 1.7, -330);
    view3d.camera.lookAt({ x: -4, y: -80, z: 0 });
  },
};
