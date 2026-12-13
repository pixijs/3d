import { getApp } from '@test-utils';
import type { Renderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDrawOptions } from '~/core/DrawPipe';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;

interface RecordingPipe extends DrawPipe {
  drawnModes: Set<number>;
  passesThatCalled: Set<number>;
}

function recordingPipe(modes: number): RecordingPipe {
  const drawnModes = new Set<number>();
  const passesThatCalled = new Set<number>();
  const recordDraw = (options: PipeDrawOptions): void => {
    drawnModes.add(options.mode);
    passesThatCalled.add(options.passBit);
  };

  return {
    modes,
    drawnModes,
    passesThatCalled,
    hasDraws: (passBit) => {
      passesThatCalled.add(passBit);
      return false;
    },
    prepare: recordDraw,
    draw: recordDraw,
    renderableCount: (passBit) => {
      passesThatCalled.add(passBit);
      return 0;
    },
    renderableBounds: (passBit) => {
      passesThatCalled.add(passBit);
    },
  };
}

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`draw pipe modes (${preference})`, () => {
    it('calls a pipe only from the passes whose mode it has', async () => {
      const app = await getApp<Renderer>({
        id: `draw-pipe-modes-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const both = recordingPipe(DrawModeBit.DEPTH | DrawModeBit.SHADED);
        const shadedOnly = recordingPipe(DrawModeBit.SHADED);
        const depthOnly = recordingPipe(DrawModeBit.DEPTH);
        const view3d = new View3D({
          width: SIZE,
          height: SIZE,
          shadowQuality: 'low',
          pipes: [both, shadedOnly, depthOnly],
        });
        const sun = new DirectionalLight({ castShadow: true });
        sun.rotation.set(-1, 0.5, 0);
        view3d.root.addChild(
          new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D(), castShadow: true }),
          sun,
        );
        view3d.camera.position.set(0, 2, 5);
        view3d.camera.lookAt({ x: 0, y: 0, z: 0 });
        app.stage.addChild(view3d);
        app.render();

        expect(both.drawnModes, 'the frame drew a shadow map and a shaded pass').toEqual(
          new Set([DrawModeBit.DEPTH, DrawModeBit.SHADED]),
        );
        expect(both.passesThatCalled.has(RenderPassBit.SHADOW)).toBe(true);
        expect(both.passesThatCalled.has(RenderPassBit.OPAQUE)).toBe(true);

        expect(shadedOnly.drawnModes).toEqual(new Set([DrawModeBit.SHADED]));
        expect(shadedOnly.passesThatCalled.has(RenderPassBit.SHADOW), 'the shadow pass never called it').toBe(false);
        expect(shadedOnly.passesThatCalled.has(RenderPassBit.OPAQUE)).toBe(true);

        expect(depthOnly.drawnModes).toEqual(new Set([DrawModeBit.DEPTH]));
        expect([...depthOnly.passesThatCalled], 'no shaded pass called it').toEqual([RenderPassBit.SHADOW]);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('gives each shadow cascade a passUid of its own, the same in prepare and draw', async () => {
      const app = await getApp<Renderer>({
        id: `draw-pipe-pass-uids-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const prepared: number[] = [];
        const drawn: number[] = [];
        const pipe: DrawPipe = {
          modes: DrawModeBit.DEPTH,
          hasDraws: () => false,
          prepare: (options) => prepared.push(options.passUid),
          draw: (options) => drawn.push(options.passUid),
        };
        const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low', pipes: [pipe] });
        const sun = new DirectionalLight({ castShadow: true, shadow: { cascades: 2 } });
        sun.rotation.set(-1, 0.5, 0);
        view3d.root.addChild(
          new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D(), castShadow: true }),
          sun,
        );
        app.stage.addChild(view3d);
        app.render();

        const cascades = sun._gpuShadowData!.cascades!;
        expect(prepared, 'each cascade is its own pass').toEqual([cascades[0].uid, cascades[1].uid]);
        expect(drawn, 'and draw sees the passUid prepare saw').toEqual(prepared);
        expect(prepared[0]).not.toBe(prepared[1]);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });
  });
}

describe('pre-pass compute encoder', () => {
  it('shares one encoder across passes on WebGPU, submits before draw, and discards on error', async () => {
    const app = await getApp<WebGPURenderer>({
      id: 'draw-pipe-compute-encoder-webgpu',
      appOptions: { preference: 'webgpu', width: SIZE, height: SIZE },
    });

    try {
      const acquired: (GPUCommandEncoder | undefined)[] = [];
      const events: string[] = [];
      let acquire = true;
      let shouldThrow = false;
      const pipe: DrawPipe = {
        modes: DrawModeBit.DEPTH | DrawModeBit.SHADED,
        hasDraws: () => true,
        prepare: (_options, session) => {
          events.push('prepare');
          if (acquire) acquired.push(session.acquireComputeEncoder?.());
          if (shouldThrow) throw new Error('prepare failed');
        },
        draw: () => {
          events.push('draw');
        },
      };
      const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low', pipes: [pipe] });
      const sun = new DirectionalLight({ castShadow: true, shadow: { cascades: 2 } });
      sun.rotation.set(-1, 0.5, 0);
      view3d.root.addChild(
        new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D(), castShadow: true }),
        sun,
      );
      app.stage.addChild(view3d);
      app.render();

      const queue = app.renderer.gpu.device.queue;
      const submitSpy = vi.spyOn(queue, 'submit').mockImplementation((...args) => {
        events.push('submit');
        return GPUQueue.prototype.submit.apply(queue, args);
      });

      acquired.length = 0;
      events.length = 0;
      app.render();
      expect(acquired.length).toBeGreaterThanOrEqual(3);
      expect(acquired[0]).toBeDefined();
      expect(acquired.every((encoder) => encoder === acquired[0])).toBe(true);
      expect(submitSpy).toHaveBeenCalledTimes(2);
      const firstDraw = events.indexOf('draw');
      const firstSubmit = events.indexOf('submit');
      expect(firstSubmit).toBeGreaterThan(0);
      expect(firstSubmit).toBeLessThan(firstDraw);

      submitSpy.mockClear();
      acquired.length = 0;
      acquire = false;
      app.render();
      expect(submitSpy).toHaveBeenCalledTimes(1);

      submitSpy.mockClear();
      acquire = true;
      shouldThrow = true;
      expect(() => app.render()).toThrow('prepare failed');
      expect(submitSpy).toHaveBeenCalledTimes(0);

      shouldThrow = false;
      const brokenEncoder = acquired[0];
      acquired.length = 0;
      app.render();
      expect(acquired[0]).toBeDefined();
      expect(acquired[0]).not.toBe(brokenEncoder);
      expect(submitSpy).toHaveBeenCalledTimes(2);

      submitSpy.mockRestore();
      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });

  it('omits acquireComputeEncoder on WebGL', async () => {
    const app = await getApp<Renderer>({
      id: 'draw-pipe-compute-encoder-webgl',
      appOptions: { preference: 'webgl', width: SIZE, height: SIZE },
    });

    try {
      const acquired: (GPUCommandEncoder | undefined)[] = [];
      const pipe: DrawPipe = {
        modes: DrawModeBit.DEPTH | DrawModeBit.SHADED,
        hasDraws: () => true,
        prepare: (_options, session) => {
          acquired.push(session.acquireComputeEncoder?.());
        },
        draw: () => {},
      };
      const view3d = new View3D({ width: SIZE, height: SIZE, shadowQuality: 'low', pipes: [pipe] });
      const sun = new DirectionalLight({ castShadow: true, shadow: { cascades: 2 } });
      sun.rotation.set(-1, 0.5, 0);
      view3d.root.addChild(
        new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D(), castShadow: true }),
        sun,
      );
      app.stage.addChild(view3d);
      app.render();

      expect(acquired.length).toBeGreaterThanOrEqual(3);
      expect(acquired.every((encoder) => encoder === undefined)).toBe(true);

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });
});
