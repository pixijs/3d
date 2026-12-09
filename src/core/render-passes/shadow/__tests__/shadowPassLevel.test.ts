import { getApp, renderFrame } from '@test-utils';
import type { Renderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import { MERGE_THRESHOLD } from '~/core/batcher/batchConstants';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { instanceFetchBitGl } from '~/core/shader/bits/instanceFetchBitGl';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { dissolveBit } from '~/extras/materials/bits/dissolveBit';
import { OutlinePass } from '~/extras/post-processing/passes/OutlinePass';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { BaseMaterial3D } from '~/materials/BaseMaterial3D';
import { Material3D } from '~/materials/pbr/Material3D';
import type { Material3DData } from '~/materials/pbr/Material3D';
import { Matrix4 } from '~/math/matrix/Matrix4';
import type { Pass3D } from '~/post-processing/Pass3D';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';
import type { CullMode } from '~/scene/View3D';

import { engineTemplateCopy, shiftedShadowTemplate } from '../../../../../tests/scenes/helpers/engineTemplateCopy';

const SIZE = 128;

interface DissolveData {
  dissolve: number;
}

function vertexAlphaCube(alpha: number): CubeGeometry {
  return new CubeGeometry({
    width: 1.5,
    height: 1.5,
    depth: 1.5,
    colors: new Float32Array(24 * 4).map((_, i) => (i % 4 === 3 ? alpha : 1)),
  });
}

function shiftBit(name: string, level?: 'shape'): ShaderBit {
  return {
    name,
    level,
    gpu: { vertex: { beforeTransform: 'position.x += 3.0;' } },
    gl: { vertex: { beforeTransform: 'position.x += 3.0;' } },
  };
}

const shapeShiftBit = shiftBit('shadowLevelShapeShift', 'shape');
const colorShiftBit = shiftBit('shadowLevelColorShift');

function discardBit(name: string, level?: 'cutout'): ShaderBit {
  return {
    name,
    level,
    gpu: { fragment: { material: 'if (input.position.x >= 0.0) { discard; }' } },
    gl: { fragment: { material: 'if (gl_FragCoord.x >= 0.0) discard;' } },
  };
}

const instanceShiftBit: ShaderBit = {
  name: 'shadowLevelInstanceShift',
  level: 'shape',
  bindings: { instance: { shift: 'vec4<f32>' } },
  gpu: { vertex: { beforeTransform: 'position.x += instance.shift.x;' } },
  gl: { vertex: { beforeTransform: 'position.x += instance.shift.x;' } },
};

const SHIFT_DATA = { shift: { value: [0, 0, 0, 0], type: 'vec4<f32>' } } as const;

function oneCubeBatch(
  material: Material3D,
  geometry: CubeGeometry,
  x: number,
  z: number,
  cull: CullMode,
): BatchedMesh3D {
  const batched = new BatchedMesh3D({ size: 1, instanceData: SHIFT_DATA, cull });

  batched.setGeometryAt(0, geometry);
  batched.setMaterialAt(0, material);
  batched.setMatrixAt(0, new Matrix4().makeTranslation(x, 1.5, z));
  batched.setPassesAt(0, RenderPassBit.OPAQUE | RenderPassBit.SHADOW);

  return batched;
}

const tintBit: ShaderBit = {
  name: 'shadowLevelTint',
  overrideDefs: { SHADOW_LEVEL_TINT: { type: 'f32', default: 1 } },
  gpu: { fragment: { material: 'albedo = vec3<f32>(SHADOW_LEVEL_TINT);' } },
  gl: { fragment: { material: 'albedo = vec3(SHADOW_LEVEL_TINT);' } },
};

const cutoutDiscardBit = discardBit('shadowLevelCutoutDiscard', 'cutout');
const colorDiscardBit = discardBit('shadowLevelColorDiscard');

function meanXOfDifferingPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  let count = 0;

  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 8 || Math.abs(a[i + 1] - b[i + 1]) > 8 || Math.abs(a[i + 2] - b[i + 2]) > 8) {
      sum += (i / 4) % SIZE;
      count++;
    }
  }

  return sum / count;
}

const templateHelperBit: ShaderBit = {
  name: 'shadowLevelTemplateHelper',
  gpu: { header: 'fn templateTint(c: vec3<f32>) -> vec3<f32> { return c * vec3<f32>(1.0, 0.8, 0.6); }' },
  gl: { fragment: { header: 'vec3 templateTint(vec3 c) { return c * vec3(1.0, 0.8, 0.6); }' } },
};

const templateColourBit: ShaderBit = {
  name: 'shadowLevelTemplateColour',
  gpu: { fragment: { material: 'albedo *= vec3<f32>(0.8, 0.4, 0.2);' } },
  gl: { fragment: { material: 'albedo *= vec3(0.8, 0.4, 0.2);' } },
};

const helperTemplate = engineTemplateCopy(
  'finalColor = templateTint(finalColor);',
  'finalColor = templateTint(finalColor);',
);

function differingPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 8 || Math.abs(a[i + 1] - b[i + 1]) > 8 || Math.abs(a[i + 2] - b[i + 2]) > 8) n++;
  }
  return n;
}

async function overridesReachThePipeline(renderer: Renderer): Promise<void> {
  const { limits } = renderer as WebGPURenderer;

  await vi.waitFor(() => {
    if (limits.supportsOverrideConstants === false) throw new Error('WebGPU still bakes overrides into the source');
  });
}

async function shadowView(preference: 'webgpu' | 'webgl', id: string, cull?: CullMode, passes?: Pass3D[]) {
  const app = await getApp<Renderer>({
    id: `shadow-pass-level-${id}-${preference}`,
    appOptions: { preference, width: SIZE, height: SIZE, backgroundColor: 0x101014 },
  });
  const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low', cull, passes });
  view3d.camera.position.set(0, 12, 0.01);
  view3d.camera.lookAt({ x: 0, y: 0, z: 0 });
  app.stage.addChild(view3d);

  const floor = new Mesh3D({
    geometry: new PlaneGeometry({ width: 20, height: 20 }),
    material: new Material3D({ baseColor: 0xb0b0b0, metallic: 0, roughness: 0.95 }),
    castShadow: false,
  });
  floor.rotation.set(-Math.PI / 2, 0, 0);
  const sun = new DirectionalLight({ color: 0xffffff, intensity: 4, castShadow: true });
  sun.rotation.set((-45 * Math.PI) / 180, (35 * Math.PI) / 180, 0);
  view3d.root.addChild(floor, sun);

  return { app, view3d };
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`the shadow pass at a level (${preference})`, () => {
    it("moves a caster's shadow with its material's shape bit, and not with a colour bit", async () => {
      const { app, view3d } = await shadowView(preference, 'shape');

      try {
        const geometry = new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 });
        const caster = new Mesh3D({ geometry, material: new Material3D({ extraBits: [shapeShiftBit] }) });
        caster.position.set(-1.5, 1.5, 0);
        view3d.root.addChild(caster);

        await renderFrame(app);
        const withShape = await renderFrame(app);

        caster.material = new Material3D({ extraBits: [colorShiftBit] });
        await renderFrame(app);
        const withColor = await renderFrame(app);

        expect(
          differingPixels(withShape, withColor),
          'both bits move the mesh, and only the shape bit moves its shadow',
        ).toBeGreaterThan(100);
      } finally {
        app.destroy();
      }
    });

    it('cuts a mask-mode caster out of its shadow where its alpha is under the cutoff', async () => {
      const { app, view3d } = await shadowView(preference, 'mask');

      try {
        const material = new Material3D({ alphaMode: 'mask', alpha: 0.2, alphaCutoff: 0.5 });
        const caster = new Mesh3D({ geometry: new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 }), material });
        caster.position.set(0, 1.5, 0);
        view3d.root.addChild(caster);

        await renderFrame(app);
        const cut = await renderFrame(app);
        const list = view3d._meshPipe.sceneBatch.drawLists[RenderPassBit.SHADOW];
        expect(list.commandList.commands[0].batchBindGroup, 'the mask reads the material').toBeDefined();

        caster.castShadow = false;
        await renderFrame(app);
        const cutNotCasting = await renderFrame(app);
        expect(differingPixels(cut, cutNotCasting), 'alpha 0.2 is under the cutoff, so nothing casts').toBeLessThan(10);

        caster.castShadow = true;
        material.alphaCutoff = 0.1;
        await renderFrame(app);
        const kept = await renderFrame(app);

        caster.castShadow = false;
        await renderFrame(app);
        const keptNotCasting = await renderFrame(app);
        expect(differingPixels(kept, keptNotCasting), 'alpha 0.2 is over the cutoff, so it casts').toBeGreaterThan(100);
      } finally {
        app.destroy();
      }
    });

    it('cuts a mask-mode caster out of its shadow where its vertex alpha is under the cutoff', async () => {
      const { app, view3d } = await shadowView(preference, 'vertex-alpha');

      try {
        const material = new Material3D({ alphaMode: 'mask', alphaCutoff: 0.5, vertexColors: true });
        const caster = new Mesh3D({ geometry: vertexAlphaCube(0), material });
        caster.position.set(0, 1.5, 0);
        view3d.root.addChild(caster);

        await renderFrame(app);
        const cut = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const cutNotCasting = await renderFrame(app);
        expect(
          differingPixels(cut, cutNotCasting),
          'vertex alpha 0 is under the cutoff, so nothing casts',
        ).toBeLessThan(10);

        caster.castShadow = true;
        caster.geometry = vertexAlphaCube(1);
        await renderFrame(app);
        const kept = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const keptNotCasting = await renderFrame(app);
        expect(differingPixels(kept, keptNotCasting), 'vertex alpha 1 casts').toBeGreaterThan(100);
      } finally {
        app.destroy();
      }
    });

    it("cuts a dissolving caster's shadow where dissolveBit cuts the surface", async () => {
      const { app, view3d } = await shadowView(preference, 'dissolve');

      try {
        const material = new Material3D({ extraBits: [dissolveBit] });
        const data = material.data as Material3DData & DissolveData;
        data.dissolve = 1;
        const caster = new Mesh3D({ geometry: new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 }), material });
        caster.position.set(0, 1.5, 0);
        view3d.root.addChild(caster);

        await renderFrame(app);
        const cut = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const cutNotCasting = await renderFrame(app);
        expect(differingPixels(cut, cutNotCasting), 'dissolve 1 cuts the whole surface, so nothing casts').toBeLessThan(
          10,
        );

        caster.castShadow = true;
        data.dissolve = 0;
        await renderFrame(app);
        const whole = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const wholeNotCasting = await renderFrame(app);
        expect(differingPixels(whole, wholeNotCasting), 'dissolve 0 casts').toBeGreaterThan(100);
      } finally {
        app.destroy();
      }
    });

    it("draws a merged run of mask casters, each cut by its own material's cutoff", async () => {
      const { app, view3d } = await shadowView(preference, 'merged-mask', 'off');

      try {
        const geometry = new CubeGeometry({ width: 0.5, height: 0.5, depth: 0.5 });
        const casters = Array.from({ length: MERGE_THRESHOLD + 1 }, (_, i) => {
          const material = new Material3D({ alphaMode: 'mask', alpha: 0.5, alphaCutoff: i % 2 ? 0.7 : 0.3 });
          const caster = new Mesh3D({ geometry, material });
          caster.position.set((i - MERGE_THRESHOLD / 2) * 0.6, 1, 0);
          view3d.root.addChild(caster);

          return caster;
        });

        await renderFrame(app);
        const merged = await renderFrame(app);
        const list = view3d._meshPipe.sceneBatch.drawLists[RenderPassBit.SHADOW];
        expect(list.commandList.count, 'one geometry, one shader, one run').toBe(1);
        expect(list.commandList.commands[0].merged, 'the run draws merged').toBe(true);

        for (let i = 1; i < casters.length; i += 2) casters[i].castShadow = false;
        await renderFrame(app);
        const keptOnly = await renderFrame(app);
        expect(differingPixels(merged, keptOnly), 'the merged draw cut each caster by its own cutoff').toBeLessThan(10);

        for (const caster of casters) caster.castShadow = false;
        await renderFrame(app);
        const none = await renderFrame(app);
        expect(differingPixels(merged, none), 'the kept casters cast').toBeGreaterThan(50);
      } finally {
        app.destroy();
      }
    });

    it('casts and outlines a material with its own template, on the engine template, when the template calls a helper its own bit declares', async () => {
      const outline = new OutlinePass({ width: 0.1, color: 0x00ff00 });
      const { app, view3d } = await shadowView(preference, 'own-template', undefined, [outline]);
      const consoleError = vi.spyOn(console, 'error');

      try {
        const bits = [templateHelperBit, templateColourBit];
        const material = new BaseMaterial3D({
          descriptor: { bitsGpu: bits, bitsGl: bits, template: helperTemplate },
          passes: { outline: true },
        });
        const caster = new Mesh3D({
          geometry: new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 }),
          material,
          castShadow: true,
        });
        caster.position.set(0, 1.5, 0);
        view3d.root.addChild(caster);

        await renderFrame(app);
        const casting = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const notCasting = await renderFrame(app);
        expect(differingPixels(casting, notCasting), 'the shadow pass draws the templated caster').toBeGreaterThan(100);

        caster.disablePass('outline');
        await renderFrame(app);
        const noOutline = await renderFrame(app);
        expect(differingPixels(notCasting, noOutline), 'the outline pass draws the templated caster').toBeGreaterThan(
          50,
        );

        expect(
          consoleError.mock.calls.filter((args) => args.some((arg) => String(arg).includes('templateTint'))),
          'no shader failed to compile on templateTint',
        ).toEqual([]);
      } finally {
        consoleError.mockRestore();
        app.destroy();
      }
    });

    it("draws a material's own shadow shader with a template as written", async () => {
      const { app, view3d } = await shadowView(preference, 'own-shadow-shader');

      try {
        const shaderDescriptor = { bitsGpu: [], bitsGl: [instanceFetchBitGl], template: shiftedShadowTemplate };
        const caster = new Mesh3D({
          geometry: new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 }),
          material: new Material3D({ passes: { shadow: { shaderDescriptor } } }),
        });
        caster.position.set(-1.5, 1.5, 0);
        view3d.root.addChild(caster);

        const shadowX = async (): Promise<number> => {
          caster.castShadow = true;
          await renderFrame(app);
          const casting = await renderFrame(app);
          caster.castShadow = false;
          await renderFrame(app);

          return meanXOfDifferingPixels(casting, await renderFrame(app));
        };

        const ownShader = await shadowX();
        caster.castShadow = true;
        await renderFrame(app);
        const list = view3d._meshPipe.sceneBatch.drawLists[RenderPassBit.SHADOW];
        expect(
          list.commandList.commands[0].batchBindGroup,
          'its bits read no material, so it binds none',
        ).toBeUndefined();

        caster.material = new Material3D();
        const plain = await shadowX();

        expect(Math.abs(ownShader - plain), 'the shadow lies where its own shader moved the caster').toBeGreaterThan(8);
      } finally {
        app.destroy();
      }
    });

    it('casts a shadow for a material whose overrides belong to a bit its shadow leaves out', async () => {
      const { app, view3d } = await shadowView(preference, 'overrides');

      try {
        const material = new BaseMaterial3D({
          descriptor: { bitsGpu: [tintBit], bitsGl: [tintBit], overrides: { SHADOW_LEVEL_TINT: 0.5 } },
        });
        const caster = new Mesh3D({ geometry: new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 }), material });
        caster.position.set(0, 1.5, 0);
        view3d.root.addChild(caster);

        await overridesReachThePipeline(app.renderer);

        await renderFrame(app);
        const casting = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const notCasting = await renderFrame(app);

        expect(differingPixels(casting, notCasting), 'the mesh casts').toBeGreaterThan(100);
      } finally {
        app.destroy();
      }
    });

    for (const cull of ['off', 'cpu'] as const) {
      it(`moves a batch slot's shadow with a shape bit that reads the slot's own instance data (batch cull '${cull}')`, async () => {
        const { app, view3d } = await shadowView(preference, `instance-${cull}`);

        try {
          const material = new Material3D({ baseColor: 0x808080, extraBits: [instanceShiftBit] });
          const geometry = new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 });
          const shifted = oneCubeBatch(material, geometry, -2, 0, cull);
          const still = oneCubeBatch(material, geometry, 0, 4, cull);
          view3d.root.addChild(shifted, still);

          const shadowX = async (x: number, shift: number): Promise<number> => {
            shifted.setMatrixAt(0, new Matrix4().makeTranslation(x, 1.5, 0));
            shifted.setInstanceDataAt(0, 'shift', shift, 0, 0, 0);
            shifted.setPassesAt(0, RenderPassBit.OPAQUE | RenderPassBit.SHADOW);
            await renderFrame(app);
            const casting = await renderFrame(app);
            shifted.setPassesAt(0, RenderPassBit.OPAQUE);
            await renderFrame(app);

            return meanXOfDifferingPixels(casting, await renderFrame(app));
          };

          const shiftedByBit = await shadowX(-2, 4);
          const placedThere = await shadowX(2, 0);
          const unshifted = await shadowX(-2, 0);

          expect(
            Math.abs(shiftedByBit - placedThere),
            'the shadow lies where a cube placed there casts it',
          ).toBeLessThan(3);
          expect(
            Math.abs(shiftedByBit - unshifted),
            'and not where the slot stands before the bit runs',
          ).toBeGreaterThan(8);
        } finally {
          app.destroy();
        }
      });
    }

    it("cuts a shadow with a material's own cutout bit, and not with a colour bit that discards", async () => {
      const { app, view3d } = await shadowView(preference, 'discard');

      try {
        const geometry = new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 });
        const caster = new Mesh3D({ geometry, material: new Material3D({ extraBits: [cutoutDiscardBit] }) });
        caster.position.set(0, 1.5, 0);
        view3d.root.addChild(caster);

        await renderFrame(app);
        const cutout = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const cutoutNotCasting = await renderFrame(app);
        expect(differingPixels(cutout, cutoutNotCasting), 'the cutout bit discards in the shadow too').toBeLessThan(10);

        caster.castShadow = true;
        caster.material = new Material3D({ extraBits: [colorDiscardBit] });
        await renderFrame(app);
        const color = await renderFrame(app);
        caster.castShadow = false;
        await renderFrame(app);
        const colorNotCasting = await renderFrame(app);
        expect(differingPixels(color, colorNotCasting), 'the colour bit is dropped, so the mesh casts').toBeGreaterThan(
          100,
        );
      } finally {
        app.destroy();
      }
    });
  });
}
