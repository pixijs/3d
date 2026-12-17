import { getApp } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { ShaderBit } from '~/core/shader/ShaderBit';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { USER_UNIFORM_VEC4S } from '~/core/GlobalUniformGroup';
import { View3D } from '~/scene/View3D';

/** Colours the surface from `uUser` and `uTime` only */
const globalsBit: ShaderBit = {
  name: 'userUniformsTest',
  gpu: {
    fragment: {
      material: /* wgsl */ `
  albedo = vec3<f32>(global.uUser[1].x, global.uUser[${USER_UNIFORM_VEC4S - 1}].y, fract(global.uTime));
`,
    },
  },
  gl: {
    fragment: {
      material: /* glsl */ `
  albedo = vec3(uUser[1].x, uUser[${USER_UNIFORM_VEC4S - 1}].y, fract(uTime));
`,
    },
  },
};

describe('View3D time and userUniforms', () => {
  it('gives the view one user vec4 array, every value starting at zero', () => {
    const view = new View3D({ width: 8, height: 8 });

    expect(view.time).toBe(null);
    expect(view.userUniforms).toHaveLength(USER_UNIFORM_VEC4S * 4);
    expect(view.userUniforms.every((v) => v === 0)).toBe(true);

    view.destroy();
  });

  it.each(['webgl', 'webgpu'] as const)(
    'reach a %s shader bit with no binding of its own, and time overrides the page clock',
    async (preference) => {
      const app = await getApp<Renderer>({
        id: `view-user-uniforms-${preference}`,
        appOptions: { preference, width: 32, height: 32, resolution: 1 },
      });
      try {
        const view3d = new View3D({ width: 32, height: 32 });
        app.stage.addChild(view3d);
        const material = new FlatMaterial({ extraBits: [globalsBit] });
        view3d.root.addChild(new Mesh3D({ geometry: new PlaneGeometry({ width: 4, height: 4 }), material }));
        view3d.camera.position.set(0, 0, 4);

        const centre = () => {
          app.render();
          const { pixels, width } = app.renderer.extract.pixels(view3d);
          const i = (16 * width + 16) * 4;
          return Array.from(pixels.subarray(i, i + 3));
        };

        view3d.userUniforms[4] = 1;
        view3d.userUniforms[(USER_UNIFORM_VEC4S - 1) * 4 + 1] = 0.5;
        view3d.time = 10.25;
        let [r, g, b] = centre();

        expect(r).toBe(255);
        expect(g).toBeGreaterThanOrEqual(126);
        expect(g).toBeLessThanOrEqual(130);
        expect(b).toBeGreaterThanOrEqual(62);
        expect(b).toBeLessThanOrEqual(66);

        view3d.userUniforms[4] = 0;
        view3d.time = 3.75;
        [r, g, b] = centre();

        expect(r).toBe(0);
        expect(b).toBeGreaterThanOrEqual(189);
        expect(b).toBeLessThanOrEqual(193);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    },
  );
});
