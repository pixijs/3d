import { getApp, renderFrame } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { ToonMaterial } from '~/extras/materials/toon/ToonMaterial';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 128;

async function brightestHighlight(preference: 'webgl' | 'webgpu', specularSize: number): Promise<number> {
  const app = await getApp<Renderer>({
    id: `toon-specular-size-${specularSize}-${preference}`,
    appOptions: { preference, width: SIZE, height: SIZE, resolution: 1, backgroundColor: 0x000000 },
  });
  const view3d = new View3D({ width: SIZE, height: SIZE, toneMapping: 'none' });

  try {
    app.stage.addChild(view3d);
    view3d.root.addChild(
      new DirectionalLight({ color: 0xffffff, intensity: 1 }),
      new Mesh3D({
        geometry: new SphereGeometry({ radius: 1, widthSegments: 64, heightSegments: 48 }),
        material: new ToonMaterial({ baseColor: 0xff0000, rimIntensity: 0, specularSize }),
        castShadow: false,
        receiveShadow: false,
      }),
    );
    view3d.camera.fov = 50;
    view3d.camera.position.set(0, 0, 3);

    const pixels = await renderFrame(app);
    let brightestRed = 0;
    let brightestGreen = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      brightestRed = Math.max(brightestRed, pixels[i]);
      brightestGreen = Math.max(brightestGreen, pixels[i + 1]);
    }
    expect(brightestRed, 'the light reaches the sphere').toBeGreaterThan(250);

    return brightestGreen;
  } finally {
    view3d.destroy({ children: true, geometry: true, material: true });
    app.destroy(true);
  }
}

for (const preference of ['webgl', 'webgpu'] as const) {
  describe(`ToonMaterial specularSize (${preference})`, () => {
    it('draws no highlight on a pure red sphere at 0', async () => {
      expect(await brightestHighlight(preference, 0.15), 'the default size draws a white highlight').toBeGreaterThan(
        128,
      );
      expect(await brightestHighlight(preference, 0)).toBe(0);
    });
  });
}
