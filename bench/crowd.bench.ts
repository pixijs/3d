/**
 * `crowd`: the `skinned` bench's Foxes, walking from their own points in the clip, drawn two ways. `models` is the
 * engine's default path, as `skinned` measures it: one `Model3D.from` per Fox, each with its own `AnimationPlayer`.
 * `crowd` is one `CrowdMesh3D` over a `bakeCrowd` of the Walk clip, which poses every Fox on the GPU from the baked
 * texture, so the CPU's share of a frame is the crowd's clock and one draw.
 *
 * Judged on `cpu.frame`, as `skinned` is, because the default path's cost is the CPU's: sampling the clip in the
 * update, then world and bone matrices and their upload in the render. `crowd-c4096` is four times the herd on the
 * crowd path, judged against the default path's 1024. The crowd's frames are paced by the GPU's vertex work, so read
 * `gpu.frame` beside `cpu.frame`.
 *
 * Needs the models `benchy assets` downloads.
 */

import { Model3D } from '@pixi/3d';
import type { AnimationPlayer, Scene3DSource } from '@pixi/3d';
import { bakeCrowd, CrowdMesh3D } from '@pixi/3d/extras';
import { frame } from 'benchy';
import { Assets, Ticker } from 'pixi.js';

import { skinnedScene } from './data/skinned.ts';
import type { SkinnedScene } from './data/skinned.ts';
import { applyLook } from './stage.ts';
import type { PixiStage } from './stage.ts';

interface Herd {
  update(step: Ticker): void;
  destroy(): void;
}

function createModels(stage: PixiStage, source: Scene3DSource, data: SkinnedScene): Herd {
  const players: AnimationPlayer[] = [];
  for (let i = 0; i < data.count; i++) {
    const model = Model3D.from(source, { autoUpdate: false });
    model.position.fromArray(data.position, i * 3);
    model.quaternion.fromArray(data.quat, i * 4);
    model.scale.set(data.scale, data.scale, data.scale);
    const state = model.player!.play(data.clip);
    state.time = (data.offset[i] ?? 0) * state.animation.duration;
    players.push(model.player!);
    stage.view.root.addChild(model);
  }
  return {
    update(step) {
      for (const player of players) player.update(step);
    },
    destroy() {},
  };
}

function createCrowd(stage: PixiStage, source: Scene3DSource, data: SkinnedScene): Herd {
  const clips = bakeCrowd([{ source, clips: [data.clip] }]);
  const herd = new CrowdMesh3D({ clips, size: data.count, autoUpdate: false, parent: stage.view.root });
  for (let i = 0; i < data.count; i++) {
    const id = herd.add(source);
    // Each quaternion is a turn about +Y, so its yaw is twice the angle of its (y, w) half.
    const yaw = 2 * Math.atan2(data.quat[i * 4 + 1] ?? 0, data.quat[i * 4 + 3] ?? 1);
    herd.setTransform(id, data.position[i * 3] ?? 0, 0, data.position[i * 3 + 2] ?? 0, yaw, data.scale);
    herd.play(id, data.clip, { offset: data.offset[i] ?? 0 });
  }
  return {
    update(step) {
      herd.update(step);
    },
    destroy() {
      herd.destroy();
      clips.destroy();
    },
  };
}

const PATHS = { models: createModels, crowd: createCrowd };

frame('crowd', {
  variants: {
    'models-c1024': { path: 'models', count: 1024 },
    'crowd-c1024': { path: 'crowd', count: 1024 },
    'crowd-c4096': { path: 'crowd', count: 4096 },
  },
  primary: 'cpu.frame',
  async create(stage: PixiStage, { path, count }) {
    const data = skinnedScene(await stage.asset('Fox'), count);
    applyLook(stage, data.look);
    const source = await Assets.load<Scene3DSource>(data.url);
    const herd = PATHS[path as keyof typeof PATHS](stage, source, data);
    // A ticker of the bench's own, never started: it only carries the step into `update`.
    const step = new Ticker();
    return {
      update(dt) {
        step.deltaMS = dt * 1000;
        herd.update(step);
      },
      destroy() {
        herd.destroy();
        step.destroy();
        // Assets loaded the source and caches its images, so Assets unloads it.
        void Assets.unload(data.url);
      },
    };
  },
});
