import { getApp } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDraw } from '~/core/DrawPipe';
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
  const recordDraw = (draw: PipeDraw): void => {
    drawnModes.add(draw.mode);
    passesThatCalled.add(draw.passBit);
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

        expect(both.drawnModes, 'the frame drew a shadow map and a forward pass').toEqual(
          new Set([DrawModeBit.DEPTH, DrawModeBit.SHADED]),
        );
        expect(both.passesThatCalled.has(RenderPassBit.SHADOW)).toBe(true);
        expect(both.passesThatCalled.has(RenderPassBit.OPAQUE)).toBe(true);

        expect(shadedOnly.drawnModes).toEqual(new Set([DrawModeBit.SHADED]));
        expect(shadedOnly.passesThatCalled.has(RenderPassBit.SHADOW), 'the shadow pass never called it').toBe(false);
        expect(shadedOnly.passesThatCalled.has(RenderPassBit.OPAQUE)).toBe(true);

        expect(depthOnly.drawnModes).toEqual(new Set([DrawModeBit.DEPTH]));
        expect([...depthOnly.passesThatCalled], 'no forward pass called it').toEqual([RenderPassBit.SHADOW]);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });

    it('names each shadow cascade as the owner of its draws, the same in prepare and draw', async () => {
      const app = await getApp<Renderer>({
        id: `draw-pipe-owners-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        const prepared: object[] = [];
        const drawn: object[] = [];
        const pipe: DrawPipe = {
          modes: DrawModeBit.DEPTH,
          hasDraws: () => false,
          prepare: (draw) => prepared.push(draw.owner),
          draw: (draw) => drawn.push(draw.owner),
          renderableCount: () => 0,
          renderableBounds: () => {},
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
        expect(prepared, 'each cascade is its own owner').toEqual([cascades[0], cascades[1]]);
        expect(drawn, 'and draw sees the owner prepare saw').toEqual(prepared);
        expect(prepared[0]).not.toBe(prepared[1]);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });
  });
}
