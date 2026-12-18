import { getApp, renderFrame } from '@test-utils';
import type { Application, Renderer } from 'pixi.js';
import { afterEach, describe, expect, it } from 'vitest';

import { SsaoEffect } from '~/extras/post-processing/effects/SsaoEffect';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 128;
const CUT = SIZE / 2;
const SAMPLE_AND_BLUR_REACH = 16;
const COLUMNS = 11;

const MOVES: Record<string, { sceneNormals: boolean; move: (view3d: View3D, cut: number) => void }> = {
  'in a view partly off-screen, with normals from depth': {
    sceneNormals: false,
    move: (view3d, cut) => view3d.position.set(cut, cut),
  },
  'slid by viewOffset, with scene normals': {
    sceneNormals: true,
    move: (view3d, cut) => view3d.camera.viewOffset.set(cut / SIZE, cut / SIZE),
  },
};

function pillars(): Mesh3D[] {
  const material = new FlatMaterial();
  const geometry = new CubeGeometry({ width: 0.6, height: 0.6, depth: 2 });
  const wall = new Mesh3D({ geometry: new PlaneGeometry({ width: 30, height: 30 }), material });
  const meshes = [wall];

  for (let i = 0; i < COLUMNS * COLUMNS; i++) {
    const mesh = new Mesh3D({ geometry, material });
    mesh.position.set(((i % COLUMNS) - 5) * 1.2, (Math.floor(i / COLUMNS) - 5) * 1.2, 0);
    meshes.push(mesh);
  }
  return meshes;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`SsaoEffect off-centre (${preference})`, () => {
    let app: Application<Renderer>;
    let view3d: View3D;

    afterEach(() => {
      view3d?.destroy(true);
      app?.destroy();
    });

    for (const [name, { sceneNormals, move }] of Object.entries(MOVES)) {
      it(`shades each surface as it does centred, ${name}`, async () => {
        app = await getApp<Renderer>({
          id: `ssao-off-center-${name.replace(/\W+/g, '-')}-${preference}`,
          appOptions: { preference, width: SIZE, height: SIZE, autoStart: false },
        });
        view3d = new View3D({
          width: SIZE,
          height: SIZE,
          passes: [new SsaoEffect({ radius: 0.6, intensity: 2, samples: 64, sceneNormals })],
        });
        app.stage.addChild(view3d);
        view3d.camera.fov = 90;
        view3d.camera.position.set(0, 0, 4);
        view3d.root.addChild(...pillars());

        const whole = await renderFrame(app);

        for (const cut of [-CUT, CUT]) {
          move(view3d, cut);
          const clipped = await renderFrame(app);
          const start = Math.max(0, cut) + SAMPLE_AND_BLUR_REACH;
          const end = Math.min(SIZE, SIZE + cut) - SAMPLE_AND_BLUR_REACH;
          let different = 0;

          for (let y = start; y < end; y++) {
            for (let x = start; x < end; x++) {
              const before = whole[((y - cut) * SIZE + x - cut) * 4];
              if (Math.abs(clipped[(y * SIZE + x) * 4] - before) > 4) different++;
            }
          }

          expect(
            different / (end - start) ** 2,
            `moved by ${cut}: share of pixels off by over 4 levels; sample noise and dither give 0, and a skewed position 0.1 or more`,
          ).toBeLessThan(0.05);
        }
      });
    }
  });
}
