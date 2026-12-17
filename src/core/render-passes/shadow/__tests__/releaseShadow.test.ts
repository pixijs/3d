import { getApp, renderFrame } from '@test-utils';
import { Buffer, BufferUsage } from 'pixi.js';
import type { Renderer, WebGLRenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { CameraData } from '~/core/CameraData';
import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe } from '~/core/DrawPipe';
import { ShadowRenderPassGl } from '~/core/gl/ShadowRenderPassGl';
import type { DepthHandle } from '~/core/render-graph/ResourceHandle';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import type { ShadowData } from '~/scene/lights/Light';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

function shadowPass(pipes: DrawPipe[] = []): ShadowRenderPassGl {
  const pass = new ShadowRenderPassGl({
    renderer: { renderPipes: { view3d: null } } as unknown as WebGLRenderer,
    shadowMapHandle: null as unknown as DepthHandle,
  });
  pass.beginFrame(new View3D({ pipes }));

  return pass;
}

describe('ShadowRenderPassBase.releaseShadow', () => {
  it("frees each cascade's realized UBO buffer along with its bind group, which nothing else frees on WebGPU", () => {
    const cameraData = new CameraData();
    cameraData.uniformGroup.buffer = new Buffer({ data: new Float32Array(16), usage: BufferUsage.UNIFORM });
    const light = new DirectionalLight();
    light._gpuShadowData = { cascades: [{ cameraData }] } as unknown as ShadowData;

    shadowPass().releaseShadow(light);

    expect(cameraData.uniformGroup.buffer.destroyed).toBe(true);
    expect(light._gpuShadowData).toBeNull();
  });

  it("calls each of the view's pipes' releasePass with every cascade's uid", () => {
    const released: number[] = [];
    const pipe: DrawPipe = {
      modes: DrawModeBit.DEPTH,
      hasDraws: () => true,
      draw() {},
      releasePass: (uid: number) => released.push(uid),
    };
    const light = new DirectionalLight();
    light._gpuShadowData = {
      cascades: [{ uid: 7, cameraData: new CameraData() }, undefined, { uid: 9, cameraData: new CameraData() }],
    } as unknown as ShadowData;

    shadowPass([pipe, { modes: DrawModeBit.DEPTH, hasDraws: () => true, draw() {} }]).releaseShadow(light);

    expect(released).toEqual([7, 9]);
  });
});

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`a light that drops cascades (${preference})`, () => {
    it('tells the pipes each dropped cascade went and frees its camera buffer, on the next frame', async () => {
      const app = await getApp<Renderer>({
        id: `shadow-cascade-drop-${preference}`,
        appOptions: { preference, width: 64, height: 64 },
      });

      try {
        const drawn = new Set<number>();
        const released: number[] = [];
        const pipe: DrawPipe = {
          modes: DrawModeBit.DEPTH,
          hasDraws: () => false,
          draw: (options) => {
            if (options.passBit === RenderPassBit.SHADOW) drawn.add(options.passUid);
          },
          releasePass: (uid: number) => released.push(uid),
        };
        const view3d = new View3D({ width: 64, height: 64, shadowQuality: 'low', pipes: [pipe] });
        const sun = new DirectionalLight({ castShadow: true, shadow: { cascades: 4, maxDistance: 20 } });
        const caster = new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D(), castShadow: true });

        sun.position.set(5, 8, 3);
        sun.lookAt({ x: 0, y: 0, z: 0 });
        view3d.root.addChild(sun, caster);
        view3d.camera.position.set(0, 0, 5);
        app.stage.addChild(view3d);
        await renderFrame(app);

        const four = [...drawn];
        const buffers = sun._gpuShadowData!.cascades!.map((slot) => slot.cameraData.uniformGroup.buffer);
        expect(four.length, 'each cascade is a pass of its own').toBe(4);

        sun.shadow.cascades = 1;
        drawn.clear();
        await renderFrame(app);

        const dropped = four.filter((uid) => !drawn.has(uid));
        expect(dropped.length).toBe(3);
        expect(new Set(released), 'only the dropped cascades').toEqual(new Set(dropped));
        expect(released.length, 'each once').toBe(3);
        expect(buffers.slice(1).filter((buffer) => buffer && !buffer.destroyed)).toEqual([]);

        view3d.destroy({ children: true, geometry: true, material: true });
      } finally {
        app.destroy();
      }
    });
  });
}
