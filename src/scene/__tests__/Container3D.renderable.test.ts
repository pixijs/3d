import { getApp, readCanvasPixels } from '@test-utils';
import type { Application, Renderer } from 'pixi.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { Container3D } from '~/scene/Container3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;

function centreBrightness(canvas: HTMLCanvasElement): number {
  const [r, g, b] = readCanvasPixels(canvas, SIZE / 2, SIZE / 2, 1, 1);
  return Math.max(r, g, b);
}

function whiteSphere(): Mesh3D {
  return new Mesh3D({
    geometry: new SphereGeometry({ radius: 1 }),
    material: new FlatMaterial({ baseColor: 0xffffff }),
  });
}

function viewFacingOrigin(): View3D {
  const view3d = new View3D({ width: SIZE, height: SIZE });
  view3d.camera.position.set(0, 0, 2);
  return view3d;
}

for (const preference of ['webgl', 'webgpu'] as const) {
  describe(`Container3D.renderable (${preference})`, () => {
    let app: Application<Renderer>;

    beforeAll(async () => {
      app = await getApp<Renderer>({
        id: `container-renderable-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, resolution: 1, backgroundColor: 0x000000 },
      });
    });

    afterAll(() => {
      app.destroy(true);
    });

    it('takes a mesh out of the draw and leaves visible and worldVisible alone', () => {
      const view3d = viewFacingOrigin();
      const mesh = view3d.root.addChild(whiteSphere());

      try {
        app.stage.addChild(view3d);
        app.render();
        expect(centreBrightness(app.canvas)).toBeGreaterThan(200);

        mesh.renderable = false;
        app.render();
        expect(centreBrightness(app.canvas)).toBeLessThan(8);
        expect(mesh.visible).toBe(true);
        expect(mesh.worldVisible).toBeTruthy();

        mesh.renderable = true;
        app.render();
        expect(centreBrightness(app.canvas)).toBeGreaterThan(200);
      } finally {
        view3d.destroy({ children: true, geometry: true, material: true });
      }
    });

    it('keeps updating the world matrix while not renderable, so it draws where it moved once back', () => {
      const view3d = viewFacingOrigin();
      const mesh = view3d.root.addChild(whiteSphere());

      try {
        app.stage.addChild(view3d);
        mesh.renderable = false;
        mesh.position.x = 5;
        app.render();
        expect(mesh.worldTransform.elements[12]).toBe(5);

        mesh.position.x = 0;
        app.render();
        expect(mesh.worldTransform.elements[12]).toBe(0);

        mesh.renderable = true;
        app.render();
        expect(centreBrightness(app.canvas)).toBeGreaterThan(200);
      } finally {
        view3d.destroy({ children: true, geometry: true, material: true });
      }
    });

    it('takes the whole subtree out, a BatchedMesh3D included', () => {
      const view3d = viewFacingOrigin();
      const group = view3d.root.addChild(new Container3D());
      const batched = new BatchedMesh3D({ size: 1 });
      const ball = whiteSphere();
      batched.setMatrixAt(0, new Matrix4());
      batched.setGeometryAt(0, ball.geometry);
      batched.setMaterialAt(0, ball.material);
      batched.setPassesAt(0, RenderPassBit.OPAQUE);
      group.addChild(batched);

      try {
        app.stage.addChild(view3d);
        app.render();
        expect(centreBrightness(app.canvas)).toBeGreaterThan(200);

        group.renderable = false;
        app.render();
        expect(centreBrightness(app.canvas)).toBeLessThan(8);
        expect(batched.worldVisible).toBeTruthy();
      } finally {
        view3d.destroy({ children: true });
        ball.destroy({ geometry: true, material: true });
      }
    });
  });
}
