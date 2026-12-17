import { getApp, renderFrame } from '@test-utils';
import { BufferImageSource, Texture } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { ShaderBit } from '~/core/shader/ShaderBit';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const secondLayerBit: ShaderBit = {
  name: 'secondLayer',
  textures: [
    { name: 'layers', type: 'texture_2d_array<f32>' },
    { name: 'emptyLayers', type: 'texture_2d_array<f32>' },
  ],
  gpu: {
    fragment: {
      material: /*wgsl*/ `
  albedo *= decodeColor(sampleLayers(layersUV, 1).rgb * sampleLayersDirect(layersUV, 1).rgb
    * sampleLayersGrad(layersUV, 1, dpdx(layersUV), dpdy(layersUV)).rgb
    * sampleEmptyLayers(emptyLayersUV, 0).rgb);
`,
    },
  },
  gl: {
    fragment: {
      material: /*glsl*/ `
  albedo *= decodeColor(sampleLayers(layersUV, 1).rgb * sampleLayersDirect(layersUV, 1).rgb
    * sampleLayersGrad(layersUV, 1, dFdx(layersUV), dFdy(layersUV)).rgb
    * sampleEmptyLayers(emptyLayersUV, 0).rgb);
`,
    },
  },
};

describe('2D array texture slots', () => {
  for (const preference of ['webgl', 'webgpu'] as const) {
    it(`sample the layer they are passed, and read white when empty, on ${preference}`, async () => {
      const app = await getApp({ id: `array-slots-${preference}`, appOptions: { preference, width: 64, height: 64 } });
      try {
        const layers = new Texture({
          source: new BufferImageSource({
            resource: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]),
            format: 'rgba8unorm',
            width: 1,
            height: 1,
            arrayLayerCount: 2,
          }),
        });
        const view3d = new View3D({ toneMapping: 'none', width: 64, height: 64 });
        app.stage.addChild(view3d);
        view3d.camera.position.set(0, 0, 1.5);
        view3d.root.addChild(
          new Mesh3D({
            geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
            material: new FlatMaterial({ baseColor: 0xffffff, extraBits: [secondLayerBit], textures: { layers } }),
          }),
        );

        const pixels = await renderFrame(app);
        const center = (32 * 64 + 32) * 4;

        expect(
          [...pixels.subarray(center, center + 3)],
          'sampleLayers, sampleLayersDirect and sampleLayersGrad all read layer 1, which is green, and the empty slot reads white',
        ).toEqual([0, 255, 0]);

        view3d.destroy({ children: true });
        layers.destroy(true);
      } finally {
        app.destroy({ removeView: true });
      }
    });
  }
});
