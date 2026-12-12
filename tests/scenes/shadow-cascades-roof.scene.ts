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
    const view3d = new View3D({
      width: app.screen.width,
      height: app.screen.height,
      environment: { skyColor: 0x9fc4e8, groundColor: 0x4a4038, intensity: 0.3 },
    });

    app.stage.addChild(view3d);

    const floor = new Mesh3D({
      geometry: new PlaneGeometry({ width: 400, height: 400 }),
      material: new Material3D({ baseColor: 0xd8d2c4, roughness: 0.95 }),
      castShadow: false,
    });

    floor.rotation.x = -Math.PI / 2;
    view3d.root.addChild(floor);

    const roof = new Mesh3D({
      geometry: new CubeGeometry({ width: 200, height: 1, depth: 200 }),
      material: new Material3D({ baseColor: 0x808080, roughness: 0.9 }),
    });

    roof.position.y = 6;
    view3d.root.addChild(roof);

    const crate = new Mesh3D({
      geometry: new CubeGeometry({ width: 2, height: 3, depth: 2 }),
      material: new Material3D({ baseColor: 0xb5651d, roughness: 0.8 }),
    });

    crate.position.set(-6, 1.5, 2);
    view3d.root.addChild(crate);

    const sun = new DirectionalLight({ intensity: 4, castShadow: true, shadow: { cascades: 3 } });
    const elevation = (40 * Math.PI) / 180;

    sun.position.set(0, Math.sin(elevation) * 100, Math.cos(elevation) * 100);
    sun.lookAt({ x: 0, y: 0, z: 0 });
    view3d.root.addChild(sun);

    view3d.camera.position.set(0, 1.7, 0);
    view3d.camera.lookAt({ x: -10, y: 1, z: 0 });
  },
};
