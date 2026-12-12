import { getApp, renderFrame } from '@test-utils';
import { BindGroup, Geometry, State, UniformGroup } from 'pixi.js';
import type { RenderBundle, Shader, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe, PipeDrawOptions } from '~/core/DrawPipe';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import type { RenderSession } from '~/core/render-passes/RenderSession';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import type { ShaderBitTemplate } from '~/core/shader/ShaderBitTemplate';
import { ColorCubeTexture } from '~/core/textures/ColorCubeTexture';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { Camera3D } from '~/scene/cameras/Camera3D';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;
const CENTER = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
const MAGENTA = [255, 0, 255, 255];

const triangleBit: ShaderBit = {
  name: 'drawPipeBundlesTriangle',
  attributes: { aPosition: 'float32x3' },
  bindings: { triangle: { uColor: 'vec3<f32>' } },
};

const triangleTemplate: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera', 'triangle'],
  gpu: /* wgsl */ `
    {{header}}
    @vertex fn mainVertex(input: VertexInput) -> VertexOutput {
      var output: VertexOutput;
      output.position = camera.uViewProjectionMatrix * vec4<f32>(input.aPosition, 1.0);
      return output;
    }
    @fragment fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
      return vec4<f32>(triangle.uColor * global.uExposure, 1.0);
    }
  `,
};

class BundledTrianglePipe implements DrawPipe {
  public readonly modes = DrawModeBit.SHADED;
  public readonly uniforms = new UniformGroup({ uColor: { value: new Float32Array([1, 0, 1]), type: 'vec3<f32>' } });
  public records = 0;
  public readonly bundleCalls: (number | undefined)[] = [];
  public drawCacheCalls = 0;

  private readonly _geometry = new Geometry({
    attributes: { aPosition: { buffer: [-2, -2, 0, 2, -2, 0, 0, 2, 0], format: 'float32x3' } },
  });

  private readonly _bindGroup = new BindGroup({ triangle: this.uniforms });
  private readonly _state = new State();
  private readonly _recorded = new Map<number, { bundle: RenderBundle; cameraBindGroup: BindGroup }>();
  private _shader: Shader | null = null;

  constructor() {
    this._state.culling = false;
    this._state.blend = false;
  }

  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE;
  }

  public draw(options: PipeDrawOptions, session: RenderSession): void {
    if (options.passBit !== RenderPassBit.OPAQUE) return;

    const encoder = (session.renderer as WebGPURenderer).encoder;
    const cameraBindGroup = options.cameraData.bindGroup;
    let recorded = this._recorded.get(options.passUid);

    if (!recorded || recorded.cameraBindGroup !== cameraBindGroup || !encoder.isBundleValid(recorded.bundle)) {
      const shader = (this._shader ??= session.renderer.material3d.compileViewShader([triangleBit], triangleTemplate));

      shader.groups[0] = session.globalBindGroup;
      shader.groups[1] = cameraBindGroup;
      shader.groups[2] = this._bindGroup;

      encoder.beginBundle('triangle');
      encoder.draw({ geometry: this._geometry, shader, state: this._state });
      recorded = { bundle: encoder.endBundle(), cameraBindGroup };
      this._recorded.set(options.passUid, recorded);
      this.records++;
    }

    encoder.executeBundle(recorded.bundle);
  }

  public invalidateBundleCaches(passBit?: number): void {
    this.bundleCalls.push(passBit);
    this._recorded.clear();
  }

  public invalidateDrawCaches(): void {
    this.drawCacheCalls++;
    this._recorded.clear();
  }

  public releasePass(passUid: number): void {
    this._recorded.delete(passUid);
  }
}

async function setup(id: string) {
  const app = await getApp<WebGPURenderer>({
    id,
    appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, useBackBuffer: true },
  });
  const pipe = new BundledTrianglePipe();
  const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [pipe] });

  view3d.camera.position.set(0, 0, 5);
  app.stage.addChild(view3d);

  const center = async (): Promise<number[]> => {
    const pixels = await renderFrame(app);

    return [...pixels.subarray(CENTER, CENTER + 4)];
  };

  return { app, pipe, view3d, center };
}

describe("a pipe's own render bundle (webgpu)", () => {
  it('replays from a moved camera and at a new exposure without recording again, and with new uniforms of its own once the pipe uploads them', async () => {
    const { app, pipe, view3d, center } = await setup('draw-pipe-bundles-replay');

    try {
      expect(await center()).toEqual(MAGENTA);
      expect(await center(), 'the replay draws what the recording drew').toEqual(MAGENTA);

      view3d.camera.position.set(40, 0, 5);
      expect(await center(), 'the camera moved off the triangle').not.toEqual(MAGENTA);

      view3d.camera.position.set(0, 0, 5);
      view3d.exposure = 0.5;
      expect(await center(), "the view's exposure reaches the replay").toEqual([128, 0, 128, 255]);

      view3d.exposure = 1;
      pipe.uniforms.uniforms.uColor[1] = 1;
      expect(await center(), 'a replay uploads no uniforms').toEqual(MAGENTA);

      app.renderer.ubo.updateUniformGroup(pipe.uniforms);
      expect(await center(), 'the pipe uploaded its own').toEqual([255, 255, 255, 255]);
      expect(pipe.records, 'one recording drew every frame').toBe(1);

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });

  it('hears when to record again: another cube map or shadow map, the material store made or grown, and one pass that samples a new texture', async () => {
    const { app, pipe, view3d, center } = await setup('draw-pipe-bundles-hooks');

    try {
      await center();

      view3d.environment = { skyColor: 0xffffff, groundColor: 0x000000 };
      await center();
      expect([pipe.bundleCalls.length, pipe.drawCacheCalls], 'a hemisphere binds no texture').toEqual([0, 0]);

      view3d.environment = ColorCubeTexture.from(0xffffff);
      await center();
      expect(pipe.bundleCalls, 'a cube map is a new texture in the global group').toEqual([undefined]);

      const geometry = new CubeGeometry();
      const sun = new DirectionalLight({ castShadow: true });
      const caster = new Mesh3D({ geometry, material: new Material3D(), castShadow: true });

      caster.position.set(30, 0, 0);
      view3d.root.addChild(sun, caster);
      await center();
      expect(pipe.bundleCalls, 'the shadow map is another').toEqual([undefined, undefined]);
      expect(pipe.drawCacheCalls, "the caster's material made the material store").toBe(1);

      for (let i = 0; i < 600; i++) {
        const mesh = new Mesh3D({ geometry, material: new Material3D({ baseColor: i }) });

        mesh.position.set(30, 0, 0);
        view3d.root.addChild(mesh);
      }
      await center();
      expect(pipe.drawCacheCalls, 'the store grew').toBe(2);

      const glass = new Mesh3D({ geometry, material: new Material3D({ transmission: { factor: 1, thickness: 0 } }) });

      glass.position.set(30, 0, 0);
      view3d.root.addChild(glass);
      await center();
      expect(pipe.bundleCalls.at(-1), 'only the glass pass samples the copy of the scene').toBe(
        RenderPassBit.TRANSMISSION,
      );

      const recordsBefore = pipe.records;
      const calls = pipe.bundleCalls.length + pipe.drawCacheCalls;
      const camera = new Camera3D();

      camera.position.set(0, 0, 5);
      view3d.root.addChild(camera);
      view3d.camera = camera;
      expect(await center(), 'the new camera faces the triangle').toEqual(MAGENTA);
      expect(pipe.bundleCalls.length + pipe.drawCacheCalls, 'no hook names a new camera').toBe(calls);
      expect(pipe.records, 'its bind group is another, which the pipe checks itself').toBe(recordsBefore + 1);

      view3d.destroy({ children: true });
    } finally {
      app.destroy();
    }
  });
});
