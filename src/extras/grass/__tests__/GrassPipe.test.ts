import { getApp, renderFrame } from '@test-utils';
import { BufferImageSource, RenderTexture, Texture } from 'pixi.js';
import type { Application, Buffer, Renderer, SCALE_MODE, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { DrawModeBit } from '~/core/DrawPipe';
import type { DrawPipe } from '~/core/DrawPipe';
import { RenderGraphDebugger } from '~/extras/debug/GraphDebugSnapshot';
import { GrassPipe } from '~/extras/grass/GrassPipe';
import type { GrassPipeOptions } from '~/extras/grass/GrassPipe';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { MeshPass } from '~/post-processing/passes/MeshPass';
import { Camera3D } from '~/scene/cameras/Camera3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const SIZE = 64;

const STILL_AIR = { direction: [1, 0, 0] as [number, number, number], strength: 0 };

interface GrassProbe {
  _gpu: {
    _culls: Record<number, { args: Buffer; visibleChunks: Buffer; cullUniforms: Buffer }>;
    _blades: Buffer;
  } | null;
  _gl: { _bladeTexture: Texture; _chunkTexture: Texture } | null;
}

function probe(grass: GrassPipe): GrassProbe {
  return grass as unknown as GrassProbe;
}

function collectStale(renderer: Renderer, stale: Buffer[]): void {
  const saved = renderer.gc.maxUnusedTime;
  renderer.gc.maxUnusedTime = 1000;
  for (const buffer of stale) buffer._gcLastUsed = performance.now() - 100_000;
  renderer.gc.run();
  renderer.gc.maxUnusedTime = saved;
}

function lit(pixels: Uint8Array | Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 16) count++;
  }

  return count;
}

function brightness(pixels: Uint8Array | Uint8ClampedArray): number {
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2];

  return sum / (pixels.length / 4);
}

function grassMaterial(texture?: Texture): Material3D {
  return new Material3D({
    baseColor: 0x40c040,
    baseColorTexture: texture,
    alphaMode: texture ? 'mask' : 'opaque',
    doubleSided: true,
  });
}

function halfBladeTexture(scaleMode: SCALE_MODE = 'nearest'): Texture {
  return new Texture({
    source: new BufferImageSource({
      resource: new Uint8Array([255, 255, 255, 255, 0, 0, 0, 0]),
      width: 2,
      height: 1,
      format: 'rgba8unorm',
      scaleMode,
      alphaMode: 'premultiplied-alpha',
    }),
  });
}

function shadowView(grass: GrassPipe): View3D {
  const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [grass], shadowQuality: 'high' });
  const ground = new Mesh3D({
    geometry: new PlaneGeometry({ width: 30, height: 30 }),
    material: new Material3D({ baseColor: 0xffffff, roughness: 1 }),
    castShadow: false,
  });
  const sun = new DirectionalLight({ intensity: 3, castShadow: true, shadow: { cascades: 2, maxDistance: 20 } });

  ground.rotation.x = -Math.PI / 2;
  sun.position.set(10, 7, 0);
  sun.lookAt({ x: 0, y: 0, z: 0 });
  view3d.root.addChild(ground, sun, new AmbientLight({ intensity: 0.3 }));
  view3d.camera.fov = 20;
  view3d.camera.position.set(-3, 4, 0.001);
  view3d.camera.lookAt({ x: -3, y: 0, z: 0 });

  return view3d;
}

async function drawOnce(
  app: Application,
  grass: GrassPipe,
  build: (grass: GrassPipe) => View3D,
  inspect?: () => void,
): Promise<Uint8Array> {
  const view3d = build(grass);

  app.stage.addChild(view3d);
  const pixels = new Uint8Array(await renderFrame(app));
  inspect?.();
  view3d.destroy({ children: true, geometry: true, material: true });

  return pixels;
}

function fieldView(grass: GrassPipe): View3D {
  const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [grass] });

  view3d.root.addChild(new AmbientLight({ intensity: 1 }));
  view3d.camera.position.set(0, 2, 4);
  view3d.camera.lookAt({ x: 0, y: 0, z: 0 });

  return view3d;
}

function farView(grass: GrassPipe): View3D {
  const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [grass] });

  view3d.root.addChild(new AmbientLight({ intensity: 1 }));
  view3d.camera.fov = 20;
  view3d.camera.position.set(0, 5, 22);
  view3d.camera.lookAt({ x: 0, y: 0, z: 0 });

  return view3d;
}

function field(options: Partial<GrassPipeOptions> = {}): GrassPipe {
  return new GrassPipe({
    material: grassMaterial(),
    size: 4,
    density: 40,
    bladeHeight: 0.5,
    bladeWidth: 0.08,
    wind: STILL_AIR,
    ...options,
  });
}

describe('GrassPipe', () => {
  it("throws for a 'blend' material, and names 'mask'", () => {
    expect(() => new GrassPipe({ material: new Material3D({ alphaMode: 'blend' }) })).toThrow(/'mask'/);
  });
});

for (const preference of ['webgpu', 'webgl'] as const) {
  describe(`GrassPipe (${preference})`, () => {
    const withApp = async (id: string, run: (app: Application<Renderer>) => Promise<void>): Promise<void> => {
      const app = await getApp<Renderer>({
        id: `grass-pipe-${id}-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE, backgroundColor: 0x000000 },
      });

      try {
        await run(app);
      } finally {
        app.destroy();
      }
    };

    it('draws the field in view, and none of it past its draw distance', async () => {
      await withApp('distance', async (app) => {
        const grass = field();
        const view3d = fieldView(grass);

        app.stage.addChild(view3d);

        expect(lit(await renderFrame(app)), 'the blades cover a fifth of the view').toBeGreaterThan(SIZE * SIZE * 0.2);

        grass.drawDistance = 0;

        expect(lit(await renderFrame(app)), 'the one patch is farther than the draw distance').toBe(0);

        view3d.destroy({ children: true });
        grass.material.destroy();
        grass.destroy();
      });
    });

    it('thins a far field and keeps its ground covered', async () => {
      await withApp('thin', async (app) => {
        const far = { size: 8, density: 40, bladeWidth: 0.04 };
        const whole = field({ ...far, thinDistance: Infinity });
        const thinned = field({ ...far, thinDistance: 4 });

        const wholePixels = await drawOnce(app, whole, farView);
        const thinnedPixels = await drawOnce(app, thinned, farView);
        let changed = 0;
        for (let i = 0; i < wholePixels.length; i += 4) {
          if (wholePixels[i + 1] !== thinnedPixels[i + 1]) changed++;
        }

        expect(changed, 'it draws other blades').toBeGreaterThan(SIZE * SIZE * 0.05);
        const cover = lit(thinnedPixels) / lit(wholePixels);

        expect(cover, 'its wider blades cover the same ground').toBeGreaterThan(0.85);
        expect(cover, 'its wider blades cover the same ground').toBeLessThan(1.15);

        for (const grass of [whole, thinned]) {
          grass.material.destroy();
          grass.destroy();
        }
      });
    });

    it('draws each camera of a frame from its own cull', async () => {
      await withApp('cameras', async (app) => {
        const grass = field({ size: 16, density: 30, bladeWidth: 0.12 });
        const feed = RenderTexture.create({ width: SIZE, height: SIZE });
        const feedCamera = new Camera3D({ renderTexture: feed, fov: 30 });
        const view3d = new View3D({
          width: SIZE,
          height: SIZE,
          pipes: [grass],
          passes: [new MeshPass({ name: 'opaque', camera: feedCamera })],
        });

        feedCamera.position.set(6, 3, 0.001);
        feedCamera.lookAt({ x: 6, y: 0, z: 0 });
        view3d.camera.fov = 30;
        view3d.camera.position.set(-6, 3, 0.001);
        view3d.camera.lookAt({ x: -6, y: 0, z: 0 });
        view3d.root.addChild(feedCamera, new AmbientLight({ intensity: 1 }));
        app.stage.addChild(view3d);

        const pixels = await renderFrame(app);
        const feedPixels = app.renderer.extract.pixels({ target: feed }).pixels;

        expect(lit(pixels), 'the view camera sees the blades at -x').toBeGreaterThan(SIZE * SIZE * 0.05);
        expect(lit(feedPixels), 'the feed camera sees the blades at +x').toBeGreaterThan(SIZE * SIZE * 0.05);

        view3d.destroy({ children: true });
        feed.destroy(true);
        grass.material.destroy();
        grass.destroy();
      });
    });

    it('casts its shadow in every cascade of a light, only when it casts shadows', async () => {
      await withApp('shadow', async (app) => {
        const tall = { size: 4, density: 30, bladeHeight: 1, bladeWidth: 0.1 };
        const caster = field({ ...tall, castShadow: true });
        const plain = field({ ...tall });

        let cullStates = 0;
        const shadowed = brightness(
          await drawOnce(
            app,
            caster,
            shadowView,
            () => (cullStates = Object.keys(probe(caster)._gpu?._culls ?? {}).length),
          ),
        );
        const unshadowed = brightness(await drawOnce(app, plain, shadowView));

        expect(shadowed, "the grass's shadow darkens the ground").toBeLessThan(unshadowed * 0.9);

        expect(cullStates, 'on WebGPU, the opaque pass and the two cascades cull apart').toBe(
          preference === 'webgpu' ? 3 : 0,
        );

        for (const grass of [caster, plain]) {
          grass.material.destroy();
          grass.destroy();
        }
      });
    });

    it("cuts a mask material's blades and their shadows", async () => {
      await withApp('mask', async (app) => {
        const texture = halfBladeTexture();
        const tall = { size: 4, density: 30, bladeHeight: 1, bladeWidth: 0.1, castShadow: true };
        const whole = field({ ...tall, material: grassMaterial() });
        const halved = field({ ...tall, material: grassMaterial(texture) });

        const wholeCover = lit(await drawOnce(app, whole, fieldView));
        const halvedCover = lit(await drawOnce(app, halved, fieldView));

        expect(halvedCover, 'the mask cuts each blade').toBeLessThan(wholeCover * 0.8);

        const wholeShadow = brightness(await drawOnce(app, whole, shadowView));
        const halvedShadow = brightness(await drawOnce(app, halved, shadowView));

        expect(halvedShadow, 'the shadow pass cuts the same blades').toBeGreaterThan(wholeShadow * 1.03);

        for (const grass of [whole, halved]) {
          grass.material.destroy();
          grass.destroy();
        }
        texture.destroy(true);
      });
    });

    it('draws the alpha mode its material changes to, as a field made with it', async () => {
      await withApp('alpha-mode', async (app) => {
        const texture = halfBladeTexture();
        const tall = { size: 4, density: 30, bladeHeight: 1, bladeWidth: 0.1 };
        const masked = field({ ...tall, material: grassMaterial(texture) });
        const expected = [...(await drawOnce(app, masked, fieldView))];
        const material = grassMaterial(texture);
        const grass = field({ ...tall, material });
        const view3d = fieldView(grass);

        material.alphaMode = 'opaque';
        app.stage.addChild(view3d);

        expect([...(await renderFrame(app))], 'opaque blades draw their cut half').not.toEqual(expected);

        material.alphaMode = 'mask';

        expect([...(await renderFrame(app))], 'the masked field').toEqual(expected);

        view3d.destroy({ children: true });
        for (const pipe of [masked, grass]) {
          pipe.destroy();
          pipe.material.destroy();
        }
        texture.destroy(true);
      });
    });

    it("draws with its texture's new sampler", async () => {
      await withApp('sampler', async (app) => {
        const tall = { size: 4, density: 30, bladeHeight: 1, bladeWidth: 0.1 };
        const linearTexture = halfBladeTexture('linear');
        const linear = field({ ...tall, material: grassMaterial(linearTexture) });
        const expected = [...(await drawOnce(app, linear, fieldView))];
        const texture = halfBladeTexture();
        const grass = field({ ...tall, material: grassMaterial(texture) });
        const view3d = fieldView(grass);

        app.stage.addChild(view3d);

        expect([...(await renderFrame(app))], 'nearest sampling draws hard edges').not.toEqual(expected);

        texture.source.scaleMode = 'linear';
        texture.source.style.update();

        expect([...(await renderFrame(app))], 'the linear field').toEqual(expected);

        view3d.destroy({ children: true });
        for (const pipe of [linear, grass]) {
          pipe.destroy();
          pipe.material.destroy();
        }
        linearTexture.destroy(true);
        texture.destroy(true);
      });
    });

    it("registers its material's row before the pipes' update in the first frame, so that frame's one store upload carries the row", async () => {
      await withApp('row-before-update', async (app) => {
        const grass = field();
        const rowsAtUpdate: number[] = [];
        const observer: DrawPipe = {
          modes: DrawModeBit.SHADED,
          hasDraws: () => false,
          draw() {},
          update: () => rowsAtUpdate.push(grass.material.materialIndex),
        };
        const view3d = new View3D({ width: SIZE, height: SIZE, pipes: [grass, observer] });

        app.stage.addChild(view3d);
        await renderFrame(app);

        expect(rowsAtUpdate[0], 'registered in init, not in its first draw').toBeGreaterThanOrEqual(0);

        view3d.destroy({ children: true });
        grass.material.destroy();
        grass.destroy();
      });
    });

    it('counts its draw in a debug capture of the frame', async () => {
      await withApp('debug-draws', async (app) => {
        const grass = field();
        const view3d = fieldView(grass);

        app.stage.addChild(view3d);
        await renderFrame(app);

        expect(new RenderGraphDebugger({ view: view3d }).capture()!.summary.drawCallCount, 'one camera, one draw').toBe(
          1,
        );

        grass.drawDistance = 0;
        await renderFrame(app);

        expect(
          new RenderGraphDebugger({ view: view3d }).capture()!.summary.drawCallCount,
          'with no patch in reach WebGL makes no draw, and WebGPU still makes its indirect one',
        ).toBe(preference === 'webgl' ? 0 : 1);

        view3d.destroy({ children: true });
        grass.material.destroy();
        grass.destroy();
      });
    });

    it('frees its GPU memory on unload, and the next frame draws the same picture', async () => {
      await withApp('unload', async (app) => {
        const grass = field();
        const view3d = fieldView(grass);

        app.stage.addChild(view3d);

        const before = new Uint8Array(await renderFrame(app));
        const gpu = probe(grass)._gpu;
        const gl = probe(grass)._gl;
        const gpuBuffers: Buffer[] = gpu
          ? [gpu._blades, ...Object.values(gpu._culls).flatMap((s) => [s.args, s.visibleChunks, s.cullUniforms])]
          : [];
        const glSources: TextureSource[] = gl ? [gl._bladeTexture.source, gl._chunkTexture.source] : [];

        view3d.unload();

        expect(probe(grass)._gpu ?? probe(grass)._gl, 'the grass adaptor went').toBe(null);
        expect(
          [...gpuBuffers, ...glSources].every((resource) => resource.destroyed),
          'its buffers and textures',
        ).toBe(true);
        expect([...(await renderFrame(app))], 'the rebuilt grass').toEqual([...before]);

        view3d.destroy({ children: true });
        grass.destroy();
        grass.destroy();

        expect(grass.material.users.has(grass), 'its material lets go of it').toBe(false);

        grass.material.destroy();
      });
    });
  });
}

describe('GrassPipe (webgpu)', () => {
  it("draws on a device without 'indirect-first-instance', where a mesh throws", async () => {
    const features = GPUSupportedFeatures.prototype;
    const has = Object.getOwnPropertyDescriptor(features, 'has')!;
    const hasFeature = has.value as (this: GPUSupportedFeatures, feature: string) => boolean;

    features.has = function (this: GPUSupportedFeatures, feature: string): boolean {
      return feature !== 'indirect-first-instance' && hasFeature.call(this, feature);
    };

    try {
      const app = await getApp<Renderer>({
        id: 'grass-pipe-no-indirect-first-instance-webgpu',
        appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, backgroundColor: 0x000000 },
      });

      try {
        const grass = field();
        const view3d = fieldView(grass);

        app.stage.addChild(view3d);

        expect(lit(await renderFrame(app)), 'the grass draws').toBeGreaterThan(SIZE * SIZE * 0.2);

        view3d.root.addChild(new Mesh3D({ geometry: new PlaneGeometry(), material: new Material3D() }));

        await expect(renderFrame(app), 'a mesh needs the feature').rejects.toThrow(/indirect-first-instance/);

        view3d.destroy({ children: true, geometry: true, material: true });
        grass.material.destroy();
        grass.destroy();
      } finally {
        app.destroy();
      }
    } finally {
      Object.defineProperty(features, 'has', has);
    }
  });

  it("frees a pass's cull state when the pass goes", async () => {
    const app = await getApp<Renderer>({
      id: 'grass-pipe-release-webgpu',
      appOptions: { preference: 'webgpu', width: SIZE, height: SIZE },
    });

    try {
      const grass = field();
      const feed = RenderTexture.create({ width: SIZE, height: SIZE });
      const feedCamera = new Camera3D({ renderTexture: feed });
      const view3d = fieldView(grass);

      feedCamera.position.set(0, 2, -4);
      feedCamera.lookAt({ x: 0, y: 0, z: 0 });
      view3d.root.addChild(feedCamera);
      view3d.passes = [new MeshPass({ name: 'opaque', camera: feedCamera })];
      app.stage.addChild(view3d);
      await renderFrame(app);

      const states = probe(grass)._gpu!._culls;
      const both = Object.values(states);

      expect(both.length, 'one per pass: the opaque pass and the feed').toBe(2);

      view3d.passes = [];

      expect(Object.keys(states), 'rebuilding the graph releases both passes at once').toEqual([]);
      expect(
        both.every((state) => state.args.destroyed && state.visibleChunks.destroyed),
        'and their buffers',
      ).toBe(true);

      await renderFrame(app);

      expect(Object.keys(states).length, "the new graph's opaque pass culls again").toBe(1);

      view3d.destroy({ children: true });
      feed.destroy(true);
      grass.material.destroy();
      grass.destroy();
    } finally {
      app.destroy();
    }
  });

  it("draws the same field after pixi's GC frees its buffers while its view is hidden", async () => {
    const app = await getApp<Renderer>({
      id: 'grass-pipe-gc-webgpu',
      appOptions: { preference: 'webgpu', width: SIZE, height: SIZE, backgroundColor: 0x000000 },
    });

    try {
      const grass = field();
      const view3d = fieldView(grass);

      app.stage.addChild(view3d);

      const before = [...(await renderFrame(app))];
      const gpu = probe(grass)._gpu!;
      const buffers = [
        gpu._blades,
        ...Object.values(gpu._culls).flatMap((state) => [state.args, state.visibleChunks, state.cullUniforms]),
      ];

      view3d.visible = false;
      app.render();
      collectStale(app.renderer, buffers);

      expect(
        buffers.every((buffer) => !buffer._gpuData[app.renderer.uid]),
        "the sweep freed the grass's GPU buffers",
      ).toBe(true);

      view3d.visible = true;

      expect([...(await renderFrame(app))], 'the field as before').toEqual(before);

      view3d.destroy({ children: true });
      grass.material.destroy();
      grass.destroy();
    } finally {
      app.destroy();
    }
  });
});
