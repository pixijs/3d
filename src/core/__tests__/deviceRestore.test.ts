import { getApp, renderFrame } from '@test-utils';
import type { Application, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { ColorCubeTexture } from '~/core/textures/ColorCubeTexture';
import { GrassPipe } from '~/extras/grass/GrassPipe';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';
import type { View3DOptions } from '~/scene/View3D';

const SIZE = 96;
const GRID_SIDE_PAST_GPU_CULL_MIN = 12;

async function loseDevice(app: Application<WebGPURenderer>): Promise<void> {
  const lost = app.renderer.gpu.device;
  lost.destroy();
  for (let i = 0; i < 200 && app.renderer.gpu.device === lost; i++) await new Promise((r) => setTimeout(r, 10));
  expect(app.renderer.gpu.device, 'pixi replaced the lost device').not.toBe(lost);
}

function pixelsChangedPastRounding(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 2 || Math.abs(a[i + 1] - b[i + 1]) > 2 || Math.abs(a[i + 2] - b[i + 2]) > 2) changed++;
  }
  return changed;
}

async function expectSameFrameAfterDeviceLoss(
  build: (view3d: View3D) => void,
  pipes: View3DOptions['pipes'] = [],
): Promise<void> {
  const app = await getApp<WebGPURenderer>({
    id: 'device-restore',
    appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, backgroundColor: 0x203040 },
  });
  try {
    expect(app.renderer.name).toBe('webgpu');
    const view3d = new View3D({ width: SIZE, height: SIZE, pipes });
    app.stage.addChild(view3d);
    view3d.camera.position.set(0, 1.5, 4);
    view3d.camera.lookAt({ x: 0, y: 0, z: 0 });
    build(view3d);

    await renderFrame(app);
    const before = await renderFrame(app);

    await loseDevice(app);
    await renderFrame(app);
    const after = await renderFrame(app);

    expect(pixelsChangedPastRounding(before, after), 'pixels that differ from the frame before the loss').toBe(0);
  } finally {
    app.destroy({ removeView: true });
  }
}

describe('after pixi replaces a lost WebGPU device', () => {
  it('a scene with enough meshes to cull on the GPU draws the same frame', async () => {
    await expectSameFrameAfterDeviceLoss((view3d) => {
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

  it('image-based lighting comes back', async () => {
    await expectSameFrameAfterDeviceLoss((view3d) => {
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
    await expectSameFrameAfterDeviceLoss((view3d) => {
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
    });
  });

  it('grass, culled by its own compute pass, draws the same frame', async () => {
    const grass = new GrassPipe({ material: new Material3D({ baseColor: 0x6aa84f }), size: 4, density: 20 });
    await expectSameFrameAfterDeviceLoss(
      (view3d) => view3d.root.addChild(new DirectionalLight({ intensity: 3 })),
      [grass],
    );
  });
});
