import { getApp, renderFrame } from '@test-utils';
import { BufferImageSource, Texture } from 'pixi.js';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { Geometry3D } from '~/geometry/Geometry3D';
import { Material3D } from '~/materials/pbr/Material3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 128;

function redTopLeftYellowBottomRight(): Texture {
  const data = new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0, 255]);

  return new Texture({ source: new BufferImageSource({ resource: data, format: 'rgba8unorm', width: 2, height: 2 }) });
}

function coloursByHalf(pixels: Uint8ClampedArray): Record<'left' | 'right', { red: number; yellow: number }> {
  const halves = { left: { red: 0, yellow: 0 }, right: { red: 0, yellow: 0 } };

  for (let p = 0; p < pixels.length; p += 4) {
    const half = halves[(p / 4) % SIZE < SIZE / 2 ? 'left' : 'right'];
    const [r, g, b] = [pixels[p], pixels[p + 1], pixels[p + 2]];
    if (r > 200 && g < 60 && b < 60) half.red++;
    if (r > 200 && g > 200 && b < 60) half.yellow++;
  }

  return halves;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`textures on the second UV set (${preference})`, () => {
    it('draws two materials of one kind on one geometry, each from the UV set its textures are paired with', async () => {
      const app = await getApp<Renderer>({
        id: `texture-uv-sets-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE });
        view3d.camera.position.set(0, 0, 2.6);
        app.stage.addChild(view3d);

        const texture = redTopLeftYellowBottomRight();
        const geometry = new Geometry3D({
          positions: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
          uvs: new Float32Array(8).fill(0.25),
          uvs1: new Float32Array(8).fill(0.75),
          indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
        });
        const emissiveOnSet1 = new Mesh3D({
          geometry,
          material: new Material3D({ baseColor: 0, emissive: { color: 0xffffff, texture: { texture, uvSet: 1 } } }),
        });
        const occlusionOnSet1 = new Mesh3D({
          geometry,
          material: new Material3D({
            baseColor: 0,
            emissive: { color: 0xffffff, texture },
            occlusionTexture: { texture: Texture.WHITE, uvSet: 1 },
          }),
        });
        emissiveOnSet1.position.x = -0.6;
        occlusionOnSet1.position.x = 0.6;
        view3d.root.addChild(emissiveOnSet1, occlusionOnSet1);

        const { left, right } = coloursByHalf(await renderFrame(app));
        expect(left.yellow, 'the emissive paired with set 1 reads uvs1').toBeGreaterThan(100);
        expect(left.red).toBe(0);
        expect(right.red, 'the same kind of material, its emissive on set 0, reads uvs').toBeGreaterThan(100);
        expect(right.yellow).toBe(0);
      } finally {
        app.destroy();
      }
    });
  });
}
