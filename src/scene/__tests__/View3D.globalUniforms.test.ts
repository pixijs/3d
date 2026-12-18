import { getApp, renderFrame } from '@test-utils';
import type { WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { GlobalUniformType } from '~/core/shader/globalUniforms';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import type { ShaderBitTemplate } from '~/core/shader/ShaderBitTemplate';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 32;
const CENTER = ((SIZE / 2) * SIZE + SIZE / 2) * 4;

const WIND = { gust: 'f32', wind: 'vec3<f32>', tilt: 'vec2<f32>', count: 'u32' } satisfies Record<
  string,
  GlobalUniformType
>;

const windBit: ShaderBit = {
  name: 'globalUniformsTestWind',
  bindings: { global: { gust: 'f32' } },
  gpu: {
    fragment: {
      material: /* wgsl */ `
  albedo = vec3<f32>(global.gust, global.wind.z, global.tilt.y * f32(global.count));
`,
    },
  },
  gl: {
    fragment: {
      material: /* glsl */ `
  albedo = vec3(gust, wind.z, tilt.y * float(count));
`,
    },
  },
};

const missingBit: ShaderBit = {
  name: 'globalUniformsTestMissing',
  bindings: { global: { breeze: 'f32' } },
};

const listsGustBit: ShaderBit = {
  name: 'globalUniformsTestListsGust',
  bindings: { global: { gust: 'f32' } },
};

const emptyTemplate: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera'],
  gpu: '{{header}}',
  gl: {
    vertex: '#version 300 es\n{{header}}\nvoid main() {}',
    fragment: '#version 300 es\n{{header}}\nvoid main() {}',
  },
};

function addPlane(view3d: View3D): Mesh3D {
  const mesh = new Mesh3D({
    geometry: new PlaneGeometry({ width: 4, height: 4 }),
    material: new FlatMaterial({ extraBits: [windBit] }),
  });
  view3d.root.addChild(mesh);
  view3d.camera.position.set(0, 0, 4);

  return mesh;
}

describe('View3D globalUniforms', () => {
  it('starts every field at zero, as a number or a typed array of its components', () => {
    const view3d = new View3D({
      globalUniforms: { gust: 'f32', wind: 'vec3<f32>', cell: 'vec2<i32>', count: 'u32', frame: 'mat3x3<f32>' },
    });

    expect(view3d.globalUniforms.gust).toBe(0);
    expect(view3d.globalUniforms.count).toBe(0);
    expect(view3d.globalUniforms.wind).toEqual(new Float32Array(3));
    expect(view3d.globalUniforms.cell).toEqual(new Int32Array(2));
    expect(view3d.globalUniforms.frame).toEqual(new Float32Array(9));

    view3d.destroy();
  });

  it("refuses a field named like one of the engine's global uniforms, naming it", () => {
    expect(() => new View3D({ globalUniforms: { uTime: 'f32' } })).toThrow(
      "The View3D global uniform 'uTime' has the name of one of the engine's own global uniforms. Rename it",
    );
  });

  for (const preference of ['webgl', 'webgpu'] as const) {
    describe(`on ${preference}`, () => {
      it('reaches a material bit by name and follows every write without recompiling', async () => {
        const app = await getApp<WebGLRenderer | WebGPURenderer>({
          id: `view-global-uniforms-${preference}`,
          appOptions: { preference, width: SIZE, height: SIZE, resolution: 1 },
        });
        try {
          const view3d = new View3D({ width: SIZE, height: SIZE, globalUniforms: WIND });
          app.stage.addChild(view3d);
          const mesh = addPlane(view3d);

          view3d.globalUniforms.gust = 1;
          view3d.globalUniforms.wind.set([0, 0, 0.5]);
          view3d.globalUniforms.tilt[1] = 0.25;
          view3d.globalUniforms.count = 2;
          let pixels = await renderFrame(app);
          const shader = mesh._passCache[RenderPassBit.OPAQUE].shader;

          expect([...pixels.subarray(CENTER, CENTER + 3)]).toEqual([255, 128, 128]);

          view3d.globalUniforms.gust = 0;
          view3d.globalUniforms.count = 4;
          pixels = await renderFrame(app);

          expect([...pixels.subarray(CENTER, CENTER + 3)]).toEqual([0, 128, 255]);
          expect(mesh._passCache[RenderPassBit.OPAQUE].shader, 'the shader compiled once').toBe(shader);

          view3d.destroy({ children: true });
        } finally {
          app.destroy();
        }
      });

      it('shares a shader between views with the same fields, and not with other fields', async () => {
        const app = await getApp<WebGLRenderer | WebGPURenderer>({
          id: `view-global-uniforms-share-${preference}`,
          appOptions: { preference, width: SIZE, height: SIZE, resolution: 1 },
        });
        try {
          const views = [
            new View3D({ width: SIZE, height: SIZE, globalUniforms: WIND }),
            new View3D({ width: SIZE, height: SIZE, globalUniforms: { ...WIND } }),
            new View3D({ width: SIZE, height: SIZE, globalUniforms: { ...WIND, spare: 'f32' } }),
          ];
          const meshes = views.map((view3d) => {
            app.stage.addChild(view3d);
            return addPlane(view3d);
          });
          await renderFrame(app);
          const [a, b, c] = meshes.map((mesh) => mesh._passCache[RenderPassBit.OPAQUE].shader);

          expect(b, 'same fields').toBe(a);
          expect(c, 'one more field').not.toBe(a);

          for (const view3d of views) view3d.destroy({ children: true });
        } finally {
          app.destroy();
        }
      });

      it('throws at compile for a bit that lists a global the view lacks, naming the field and the fix', async () => {
        const app = await getApp<WebGLRenderer | WebGPURenderer>({
          id: `view-global-uniforms-missing-${preference}`,
          appOptions: { preference, width: SIZE, height: SIZE, resolution: 1 },
        });
        try {
          const view3d = new View3D({ width: SIZE, height: SIZE, globalUniforms: WIND });
          app.stage.addChild(view3d);
          const mesh = addPlane(view3d);
          await renderFrame(app);
          const { material3d } = app.renderer;
          const pass = view3d.passByBit[RenderPassBit.OPAQUE];

          expect(() =>
            material3d.compilePassShader(new FlatMaterial({ extraBits: [missingBit] }), pass, view3d, []),
          ).toThrow(
            "'globalUniformsTestMissing' lists 'breeze' under `bindings.global`, but the view has no global uniform " +
              "of that name. Declare it when you make the view: `new View3D({ globalUniforms: { breeze: 'f32' } })`.",
          );
          expect(() => material3d.compileViewShader([missingBit], emptyTemplate)).toThrow(
            'Then pass that view to `compileViewShader` as its third argument.',
          );
          expect(() => material3d.compileViewShader([listsGustBit], emptyTemplate, view3d)).not.toThrow();
          expect(
            () =>
              material3d.compileViewShader([], emptyTemplate, new View3D({ globalUniforms: { uShadowMap: 'f32' } })),
            "a texture's name in the engine's global group",
          ).toThrow("The View3D global uniform 'uShadowMap' has the name of one of the engine's own global uniforms.");
          expect(
            () => material3d.compilePassShader(mesh.material, pass, view3d, [listsGustBit]),
            "a pipe's bit comes ahead of the engine's global bit",
          ).toThrow("'globalUniformsTestListsGust' lists 'gust' under `bindings.global` ahead of the engine's");

          view3d.destroy({ children: true });
        } finally {
          app.destroy();
        }
      });
    });
  }
});
