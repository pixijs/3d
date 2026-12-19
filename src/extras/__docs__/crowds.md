---
title: Crowds
description: Hundreds to thousands of animated characters in a few draw calls with bakeCrowd and CrowdMesh3D, each playing its own clip.
category: animation
---

# Crowds

A {@link Model3D} per character gives each one its own skeleton and player, and the CPU poses every bone of every character each frame. That's fine for a few dozen. For a stadium, a herd or an army, {@link CrowdMesh3D} from `@pixi/3d/extras` poses characters on the GPU from clips baked once at load, so thousands play their own clips for a few draw calls and almost no CPU time.

## Baking the clips

{@link bakeCrowd} plays each clip of a loaded model and stores every bone's pose, many times a second, in one texture. Run it once, after loading:

```ts
import type { Scene3DSource } from '@pixi/3d';
import { bakeCrowd, CrowdMesh3D } from '@pixi/3d/extras';
import { Assets } from 'pixi.js';

const fox = await Assets.load<Scene3DSource>('fox.glb');
const clips = bakeCrowd([{ source: fox, clips: ['Survey', 'Walk', 'Run'] }]);
```

Each entry is one kind of character. Leave out `clips` to bake every animation in the file. A clip plays back as the model's {@link AnimationPlayer} would play it, sampled at {@link CrowdKindOptions#fps | fps} poses a second, and the GPU blends the two poses either side of each character's time. Several crowds can share one bake.

Every skinned mesh in the file becomes part of each character, so a character made of a body, hair and clothes stays one character. Meshes without a skin are left out, and only the bones animate: a clip's morph target weights and material values don't play.

## Adding characters

A crowd is a {@link BatchedMesh3D}, so its `size` is a number of slots, fixed when you make it. A character takes one slot per skinned mesh of its kind, so a fox takes one:

```ts
const crowd = new CrowdMesh3D({ clips, size: 2000, cull: 'gpu', parent: view3d.root });

const id = crowd.add(fox);

crowd.setTransform(id, 4, 0, -2, Math.PI / 2, 0.01);
```

{@link CrowdMesh3D#add | add} returns an id for the character, which every other call takes. It starts at the crowd's origin, playing the first baked clip. {@link CrowdMesh3D#setTransform | setTransform} places it: a position relative to the crowd, a turn about the vertical axis in radians, and a scale. For an in-place walk, call it every frame to move the character across the floor. {@link CrowdMesh3D#remove | remove} hides the character's slots for the next `add` to reuse.

Culling tests each slot against bounds that cover all the mesh's baked poses, not just its current pose.

## Playing clips

{@link CrowdMesh3D#play | play} switches a character's clip at once. {@link CrowdMesh3D#crossfade | crossfade} blends into it over a number of seconds, with the old clip still playing as it fades:

```ts
crowd.play(id, 'Walk', { animationSpeed: 1.2, offset: Math.random() });
crowd.crossfade(id, 'Run', 0.3);
crowd.crossfade(id, 'Survey', 0.5, { loop: false });
```

An `offset` starts the clip part way through, as a fraction of its length. Give each character a different one, or the whole crowd steps in time.

Each call writes a few numbers to the character's slots. After that the CPU updates one clock per crowd, not one player per character. The clock runs on `Ticker.shared` by default; turn off {@link CrowdMesh3DOptions#autoUpdate | autoUpdate} to drive it from your own loop with {@link CrowdMesh3D#update | update}. For gameplay that depends on where a character is in its clip, such as a footstep sound, {@link CrowdMesh3D#getClipTime | getClipTime} works it out without asking the GPU.

## Several kinds of character

Pass every kind to one bake, and one crowd holds them all:

```ts
const worker = await Assets.load<Scene3DSource>('worker.glb');
const mixed = bakeCrowd([{ source: fox }, { source: worker, fps: 15 }]);
const town = new CrowdMesh3D({ clips: mixed, size: 5000 });

town.add(fox);
town.add(worker);
```

The crowd batches its slots as any `BatchedMesh3D` does, so a mixed crowd still takes a few draw calls rather than one per character.

## A look per character

There's no `tint` per character as on a 2D sprite: every character of a kind draws with the crowd's one copy of each material. Give the crowd an `instanceData` field and a shader bit that reads it, then write the field to the character's {@link CrowdMesh3D#getSlots | slots}:

```ts
const crowd = new CrowdMesh3D({
  clips,
  size: 2000,
  instanceData: { tint: { value: [1, 1, 1, 1], type: 'vec4<f32>' } },
  extraBits: [tintBit],
});

const id = crowd.add(fox);
for (const slot of crowd.getSlots(id)) crowd.setInstanceDataAt(slot, 'tint', 1, 0.4, 0.4, 1);
```

`tintBit` multiplies the colour by `instance.tint`, as the bit in {@link BatchedMesh3DOptions#instanceData | instanceData} does. To change how every character looks, write to the crowd's {@link CrowdMesh3D#materials | materials}, its own copies of the file's materials. Changing the file's materials doesn't reach them.

## What a crowd can't do

A crowd character has no bones you can reach, so you can't attach a sword to a hand or turn a head toward the pointer. The crowd doesn't extract root motion. Any movement baked into a clip plays within the slot without moving the slot itself. Raycasts and pointer events skip crowd characters, as they skip every batch slot. For a hero that needs any of these, use a `Model3D` beside the crowd, as [Animation](../../animation/__docs__/animation.md#skinned-meshes) shows.

## Cleaning up

Destroy each crowd, then the bake once no crowd uses it:

```ts
crowd.destroy();
clips.destroy();
```

A crowd destroys its own copies of the materials, but not the file's. Destroying the bake frees its texture and geometry copies.

[Crowd mesh](/3d/examples?example=animation_crowd-mesh) circles fifteen hundred foxes round the floor in one draw call, and crossfades them all into a clip from the pane.
