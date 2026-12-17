import { getApp } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { RenderGraph } from '~/core/render-graph/RenderGraph';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { FullscreenPass } from '~/post-processing/effects/FullscreenPass';
import type { EffectFragment, EffectIO } from '~/post-processing/effects/PostEffect';
import { PostEffect } from '~/post-processing/effects/PostEffect';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 32;

const fill = (r: number, g: number, b: number): EffectFragment => ({
  gpu: /* wgsl */ `fn effect(uv: vec2<f32>) -> vec4<f32> { return vec4<f32>(${r}.0, ${g}.0, ${b}.0, 1.0); }`,
  gl: /* glsl */ `vec4 effect(vec2 uv) { return vec4(${r}.0, ${g}.0, ${b}.0, 1.0); }`,
});

/**
 * Red from the second read, green from the third, blue from the first: each read lands on its own
 * channel. Each channel subtracts another channel of the same read, so a slot left on a white or
 * a wrong texture reads 0, never 255.
 */
const combine: EffectFragment = {
  gpu: /* wgsl */ `fn effect(uv: vec2<f32>) -> vec4<f32> {
  let a = sampleColor(uv);
  let b = sampleColor2(uv);
  let c = sampleColor3(uv);
  return vec4<f32>(b.r - b.g, c.g - c.r, a.b - a.r, 1.0);
}`,
  gl: /* glsl */ `vec4 effect(vec2 uv) {
  vec4 a = sampleColor(uv);
  vec4 b = sampleColor2(uv);
  vec4 c = sampleColor3(uv);
  return vec4(b.r - b.g, c.g - c.r, a.b - a.r, 1.0);
}`,
};

class ThreeReads extends PostEffect {
  public override build(graph: RenderGraph, io: EffectIO): void {
    const renderer = io.renderer;
    const first = graph.createColor({ label: 'first' });
    const second = graph.createColor({ label: 'second' });
    const third = graph.createColor({ label: 'third' });
    graph.addPass(new FullscreenPass({ renderer, label: 'first', fragment: fill(0, 0, 1), writes: first }));
    graph.addPass(new FullscreenPass({ renderer, label: 'second', fragment: fill(1, 0, 0), writes: second }));
    graph.addPass(new FullscreenPass({ renderer, label: 'third', fragment: fill(0, 1, 0), writes: third }));
    graph.addPass(
      new FullscreenPass({
        renderer,
        label: 'combine',
        fragment: combine,
        reads: { color: first, color2: second, color3: third },
        writes: io.output,
      }),
    );
  }
}

for (const preference of ['webgl', 'webgpu'] as const) {
  describe(`FullscreenPass third colour read (${preference})`, () => {
    it('samples a third input through sampleColor3', async () => {
      const app = await getApp<Renderer>({
        id: `fullscreen-color3-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, resolution: 1 },
      });
      try {
        const view3d = new View3D({ width: SIZE, height: SIZE, passes: [new ThreeReads()] });
        /** A view with no mesh draws nothing, its effects included; a black one shows a skipped chain as black */
        const backdrop = new Mesh3D({ geometry: new PlaneGeometry(), material: new FlatMaterial({ baseColor: 0 }) });
        view3d.root.addChild(backdrop);
        app.stage.addChild(view3d);
        app.render();
        const { pixels, width } = app.renderer.extract.pixels(view3d);
        const at = ((SIZE / 2) * width + SIZE / 2) * 4;

        expect([...pixels.subarray(at, at + 3)]).toEqual([255, 255, 255]);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });
  });
}
