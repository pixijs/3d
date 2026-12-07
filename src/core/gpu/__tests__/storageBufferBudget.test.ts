import { getApp } from '@test-utils';
import { ShaderStage } from 'pixi.js';
import type { Application, Shader, WebGPURenderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import { meshPipeBitsGpu, meshPipeTrailingBitsGpu } from '~/core/gpu/shader/meshPipeBitGpu';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { ShaderDescriptor } from '~/core/shader/ShaderDescriptor';
import { TintEffect } from '~/extras/post-processing/effects/TintEffect';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

import { shiftedShadowTemplate } from '../../../../tests/scenes/helpers/engineTemplateCopy';

const SIZE = 64;

function newApp(id: string): Promise<Application<WebGPURenderer>> {
  return getApp<WebGPURenderer>({
    id,
    appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, backgroundColor: 0x000000, autoStart: false },
  });
}

function vertexStorageBuffers(shader: Shader): number {
  let count = 0;
  for (const entries of shader.gpuProgram.gpuLayout) {
    for (const entry of entries ?? []) {
      if (entry.buffer?.type === 'read-only-storage' && entry.visibility & ShaderStage.VERTEX) count++;
    }
  }

  return count;
}

function storageBuffers(shader: Shader): number {
  return shader.gpuProgram.gpuLayout.flat().filter((entry) => entry?.buffer?.type === 'read-only-storage').length;
}

function meshShaderWithExtraStorage(extra: number): ShaderDescriptor {
  const bit: ShaderBit = {
    name: `storageBudget${extra}`,
    bindings: {
      pipe: Object.fromEntries(
        Array.from({ length: extra }, (_, i) => [`uBudget${i}`, { type: 'storage<f32>', visibility: 'vertex' }]),
      ),
    },
  };

  return new ShaderDescriptor({ bitsGpu: [bit], bitsGl: [], template: shiftedShadowTemplate });
}

describe('WebGPU storage buffer budget', () => {
  it("compiles a mesh shader at the device's storage buffer budget and names one over it before WebGPU sees its layout", async () => {
    const app = await newApp('storage-budget');
    try {
      const view3d = new View3D({ width: SIZE, height: SIZE });
      view3d.camera.position.set(0, 0, 3);
      const mesh = new Mesh3D({
        geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
        material: new FlatMaterial({ baseColor: 0xff0000 }),
      });
      view3d.root.addChild(mesh);
      app.stage.addChild(view3d);
      app.render();

      const { device } = app.renderer.gpu;
      const limit = device.limits.maxStorageBuffersPerShaderStage;
      const engine = vertexStorageBuffers(mesh._passCache[RenderPassBit.OPAQUE].shader);
      const room = limit - engine;
      expect(engine, 'the mesh draw path leaves room to test with').toBeLessThan(limit);

      const material3d = app.renderer.material3d;

      device.pushErrorScope('validation');
      const atBudget = material3d.compileShader(
        meshPipeBitsGpu,
        meshShaderWithExtraStorage(room),
        mesh.material,
        meshPipeTrailingBitsGpu(mesh),
      ).shader;
      expect(vertexStorageBuffers(atBudget)).toBe(limit);
      app.renderer.shader.getProgramData(atBudget.gpuProgram);
      expect((await device.popErrorScope())?.message ?? null, `WebGPU takes a layout of ${limit}`).toBe(null);

      device.pushErrorScope('validation');
      let thrown: unknown = null;
      try {
        material3d.compileShader(
          meshPipeBitsGpu,
          meshShaderWithExtraStorage(room + 1),
          mesh.material,
          meshPipeTrailingBitsGpu(mesh),
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown, `${limit + 1} storage buffers`).toBeInstanceOf(Error);
      const message = (thrown as Error).message;
      for (const part of [
        'FlatMaterial',
        'maxStorageBuffersPerShaderStage',
        `${limit + 1} storage buffers in the vertex stage`,
        `allows ${limit}`,
      ]) {
        expect(message).toContain(part);
      }
      expect((await device.popErrorScope())?.message ?? null, 'no pipeline layout was ever created').toBe(null);

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });

  it('leaves the sky and a fullscreen effect every storage buffer the device has', async () => {
    const app = await newApp('storage-budget-view-shaders');
    try {
      const compileViewShader = vi.spyOn(app.renderer.material3d, 'compileViewShader');
      const sky = { skyColor: 0x88aaff, groundColor: 0x334455 };
      const view3d = new View3D({
        width: SIZE,
        height: SIZE,
        environment: sky,
        background: sky,
        passes: [new TintEffect({ tint: 0xff8800 })],
      });
      view3d.camera.position.set(0, 0, 3);
      const mesh = new Mesh3D({
        geometry: new CubeGeometry({ width: 1, height: 1, depth: 1 }),
        material: new FlatMaterial({ baseColor: 0xff0000 }),
      });
      view3d.root.addChild(mesh);
      app.stage.addChild(view3d);
      app.render();

      const viewShaders = compileViewShader.mock.results.map((result) => result.value as Shader);
      expect(viewShaders.length, 'the sky and the effect each compiled a shader').toBeGreaterThanOrEqual(2);
      expect(viewShaders.map(storageBuffers)).toEqual(viewShaders.map(() => 0));
      expect(storageBuffers(mesh._passCache[RenderPassBit.OPAQUE].shader), 'the mesh shader has them').toBeGreaterThan(
        0,
      );

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });
});
