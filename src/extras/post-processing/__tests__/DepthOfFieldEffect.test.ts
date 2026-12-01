import { getApp, renderFrame } from '@test-utils';
import { Texture } from 'pixi.js';
import type { Application, Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DepthOfFieldEffect } from '~/extras/post-processing/effects/DepthOfFieldEffect';
import { TintEffect } from '~/extras/post-processing/effects/TintEffect';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import type { PostEffect } from '~/post-processing/effects/PostEffect';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const WIDTH = 200;
const HEIGHT = 150;
const FOCUS_DISTANCE = 4;
const PLANE_OVERFILL = 1.25;

function pixelChecker(width: number, height: number): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(width, height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = (x + y) % 2 === 0 ? 255 : 0;
      image.data.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  context.putImageData(image, 0, 0);

  const texture = Texture.from(canvas);
  texture.source.scaleMode = 'nearest';

  return texture;
}

async function withInFocusChecker<T>(
  preference: 'webgl' | 'webgpu',
  resolution: number,
  sceneResolution: number | 'inherit',
  effect: PostEffect,
  run: (app: Application<Renderer>, view3d: View3D) => Promise<T>,
): Promise<T> {
  const app = await getApp<Renderer>({
    id: `depth-of-field-${preference}-${resolution}-${sceneResolution}`,
    appOptions: { preference, width: WIDTH, height: HEIGHT, resolution, antialias: false, autoStart: false },
  });

  try {
    expect(app.renderer.name).toBe(preference);

    const view3d = new View3D({
      width: WIDTH,
      height: HEIGHT,
      toneMapping: 'none',
      resolution: sceneResolution,
      passes: [effect],
    });
    view3d.camera.position.set(0, 0, FOCUS_DISTANCE);

    const texelsPerPixel = sceneResolution === 'inherit' ? resolution : sceneResolution;
    const planeHeight = 2 * FOCUS_DISTANCE * Math.tan((view3d.camera.fov * Math.PI) / 360) * PLANE_OVERFILL;
    const plane = new Mesh3D({
      geometry: new PlaneGeometry({ width: (planeHeight * WIDTH) / HEIGHT, height: planeHeight }),
      material: new FlatMaterial({
        baseColorTexture: pixelChecker(
          Math.round(WIDTH * texelsPerPixel * PLANE_OVERFILL),
          Math.round(HEIGHT * texelsPerPixel * PLANE_OVERFILL),
        ),
      }),
    });
    view3d.root.addChild(plane);
    app.stage.addChild(view3d);

    return await run(app, view3d);
  } finally {
    app.destroy();
  }
}

function largestChannelDifference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let largest = 0;

  for (let i = 0; i < a.length; i++) largest = Math.max(largest, Math.abs(a[i] - b[i]));

  return largest;
}

function meanNeighbourContrast(pixels: Uint8ClampedArray, physicalWidth: number): number {
  let sum = 0;
  let pairs = 0;

  for (let i = 0; i + 4 < pixels.length; i += 4) {
    if ((i / 4) % physicalWidth === physicalWidth - 1) continue;
    sum += Math.abs(pixels[i] - pixels[i + 4]);
    pairs++;
  }

  return sum / pairs;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`DepthOfFieldEffect (${preference})`, () => {
    for (const [resolution, sceneResolution] of [
      [2, 'inherit'],
      [1, 'inherit'],
      [2, 1],
    ] as const) {
      for (const quality of ['high', 'low'] as const) {
        it(`keeps every pixel of an in-focus checker at quality '${quality}', renderer resolution ${resolution}, view resolution ${sceneResolution}`, async () => {
          const render = (effect: PostEffect): Promise<Uint8ClampedArray> =>
            withInFocusChecker(preference, resolution, sceneResolution, effect, (app) => renderFrame(app));
          const copy = await render(new TintEffect({ tint: 0xffffff, stage: 'beforeToneMapping' }));
          const focused = await render(
            new DepthOfFieldEffect({ quality, focusDistance: FOCUS_DISTANCE, focusRange: 0.5 }),
          );

          expect(meanNeighbourContrast(copy, WIDTH * resolution), 'the plain copy shows the checker').toBeGreaterThan(
            16,
          );
          expect(
            largestChannelDifference(focused, copy),
            'largest change to any channel against a plain copy',
          ).toBeLessThanOrEqual(2);
        });
      }
    }
  });
}
