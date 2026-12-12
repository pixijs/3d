import type { TestScene } from '@test-utils';

import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

export const scene: TestScene = {
  app: { backgroundColor: 0x0d0f16 },
  create: async (app) => {
    const view3d = new View3D({
      width: app.screen.width,
      height: app.screen.height,
      shadowQuality: 'low',
      shadowFilter: 'hard',
    });

    app.stage.addChild(view3d);

    const ground = new Mesh3D({
      geometry: new PlaneGeometry({ width: 200, height: 200 }),
      material: new Material3D({ baseColor: 0xd8d2c4, roughness: 0.95 }),
      castShadow: false,
    });

    ground.rotation.set(-Math.PI / 2, 0, 0);
    view3d.root.addChild(ground);

    const bar = new Mesh3D({
      geometry: new CubeGeometry({ width: 1.5, height: 0.5, depth: 40 }),
      material: new Material3D({ baseColor: 0x5b6884, roughness: 0.7 }),
      castShadow: true,
    });

    bar.position.set(0, 2, 0);
    bar.rotation.set(0, (25 * Math.PI) / 180, 0);
    view3d.root.addChild(bar);

    const sun = new DirectionalLight({
      intensity: 4,
      castShadow: true,
      shadow: { cascades: 2, maxDistance: 100, lambda: 1 },
    });
    const elevation = (50 * Math.PI) / 180;

    sun.position.set(Math.cos(elevation) * 50, Math.sin(elevation) * 50, 0);
    sun.lookAt({ x: 0, y: 0, z: 0 });
    view3d.root.addChild(sun);
    view3d.root.addChild(new AmbientLight({ intensity: 0.5 }));

    view3d.camera.near = 1;
    view3d.camera.far = 200;
    view3d.camera.position.set(0, 9.6, 0);
    view3d.camera.rotation.set(-Math.PI / 2, 0, 0);
  },
};
