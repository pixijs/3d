import { getApp, renderFrame } from '@test-utils';
import type { Application, Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 128;

interface Scene {
  view3d: View3D;
  sun: DirectionalLight;
  lamp: DirectionalLight;
}

function buildScene(app: Application<Renderer>): Scene {
  const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low' });
  app.stage.addChild(view3d);

  const material = new Material3D({ baseColor: 0xffffff, metallic: 0, roughness: 1 });
  const ground = new Mesh3D({
    geometry: new PlaneGeometry({ width: 40, height: 40 }),
    material,
    castShadow: false,
    parent: view3d.root,
  });
  ground.rotation.x = -Math.PI / 2;
  new Mesh3D({
    geometry: new CubeGeometry({ width: 2, height: 6, depth: 2 }),
    material,
    position: { x: 0, y: 3, z: 0 },
    parent: view3d.root,
  });

  const sun = new DirectionalLight({ castShadow: true, position: { x: -2, y: 6, z: 9 }, parent: view3d.root });
  const lamp = new DirectionalLight({
    intensity: 2,
    castShadow: true,
    shadow: { update: 'manual' },
    position: { x: 6, y: 10, z: 4 },
    parent: view3d.root,
  });
  sun.lookAt({ x: 0, y: 0, z: 0 });
  lamp.lookAt({ x: 0, y: 0, z: 0 });

  view3d.camera.position.set(0, 18, 14);
  view3d.camera.lookAt({ x: 0, y: 0, z: 0 });

  return { view3d, sun, lamp };
}

function differingPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 8) n++;
  return n;
}

const CHANGES: Record<string, (scene: Scene, frame: () => Promise<unknown>) => Promise<void> | void> = {
  'another light hides': ({ sun }) => {
    sun.visible = false;
  },
  'another light stops casting': ({ sun }) => {
    sun.castShadow = false;
  },
  'another light leaves': ({ sun }) => sun.removeFromParent(),
  'another light changes its cascades': async ({ sun }, frame) => {
    sun.shadow.cascades = 3;
    await frame();
    sun.shadow.cascades = 1;
  },
  'it shows again after another light drew in its place': async ({ sun, lamp, view3d }, frame) => {
    sun.removeFromParent();
    view3d.root.addChild(sun);
    await frame();
    lamp.visible = false;
    await frame();
    lamp.visible = true;
    sun.visible = false;
  },
  'it leaves and comes back': async ({ lamp, view3d }, frame) => {
    lamp.removeFromParent();
    await frame();
    view3d.root.addChild(lamp);
  },
};

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`a 'manual' shadow (${preference})`, () => {
    for (const [name, change] of Object.entries(CHANGES)) {
      it(`stays right when ${name}`, async () => {
        const app = await getApp<Renderer>({
          id: `manual-shadow-layers-${preference}-${name}`,
          appOptions: { preference, width: SIZE, height: SIZE, resolution: 1, autoStart: false },
        });
        try {
          const scene = buildScene(app);
          await renderFrame(app);

          await change(scene, () => renderFrame(app));
          const kept = await renderFrame(app);
          scene.lamp.refreshShadows();

          expect(differingPixels(kept, await renderFrame(app))).toBe(0);
        } finally {
          app.destroy();
        }
      });
    }

    it("keeps a moved caster's old shadow until a refresh while no light changes", async () => {
      const app = await getApp<Renderer>({
        id: `manual-shadow-kept-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, resolution: 1, autoStart: false },
      });
      try {
        const { sun, lamp, view3d } = buildScene(app);
        sun.castShadow = false;
        const tower = view3d.root.children.find((child) => child instanceof Mesh3D && child.castShadow) as Mesh3D;
        await renderFrame(app);

        tower.position.x = 4;
        const kept = await renderFrame(app);
        lamp.refreshShadows();

        expect(differingPixels(kept, await renderFrame(app))).toBeGreaterThan(100);
      } finally {
        app.destroy();
      }
    });
  });
}
