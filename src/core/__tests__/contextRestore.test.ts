import { getApp, renderFrame } from '@test-utils';
import { RendererType } from 'pixi.js';
import type { Application, Renderer, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { gpuCull } from '~/core/cull';
import { ColorCubeTexture } from '~/core/textures/ColorCubeTexture';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;

async function loseAndRestoreContext(renderer: Renderer): Promise<void> {
  const restored = new Promise<void>((resolve) => {
    renderer.runners.contextChange.add({ contextChange: () => resolve() });
  });
  if (renderer.type === RendererType.WEBGPU) (renderer as WebGPURenderer).gpu.device.destroy();
  else (renderer as WebGLRenderer).context.forceContextLoss();
  await restored;
}

function brightness(pixels: Uint8ClampedArray, x: number, y: number): number {
  const i = (y * SIZE + x) * 4;
  return Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
}

function differingPixels(a: Uint8ClampedArray, b: Uint8ClampedArray, tolerance = 8): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if ([0, 1, 2].some((channel) => Math.abs(a[i + channel] - b[i + channel]) > tolerance)) n++;
  }
  return n;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`a lost and restored context (${preference})`, () => {
    afterEach(() => {
      delete gpuCull.minInstances;
    });

    async function withView(
      id: string,
      run: (app: Application<Renderer>, view3d: View3D) => Promise<void>,
    ): Promise<void> {
      const app = await getApp<Renderer>({
        id: `context-restore-${id}-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, resolution: 1, backgroundColor: 0, autoStart: false },
      });
      const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low' });
      view3d.camera.position.set(0, 0, 3);
      app.stage.addChild(view3d);
      try {
        expect(app.renderer.name).toBe(preference);
        await run(app, view3d);
      } finally {
        view3d.destroy({ children: true, geometry: true, material: true });
        app.destroy();
      }
    }

    it('keeps the light of a cube environment', async () => {
      await withView('environment', async (app, view3d) => {
        const environment = ColorCubeTexture.from(0xff8040);
        view3d.environment = environment;
        view3d.root.addChild(
          new Mesh3D({
            geometry: new SphereGeometry({ radius: 1 }),
            material: new Material3D({ metallic: 0.5, roughness: 0.3 }),
          }),
        );
        const before = await renderFrame(app);
        expect(brightness(before, SIZE / 2, SIZE / 2)).toBeGreaterThan(64);

        await loseAndRestoreContext(app.renderer);
        expect(differingPixels(before, await renderFrame(app))).toBe(0);

        view3d.environment = null;
        environment.destroy(true);
      });
    });

    it('keeps a shadow that redraws only on request', async () => {
      await withView('manual-shadow', async (app, view3d) => {
        const sun = new DirectionalLight({ intensity: 3, castShadow: true, shadow: { update: 'manual' } });
        sun.rotation.set(0, 0.6, 0);
        const material = new Material3D({ metallic: 0, roughness: 1 });
        view3d.root.addChild(
          sun,
          new Mesh3D({
            geometry: new PlaneGeometry({ width: 4, height: 4 }),
            material,
            position: { x: 0, y: 0, z: -1 },
          }),
          new Mesh3D({ geometry: new CubeGeometry(), material }),
        );
        const before = await renderFrame(app);
        expect(brightness(before, SIZE / 4, SIZE / 2), 'the wall left of the cube is in its shadow').toBeLessThan(8);
        expect(brightness(before, (SIZE * 3) / 4, SIZE / 2), 'the wall right of it is lit').toBeGreaterThan(64);

        await loseAndRestoreContext(app.renderer);
        expect(differingPixels(before, await renderFrame(app))).toBe(0);
      });
    });

    it.runIf(preference === 'webgpu')('keeps culling on the GPU', async () => {
      gpuCull.minInstances = 1;
      await withView('gpu-cull', async (app, view3d) => {
        const geometry = new CubeGeometry();
        const material = new FlatMaterial({ baseColor: 0xffffff });
        for (const x of [-1, 1]) {
          view3d.root.addChild(new Mesh3D({ geometry, material, position: { x, y: 0, z: 0 } }));
        }
        const dispatch = vi.spyOn((app.renderer as WebGPURenderer).compute3d, 'dispatch');
        const before = await renderFrame(app);
        expect(dispatch).toHaveBeenCalled();
        expect(brightness(before, SIZE / 4, SIZE / 2)).toBeGreaterThan(64);

        await loseAndRestoreContext(app.renderer);
        expect(differingPixels(before, await renderFrame(app))).toBe(0);
      });
    });

    it.runIf(preference === 'webgpu')('keeps what shows through a transmissive material', async () => {
      await withView('transmission', async (app, view3d) => {
        view3d.background = 0x4080ff;
        view3d.root.addChild(
          new Mesh3D({
            geometry: new SphereGeometry({ radius: 1 }),
            material: new Material3D({ metallic: 0, roughness: 0.3, transmission: { thickness: 1 } }),
          }),
        );
        const before = await renderFrame(app);
        expect(brightness(before, SIZE / 2, SIZE / 2)).toBeGreaterThan(64);

        await loseAndRestoreContext(app.renderer);
        expect(differingPixels(before, await renderFrame(app))).toBe(0);
      });
    });

    it('leaves no render target behind for the light tables it drew before', async () => {
      await withView('render-targets', async (app, view3d) => {
        const { _renderSurfaceToRenderTargetHash: targets } = app.renderer.renderTarget as unknown as {
          _renderSurfaceToRenderTargetHash: Map<unknown, unknown>;
        };
        view3d.environment = { skyColor: 0xffffff, groundColor: 0x808080 };
        view3d.root.addChild(new Mesh3D({ geometry: new SphereGeometry(), material: new Material3D() }));
        await renderFrame(app);
        const held = targets.size;

        await loseAndRestoreContext(app.renderer);
        await renderFrame(app);
        expect(targets.size).toBe(held);
      });
    });
  });
}
