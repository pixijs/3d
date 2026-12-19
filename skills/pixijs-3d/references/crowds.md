# Crowds

Use this for hundreds to thousands of animated characters: a herd, an audience, an army. `bakeCrowd` (from `@pixi/3d/extras`) plays a model's clips once at load into a texture of poses, and `CrowdMesh3D` (from `@pixi/3d/extras`) is a `BatchedMesh3D` whose slots pose themselves from it on the GPU. For a few dozen characters, or any that need bones (attachments, head turns), use a `Model3D` each instead (`models-and-animation.md`).

## Quick Start

```ts
import { DirectionalLight, View3D } from '@pixi/3d';
import type { Scene3DSource } from '@pixi/3d';
import { bakeCrowd, CrowdMesh3D, OrbitCamera } from '@pixi/3d/extras';
import { Application, Assets } from 'pixi.js';

const app = new Application();
await app.init({ resizeTo: window, backgroundColor: 0xd8e0ea, antialias: true });
document.body.appendChild(app.canvas);

const view3d = new View3D({ autoResize: true, environment: { skyColor: 0xffffff, groundColor: 0x806040 } });
app.stage.addChild(view3d);
view3d.camera.position.set(0, 12, 22);
new OrbitCamera({ view: view3d, target: { x: 0, y: 0, z: 0 }, enableDamping: true });
new DirectionalLight({ intensity: 2, rotation: { x: -0.9, y: 0.5, z: 0 }, parent: view3d.root });

const fox = await Assets.load<Scene3DSource>(
  'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Models/main/2.0/Fox/glTF-Binary/Fox.glb',
);

// Once, at load: every pose of these clips, 30 a second. Any number of crowds can share it.
const clips = bakeCrowd([{ source: fox, clips: ['Survey', 'Walk', 'Run'] }]);

// size counts slots: one per skinned mesh of a character's kind (the fox has one). Fixed for the crowd's life.
const crowd = new CrowdMesh3D({ clips, size: 2000, cull: 'gpu', parent: view3d.root });

const FOX_SCALE = 1 / 79; // Fox.glb is about 79 units tall
const WALK_SPEED = 1.5; // ground speed of the Walk clip at that scale; this clip walks in place
const foxes: { id: number; x: number; z: number; heading: number }[] = [];

for (let i = 0; i < 2000; i++) {
  const id = crowd.add(fox); // one id per character, however many meshes it has
  // offset is a fraction of the clip: different offsets keep the herd out of step
  crowd.play(id, 'Walk', { offset: (i * 0.618) % 1 });
  foxes.push({ id, x: (i % 50) * 2 - 50, z: Math.floor(i / 50) * 2 - 40, heading: (i % 7) * 0.9 });
}

// The crowd's clock runs on Ticker.shared and moves every clip on the GPU; the CPU doesn't pose the bones.
app.ticker.add((ticker) => {
  const dt = ticker.deltaMS / 1000;

  for (const f of foxes) {
    f.x += Math.sin(f.heading) * WALK_SPEED * dt; // a character faces +z at yaw 0
    f.z += Math.cos(f.heading) * WALK_SPEED * dt;
    if (Math.abs(f.x) > 60 || Math.abs(f.z) > 60) f.heading += Math.PI;
    crowd.setTransform(f.id, f.x, 0, f.z, f.heading, FOX_SCALE); // x, y, z, yaw (radians about y), uniform scale
  }
});
```

The foxes share one geometry and material, so they draw in one call per pass. After `play` or `crossfade`, the CPU advances one clock for the herd instead of posing each fox.

## Clips, crossfades and clip time

```ts
const id = foxes[0].id;
crowd.play(id, 'Run', { animationSpeed: 1.5 }); // switch at once; animationSpeed < 0 plays backwards, 0 holds the pose
crowd.crossfade(id, 'Survey', 0.3); // blend over 0.3 s; the old clip keeps playing as it fades
crowd.crossfade(id, 'Walk', 0.2, { loop: false }); // a one-shot holds its last pose
const seconds = crowd.getClipTime(id); // where it is in its clip, worked out on the CPU (footsteps, events)
foxes.shift(); // stop updating this fox in the ticker
crowd.remove(id); // hides its slots for the next add
```

`play` and `crossfade` throw on a clip the bake didn't include for that kind; `add` throws when the crowd is out of slots (raise `size`).

## Several kinds, multi-mesh characters

```ts
const clips = bakeCrowd([{ source: fox }, { source: worker, clips: ['Idle', 'Walk'], fps: 15 }]);
const town = new CrowdMesh3D({ clips, size: 5000 });
const a = town.add(fox);
const b = town.add(worker); // a worker with body, hair and vest meshes takes 3 slots, still one id
```

Every skinned mesh of a source joins its characters; meshes without a skin are left out. Meshes that share a skeleton and the same transform in the model share their baked clips.

## A tint per character

```ts
import type { ShaderBit } from '@pixi/3d';

const tintBit: ShaderBit = {
  name: 'tint',
  bindings: { instance: { tint: 'vec4<f32>' } },
  gpu: { fragment: { material: 'albedo *= instance.tint.rgb;' } },
  gl: { fragment: { material: 'albedo *= instance.tint.rgb;' } },
};
const crowd = new CrowdMesh3D({
  clips,
  size: 1000,
  instanceData: { tint: { value: [1, 1, 1, 1], type: 'vec4<f32>' } },
  extraBits: [tintBit],
});
const id = crowd.add(fox);
for (const slot of crowd.getSlots(id)) crowd.setInstanceDataAt(slot, 'tint', 1, 0.4, 0.4, 1);
```

`crowd.materials` holds the crowd's own copies of the file's materials (with the crowd's bit and your `extraBits`); edit those, not `fox.materials`, to restyle the crowd.

## Limits and teardown

- No bones to reach: no attachments, no look-at. No root motion extraction: move slots with `setTransform`. Morph target weights and material values in clips don't play.
- Raycasts and pointer events skip crowd characters, as they skip every `BatchedMesh3D` slot.
- `cull: 'gpu'` uses bounds the bake padded to hold every baked pose, so animated limbs aren't culled early.
- Teardown: `crowd.destroy()` (frees its material copies), then `clips.destroy()` once no crowd uses the bake.
