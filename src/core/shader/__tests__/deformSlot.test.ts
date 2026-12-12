import { getApp, renderFrame } from '@test-utils';
import type { Renderer, Shader } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { Geometry3D } from '~/geometry/Geometry3D';
import { Material3D } from '~/materials/pbr/Material3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { Skeleton } from '~/scene/Skeleton';
import { View3D } from '~/scene/View3D';

const SIZE = 16;

const probeBit: ShaderBit = {
  name: 'deformOrderProbe',
  gpu: { vertex: { beforeTransform: 'let deformOrderProbe = position.x;' } },
  gl: { vertex: { beforeTransform: 'float deformOrderProbe = position.x;' } },
};

function vertexMain(shader: Shader): string {
  const source = shader.gpuProgram ? shader.gpuProgram.vertex!.source : shader.glProgram.vertex!;

  return source.slice(source.search(/fn mainVertex|void main/));
}

describe('deform slot', () => {
  it.each(['webgl', 'webgpu'] as const)(
    "runs a mesh's morph and skinning after the material's attribute reads and before its vertex bits on %s",
    async (preference) => {
      const app = await getApp<Renderer>({
        id: `deform-slot-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });
      const view3d = new View3D({ width: SIZE, height: SIZE });
      const skeleton = new Skeleton({
        parent: new Int16Array([-1]),
        joints: new Int16Array([0]),
        inverseBindMatrices: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      });
      const geometry = new Geometry3D({
        positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint16Array([0, 1, 2]),
        joints: new Uint8Array(12),
        weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
        morphTargets: [{ positions: new Float32Array(9) }],
      });
      const mesh = new Mesh3D({
        geometry,
        material: new Material3D({ extraBits: [probeBit] }),
        skeleton,
        weights: new Float32Array([0.5]),
      });

      try {
        app.stage.addChild(view3d);
        view3d.root.addChild(mesh);
        view3d.camera.position.set(0, 0, 3);
        await renderFrame(app);

        const main = vertexMain(mesh._passCache[RenderPassBit.OPAQUE].shader);
        const order = [
          /aPosition/,
          /aNormal/,
          /morphedPosition/,
          /skinRow/,
          /deformOrderProbe/,
          /modelMatrix \* position/,
        ];

        const at = order.map((pattern) => main.search(pattern));
        expect(
          at.every((index) => index >= 0),
          `${order.join(', ')} are all in ${main}`,
        ).toBe(true);
        expect(at).toEqual([...at].sort((a, b) => a - b));
      } finally {
        view3d.destroy({ children: true, geometry: true, material: true });
        skeleton.destroy();
        app.destroy(true);
      }
    },
  );
});
