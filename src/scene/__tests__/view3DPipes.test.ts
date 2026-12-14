import { getApp, renderFrame } from '@test-utils';
import { Geometry, RenderTexture, Shader, State } from 'pixi.js';
import type { Renderer, WebGLRenderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDrawOptions } from '~/core/DrawPipe';
import type { RenderGraph } from '~/core/render-graph/RenderGraph';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { RenderSession } from '~/core/render-passes/RenderSession';
import { ShadedRenderPass } from '~/core/render-passes/ShadedRenderPass';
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
    graph.addPass(new ShadedRenderPass({ renderer: ctx.renderer, name: 'opaque', sort: 'key', camera: this._camera }));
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
    return passBit === this._passBit();
  }

  public draw(options: PipeDrawOptions, session: RenderSession): void {
    if (options.passBit !== this._passBit()) return;

    this._shader.groups[0] = options.cameraData.bindGroup;
    session.renderer.encoder.draw({ geometry: this._geometry, shader: this._shader, state: this._state });
  }

  public unload(): void {
    this.unloads++;
  }

  protected _passBit(): number {
    return RenderPassBit.OPAQUE;
  }
}

class OwnPass extends Pass3D {
  public readonly stage: SceneStage = 'afterOpaque';
  public builds = 0;
  public bit = -1;

  public build(graph: RenderGraph, ctx: PassContext): void {
    const pass = new ShadedRenderPass({ renderer: ctx.renderer, name: 'pipeOwn', sort: 'key' });

    this.builds++;
    this.bit = pass.bit;
    graph.addPass(pass);
  }
}

class OwnPassPipe extends MagentaTrianglePipe {
  public readonly passes: readonly Pass3D[];

  constructor(private readonly _own: OwnPass) {
    super();
    this.passes = [_own];
  }

  protected override _passBit(): number {
    return this._own.bit;
  }
}

class ReleaseOrderPipe extends MagentaTrianglePipe {
  public readonly calls: string[] = [];

  public releasePass(): void {
    this.calls.push('releasePass');
  }

  public override unload(): void {
    this.calls.push('unload');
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

  it('tells only the pipe that holds a node when the node changes, and nothing for a still one', async () => {
    class ChangePipe extends NodePipe {
      public readonly calls: (Container3D | 'update')[] = [];

      public onNodeChanged(node: Container3D): void {
        this.calls.push(node);
      }

      public update(): void {
        this.calls.push('update');
      }
    }

    const app = await getApp<Renderer>({ id: 'view3d-pipes-node-changed', appOptions: { width: SIZE, height: SIZE } });

    try {
      const pipe = new ChangePipe();
      const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
      const mesh = greenBall('nodes');
      const group = new Container3D({ children: [mesh] });
      const other = greenBall();
      const frame = async (): Promise<(Container3D | 'update')[]> => {
        pipe.calls.length = 0;
        await renderFrame(app);

        return pipe.calls;
      };

      view3d.root.addChild(group, other);
      app.stage.addChild(view3d);

      const first = await frame();

      expect(first.at(-1), 'a node that joined is told before the update').toBe('update');
      expect(first).toContain(mesh);
      expect(await frame(), 'a still node brings no call').toEqual(['update']);

      group.position.x = 1;
      other.position.x = 1;
      expect(await frame(), 'a move under a parent, and none for a mesh of the mesh pipe').toEqual([mesh, 'update']);

      mesh.visible = false;
      expect(await frame(), 'hidden').toEqual([mesh, 'update']);

      pipe.calls.length = 0;
      mesh.material = new FlatMaterial();
      expect(pipe.calls, 'a material swap, as it is set').toContain(mesh);

      pipe.calls.length = 0;
      mesh.geometry = new SphereGeometry();
      expect(pipe.calls, 'a geometry swap, as it is set').toContain(mesh);

      view3d.root.removeChild(group);
      pipe.calls.length = 0;
      mesh.visible = true;
      mesh.material = new FlatMaterial();
      expect(pipe.calls, 'a node that left tells nobody').toEqual([]);

      group.destroy({ children: true });
      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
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
    const root = new Container3D({ renderPipeId: 'nodes' });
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

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`View3D pipes (${preference})`, () => {
    it('draws the background of a view with no meshes from its first frame', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-empty-background-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE, background: 0xff0000 });
        app.stage.addChild(view3d);

        const pixels = await renderFrame(app);
        const [r, g, b] = pixels.subarray(CENTER, CENTER + 3);

        expect(r, 'the red sky draws').toBeGreaterThan(100);
        expect(Math.max(g, b)).toBeLessThan(50);
        expect(view3d._meshPipe.adaptor, 'and the mesh pipe still makes nothing').toBeNull();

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

    it('runs the passes its pipes bring, once each, and keeps them when its own passes are replaced', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-own-pass-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const own = new OwnPass();
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [new OwnPassPipe(own), new OwnPassPipe(own)] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);

        let pixels = await renderFrame(app);

        expect([...pixels.subarray(CENTER, CENTER + 4)], 'the pipes draw in their own pass').toEqual(MAGENTA);
        expect(own.builds, 'the pass both pipes share builds once').toBe(1);

        view3d.passes = [];
        pixels = await renderFrame(app);

        expect(view3d.passes, "the pipes' pass isn't in the view's list").toEqual([]);
        expect(own.builds, 'the new graph builds it again').toBe(2);
        expect([...pixels.subarray(CENTER, CENTER + 4)]).toEqual(MAGENTA);

        own.enabled = false;
        pixels = await renderFrame(app);

        expect([...pixels.subarray(CENTER, CENTER + 4)], 'turning it off drops it').not.toEqual(MAGENTA);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('makes no mesh backend, no mesh stores and no material store until the view has a mesh', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-late-backend-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [new NodePipe()] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);

        await renderFrame(app);

        const renderer = app.renderer as WebGLRenderer | WebGPURenderer;
        const mesh3d = renderer.mesh3d as unknown as Record<string, unknown>;

        expect(view3d._meshPipe.adaptor).toBeNull();
        expect(
          [mesh3d._morphStoreBuffer, mesh3d._geometryDataStoreBuffer, mesh3d._batcher],
          "and the renderer's mesh stores aren't made",
        ).toEqual([null, null, null]);
        expect(renderer.material3d._materialStoreBuffer, 'nor its material store').toBeNull();

        view3d.root.addChild(greenBall()).destroy();
        await renderFrame(app);

        expect(view3d._meshPipe.adaptor, 'a mesh that came and went before a frame makes nothing').toBeNull();

        view3d.root.addChild(greenBall());
        const pixels = await renderFrame(app);

        expect(view3d._meshPipe.adaptor).not.toBeNull();
        expect(mesh3d._batcher, "the first mesh makes the renderer's mesh stores").not.toBeNull();
        expect(renderer.material3d._materialStoreBuffer, 'and its material makes the material store').not.toBeNull();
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

    it('tells a pipe each pass went before it unloads the pipe', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-unload-order-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const pipe = new ReleaseOrderPipe();
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);
        await renderFrame(app);

        view3d.unload();

        expect(pipe.calls.length, 'the opaque pass went, then the pipe unloaded').toBeGreaterThanOrEqual(2);
        expect(pipe.calls.indexOf('unload'), 'unload comes last').toBe(pipe.calls.length - 1);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('inits a pipe on its first render, before its update, and again after an unload', async () => {
      const app = await getApp<Renderer>({
        id: `view3d-pipes-init-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, autoStart: false },
      });

      try {
        const pipe = new InitPipe();
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);

        expect(pipe.calls, 'nothing runs before the first render').toEqual([]);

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
        const third = new View3D({ width: SIZE, height: SIZE, pipes: [owned] });
        app.stage.addChild(third);
        await renderFrame(app);

        expect(
          owned.calls.filter((call) => call === 'init'),
          'a destroyed view no longer holds its pipes',
        ).toHaveLength(2);

        const fourth = new View3D({ width: SIZE, height: SIZE, pipes: [owned] });
        app.stage.addChild(fourth);

        expect(() => app.render()).toThrow('another view already draws this one');

        second.destroy({ children: true });
        third.destroy({ children: true });
        fourth.destroy({ children: true });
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
