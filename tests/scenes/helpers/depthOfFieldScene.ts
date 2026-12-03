import type { TestScene } from '@test-utils';

import { DepthOfFieldEffect } from '~/extras/post-processing/effects/DepthOfFieldEffect';
import type { DepthOfFieldEffectOptions } from '~/extras/post-processing/effects/DepthOfFieldEffect';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Material3D } from '~/materials/pbr/Material3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 200;

/** Six lit boxes receding down a floor beside a tall pillar */
export function depthOfFieldScene(options: DepthOfFieldEffectOptions): TestScene {
  return {
    app: {
      width: 340,
      height: 260,
      backgroundColor: 0x242c36,
    },
    delay: 120,
    create: async (app) => {
      const view = new View3D({
        width: SIZE,
        height: SIZE,
        anchor: 0.5,
        toneMapping: 'none',
        environment: { skyColor: 0xffffff, groundColor: 0x445566 },
        passes: [new DepthOfFieldEffect(options)],
      });
      view.camera.fov = 35;
      view.camera.position.set(0, 2.5, 7);
      view.camera.lookAt({ x: 0, y: 0.5, z: 0 });

      view.root.addChild(new AmbientLight({ color: 0xffffff, intensity: 0.6 }));

      const colors = [0xe05252, 0xe0a052, 0x52c06a, 0x5290e0, 0x9a52e0, 0xe052b8];
      for (let i = 0; i < colors.length; i++) {
        const box = new Mesh3D({
          geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
          material: new Material3D({ baseColor: colors[i], roughness: 0.85, metallic: 0 }),
        });
        box.position.set((i % 2 === 0 ? -0.7 : 0.7) * (1 + i * 0.12), 0.5, 3 - i * 1.6);
        view.root.addChild(box);
      }

      const pillar = new Mesh3D({
        geometry: new CubeGeometry({ width: 0.5, height: 4.5, depth: 0.5 }),
        material: new Material3D({ baseColor: 0x37b8a8, roughness: 0.85, metallic: 0 }),
      });
      pillar.position.set(1.6, 2.25, 0.2);
      view.root.addChild(pillar);

      const floor = new Mesh3D({
        geometry: new PlaneGeometry({ width: 30, height: 30 }),
        material: new Material3D({ baseColor: 0x9aa6b5, roughness: 0.95 }),
      });
      floor.rotation.set(-Math.PI / 2, 0, 0);
      view.root.addChild(floor);

      view.position.set(170, 130);
      app.stage.addChild(view);
    },
  };
}

/**
 * Unlit shapes with transparent view around them, over the app's light background, so wrong alpha in the blur shows
 * as a dark fringe. A sphere and a thin bar sit at the focus, a cube in front of it and a sphere far behind.
 */
export function depthOfFieldSeeThroughScene(quality: 'high' | 'low'): TestScene {
  return {
    app: {
      width: 340,
      height: 260,
      backgroundColor: 0xf2efe8,
    },
    delay: 120,
    create: async (app) => {
      const view = new View3D({
        width: SIZE,
        height: SIZE,
        anchor: 0.5,
        toneMapping: 'none',
        passes: [
          new DepthOfFieldEffect({ focusDistance: 5, focusRange: 0.4, focusFalloff: 0.4, maxBlur: 12, quality }),
        ],
      });
      view.camera.fov = 45;
      view.camera.position.set(0, 0, 5);

      const sharp = new Mesh3D({
        geometry: new SphereGeometry({ radius: 0.6, widthSegments: 48, heightSegments: 32 }),
        material: new FlatMaterial({ baseColor: 0xff7733 }),
      });
      sharp.position.set(-0.7, 0.3, 0);
      view.root.addChild(sharp);

      const near = new Mesh3D({
        geometry: new CubeGeometry({ width: 0.8, height: 0.8, depth: 0.8 }),
        material: new FlatMaterial({ baseColor: 0x2266dd }),
      });
      near.position.set(0.5, -0.5, 2.5);
      near.rotation.set(0.4, 0.6, 0);
      view.root.addChild(near);

      const far = new Mesh3D({
        geometry: new SphereGeometry({ radius: 1.2, widthSegments: 48, heightSegments: 32 }),
        material: new FlatMaterial({ baseColor: 0x22aa66 }),
      });
      far.position.set(1.8, 1.2, -6);
      view.root.addChild(far);

      const bar = new Mesh3D({
        geometry: new CubeGeometry({ width: 2.4, height: 0.05, depth: 0.05 }),
        material: new FlatMaterial({ baseColor: 0x111111 }),
      });
      bar.position.set(0, -1.1, 0);
      view.root.addChild(bar);

      view.position.set(170, 130);
      app.stage.addChild(view);
    },
  };
}
