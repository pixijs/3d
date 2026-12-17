import { getApp, readCanvasPixels } from '@test-utils';
import { BindGroup } from 'pixi.js';
import type { Renderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { UINT_EMPTY } from '~/core/textures/DefaultTextures';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { View3D } from '~/scene/View3D';

const WIDTH = 128;
const HEIGHT = 64;
const SLOTS = ['uMeshStoreTexture', 'uRenderInstanceTexture', 'uInstanceStoreTexture'];

/**
 * A batch of one unlit cube at `x`
 * @param x - Where the cube sits
 * @param color - Its unlit colour
 * @returns The batch
 */
function cubeBatch(x: number, color: number): BatchedMesh3D {
  const batched = new BatchedMesh3D({ size: 1 });
  const matrix = new Matrix4();
  matrix.elements[12] = x;
  batched.setMatrixAt(0, matrix);
  batched.setGeometryAt(0, new CubeGeometry());
  batched.setMaterialAt(0, new FlatMaterial({ baseColor: color }));
  batched.setPassesAt(0, RenderPassBit.OPAQUE);
  return batched;
}

describe('WebGL mesh pipe batch slots', () => {
  it('binds each batch without setResource, draws each with its own store, and gives the group back its empties', async () => {
    const app = await getApp<Renderer>({
      id: 'mesh-pipe-batch-slots-webgl',
      appOptions: { preference: 'webgl', width: WIDTH, height: HEIGHT, resolution: 1, backgroundColor: 0x000000 },
    });

    try {
      const view = new View3D({ width: WIDTH, height: HEIGHT });
      view.camera.position.set(0, 0, 6);
      view.camera.lookAt({ x: 0, y: 0, z: 0 });
      view.root.addChild(cubeBatch(-2, 0xff0000));
      view.root.addChild(cubeBatch(2, 0x00ff00));
      app.stage.addChild(view);
      app.render();

      const group = view._meshPipe.adaptor!.bindGroup;
      const slots = SLOTS.map((name) => group.layout![name]);
      const setResource = vi.spyOn(BindGroup.prototype, 'setResource');
      for (let i = 0; i < 3; i++) app.render();
      const batchSlotCalls = setResource.mock.calls.filter(
        ([, index]) => SLOTS.includes(String(index)) || slots.includes(Number(index)),
      ).length;
      setResource.mockRestore();
      expect(batchSlotCalls).toBe(0);

      const [lr, lg] = readCanvasPixels(app.canvas, WIDTH / 2 - 19, HEIGHT / 2, 1, 1);
      const [rr, rg] = readCanvasPixels(app.canvas, WIDTH / 2 + 19, HEIGHT / 2, 1, 1);
      expect({ left: [lr > 200, lg < 50], right: [rr < 50, rg > 200] }).toEqual({
        left: [true, true],
        right: [true, true],
      });

      for (const slot of slots) {
        expect(group.resources[slot], `slot ${slot}`).toBe(UINT_EMPTY.source);
      }
      expect(UINT_EMPTY.source.listeners('change').length).toBeGreaterThan(0);
    } finally {
      app.destroy(true);
    }
  });
});
