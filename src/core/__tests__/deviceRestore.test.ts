import { getApp, renderFrame } from '@test-utils';
import { Container, Graphics } from 'pixi.js';
import type { Application, ApplicationOptions, Renderer, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { ColorCubeTexture } from '~/core/textures/ColorCubeTexture';
import { ContainerTexture } from '~/core/textures/ContainerTexture';
import { GrassPipe } from '~/extras/grass/GrassPipe';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';
import type { View3DOptions } from '~/scene/View3D';

const SIZE = 96;
const GRID_SIDE_PAST_GPU_CULL_MIN = 12;
const TICKER_FRAMES_AFTER_RESTORE = 3;

async function loseContextAndCollectErrors(app: Application<Renderer>): Promise<string[]> {
  const errors: string[] = [];
  let restored!: () => void;
  const restore = new Promise<void>((resolve) => (restored = resolve));
  const watcher = {
    contextChange(context: object): void {
      if ('device' in context) {
        (context.device as GPUDevice).addEventListener('uncapturederror', (event) => errors.push(event.error.message));
      }
      restored();
    },
  };

  app.renderer.runners.contextChange.add(watcher);
  if (app.renderer.name === 'webgpu') (app.renderer as WebGPURenderer).gpu.device.destroy();
  else (app.renderer as WebGLRenderer).context.forceContextLoss();
  await restore;
  app.renderer.runners.contextChange.remove(watcher);

  for (let i = 0; i < TICKER_FRAMES_AFTER_RESTORE; i++) await new Promise((r) => requestAnimationFrame(r));

  return errors;
}

function pixelsChangedPastRounding(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 2 || Math.abs(a[i + 1] - b[i + 1]) > 2 || Math.abs(a[i + 2] - b[i + 2]) > 2) changed++;
  }
  return changed;
}

async function expectSameFrameAfterContextLoss(
  preference: 'webgpu' | 'webgl',
  build: (view3d: View3D, renderer: Renderer) => void,
  viewOptions: Partial<View3DOptions> = {},
  appOptions: Partial<ApplicationOptions> = {},
): Promise<void> {
  const app = await getApp<Renderer>({
    id: 'context-restore',
    appOptions: { preference, width: SIZE, height: SIZE, backgroundColor: 0x203040, ...appOptions },
  });
  try {
    expect(app.renderer.name).toBe(preference);
    const view3d = new View3D({ width: SIZE, height: SIZE, ...viewOptions });
    app.stage.addChild(view3d);
    view3d.camera.position.set(0, 1.5, 4);
    view3d.camera.lookAt({ x: 0, y: 0, z: 0 });
    build(view3d, app.renderer);

    await renderFrame(app);
    const before = await renderFrame(app);

    const errors = await loseContextAndCollectErrors(app);
    const after = await renderFrame(app);

    expect(errors, 'errors in the ticker frames after the restore').toEqual([]);
    expect(pixelsChangedPastRounding(before, after), 'pixels that differ from the frame before the loss').toBe(0);
  } finally {
    app.destroy({ removeView: true });
  }
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`after pixi replaces a lost WebGPU device or WebGL context (${preference})`, () => {
    it('the mesh pipe, with enough meshes for WebGPU to cull in a compute pass, draws the same frame', async () => {
      await expectSameFrameAfterContextLoss(preference, (view3d) => {
        const geometry = new CubeGeometry({ width: 0.2, height: 0.2, depth: 0.2 });
        const material = new Material3D({ baseColor: 0xcc4422 });
        for (let i = 0; i < GRID_SIDE_PAST_GPU_CULL_MIN ** 2; i++) {
          const cube = new Mesh3D({ geometry, material });
          cube.position.set(
            (i % GRID_SIDE_PAST_GPU_CULL_MIN) * 0.3 - 1.65,
            0,
            Math.floor(i / GRID_SIDE_PAST_GPU_CULL_MIN) * 0.3 - 1.65,
          );
          view3d.root.addChild(cube);
        }
        view3d.root.addChild(new DirectionalLight({ intensity: 3 }));
      });
    });

    it('the grass pipe, culled by its own compute pass on WebGPU, draws the same frame', async () => {
      const grass = new GrassPipe({ material: new Material3D({ baseColor: 0x6aa84f }), size: 4, density: 20 });
      try {
        await expectSameFrameAfterContextLoss(
          preference,
          (view3d) => view3d.root.addChild(new DirectionalLight({ intensity: 3 })),
          { pipes: [grass] },
        );
      } finally {
        grass.destroy();
      }
    });

    it('image-based lighting draws the same frame', async () => {
      await expectSameFrameAfterContextLoss(preference, (view3d) => {
        view3d.environment = ColorCubeTexture.fromRGB(200, 180, 120);
        view3d.root.addChild(
          new Mesh3D({
            geometry: new SphereGeometry({ radius: 1 }),
            material: new Material3D({ baseColor: 0xffffff, metallic: 1, roughness: 0.3 }),
          }),
        );
      });
    });

    it('transmission, which samples a mip chain of the opaque frame, draws the same frame', async () => {
      await expectSameFrameAfterContextLoss(
        preference,
        (view3d) => {
          const back = new Mesh3D({ geometry: new PlaneGeometry({ width: 6, height: 6 }), material: new Material3D() });
          back.position.z = -2;
          view3d.root.addChild(
            back,
            new Mesh3D({
              geometry: new CubeGeometry(),
              material: new Material3D({ roughness: 0.4, transmission: { factor: 1, thickness: 0.5 } }),
            }),
            new DirectionalLight({ intensity: 3 }),
          );
        },
        {},
        { useBackBuffer: true },
      );
    });

    it('a shadow that updates only on request draws again', async () => {
      await expectSameFrameAfterContextLoss(
        preference,
        (view3d) => {
          const ground = new Mesh3D({
            geometry: new PlaneGeometry({ width: 6, height: 6 }),
            material: new Material3D({ baseColor: 0x888888 }),
            castShadow: false,
          });
          ground.rotation.x = -Math.PI / 2;
          const caster = new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D() });
          caster.position.y = 0.5;
          const sun = new DirectionalLight({ intensity: 4, castShadow: true, shadow: { update: 'manual' } });
          sun.rotation.set(-0.7, 0.5, 0);
          view3d.root.addChild(ground, caster, sun);
          sun.refreshShadows();
        },
        { shadowQuality: 'medium' },
      );
    });

    it('a ContainerTexture rendered once, without autoUpdate, draws its container again', async () => {
      await expectSameFrameAfterContextLoss(preference, (view3d, renderer) => {
        const board = new Container();
        board.addChild(
          new Graphics().rect(0, 0, 64, 32).fill(0xffc46b),
          new Graphics().rect(0, 0, 32, 32).fill(0x3060ff),
        );
        const texture = new ContainerTexture({ container: board, width: 64, height: 32, renderer });
        view3d.root.addChild(
          new Mesh3D({
            geometry: new PlaneGeometry({ width: 3, height: 1.5 }),
            material: new FlatMaterial({ baseColorTexture: texture }),
          }),
        );
      });
    });
  });
}
