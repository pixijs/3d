import { getApp, renderFrame } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import type { Geometry3D } from '~/geometry/Geometry3D';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { Box } from '~/math/shapes/Box';
import { Vector3 } from '~/math/vector/Vector3';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 128;

const shiftBit: ShaderBit = {
  name: 'geometryExtraBitsShift',
  level: 'shape',
  gpu: { vertex: { beforeTransform: 'position.x += 3.0;' } },
  gl: { vertex: { beforeTransform: 'position.x += 3.0;' } },
};

function differingPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 8 || Math.abs(a[i + 1] - b[i + 1]) > 8 || Math.abs(a[i + 2] - b[i + 2]) > 8) n++;
  }
  return n;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`a geometry's extra bits when drawn (${preference})`, () => {
    it('move the mesh and its shadow, as if the mesh stood where the bit moves it', async () => {
      const app = await getApp<Renderer>({
        id: `geometry-extra-bits-shadow-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, backgroundColor: 0x101014 },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low' });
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

        const shifted = new CubeGeometry({
          width: 1.5,
          height: 1.5,
          depth: 1.5,
          extraBits: [shiftBit],
          bounds3D: new Box(new Vector3(2.25, -0.75, -0.75), new Vector3(3.75, 0.75, 0.75)),
        });
        const plain = new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 });
        const caster = new Mesh3D({ geometry: shifted, material: new Material3D({ baseColor: 0xd04040 }) });
        caster.position.set(-1.5, 1.5, 0);
        view3d.root.addChild(floor, sun, caster);

        const frame = async (geometry: Geometry3D, x: number, castShadow: boolean) => {
          caster.geometry = geometry;
          caster.position.x = x;
          caster.castShadow = castShadow;
          await renderFrame(app);

          return renderFrame(app);
        };

        expect(
          differingPixels(await frame(shifted, -1.5, false), await frame(plain, 1.5, false)),
          'the main pass draws the mesh three units to the right, where the bit moves it',
        ).toBeLessThan(10);
        expect(
          differingPixels(await frame(shifted, -1.5, true), await frame(plain, 1.5, true)),
          'the shadow pass casts its shadow from there too',
        ).toBeLessThan(10);
      } finally {
        app.destroy();
      }
    });

    it('move each batch slot where its own instance data says, shadow included', async () => {
      const app = await getApp<Renderer>({
        id: `geometry-extra-bits-instance-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, backgroundColor: 0x101014 },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low' });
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
        sun.shadow.bounds = new Box(new Vector3(-10, -1, -10), new Vector3(10, 8, 10));
        view3d.root.addChild(floor, sun);

        const instanceShiftBit: ShaderBit = {
          name: 'geometryExtraBitsInstanceShift',
          level: 'shape',
          bindings: { instance: { shift: 'vec4<f32>' } },
          gpu: { vertex: { beforeTransform: 'position.x += instance.shift.x;' } },
          gl: { vertex: { beforeTransform: 'position.x += instance.shift.x;' } },
        };
        const material = new Material3D({ baseColor: 0xd04040 });
        const fill = (batch: BatchedMesh3D, geometry: Geometry3D, xs: readonly [number, number]) => {
          for (let slot = 0; slot < xs.length; slot++) {
            batch.setGeometryAt(slot, geometry);
            batch.setMaterialAt(slot, material);
            batch.setMatrixAt(slot, new Matrix4().makeTranslation(xs[slot], 1.5, slot === 0 ? -1.5 : 1.5));
            batch.setPassesAt(slot, RenderPassBit.OPAQUE | RenderPassBit.SHADOW);
          }

          return batch;
        };

        const shifted = fill(
          new BatchedMesh3D({ size: 2, instanceData: { shift: { value: [0, 0, 0, 0], type: 'vec4<f32>' } } }),
          new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5, extraBits: [instanceShiftBit] }),
          [-1.5, 1],
        );
        shifted.setInstanceDataAt(0, 'shift', 3, 0, 0, 0);
        const placed = fill(
          new BatchedMesh3D({ size: 2 }),
          new CubeGeometry({ width: 1.5, height: 1.5, depth: 1.5 }),
          [1.5, 1],
        );

        const frame = async (batch: BatchedMesh3D) => {
          view3d.root.addChild(batch);
          await renderFrame(app);
          const pixels = await renderFrame(app);
          view3d.root.removeChild(batch);

          return pixels;
        };

        expect(
          differingPixels(await frame(shifted), await frame(placed)),
          'slot 0 and its shadow draw three units right, where its instance data moves it, and slot 1 stays put',
        ).toBeLessThan(10);
      } finally {
        app.destroy();
      }
    });

    it('compile no new shader when empty, and one of their own when they hold a bit', async () => {
      const app = await getApp<Renderer>({
        id: `geometry-extra-bits-shared-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE });
        view3d.camera.position.set(0, 0, 10);
        app.stage.addChild(view3d);

        const material = new Material3D();
        const meshes = [
          new CubeGeometry(),
          new CubeGeometry({ extraBits: [] }),
          new CubeGeometry({ extraBits: [shiftBit] }),
        ].map((geometry) => new Mesh3D({ geometry, material }));
        view3d.root.addChild(...meshes);

        await renderFrame(app);
        const [none, empty, withBit] = meshes.map((mesh) => mesh._passCache[RenderPassBit.OPAQUE].shader);

        expect(empty, 'an empty extraBits compiles the same shader as no option').toBe(none);
        expect(withBit, 'a geometry bit compiles a shader of its own').not.toBe(none);
      } finally {
        app.destroy();
      }
    });
  });
}
