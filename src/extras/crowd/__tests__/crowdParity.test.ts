import { getApp, renderFrame } from '@test-utils';
import { Assets } from 'pixi.js';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import '~/assets/init';
import type { Scene3DSource } from '~/assets/Scene3DSource';
import { bakeCrowd } from '~/extras/crowd/bakeCrowd';
import { CrowdMesh3D } from '~/extras/crowd/CrowdMesh3D';
import { AmbientLight } from '~/scene/lights/AmbientLight';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Model3D } from '~/scene/Model3D';
import { View3D } from '~/scene/View3D';

import { model } from '../../../../examples/assets/manifest';

const SIZE = 160;
const BACKENDS = ['webgl', 'webgpu'] as const;
const FPS = 30;
const YAW = 0.9;
const BACKGROUND = 0x00ff00;
const CHANNEL_TOLERANCE_PAST_HALF_FLOAT_ROUNDING = 40;
const MIN_DRAWN_PIXELS = SIZE * SIZE * 0.02;

interface Stage {
  source: Scene3DSource;
  reference: Model3D;
  crowd: CrowdMesh3D;
  id: number;
  findBakedFrame: (clip: string, fraction: number) => { offset: number; seconds: number };
  measurePixelsThatDiffer: () => Promise<number>;
}

function isBackground(pixels: Uint8ClampedArray, i: number): boolean {
  return pixels[i] <= 2 && pixels[i + 1] >= 253 && pixels[i + 2] <= 2;
}

function comparePixels(a: Uint8ClampedArray, b: Uint8ClampedArray): { drawn: number; different: number } {
  let drawn = 0;
  let different = 0;

  for (let i = 0; i < a.length; i += 4) {
    if (isBackground(a, i) && isBackground(b, i)) continue;
    drawn++;
    const diff = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (diff > CHANNEL_TOLERANCE_PAST_HALF_FLOAT_ROUNDING) different++;
  }

  return { drawn, different };
}

async function withStage(
  preference: (typeof BACKENDS)[number],
  url: string,
  run: (stage: Stage) => Promise<void>,
): Promise<void> {
  const app = await getApp<Renderer>({
    id: `crowd-parity-${preference}`,
    assets: url,
    appOptions: { preference, width: SIZE, height: SIZE, resolution: 1, backgroundColor: BACKGROUND },
  });
  const view3d = new View3D({ width: SIZE, height: SIZE, toneMapping: 'none' });
  const source = Assets.get<Scene3DSource>(url);
  const clips = bakeCrowd([{ source, fps: FPS }]);
  const reference = new Model3D({ source, autoUpdate: false });
  const kind = clips.getKind(source);
  const crowd = new CrowdMesh3D({ clips, size: kind.meshes.length, autoUpdate: false });

  try {
    expect(app.renderer.name).toBe(preference);
    app.stage.addChild(view3d);
    view3d.root.addChild(new AmbientLight({ intensity: 0.6 }));
    const key = new DirectionalLight({ intensity: 2 });
    key.rotation.set(-0.8, 0.5, 0);
    view3d.root.addChild(key);
    view3d.camera.position.set(0, 0, 3);

    const { min, max } = reference.getLocalBounds();
    const scale = 1.6 / Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
    const y = -((min.y + max.y) / 2) * scale;
    const id = crowd.add(source);

    reference.scale.set(scale);
    reference.position.set(0, y, 0);
    reference.rotation.y = YAW;
    crowd.setTransform(id, 0, y, 0, YAW, scale);

    await run({
      source,
      reference,
      crowd,
      id,
      findBakedFrame(clip, fraction) {
        const { lastFrame, duration } = kind.clips.get(clip)!;
        const offset = Math.round(fraction * lastFrame) / lastFrame;

        return { offset, seconds: offset * duration };
      },
      async measurePixelsThatDiffer() {
        view3d.root.addChild(reference);
        const expected = await renderFrame(app);

        view3d.root.removeChild(reference);
        view3d.root.addChild(crowd);
        const actual = await renderFrame(app);

        view3d.root.removeChild(crowd);
        const { drawn, different } = comparePixels(expected, actual);
        expect(drawn, 'pixels the character covers').toBeGreaterThan(MIN_DRAWN_PIXELS);

        return different / drawn;
      },
    });
  } finally {
    view3d.destroy({ children: true });
    crowd.destroy();
    reference.destroy({ children: true });
    clips.destroy();
    app.destroy(true);
  }
}

const CASES = [
  { name: 'one mesh (Fox)', url: model('gltf.Fox'), clip: 'Run', at: 0.5 },
  { name: 'a mesh under a rotated node (CesiumMan)', url: model('gltf.CesiumMan'), at: 0.25 },
  { name: 'meshes sharing a skeleton', url: 'skinned-shared-rig.glb', clip: 'wave', at: 0.5 },
  { name: 'many meshes (BrainStem)', url: model('gltf.BrainStem'), at: 0.4 },
];

describe('CrowdMesh3D poses a character as Model3D does', () => {
  for (const preference of BACKENDS) {
    for (const { name, url, clip, at } of CASES) {
      it(`${name} on ${preference}`, async () => {
        await withStage(preference, url, async (stage) => {
          const label = clip ?? Object.keys(stage.source.animations)[0];
          const { offset, seconds } = stage.findBakedFrame(label, at);

          stage.reference.player!.getState(label).gotoAndStop(seconds);
          stage.crowd.play(stage.id, label, { offset, animationSpeed: 0 });
          expect(await stage.measurePixelsThatDiffer()).toBeLessThan(0.02);
        });
      });
    }

    it(`crossfades from the clip it leaves to the clip it plays on ${preference}`, async () => {
      await withStage(preference, model('gltf.Fox'), async (stage) => {
        const { reference, crowd, id } = stage;
        const walk = stage.findBakedFrame('Walk', 0.3);
        const run = stage.findBakedFrame('Run', 0.7);

        crowd.play(id, 'Walk', { offset: walk.offset, animationSpeed: 0 });
        crowd.crossfade(id, 'Run', 1, { offset: run.offset, animationSpeed: 0 });

        reference.player!.getState('Walk').gotoAndStop(walk.seconds);
        expect(await stage.measurePixelsThatDiffer(), 'as the fade starts').toBeLessThan(0.02);

        crowd.time = 1;
        reference.player!.getState('Run').gotoAndStop(run.seconds);
        expect(await stage.measurePixelsThatDiffer(), 'as the fade ends').toBeLessThan(0.02);
      });
    });
  }
});
