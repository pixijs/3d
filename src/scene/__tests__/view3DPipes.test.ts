import { getApp, renderFrame } from '@test-utils';
import { Geometry, Shader, State, UniformGroup } from 'pixi.js';
import type { Renderer, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDraw } from '~/core/DrawPipe';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { RenderSession } from '~/core/render-passes/RenderSession';
import { View3D } from '~/scene/View3D';

const SIZE = 64;
const CENTER = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
const MAGENTA = [255, 0, 255, 255];

class MagentaTrianglePipe implements DrawPipe {
  public readonly modes = DrawModeBit.SHADED;
  public unloads = 0;

  private readonly _uniforms = new UniformGroup({
    uViewProjection: { value: new Float32Array(16), type: 'mat4x4<f32>' },
  });

  private readonly _geometry = new Geometry({
    attributes: { aPosition: { buffer: [-2, -2, 0, 2, -2, 0, 0, 2, 0], format: 'float32x3' } },
  });

  private readonly _shader = Shader.from({
    gl: {
      vertex: /* glsl */ `#version 300 es
        in vec3 aPosition;
        uniform mat4 uViewProjection;
        void main() {
          gl_Position = uViewProjection * vec4(aPosition, 1.0);
        }`,
      fragment: /* glsl */ `#version 300 es
        precision mediump float;
        out vec4 fragColor;
        void main() {
          fragColor = vec4(1.0, 0.0, 1.0, 1.0);
        }`,
    },
    gpu: {
      vertex: {
        entryPoint: 'mainVertex',
        source: /* wgsl */ `
          struct PipeUniforms { uViewProjection: mat4x4<f32> }
          @group(0) @binding(0) var<uniform> pipeUniforms: PipeUniforms;
          @vertex fn mainVertex(@location(0) aPosition: vec3<f32>) -> @builtin(position) vec4<f32> {
            return pipeUniforms.uViewProjection * vec4<f32>(aPosition, 1.0);
          }`,
      },
      fragment: {
        entryPoint: 'mainFragment',
        source: /* wgsl */ `
          @fragment fn mainFragment() -> @location(0) vec4<f32> {
            return vec4<f32>(1.0, 0.0, 1.0, 1.0);
          }`,
      },
    },
    resources: { pipeUniforms: this._uniforms },
  });

  private readonly _state = new State();

  constructor() {
    this._state.culling = false;
    this._state.blend = false;
  }

  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE;
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.OPAQUE) return;

    this._uniforms.uniforms.uViewProjection.set(draw.cameraData.viewProjection.elements);
    (session.renderer as WebGLRenderer | WebGPURenderer).encoder.draw({
      geometry: this._geometry,
      shader: this._shader,
      state: this._state,
    });
  }

  public renderableCount(): number {
    return 0;
  }

  public renderableBounds(): void {}

  public unload(): void {
    this.unloads++;
  }
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`View3D pipes (${preference})`, () => {
    it('draws an added pipe from the view camera in a view that has no meshes', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-draw-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [new MagentaTrianglePipe()] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);

        const pixels = await renderFrame(app);

        expect([...pixels.subarray(CENTER, CENTER + 4)]).toEqual(MAGENTA);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('unloads an added pipe with the view, keeps it, and draws it again', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-unload-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const pipe = new MagentaTrianglePipe();
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);
        await renderFrame(app);

        view3d.unload();

        expect(pipe.unloads).toBe(1);

        const pixels = await renderFrame(app);

        expect([...pixels.subarray(CENTER, CENTER + 4)]).toEqual(MAGENTA);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });
  });
}
