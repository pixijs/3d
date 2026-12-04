import { getApp, renderFrame } from '@test-utils';
import { BindGroup, Geometry, RenderTexture, State, UniformGroup } from 'pixi.js';
import type { Renderer, Shader } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDraw } from '~/core/DrawPipe';
import type { RenderGraph } from '~/core/render-graph/RenderGraph';
import { ForwardRenderPass } from '~/core/render-passes/ForwardRenderPass';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { RenderSession } from '~/core/render-passes/RenderSession';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import type { ShaderBitTemplate } from '~/core/shader/ShaderBitTemplate';
import { Pass3D } from '~/post-processing/Pass3D';
import type { PassContext, SceneStage } from '~/post-processing/Pass3D';
import { Camera3D } from '~/scene/cameras/Camera3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;
const CENTER = ((SIZE / 2) * SIZE + SIZE / 2) * 4;

const triangleBit: ShaderBit = {
  name: 'compileViewShaderTestTriangle',
  attributes: { aPosition: 'float32x3' },
  bindings: { triangle: { uColor: 'vec3<f32>' } },
};

const triangleTemplate: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera', 'triangle'],
  gpu: /* wgsl */ `
    {{header}}
    @vertex fn mainVertex(input: VertexInput) -> VertexOutput {
      var output: VertexOutput;
      output.position = camera.uViewProjectionMatrix * vec4<f32>(input.aPosition, 1.0);
      return output;
    }
    @fragment fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
      return vec4<f32>(triangle.uColor * global.uExposure, 1.0);
    }
  `,
  gl: {
    vertex: /* glsl */ `#version 300 es
      {{header}}
      void main() {
        gl_Position = uViewProjectionMatrix * vec4(aPosition, 1.0);
      }
    `,
    fragment: /* glsl */ `#version 300 es
      {{header}}
      out vec4 fragColor;
      void main() {
        fragColor = vec4(uColor * uExposure, 1.0);
      }
    `,
  },
};

class FeedPass extends Pass3D {
  public readonly stage: SceneStage = 'beforeOpaque';

  constructor(private readonly _camera: Camera3D) {
    super();
  }

  public build(graph: RenderGraph, ctx: PassContext): void {
    graph.addPass(new ForwardRenderPass({ renderer: ctx.renderer, name: 'opaque', sort: 'key', camera: this._camera }));
  }
}

class CompiledTrianglePipe implements DrawPipe {
  public readonly modes = DrawModeBit.SHADED;

  private readonly _geometry = new Geometry({
    attributes: { aPosition: { buffer: [-2, -2, 0, 2, -2, 0, 0, 2, 0], format: 'float32x3' } },
  });

  private readonly _bindGroup = new BindGroup({
    triangle: new UniformGroup({ uColor: { value: new Float32Array([1, 0, 1]), type: 'vec3<f32>' } }),
  });

  private readonly _state = new State();
  private _shader: Shader | null = null;

  constructor() {
    this._state.culling = false;
    this._state.blend = false;
  }

  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE;
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.OPAQUE) return;

    const shader = (this._shader ??= session.renderer.material3d.compileViewShader([triangleBit], triangleTemplate));

    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    shader.groups[2] = this._bindGroup;
    session.renderer.encoder.draw({ geometry: this._geometry, shader, state: this._state });
  }

  public renderableCount(): number {
    return 0;
  }

  public renderableBounds(): void {}
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`material3d.compileViewShader (${preference})`, () => {
    it("gives a pipe's shader each pass's camera and the view's exposure, with neither declared", async () => {
      const app = await getApp<Renderer>({
        id: `compile-view-shader-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const feed = RenderTexture.create({ width: SIZE, height: SIZE });
        const feedCamera = new Camera3D({ renderTexture: feed });
        feedCamera.position.set(0, 0, -5);

        const view3d = new View3D({
          width: SIZE,
          height: SIZE,
          passes: [new FeedPass(feedCamera)],
          pipes: [new CompiledTrianglePipe()],
        });
        view3d.camera.position.set(0, 0, 5);
        view3d.root.addChild(feedCamera);
        app.stage.addChild(view3d);

        const pixels = await renderFrame(app);
        const feedPixels = app.renderer.extract.pixels({ target: feed }).pixels;

        expect([...pixels.subarray(CENTER, CENTER + 4)], 'the view camera faces the triangle').toEqual([
          255, 0, 255, 255,
        ]);
        expect([...feedPixels.subarray(CENTER, CENTER + 4)], 'the feed camera faces away from it').toEqual([
          0, 0, 0, 0,
        ]);

        view3d.exposure = 0.5;
        const dimmed = await renderFrame(app);

        expect([...dimmed.subarray(CENTER, CENTER + 4)], 'half the exposure, half the colour').toEqual([
          128, 0, 128, 255,
        ]);

        view3d.destroy({ children: true });
        feed.destroy(true);
      } finally {
        app.destroy();
      }
    });
  });
}
