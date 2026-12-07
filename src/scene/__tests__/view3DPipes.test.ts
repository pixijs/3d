import { getApp, renderFrame } from '@test-utils';
import { Geometry, RenderTexture, Shader, State } from 'pixi.js';
import type { Renderer, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDraw } from '~/core/DrawPipe';
import type { RenderGraph } from '~/core/render-graph/RenderGraph';
import { ForwardRenderPass } from '~/core/render-passes/ForwardRenderPass';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { RenderSession } from '~/core/render-passes/RenderSession';
import { Geometry3D } from '~/geometry/Geometry3D';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Pass3D } from '~/post-processing/Pass3D';
import type { PassContext, SceneStage } from '~/post-processing/Pass3D';
import { Camera3D } from '~/scene/cameras/Camera3D';
import { Container3D } from '~/scene/Container3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;
const CENTER = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
const MAGENTA = [255, 0, 255, 255];
const GREEN = [0, 255, 0, 255];

class FeedPass extends Pass3D {
  public readonly stage: SceneStage = 'beforeOpaque';

  constructor(private readonly _camera: Camera3D) {
    super();
  }

  public build(graph: RenderGraph, ctx: PassContext): void {
    graph.addPass(new ForwardRenderPass({ renderer: ctx.renderer, name: 'opaque', sort: 'key', camera: this._camera }));
  }
}

class MagentaTrianglePipe implements DrawPipe {
  public readonly modes = DrawModeBit.SHADED;
  public unloads = 0;

  private readonly _geometry = new Geometry({
    attributes: { aPosition: { buffer: [-2, -2, 0, 2, -2, 0, 0, 2, 0], format: 'float32x3' } },
  });

  private readonly _shader = Shader.from({
    gl: {
      vertex: /* glsl */ `#version 300 es
        in vec3 aPosition;
        uniform mat4 uViewProjectionMatrix;
        void main() {
          gl_Position = uViewProjectionMatrix * vec4(aPosition, 1.0);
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
          struct Camera {
            uCameraPosition: vec3<f32>,
            uViewMatrix: mat4x4<f32>,
            uProjectionMatrix: mat4x4<f32>,
            uViewProjectionMatrix: mat4x4<f32>,
          }
          @group(0) @binding(0) var<uniform> camera: Camera;
          @vertex fn mainVertex(@location(0) aPosition: vec3<f32>) -> @builtin(position) vec4<f32> {
            return camera.uViewProjectionMatrix * vec4<f32>(aPosition, 1.0);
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
    resources: {},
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

    this._shader.groups[0] = draw.cameraData.bindGroup;
    session.renderer.encoder.draw({ geometry: this._geometry, shader: this._shader, state: this._state });
  }

  public renderableCount(): number {
    return 0;
  }

  public renderableBounds(): void {}

  public unload(): void {
    this.unloads++;
  }
}

class InitPipe extends MagentaTrianglePipe {
  public readonly calls: string[] = [];
  public renderer: Renderer | null = null;

  public init(renderer: Renderer): void {
    this.calls.push('init');
    this.renderer = renderer;
  }

  public update(): void {
    this.calls.push('update');
  }
}

class NodePipe implements DrawPipe {
  public readonly id = 'nodes';
  public readonly modes = DrawModeBit.SHADED;
  public readonly nodes: Container3D[] = [];

  public hasDraws(): boolean {
    return false;
  }

  public draw(): void {}

  public renderableCount(): number {
    return 0;
  }

  public renderableBounds(): void {}

  public attach(node: Container3D): void {
    this.nodes.push(node);
  }

  public detach(node: Container3D): void {
    this.nodes.splice(this.nodes.indexOf(node), 1);
  }
}

function greenBall(renderPipeId?: string): Mesh3D {
  return new Mesh3D({
    geometry: new SphereGeometry(),
    material: new FlatMaterial({ baseColor: 0x00ff00 }),
    renderPipeId,
  });
}

describe('View3D pipe ids', () => {
  it('hands a node to the pipe its renderPipeId names, at any depth, and takes it back when it leaves', () => {
    const pipe = new NodePipe();
    const view3d = new View3D({ pipes: [pipe] });
    const mesh = new Mesh3D({ renderPipeId: 'nodes' });
    const group = new Container3D({ children: [mesh] });

    view3d.root.addChild(group);

    expect(pipe.nodes).toEqual([mesh]);

    view3d.root.removeChild(group);

    expect(pipe.nodes).toEqual([]);

    view3d.destroy({ children: true });
  });
});

describe('View3D root teardown', () => {
  class CountingPipe extends NodePipe {
    public detaches = 0;

    public override detach(node: Container3D): void {
      this.detaches++;
      super.detach(node);
    }
  }

  it.each([
    [
      'the root, then the view',
      (root: Container3D, view3d: View3D) => {
        root.destroy();
        view3d.destroy();
      },
    ],
    ['the view, flagless', (_root: Container3D, view3d: View3D) => view3d.destroy()],
    ['the view with its children', (_root: Container3D, view3d: View3D) => view3d.destroy({ children: true })],
  ])('gives the root exactly one detach when destroying %s', (_order, destroy) => {
    const pipe = new CountingPipe();
    const root = new Container3D();
    root.renderPipeId = 'nodes';
    const view3d = new View3D({ root, pipes: [pipe] });
    expect(pipe.nodes).toEqual([root]);

    destroy(root, view3d);

    expect(pipe.detaches).toBe(1);
    expect(pipe.nodes).toEqual([]);
  });

  it('takes a mesh root destroyed before its view out of the mesh pipe', () => {
    const root = greenBall();
    const view3d = new View3D({ root });
    expect(view3d._meshPipe.meshes.items).toEqual([root]);

    root.destroy();

    expect(view3d._meshPipe.meshes.items).toEqual([]);
    view3d.destroy();
  });
});

class EmptyablePipe extends NodePipe {
  public empty = true;
  public updates = 0;

  public isEmpty(): boolean {
    return this.empty;
  }

  public update(): void {
    this.updates++;
  }
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`View3D pipes (${preference})`, () => {
    it('draws nothing, background included, while every pipe says it is empty', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-empty-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const pipe = new EmptyablePipe();
        const view3d = new View3D({ width: SIZE, height: SIZE, background: 0xff0000, pipes: [pipe] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);

        const empty = await renderFrame(app);

        expect(pipe.updates, 'an empty view runs no update').toBe(0);

        pipe.empty = false;
        const drawn = await renderFrame(app);

        expect(pipe.updates, 'the view updates its pipes once one has something').toBeGreaterThan(0);
        expect([...drawn.subarray(CENTER, CENTER + 4)], 'the background draws once the pipe has something').not.toEqual(
          [...empty.subarray(CENTER, CENTER + 4)],
        );

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('draws nothing for a mesh whose renderPipeId names no pipe of the view, and warns once', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-missing-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE });
        view3d.camera.position.set(0, 0, 5);
        view3d.root.addChild(greenBall(`missing-${preference}`), greenBall(`missing-${preference}`));
        app.stage.addChild(view3d);

        const missing = await renderFrame(app);

        expect([...missing.subarray(CENTER, CENTER + 4)]).not.toEqual(GREEN);
        expect(
          warn.mock.calls.filter((call) => call.join(' ').includes(`'missing-${preference}'`)),
          'one warning for the id, not one per mesh',
        ).toHaveLength(1);

        view3d.root.addChild(greenBall());
        const drawn = await renderFrame(app);

        expect([...drawn.subarray(CENTER, CENTER + 4)], 'the same ball draws through the mesh pipe').toEqual(GREEN);

        view3d.destroy({ children: true });
      } finally {
        warn.mockRestore();
        app.destroy();
      }
    });

    it('moves a mesh to the pipe its new renderPipeId names, and the next render draws it from there only', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-switch-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const pipe = new NodePipe();
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        const ball = greenBall();
        view3d.camera.position.set(0, 0, 5);
        view3d.root.addChild(ball);
        app.stage.addChild(view3d);

        const before = await renderFrame(app);

        expect([...before.subarray(CENTER, CENTER + 4)]).toEqual(GREEN);

        ball.renderPipeId = 'nodes';

        expect(pipe.nodes).toEqual([ball]);

        const moved = await renderFrame(app);

        expect([...moved.subarray(CENTER, CENTER + 4)], 'the mesh pipe no longer draws it').not.toEqual(GREEN);

        ball.renderPipeId = 'mesh';

        expect(pipe.nodes).toEqual([]);

        const back = await renderFrame(app);

        expect([...back.subarray(CENTER, CENTER + 4)], 'the mesh pipe draws it again').toEqual(GREEN);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('keeps a mesh on another pipe out of the mesh stores while it hides and gains morph targets, then draws it back', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-away-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const pipe = new NodePipe();
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        const ball = greenBall();
        view3d.camera.position.set(0, 0, 5);
        view3d.root.addChild(ball);
        app.stage.addChild(view3d);
        await renderFrame(app);

        ball.renderPipeId = 'nodes';
        ball.visible = false;
        ball.position.x = 0.01;
        await renderFrame(app);

        const sphere = new SphereGeometry();
        ball.geometry = new Geometry3D({
          positions: sphere.positions as Float32Array,
          indices: sphere.indices,
          morphTargets: [{ positions: new Float32Array(sphere.positions.length) }],
        });
        await renderFrame(app);

        const morphed = view3d._meshPipe.morphedMeshes.items;
        expect(morphed, 'only the mesh pipe lists its morphed meshes').not.toContain(ball);
        expect(ball.didRenderableUpdate, 'and nothing queues the mesh while the mesh pipe does not hold it').toBe(
          false,
        );

        ball.renderPipeId = 'mesh';
        const hidden = await renderFrame(app);

        expect(morphed).toContain(ball);
        expect([...hidden.subarray(CENTER, CENTER + 4)], 'it comes back hidden').not.toEqual(GREEN);

        ball.visible = true;
        const shown = await renderFrame(app);

        expect([...shown.subarray(CENTER, CENTER + 4)], 'and draws once shown').toEqual(GREEN);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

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

    it('makes no mesh backend and no shared mesh stores until the view has a mesh', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-late-backend-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [new NodePipe()] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);

        await renderFrame(app);

        expect(view3d._meshPipe.backend).toBeNull();
        expect((app.renderer as WebGLRenderer | WebGPURenderer).renderPipes.view3d.meshShared).toBeNull();

        view3d.root.addChild(greenBall());
        const pixels = await renderFrame(app);

        expect(view3d._meshPipe.backend).not.toBeNull();
        expect((app.renderer as WebGLRenderer | WebGPURenderer).renderPipes.view3d.meshShared).not.toBeNull();
        expect([...pixels.subarray(CENTER, CENTER + 4)]).toEqual(GREEN);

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

    it('inits a pipe added after the first render, before its update, and again after an unload', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-init-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, autoStart: false },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);
        await renderFrame(app);

        const pipe = new InitPipe();
        view3d._pipes.push(pipe);
        const pixels = await renderFrame(app);

        expect([...pixels.subarray(CENTER, CENTER + 4)]).toEqual(MAGENTA);
        expect(pipe.calls).toEqual(['init', 'update']);
        expect(pipe.renderer).toBe(app.renderer);

        view3d.unload();
        await renderFrame(app);

        expect(pipe.calls).toEqual(['init', 'update', 'init', 'update']);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('lets one view at a time draw a pipe that has init, and any number one that has none', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-owner-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, autoStart: false },
      });

      try {
        const shared = new MagentaTrianglePipe();
        const owned = new InitPipe();
        const first = new View3D({ width: SIZE, height: SIZE, pipes: [shared, owned] });
        const second = new View3D({ width: SIZE, height: SIZE, pipes: [shared] });
        app.stage.addChild(first, second);
        await renderFrame(app);

        first.destroy({ children: true });
        second._pipes.push(owned);
        await renderFrame(app);

        expect(
          owned.calls.filter((call) => call === 'init'),
          'a destroyed view no longer holds its pipes',
        ).toHaveLength(2);

        const third = new View3D({ width: SIZE, height: SIZE, pipes: [owned] });
        app.stage.addChild(third);

        expect(() => app.render()).toThrow('another view already draws this one');

        second.destroy({ children: true });
        third.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('draws each camera of a frame from that camera', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-cameras-${preference}`,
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
          pipes: [new MagentaTrianglePipe()],
        });
        view3d.camera.position.set(0, 0, 5);
        view3d.root.addChild(feedCamera);
        app.stage.addChild(view3d);

        const pixels = await renderFrame(app);
        const feedPixels = app.renderer.extract.pixels({ target: feed }).pixels;

        expect([...pixels.subarray(CENTER, CENTER + 4)], 'the view camera faces the triangle').toEqual(MAGENTA);
        expect([...feedPixels.subarray(CENTER, CENTER + 4)], 'the feed camera faces away from it').toEqual([
          0, 0, 0, 0,
        ]);

        view3d.destroy({ children: true });
        feed.destroy(true);
      } finally {
        app.destroy();
      }
    });
  });
}
