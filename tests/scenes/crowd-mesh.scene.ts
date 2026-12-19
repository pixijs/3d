import type { TestScene } from '@test-utils';
import { Assets } from 'pixi.js';

import type { Scene3DSource } from '~/assets/Scene3DSource';
import { bakeCrowd } from '~/extras/crowd/bakeCrowd';
import { CrowdMesh3D } from '~/extras/crowd/CrowdMesh3D';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

import { model } from '../../examples/assets/manifest';

const URL = model('gltf.Fox');
const FOX_SCALE = 1 / 79;
const COLUMNS = 4;
const ROWS = 3;
const CLIPS = ['Survey', 'Walk', 'Run'];

export const scene: TestScene = {
  assets: [URL],
  app: { backgroundColor: 0x191919 },
  create: async (app) => {
    const view3d = new View3D({ width: app.screen.width, height: app.screen.height, shadowQuality: 'medium' });
    app.stage.addChild(view3d);

    const fox = Assets.get<Scene3DSource>(URL);
    const crowd = new CrowdMesh3D({
      clips: bakeCrowd([{ source: fox, clips: CLIPS }]),
      size: COLUMNS * ROWS,
      cull: 'gpu',
      autoUpdate: false,
      parent: view3d.root,
    });

    let id = 0;

    for (let i = 0; i < COLUMNS * ROWS; i++) {
      id = crowd.add(fox);
      const x = ((i % COLUMNS) - (COLUMNS - 1) / 2) * 2.3;
      const z = (Math.floor(i / COLUMNS) - (ROWS - 1) / 2) * 1.8;

      crowd.setTransform(id, x, 0, z, 1.2 + (i % 3) * 0.3, FOX_SCALE);
      crowd.play(id, CLIPS[i % CLIPS.length], { offset: (i * 0.618) % 1, animationSpeed: 0 });
    }
    crowd.crossfade(id, 'Walk', 1, { animationSpeed: 0 });
    crowd.time = 0.5;

    const ground = new Mesh3D({
      geometry: new PlaneGeometry({ width: 16, height: 12 }),
      material: new Material3D({ baseColor: 0x8a8f99, roughness: 0.9 }),
      castShadow: false,
      parent: view3d.root,
    });
    ground.rotation.x = -Math.PI / 2;

    view3d.root.addChild(new AmbientLight({ intensity: 0.4 }));
    const sun = new DirectionalLight({ intensity: 3, castShadow: true });
    sun.rotation.set(-0.9, 0.6, 0);
    view3d.root.addChild(sun);

    view3d.camera.position.set(0, 5, 8.5);
    view3d.camera.lookAt({ x: 0, y: 0.3, z: 0 });
  },
};
