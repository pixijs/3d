import { getApp, renderFrame } from '@test-utils';
import { BufferImageSource, Texture } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { ShaderBit } from '~/core/shader/ShaderBit';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const gradientByHalfBit: ShaderBit = {
  name: 'gradientByHalf',
  textures: ['checker'],
  gpu: {
    fragment: {
      material: /*wgsl*/ `
  let gradient = select(vec2<f32>(0.0), vec2<f32>(4.0), checkerUV.x > 0.5);
  albedo *= decodeColor(sampleCheckerGrad(vec2<f32>(0.25), gradient, gradient).rgb);
`,
    },
  },
  gl: {
    fragment: {
      material: /*glsl*/ `
  vec2 gradient = checkerUV.x > 0.5 ? vec2(4.0) : vec2(0.0);
  albedo *= decodeColor(sampleCheckerGrad(vec2(0.25), gradient, gradient).rgb);
`,
    },
  },
};

describe('sampleXGrad', () => {
  for (const preference of ['webgl', 'webgpu'] as const) {
    it(`takes the mip level from the gradients it is passed, on ${preference}`, async () => {
      const app = await getApp({ id: `sample-grad-${preference}`, appOptions: { preference, width: 64, height: 64 } });
      try {
        const red = [255, 0, 0, 255];
        const green = [0, 255, 0, 255];
        const checker = new Texture({
          source: new BufferImageSource({
            resource: new Uint8Array([...red, ...green, ...green, ...red]),
            format: 'rgba8unorm',
            width: 2,
            height: 2,
            autoGenerateMipmaps: true,
          }),
        });
        const view3d = new View3D({ toneMapping: 'none', width: 64, height: 64 });
        app.stage.addChild(view3d);
        view3d.camera.position.set(0, 0, 1.5);
        view3d.root.addChild(
          new Mesh3D({
            geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
            material: new FlatMaterial({ baseColor: 0xffffff, extraBits: [gradientByHalfBit], textures: { checker } }),
          }),
        );

        const pixels = await renderFrame(app);
        const rgb = (x: number): number[] => [...pixels.subarray((32 * 64 + x) * 4, (32 * 64 + x) * 4 + 3)];

        expect(rgb(20), 'zero gradients read mip 0, a red texel').toEqual([255, 0, 0]);
        expect(rgb(44), 'large gradients read mip 1, the average of red and green').toEqual([
          expect.closeTo(128, -1),
          expect.closeTo(128, -1),
          0,
        ]);

        view3d.destroy({ children: true });
      } finally {
        app.destroy({ removeView: true });
      }
    });
  }
});
