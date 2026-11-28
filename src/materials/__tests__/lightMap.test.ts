import { getApp, readCanvasPixels } from '@test-utils';
import type { Application, Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { Material3D } from '~/materials/pbr/Material3D';
import { View3D } from '~/scene/View3D';

import { plane, solidTexture } from './unlitFixtures';

const SIZE = 16;

for (const preference of ['webgl', 'webgpu'] as const) {
  describe(`light map (${preference})`, () => {
    async function litOnlyByLightMap(texel: number, intensity: number): Promise<number> {
      const app: Application<Renderer> = await getApp({
        id: `light-map-${texel}-${intensity}-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, resolution: 1, backgroundColor: 0, autoStart: false },
      });
      const view3d = new View3D({ width: SIZE, height: SIZE, toneMapping: 'none' });

      try {
        view3d.camera.position.set(0, 0, 2.5);
        app.stage.addChild(view3d);
        view3d.root.addChild(
          plane(new Material3D({ baseColor: 0xffffff, lightMap: { texture: solidTexture(texel), intensity } })),
        );

        app.render();

        return readCanvasPixels(app.canvas, SIZE / 2, SIZE / 2, 1, 1)[0];
      } finally {
        view3d.destroy({ children: true, geometry: true, material: true, texture: true, textureSource: true });
        app.destroy(true);
      }
    }

    it('lights a surface with no lights to its base colour over π for a white texel at intensity 1, as Three.js does', async () => {
      const red = await litOnlyByLightMap(0xffffff, 1);

      expect(red, 'about 0.318 linear, 152 once encoded for display; 255 would mean no divide by π').toBeCloseTo(
        152,
        -1,
      );
    });

    it('reads the texel as linear: half-grey at intensity π lights to half the base colour', async () => {
      const red = await litOnlyByLightMap(0x808080, Math.PI);

      expect(red, 'about 0.5 linear, 187 once encoded; 128 would mean the texel was decoded from sRGB').toBeCloseTo(
        187,
        -1,
      );
    });
  });
}
