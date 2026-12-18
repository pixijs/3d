import { getApp, renderFrame } from '@test-utils';
import { RenderTexture } from 'pixi.js';
import type { Renderer, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import { getCameraData } from '~/core/CameraData';
import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe } from '~/core/DrawPipe';
import { PortalMaterial } from '~/extras/materials/portal/PortalMaterial';
import { PortalPass } from '~/extras/post-processing/passes/portal/PortalPass';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Material3D } from '~/materials/pbr/Material3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

function buildPortal(pipes: DrawPipe[]): { view3d: View3D; portal: PortalPass; entry: Mesh3D } {
  const view3d = new View3D({ width: 128, height: 128, pipes });
  const surface = new Material3D({ baseColor: 0x8899aa });

  const farRoomBlock = new Mesh3D({
    geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
    material: surface,
  });
  farRoomBlock.position.set(40, 0.5, -6);
  view3d.root.addChild(farRoomBlock);

  const entry = new Mesh3D({ geometry: new PlaneGeometry({ width: 3, height: 4 }), material: surface });
  entry.position.set(0, 2, -8);
  view3d.root.addChild(entry);

  const exit = new Mesh3D({ geometry: new PlaneGeometry({ width: 3, height: 4 }), material: surface });
  exit.position.set(40, 2, -10);
  view3d.root.addChild(exit);

  const feed = RenderTexture.create({ width: 128, height: 128, resolution: 1 });
  const portal = new PortalPass({ entry, exit, texture: feed });
  view3d.passes = [portal];

  view3d.camera.position.set(0, 1.7, -2);
  view3d.camera.lookAt({ x: 0, y: 2, z: -8 });

  return { view3d, portal, entry };
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`PortalPass visibility (${preference})`, () => {
    it('draws and copies only while the entry is visible, in the frustum and seen from the front', async () => {
      const app = await getApp<Renderer>({
        id: `portal-pass-visibility-${preference}`,
        appOptions: { preference, width: 128, height: 128 },
      });

      try {
        let portalDraws = 0;
        const shadedPasses: DrawPipe = {
          modes: DrawModeBit.SHADED,
          hasDraws: () => false,
          draw: (options) => {
            if (options.cameraData === getCameraData(portal.camera)) portalDraws++;
          },
        };
        const { view3d, portal, entry } = buildPortal([shadedPasses]);
        app.stage.addChild(view3d);

        const pipe = (app.renderer as WebGLRenderer | WebGPURenderer).renderPipes.view3d;
        const copyColor = pipe.copyColor.bind(pipe);
        let copies = 0;
        vi.spyOn(pipe, 'copyColor').mockImplementation((source, dest, session) => {
          copies++;
          copyColor(source, dest, session);
        });

        const frame = (): [number, number] => {
          portalDraws = 0;
          copies = 0;
          app.render();
          return [portalDraws, copies];
        };

        expect(frame(), 'facing the entry').toEqual([1, 1]);

        view3d.camera.position.set(0, 1.7, -14);
        view3d.camera.lookAt({ x: 0, y: 2, z: -8 });
        expect(frame(), 'behind the entry').toEqual([0, 0]);

        view3d.camera.position.set(0, 1.7, -2);
        view3d.camera.lookAt({ x: 0, y: 2, z: 20 });
        expect(frame(), 'in front, looking away').toEqual([0, 0]);

        view3d.camera.lookAt({ x: 0, y: 2, z: -8 });
        entry.visible = false;
        expect(frame(), 'facing the hidden entry').toEqual([0, 0]);

        entry.visible = true;
        expect(frame(), 'facing the entry again').toEqual([1, 1]);
      } finally {
        app.destroy();
      }
    });
  });

  describe(`PortalPass picture (${preference})`, () => {
    it("shows the far side where it would be through an opening when the camera's viewOffset is set", async () => {
      const width = 128;
      const height = 96;
      const app = await getApp<Renderer>({
        id: `portal-pass-picture-${preference}`,
        appOptions: { preference, width, height, resolution: 1, backgroundColor: 0x000000, autoStart: false },
      });
      const view3d = new View3D({ width, height, toneMapping: 'none' });
      const feed = RenderTexture.create({ width, height, resolution: 1 });
      const geometry = new PlaneGeometry({ width: 4, height: 4 });
      const entry = new Mesh3D({ geometry, material: new PortalMaterial({ texture: feed }) });
      const exit = new Mesh3D({ geometry, material: new FlatMaterial({ baseColor: 0x000000 }) });
      const portal = new PortalPass({ entry, exit, texture: feed });

      try {
        expect(app.renderer.name).toBe(preference);
        app.stage.addChild(view3d);

        entry.position.set(0, 2, -8);
        exit.position.set(40, 2, -10);
        const marker = new Mesh3D({
          geometry: new PlaneGeometry({ width: 0.6, height: 0.6 }),
          material: new FlatMaterial({ baseColor: 0xffffff, doubleSided: true }),
        });
        marker.position.set(40.5, 2.3, -8);
        const throughTheOpening = { x: -0.5, y: 2.3, z: -10 };
        view3d.root.addChild(entry, exit, marker);
        view3d.passes = [portal];
        view3d.camera.position.set(0.3, 1.8, -2);
        view3d.camera.viewOffset.set(-0.25, 0.1);

        const pixels = await renderFrame(app);
        let count = 0;
        let sumX = 0;
        let sumY = 0;
        for (let i = 0; i < width * height; i++) {
          if (pixels[i * 4] < 128) continue;
          count++;
          sumX += (i % width) + 0.5;
          sumY += Math.floor(i / width) + 0.5;
        }
        expect(count, 'the marker shows through the portal').toBeGreaterThan(10);

        const expected = view3d.worldToScreen(throughTheOpening)!;
        expect(Math.abs(sumX / count - expected.x)).toBeLessThan(0.75);
        expect(Math.abs(sumY / count - expected.y)).toBeLessThan(0.75);
      } finally {
        portal.destroy();
        view3d.destroy({ children: true, geometry: true, material: true });
        feed.destroy(true);
        app.destroy();
      }
    });
  });
}
