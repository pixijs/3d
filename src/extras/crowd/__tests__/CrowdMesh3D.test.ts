import { Assets, Ticker } from 'pixi.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import '~/assets/init';
import type { Scene3DSource } from '~/assets/Scene3DSource';
import type { ShaderBit } from '~/core/shader/ShaderBit';
import { bakeCrowd } from '~/extras/crowd/bakeCrowd';
import type { CrowdClips } from '~/extras/crowd/CrowdClips';
import { CrowdMesh3D } from '~/extras/crowd/CrowdMesh3D';

import { model } from '../../../../examples/assets/manifest';

const FOX = model('gltf.Fox');
const SHARED_RIG = 'skinned-shared-rig.glb';
const SHARED_RIG_MESHES = 2;

const tintBit: ShaderBit = {
  name: 'crowdTestTint',
  bindings: { instance: { tint: 'vec4<f32>' } },
  gpu: { fragment: { material: 'albedo *= instance.tint.rgb;' } },
  gl: { fragment: { material: 'albedo *= instance.tint.rgb;' } },
};

let fox: Scene3DSource;
let sharedRig: Scene3DSource;
let clips: CrowdClips;
const made: CrowdMesh3D[] = [];

function createCrowd(size: number, options: Partial<ConstructorParameters<typeof CrowdMesh3D>[0]> = {}): CrowdMesh3D {
  const crowd = new CrowdMesh3D({ clips, size, autoUpdate: false, ...options });
  made.push(crowd);

  return crowd;
}

beforeAll(async () => {
  [fox, sharedRig] = await Promise.all([Assets.load<Scene3DSource>(FOX), Assets.load<Scene3DSource>(SHARED_RIG)]);
  clips = bakeCrowd([{ source: fox, clips: ['Survey', 'Walk', 'Run'] }, { source: sharedRig }]);
});

afterEach(() => {
  for (const crowd of made.splice(0)) crowd.destroy();
});

describe('CrowdMesh3D characters', () => {
  it('takes one slot per mesh of a kind and gives them back on remove', () => {
    const crowd = createCrowd(1 + SHARED_RIG_MESHES);
    const a = crowd.add(fox);
    const b = crowd.add(sharedRig);

    expect(crowd.getSlots(a)).toHaveLength(1);
    expect(crowd.getSlots(b)).toHaveLength(SHARED_RIG_MESHES);
    expect(new Set([...crowd.getSlots(a), ...crowd.getSlots(b)]).size).toBe(1 + SHARED_RIG_MESHES);
    expect(() => crowd.add(fox)).toThrow('this kind takes 1 slots and 0 are free. Raise size.');

    const slot = crowd.getSlots(a)[0];
    crowd.remove(a);
    expect(crowd.getVisibleAt(slot)).toBe(false);
    expect(() => crowd.getSlots(a)).toThrow(`there's no character ${a}`);

    const c = crowd.add(fox);
    expect(c).toBe(a);
    expect(crowd.getSlots(c)).toEqual([slot]);
    expect(crowd.getVisibleAt(slot)).toBe(true);
  });

  it('refuses a source the bake left out, and a clip its kind lacks', () => {
    const crowd = createCrowd(2);
    const id = crowd.add(fox);

    expect(() => crowd.add({ animations: {} } as Scene3DSource)).toThrow('nothing was baked from this source');
    expect(() => crowd.play(id, 'wave')).toThrow('the bake holds no clip "wave" for this kind');
  });

  it('places every slot of a character', () => {
    const crowd = createCrowd(8);
    const id = crowd.add(sharedRig);
    const { data, stride, offset } = crowd.matrices;

    crowd.setTransform(id, 1, 2, 3, Math.PI / 2, 2);

    for (const slot of crowd.getSlots(id)) {
      const e = Array.from(data.subarray(offset + slot * stride, offset + slot * stride + 16));

      expect(e[0]).toBeCloseTo(0);
      expect(e[2]).toBeCloseTo(-2);
      expect(e[5]).toBe(2);
      expect(e[8]).toBeCloseTo(2);
      expect(e.slice(12, 15)).toEqual([1, 2, 3]);
    }
  });
});

describe('CrowdMesh3D clip time', () => {
  it('starts a new character on its first clip at 0, and advances with the clock', () => {
    const crowd = createCrowd(1);
    const id = crowd.add(fox);

    expect(crowd.getClipTime(id)).toBe(0);
    crowd.update({ deltaMS: 250 } as Ticker);
    expect(crowd.getClipTime(id)).toBeCloseTo(0.25);
    crowd.update();
    expect(crowd.time).toBeCloseTo(0.25 + 1 / 60);
  });

  it('loops, scales by speed and starts at an offset', () => {
    const crowd = createCrowd(1);
    const id = crowd.add(fox);
    const walk = fox.animations.Walk.duration;

    crowd.time = 10;
    crowd.play(id, 'Walk', { offset: 0.5, animationSpeed: 2 });
    expect(crowd.getClipTime(id)).toBeCloseTo(walk / 2);

    crowd.time += walk / 2;
    expect(crowd.getClipTime(id)).toBeCloseTo(walk / 2);

    crowd.play(id, 'Walk', { animationSpeed: -1 });
    crowd.time += walk / 4;
    expect(crowd.getClipTime(id)).toBeCloseTo((walk * 3) / 4);
  });

  it('holds the end of a clip that plays once', () => {
    const crowd = createCrowd(1);
    const id = crowd.add(fox);
    const run = fox.animations.Run.duration;

    crowd.play(id, 'Run', { loop: false });
    crowd.time += run * 3;
    expect(crowd.getClipTime(id)).toBeCloseTo(run);

    crowd.play(id, 'Run', { loop: false, animationSpeed: -1 });
    crowd.time += 1;
    expect(crowd.getClipTime(id)).toBe(0);
  });
});

describe('CrowdMesh3D materials and teardown', () => {
  it('copies each material once with the crowd bit and extraBits, and moves their clock', () => {
    const crowd = createCrowd(4, {
      instanceData: { tint: { value: [1, 1, 1, 1], type: 'vec4<f32>' } },
      extraBits: [tintBit],
    });
    const sources = new Set([...clips.kinds.values()].flatMap((kind) => kind.meshes.map((mesh) => mesh.material)));

    expect(crowd.materials).toHaveLength(sources.size);
    for (const material of crowd.materials) {
      expect(sources.has(material)).toBe(false);
      expect(material.extraBits).toContain(tintBit);
      expect(material.textures.crowdClips).toBe(clips.texture);
    }

    crowd.time = 3;
    expect(crowd.materials.every((material) => material.data.crowdClock === 3)).toBe(true);
    expect(() => crowd.setInstanceDataAt(0, 'tint', 1, 0, 0, 1)).not.toThrow();
  });

  it('follows Ticker.shared while autoUpdate is on', () => {
    const crowd = createCrowd(1, { autoUpdate: true });

    Ticker.shared.update(Ticker.shared.lastTime + 100);
    expect(crowd.time).toBeGreaterThan(0);

    crowd.autoUpdate = false;
    const stopped = crowd.time;
    Ticker.shared.update(Ticker.shared.lastTime + 100);
    expect(crowd.time).toBe(stopped);
  });

  it('destroys its material copies and leaves the bake to other crowds', () => {
    const listeners = Ticker.shared.count;
    const crowd = new CrowdMesh3D({ clips, size: 1, autoUpdate: true });
    const [copy] = crowd.materials;

    crowd.destroy({ geometry: true, material: true });

    expect(copy.destroyed).toBe(true);
    expect(clips.getKind(fox).meshes[0].material.destroyed).toBe(false);
    expect(clips.texture.destroyed).toBe(false);
    expect(Ticker.shared.count).toBe(listeners);
  });
});
