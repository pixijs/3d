import { Assets } from 'pixi.js';
import { beforeAll, describe, expect, it } from 'vitest';

import '~/assets/init';
import type { Scene3DSource } from '~/assets/Scene3DSource';
import { bakeCrowd } from '~/extras/crowd/bakeCrowd';
import { getAttributeData } from '~/geometry/utils/getAttributeData';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { Mesh3D } from '~/scene/Mesh3D';
import { Model3D } from '~/scene/Model3D';

import { model } from '../../../../examples/assets/manifest';

const FOX_CLIPS = ['Survey', 'Walk', 'Run'];
const FOX_JOINTS = 24;

let fox: Scene3DSource;
let sharedRig: Scene3DSource;
let box: Scene3DSource;

beforeAll(async () => {
  [fox, sharedRig, box] = await Promise.all([
    Assets.load<Scene3DSource>(model('gltf.Fox')),
    Assets.load<Scene3DSource>('skinned-shared-rig.glb'),
    Assets.load<Scene3DSource>(model('gltf.Box')),
  ]);
});

function countFrames(source: Scene3DSource, label: string, fps: number): number {
  return Math.round(source.animations[label].duration * fps) + 1;
}

describe('bakeCrowd', () => {
  it('lays each clip out as a block of frames by three rows per joint', () => {
    const clips = bakeCrowd([{ source: fox, clips: FOX_CLIPS, fps: 20 }]);
    const kind = clips.getKind(fox);
    const frames = FOX_CLIPS.map((label) => countFrames(fox, label, 20));

    expect(clips.texture.source.format).toBe('rgba16float');
    expect(clips.texture.source.width).toBe(frames[0] + frames[1] + frames[2]);
    expect(clips.texture.source.height).toBe(FOX_JOINTS * 3);
    expect([...kind.clips.keys()]).toEqual(FOX_CLIPS);
    expect([...kind.clips.values()]).toEqual(
      FOX_CLIPS.map((label, i) => ({
        blocks: [{ x: frames.slice(0, i).reduce((sum, n) => sum + n, 0), y: 0 }],
        lastFrame: frames[i] - 1,
        duration: Math.fround(fox.animations[label].duration),
      })),
    );
    clips.destroy();
  });

  it('starts a new shelf when a row of clips would pass 4096 frames, and refuses a clip longer than that', () => {
    const fps = Math.floor(4000 / fox.animations.Survey.duration);
    const clips = bakeCrowd([{ source: fox, clips: ['Survey', 'Walk'], fps }]);

    expect(clips.getKind(fox).clips.get('Walk')!.blocks).toEqual([{ x: 0, y: FOX_JOINTS * 3 }]);
    expect(clips.texture.source.height).toBe(FOX_JOINTS * 6);
    clips.destroy();

    expect(() => bakeCrowd([{ source: fox, clips: ['Survey'], fps: fps * 2 }])).toThrow('Lower fps.');
  });

  it('bakes meshes that share a skeleton in one place once', () => {
    const clips = bakeCrowd([{ source: sharedRig }]);
    const kind = clips.getKind(sharedRig);

    expect(kind.meshes.length).toBeGreaterThan(1);
    for (const clip of kind.clips.values()) expect(clip.blocks).toHaveLength(1);
    expect(kind.meshes.every((mesh) => mesh.rig === 0)).toBe(true);
    clips.destroy();
  });

  it('names what a kind lacks', () => {
    expect(() => bakeCrowd([{ source: fox, clips: ['Swim'] }])).toThrow('the source has no animation "Swim"');
    expect(() => bakeCrowd([{ source: box }])).toThrow('the source has no skinned mesh');
  });

  it('gives each mesh bounds that hold it in every baked pose', () => {
    const fps = 10;
    const clips = bakeCrowd([{ source: fox, fps }]);
    const bounds = clips.getKind(fox).meshes[0].geometry.bounds3D;
    const posed = new Model3D({ source: fox, autoUpdate: false });
    let mesh!: Mesh3D;
    posed.traverse((node) => {
      if (node instanceof Mesh3D && node.skeleton) mesh = node;
    });
    const positions = getAttributeData(mesh.geometry, 'aPosition', 3);
    const joints = getAttributeData(mesh.geometry, 'aJoints', 4);
    const weights = getAttributeData(mesh.geometry, 'aWeights', 4);
    const place = new Matrix4();
    let outside = 0;

    for (const label of Object.keys(fox.animations)) {
      const state = posed.player!.getState(label);
      const frames = countFrames(fox, label, fps);

      for (let frame = 0; frame < frames; frame++) {
        state.gotoAndStop((frame / (frames - 1)) * state.animation.duration);
        mesh.skeleton!.updateWorld();
        mesh.getGlobalTransform(place);
        const w = mesh.skeleton!.worldMatrix;
        const e = place.elements;

        for (let v = 0; v < positions.length / 3; v++) {
          const skinned = [0, 0, 0];
          for (let k = 0; k < 4; k++) {
            const o = joints[v * 4 + k] * 12;
            const weight = weights[v * 4 + k];
            for (let r = 0; r < 3; r++) {
              skinned[r] +=
                weight *
                (w[o + r * 4] * positions[v * 3] +
                  w[o + r * 4 + 1] * positions[v * 3 + 1] +
                  w[o + r * 4 + 2] * positions[v * 3 + 2] +
                  w[o + r * 4 + 3]);
            }
          }
          const [x, y, z] = [0, 1, 2].map(
            (r) => e[r] * skinned[0] + e[4 + r] * skinned[1] + e[8 + r] * skinned[2] + e[12 + r],
          );
          const inside =
            x >= bounds.min.x - 1e-3 &&
            x <= bounds.max.x + 1e-3 &&
            y >= bounds.min.y - 1e-3 &&
            y <= bounds.max.y + 1e-3 &&
            z >= bounds.min.z - 1e-3 &&
            z <= bounds.max.z + 1e-3;
          if (!inside) outside++;
        }
      }
    }

    expect(outside).toBe(0);
    posed.destroy({ children: true });
    clips.destroy();
  });
});
