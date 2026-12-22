import { getApp, renderFrame } from '@test-utils';
import { AlphaFilter, Bounds, RenderTexture } from 'pixi.js';
import type { Application, Renderer, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { afterEach, describe, expect, it } from 'vitest';

import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { PostEffect } from '~/post-processing/effects/PostEffect';
import type { EffectFragment } from '~/post-processing/effects/PostEffect';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 32;
const CUT = 10;
const FOUND = 0;
const DRAWN = 1;

class ViewPosSign extends PostEffect {
  constructor() {
    super({ stage: 'afterToneMapping' });
  }
  protected readonly fragment: EffectFragment = {
    gpu: `
fn effect(uv: vec2<f32>) -> vec4<f32> {
  let p = viewPos(uv);
  return vec4<f32>(step(0.0, p.y), step(0.0, p.x), 0.0, 1.0);
}
`,
    gl: `
vec4 effect(vec2 uv) {
  vec3 p = viewPos(uv);
  return vec4(step(0.0, p.y), step(0.0, p.x), 0.0, 1.0);
}
`,
  };
}

class FoundRedDrawnGreen extends PostEffect {
  constructor() {
    super({ stage: 'afterToneMapping' });
  }
  protected readonly fragment: EffectFragment = {
    gpu: `
fn effect(uv: vec2<f32>) -> vec4<f32> {
  let found = all(abs(viewPos(uv) - vec3<f32>(0.0, 0.0, -4.0)) < vec3<f32>(0.55, 0.55, 0.1));
  return vec4<f32>(select(0.0, 1.0, found), sampleColor(uv).g, 0.0, 1.0);
}
`,
    gl: `
vec4 effect(vec2 uv) {
  bool found = all(lessThan(abs(viewPos(uv) - vec3(0.0, 0.0, -4.0)), vec3(0.55, 0.55, 0.1)));
  return vec4(found ? 1.0 : 0.0, sampleColor(uv).g, 0.0, 1.0);
}
`,
  };
}

interface OffCenterView {
  place: (view3d: View3D) => void;
  inverted?: boolean;
}

const OFF_CENTER: Record<string, OffCenterView> = {
  "on screen and its camera's viewport past a corner": {
    place: (view3d) => view3d.camera.viewport.set(-CUT / SIZE, CUT / SIZE, 1, 1),
  },
  'past a corner at half resolution': {
    place: (view3d) => {
      view3d.position.set(-CUT, -CUT);
      view3d.resolution = 0.5;
    },
  },
  'jittered on screen': { place: (view3d) => view3d.camera.jitter.set(4, -3) },
  'past a corner of a target with inverted front faces': {
    place: (view3d) => view3d.position.set(CUT, -CUT),
    inverted: true,
  },
  'slid by viewOffset': { place: (view3d) => view3d.camera.viewOffset.set(0.25, -0.125) },
  'slid by viewOffset in the right half of the view': {
    place: (view3d) => {
      view3d.camera.viewport.set(0.5, 0, 0.5, 1);
      view3d.camera.viewOffset.set(-0.25, -0.125);
    },
  },
};

function at(pixels: Uint8ClampedArray, x: number, y: number): [number, number] {
  const i = (y * SIZE + x) * 4;
  return [pixels[i], pixels[i + 1]];
}

function litBounds(pixels: Uint8ClampedArray, channel: number): Bounds {
  const bounds = new Bounds();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (at(pixels, x, y)[channel] > 128) bounds.addFrame(x, y, x + 1, y + 1);
    }
  }
  return bounds;
}

function drawInverted(app: Application<Renderer>): Uint8ClampedArray {
  const renderer = app.renderer as WebGLRenderer | WebGPURenderer;
  const target = RenderTexture.create({ width: SIZE, height: SIZE });
  const renderTarget = renderer.renderTarget.getRenderTarget(target);
  const flipY = !renderer.renderTarget.isFrontFaceInverted(renderTarget);

  renderer.render({ container: app.stage, target, flipY });
  const { pixels } = renderer.extract.pixels({ target });
  target.destroy(true);
  return pixels;
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`viewPos (${preference})`, () => {
    let app: Application<Renderer>;
    let view3d: View3D;

    afterEach(() => {
      view3d?.destroy(true);
      app?.destroy();
    });

    for (const target of ['canvas', '2D filter'] as const) {
      it(`gives view space with Y up and X right, drawing onto the ${target}`, async () => {
        app = await getApp<Renderer>({
          id: `view-pos-${target.replace(' ', '-')}-${preference}`,
          appOptions: { preference, width: SIZE, height: SIZE, backgroundColor: 0x000000, autoStart: false },
        });
        view3d = new View3D({ width: SIZE, height: SIZE, passes: [new ViewPosSign()] });
        if (target === '2D filter') view3d.filters = [new AlphaFilter({ alpha: 1 })];
        app.stage.addChild(view3d);
        view3d.camera.position.set(0, 0, 4);
        view3d.root.addChild(
          new Mesh3D({ geometry: new PlaneGeometry({ width: 40, height: 40 }), material: new FlatMaterial() }),
        );

        const pixels = await renderFrame(app);
        expect(at(pixels, 4, 4), 'top left: above, to the left').toEqual([255, 0]);
        expect(at(pixels, SIZE - 5, 4), 'top right: above, to the right').toEqual([255, 255]);
        expect(at(pixels, 4, SIZE - 5), 'bottom left: below, to the left').toEqual([0, 0]);
        expect(at(pixels, SIZE - 5, SIZE - 5), 'bottom right: below, to the right').toEqual([0, 255]);
      });
    }

    for (const [name, { place, inverted }] of Object.entries(OFF_CENTER)) {
      it(`finds a mesh where the scene drew it, with the view ${name}`, async () => {
        app = await getApp<Renderer>({
          id: `view-pos-off-center-${preference}`,
          appOptions: { preference, width: SIZE, height: SIZE, backgroundColor: 0x000000, autoStart: false },
        });
        view3d = new View3D({ width: SIZE, height: SIZE, passes: [new FoundRedDrawnGreen()] });
        app.stage.addChild(view3d);
        view3d.camera.position.set(0, 0, 4);
        place(view3d);
        view3d.root.addChild(
          new Mesh3D({ geometry: new PlaneGeometry({ width: 1.1, height: 1.1 }), material: new FlatMaterial() }),
        );

        const pixels = inverted ? drawInverted(app) : await renderFrame(app);
        const drawn = litBounds(pixels, DRAWN);
        expect([drawn.width, drawn.height], 'the whole marker is in the picture').toEqual([8, 8]);
        expect(litBounds(pixels, FOUND), 'viewPos finds it where it was drawn').toEqual(drawn);
      });
    }
  });
}
