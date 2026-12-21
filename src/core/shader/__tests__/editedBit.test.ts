import { getApp, renderFrame } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { ShaderBit } from '~/core/shader/ShaderBit';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 16;
const CENTRE = ((SIZE / 2) * SIZE + SIZE / 2) * 4;

function paintBit(rgb: string): ShaderBit {
  return {
    name: 'paint',
    gpu: { fragment: { material: /* wgsl */ `albedo = vec3<f32>(${rgb});` } },
    gl: { fragment: { material: /* glsl */ `albedo = vec3(${rgb});` } },
  };
}

describe('a shader bit edited by a hot reload', () => {
  for (const preference of ['webgl', 'webgpu'] as const) {
    it(`draws its new code under its old name on ${preference}`, async () => {
      const app = await getApp<Renderer>({
        id: `edited-bit-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, resolution: 1 },
      });
      const view3d = new View3D({ width: SIZE, height: SIZE });
      const mesh = new Mesh3D({
        geometry: new PlaneGeometry({ width: 4, height: 4 }),
        material: new FlatMaterial({ extraBits: [paintBit('1.0, 0.0, 0.0')] }),
      });
      const edited = new FlatMaterial({ extraBits: [paintBit('0.0, 0.0, 1.0')] });

      try {
        app.stage.addChild(view3d);
        view3d.root.addChild(mesh);
        view3d.camera.position.set(0, 0, 2);

        const before = await renderFrame(app);
        expect([...before.subarray(CENTRE, CENTRE + 3)]).toEqual([255, 0, 0]);

        mesh.material.destroy();
        mesh.material = edited;

        const after = await renderFrame(app);
        expect([...after.subarray(CENTRE, CENTRE + 3)]).toEqual([0, 0, 255]);
      } finally {
        view3d.destroy({ children: true, geometry: true, material: true });
        app.destroy(true);
      }
    });
  }
});
