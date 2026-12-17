import { getApp } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { ShaderBit } from '~/core/shader/ShaderBit';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const blueFromTimeBit: ShaderBit = {
  name: 'viewTimeTest',
  gpu: {
    fragment: {
      material: /* wgsl */ `
  albedo = vec3<f32>(0.0, 0.0, fract(global.uTime));
`,
    },
  },
  gl: {
    fragment: {
      material: /* glsl */ `
  albedo = vec3(0.0, 0.0, fract(uTime));
`,
    },
  },
};

describe('View3D time', () => {
  it('starts as null, so shaders read the page clock', () => {
    const view = new View3D({ width: 8, height: 8 });

    expect(view.time).toBe(null);

    view.destroy();
  });

  it.each(['webgl', 'webgpu'] as const)('is the uTime a %s shader bit reads once set', async (preference) => {
    const app = await getApp<Renderer>({
      id: `view-time-${preference}`,
      appOptions: { preference, width: 32, height: 32, resolution: 1 },
    });
    try {
      const view3d = new View3D({ width: 32, height: 32 });
      app.stage.addChild(view3d);
      const material = new FlatMaterial({ extraBits: [blueFromTimeBit] });
      view3d.root.addChild(new Mesh3D({ geometry: new PlaneGeometry({ width: 4, height: 4 }), material }));
      view3d.camera.position.set(0, 0, 4);

      const centreBlue = () => {
        app.render();
        const { pixels, width } = app.renderer.extract.pixels(view3d);
        return pixels[(16 * width + 16) * 4 + 2];
      };

      view3d.time = 10.25;
      const quarter = centreBlue();

      expect(quarter, 'fract(10.25) is a quarter of full blue').toBeGreaterThanOrEqual(62);
      expect(quarter).toBeLessThanOrEqual(66);

      view3d.time = 3.75;
      const threeQuarters = centreBlue();

      expect(threeQuarters, 'fract(3.75) is three quarters of full blue').toBeGreaterThanOrEqual(189);
      expect(threeQuarters).toBeLessThanOrEqual(193);

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });
});
