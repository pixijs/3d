import { expectCleanRender, getApp, renderFrame } from '@test-utils';
import type { Renderer, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DepthPyramid, DrawPipe } from '~/core/DrawPipe';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;

const SAMPLE_PYRAMID_WGSL = /* wgsl */ `
@group(0) @binding(0) var pyramid: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> outDepth: array<f32>;

@compute @workgroup_size(1)
fn main() {
  let size0 = textureDimensions(pyramid, 0);
  outDepth[0] = textureLoad(pyramid, size0 / 2u, 0).x;
  outDepth[1] = textureLoad(pyramid, vec2<u32>(0u, 0u), 0).x;
  let lastLevel = textureNumLevels(pyramid) - 1u;
  outDepth[2] = textureLoad(pyramid, vec2<u32>(0u, 0u), lastLevel).x;
}
`;

interface PyramidEntriesProbe {
  _entries: Record<number, { pyramid: GPUTexture; valid: boolean } | undefined>;
}

function pyramidEntries(renderer: WebGPURenderer): Record<number, { pyramid: GPUTexture; valid: boolean } | undefined> {
  return (renderer.depthPyramid3d as unknown as PyramidEntriesProbe)._entries;
}

describe('DepthPyramidSystemGpu and two-phase opaque pass', () => {
  it('stays single-phase and allocates no pyramid when no pipe opts in', async () => {
    const app = await getApp<WebGPURenderer>({
      id: 'depth-pyramid-opt-out',
      appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, antialias: false, autoStart: false },
    });

    try {
      const seenPhases: (string | undefined)[] = [];
      const seenPyramids: (DepthPyramid | null | undefined)[] = [];
      const pipe: DrawPipe = {
        modes: DrawModeBit.SHADED,
        hasDraws: (passBit) => passBit === RenderPassBit.OPAQUE,
        prepare: (options) => {
          if (options.passBit !== RenderPassBit.OPAQUE) return;
          seenPhases.push(options.phase);
          seenPyramids.push(options.depthPyramid);
        },
        draw: () => {},
      };
      const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
      view3d.root.addChild(new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D() }));
      view3d.camera.position.set(0, 0, 4);
      app.stage.addChild(view3d);

      app.render();
      app.render();

      expect(seenPhases).toEqual([undefined, undefined]);
      expect(seenPyramids).toEqual([null, null]);
      expect(Object.keys(pyramidEntries(app.renderer))).toEqual([]);

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });

  for (const config of [
    { label: '1x single-sample', antialias: false, composite: true },
    { label: '4x MSAA composite', antialias: true, composite: true },
  ]) {
    it(`builds real Phase 1 scene depth into the pyramid (${config.label})`, async () => {
      const app = await getApp<WebGPURenderer>({
        id: `depth-pyramid-readback-${config.antialias ? 'msaa' : '1x'}`,
        appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, antialias: config.antialias, autoStart: false },
      });

      try {
        const device = app.renderer.gpu.device;
        const pipeline = device.createComputePipeline({
          layout: 'auto',
          compute: { module: device.createShaderModule({ code: SAMPLE_PYRAMID_WGSL }), entryPoint: 'main' },
        });
        const outBuffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        });
        const readBuffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        });

        const calls: string[] = [];
        let sampleThisFrame = false;
        let pyramidInfo: { width: number; height: number; levels: number; near: number; ortho: boolean } | null = null;

        const pipe: DrawPipe = {
          modes: DrawModeBit.SHADED,
          hasDraws: (passBit) => passBit === RenderPassBit.OPAQUE,
          usesDepthPyramid: (options) => options.passBit === RenderPassBit.OPAQUE,
          prepare: (options, session) => {
            if (options.passBit !== RenderPassBit.OPAQUE) return;
            calls.push(`prepare:${options.phase}:${options.depthPyramid ? 'pyr' : 'null'}`);
            if (options.phase !== 'late' || !options.depthPyramid || !sampleThisFrame) return;
            sampleThisFrame = false;
            pyramidInfo = {
              width: options.depthPyramid.width,
              height: options.depthPyramid.height,
              levels: options.depthPyramid.mipLevelCount,
              near: options.depthPyramid.near,
              ortho: options.depthPyramid.isOrthographic,
            };
            const bindGroup = device.createBindGroup({
              layout: pipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: options.depthPyramid.view },
                { binding: 1, resource: { buffer: outBuffer } },
              ],
            });
            const encoder = (session.renderer as WebGPURenderer).encoder.commandEncoder;
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            pass.dispatchWorkgroups(1);
            pass.end();
            encoder.copyBufferToBuffer(outBuffer, 0, readBuffer, 0, 16);
          },
          draw: (options) => {
            if (options.passBit !== RenderPassBit.OPAQUE) return;
            calls.push(`draw:${options.phase}:${options.depthPyramid ? 'pyr' : 'null'}`);
          },
        };

        const view3d = new View3D({ width: SIZE, height: SIZE, composite: config.composite, pipes: [pipe] });
        const cube = new Mesh3D({
          geometry: new CubeGeometry({ width: 1.4, height: 1.4, depth: 1.4 }),
          material: new Material3D({ baseColor: 0x2288ff }),
        });

        view3d.root.addChild(cube, new AmbientLight({ intensity: 1 }));
        view3d.camera.position.set(0, 0, 4);
        view3d.camera.lookAt({ x: 0, y: 0, z: 0 });
        app.stage.addChild(view3d);

        app.render();
        expect(calls).toEqual(['prepare:early:null', 'draw:early:null']);

        calls.length = 0;
        sampleThisFrame = true;
        const pixels = await renderFrame(app);
        expect(calls).toEqual(['prepare:early:pyr', 'draw:early:pyr', 'prepare:late:pyr', 'draw:late:pyr']);

        const centerIdx = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
        expect(pixels[centerIdx + 2], 'Phase 1 blue cube colour survives the render pass reopen').toBeGreaterThan(80);

        await readBuffer.mapAsync(GPUMapMode.READ);
        const depths = new Float32Array(readBuffer.getMappedRange().slice(0));
        readBuffer.unmap();

        const { near, far } = view3d.camera;
        const expectedFrontDepth = (far / (far - near)) * (1 - near / (4 - 0.7));

        expect(pyramidInfo).toEqual({ width: 32, height: 32, levels: 4, near, ortho: false });
        expect(depths[0], 'center texel covered by the Phase 1 cube matches its front-face depth').toBeCloseTo(
          expectedFrontDepth,
          3,
        );
        expect(depths[1], 'corner texel with no geometry stays at far plane 1.0').toBeCloseTo(1, 4);
        expect(depths[2], 'coarsest mip keeps the farthest depth (1.0)').toBeCloseTo(1, 4);

        outBuffer.destroy();
        readBuffer.destroy();
        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });
  }

  it('invalidates on opt-out and resize, and releases and rebuilds across unload and destroy', async () => {
    const app = await getApp<WebGPURenderer>({
      id: 'depth-pyramid-lifecycle',
      appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, antialias: false, autoStart: false },
    });

    try {
      let enabled = true;
      const earlyHadPyramid: boolean[] = [];
      const pipe: DrawPipe = {
        modes: DrawModeBit.SHADED,
        hasDraws: (passBit) => passBit === RenderPassBit.OPAQUE,
        usesDepthPyramid: (options) => enabled && options.passBit === RenderPassBit.OPAQUE,
        prepare: (options) => {
          if (options.passBit === RenderPassBit.OPAQUE && options.phase === 'early') {
            earlyHadPyramid.push(options.depthPyramid !== null);
          }
        },
        draw: () => {},
      };
      const view3d = new View3D({ width: SIZE, height: SIZE, composite: true, pipes: [pipe] });
      view3d.root.addChild(new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D() }));
      view3d.camera.position.set(0, 0, 4);
      app.stage.addChild(view3d);

      app.render();
      app.render();
      expect(earlyHadPyramid).toEqual([false, true]);
      expect(Object.keys(pyramidEntries(app.renderer)).length).toBe(1);

      enabled = false;
      app.render();
      enabled = true;
      earlyHadPyramid.length = 0;
      app.render();
      app.render();
      expect(earlyHadPyramid, 'opting out invalidates the pyramid so re-enabling starts fresh').toEqual([false, true]);

      app.renderer.resize(SIZE * 2, SIZE * 2);
      view3d.width = SIZE * 2;
      view3d.height = SIZE * 2;
      earlyHadPyramid.length = 0;
      await expectCleanRender(app);
      await expectCleanRender(app);
      expect(earlyHadPyramid, 'resizing invalidates the previous-size pyramid').toEqual([false, true]);

      view3d.unload();
      expect(Object.keys(pyramidEntries(app.renderer)), 'unload frees the pyramid entry').toEqual([]);

      earlyHadPyramid.length = 0;
      await expectCleanRender(app);
      await expectCleanRender(app);
      expect(earlyHadPyramid, 'next renders after unload rebuild cleanly').toEqual([false, true]);
      expect(Object.keys(pyramidEntries(app.renderer)).length).toBe(1);

      view3d.destroy({ children: true });
      expect(Object.keys(pyramidEntries(app.renderer)), 'destroy frees the pyramid entry').toEqual([]);
    } finally {
      app.destroy();
    }
  });

  it('ignores usesDepthPyramid on WebGL', async () => {
    const app = await getApp<Renderer>({
      id: 'depth-pyramid-webgl',
      appOptions: { preference: 'webgl', width: SIZE, height: SIZE, autoStart: false },
    });

    try {
      const seen: (string | undefined)[] = [];
      const pipe: DrawPipe = {
        modes: DrawModeBit.SHADED,
        hasDraws: (passBit) => passBit === RenderPassBit.OPAQUE,
        usesDepthPyramid: () => true,
        prepare: (options) => {
          if (options.passBit === RenderPassBit.OPAQUE) seen.push(options.phase);
        },
        draw: (options) => {
          if (options.passBit === RenderPassBit.OPAQUE) seen.push(options.phase);
        },
      };
      const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });
      view3d.root.addChild(new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D() }));
      view3d.camera.position.set(0, 0, 4);
      app.stage.addChild(view3d);

      app.render();
      app.render();

      expect(seen).toEqual([undefined, undefined, undefined, undefined]);

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });
});
