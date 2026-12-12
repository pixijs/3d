import type { TestScene } from '@test-utils';

import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { SpotLight } from '~/scene/lights/SpotLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

export const scene: TestScene = {
  app: { backgroundColor: 0x202020 },
  create: async (app) => {
    const view3d = new View3D({ width: app.screen.width, height: app.screen.height, shadowQuality: 'high' });
    app.stage.addChild(view3d);

    const floor = new Mesh3D({
      geometry: new PlaneGeometry({ width: 200, height: 200 }),
      material: new Material3D({ baseColor: 0xcccccc, roughness: 1 }),
    });
    floor.rotation.x = -Math.PI / 2;

    const ball = new Mesh3D({
      geometry: new SphereGeometry({ radius: 1, widthSegments: 48, heightSegments: 24 }),
      material: new Material3D({ baseColor: 0xd04040, roughness: 0.5 }),
    });
    ball.position.set(0, 1, 0);

    const spot = new SpotLight({ intensity: 20000, coneAngle: 15, castShadow: true });
    spot.position.set(-40, 34, -26);
    spot.lookAt({ x: 0, y: 0, z: 0 });

    view3d.root.addChild(floor, ball, spot, new AmbientLight({ intensity: 0.3 }));

    view3d.camera.fov = 30;
    view3d.camera.position.set(0, 14, 14);
    view3d.camera.lookAt({ x: 1.5, y: 0, z: 1.5 });
  },
};
