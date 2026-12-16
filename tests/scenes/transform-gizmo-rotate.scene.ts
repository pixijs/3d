import type { TestScene } from '@test-utils';

import { TransformGizmo } from '~/extras/gizmos/TransformGizmo';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

export const scene: TestScene = {
  app: { backgroundColor: 0xf4f1ea },
  create: async (app) => {
    const view3d = new View3D({ width: app.screen.width, height: app.screen.height });
    const cube = new Mesh3D({
      geometry: new CubeGeometry({ width: 2.6, height: 2.6, depth: 2.6 }),
      material: new Material3D({ baseColor: 0xe08040 }),
      rotation: { x: 0, y: Math.PI / 6, z: 0 },
      parent: view3d.root,
    });
    const light = new DirectionalLight({ intensity: 3, parent: view3d.root });

    app.stage.addChild(view3d);
    light.position.set(2, 4, 3);
    light.lookAt({ x: 0, y: 0, z: 0 });
    view3d.camera.position.set(6, 4, 8);
    view3d.camera.lookAt({ x: 0, y: 0, z: 0 });

    new TransformGizmo({ view: view3d, target: cube, mode: 'rotate', size: 110, autoUpdate: false });
  },
};
