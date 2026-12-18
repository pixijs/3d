import type { TestScene } from '@test-utils';

import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const blended = (baseColor: number, alpha: number) => new FlatMaterial({ baseColor, alpha, alphaMode: 'blend' });

export const scene: TestScene = {
  app: { backgroundColor: 0x202020 },
  create: async (app) => {
    const view = new View3D({ width: app.screen.width, height: app.screen.height, toneMapping: 'none' });
    app.stage.addChild(view);

    view.camera.position.set(0, 12, 14);
    view.camera.lookAt({ x: 0, y: 0, z: 0 });

    new Mesh3D({
      geometry: new PlaneGeometry({ width: 40, height: 40 }),
      material: blended(0xff0000, 0.6),
      angle: { x: -90, y: 0, z: 0 },
      parent: view.root,
    });
    new Mesh3D({
      geometry: new PlaneGeometry({ width: 6, height: 2 }),
      material: blended(0x00ff00, 0.9),
      angle: { x: -90, y: 0, z: 0 },
      position: { x: 0, y: 0.5, z: -8 },
      renderOrder: 1,
      parent: view.root,
    });
  },
};
