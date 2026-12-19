/**
 * Thousands of animated characters in one draw call, each playing its own clip from its own time
 *
 * `bakeCrowd` plays the fox's clips once at load and stores every pose in a texture. A `CrowdMesh3D` is a batch whose
 * slots pose themselves from that texture on the GPU: `add` puts a fox in, `play` and `crossfade` set its clip, start
 * and speed once, and the crowd's clock moves every fox from there. The CPU's only work per frame is moving the foxes
 * round the floor with `setTransform`, since a clip only moves the legs.
 *
 * Controls: drag to orbit; the pane sets the herd's size, reads out its draw calls, and crossfades every fox into a
 * clip. URL flags: `?theme=light|dark`, `?renderer=webgl|webgpu`.
 */

import type { Scene3DSource } from '@pixi/3d';
import { Material3D, View3D } from '@pixi/3d';
import { bakeCrowd, CrowdMesh3D, OrbitCamera } from '@pixi/3d/extras';
import { Application, Assets } from 'pixi.js';

import { rendererPreference } from '../../playground/src/getPreference';
import { model } from '../assets/manifest';
import { fitPortrait } from '../shared/theme/fitPortrait';
import { LoadingScreen } from '../shared/theme/LoadingScreen';
import { THEMES, themeFromUrl } from '../shared/theme/palette';
import { ThemePane } from '../shared/theme/ThemePane';
import { ThemeStage } from '../shared/theme/ThemeStage';
import { createControls } from './controls';
import type { HerdClip, HerdSettings } from './controls';
import { getHerdSeat, MAX_FOXES } from './scene';

/** Fox.glb is modelled about 79 units tall; this stands a fox 1 tall */
const FOX_SCALE = 1 / 79;
type FoxClip = Exclude<HerdClip, 'mixed'>;
/** How fast each clip carries a fox, in fox heights a second, measured from its planted paws so they don't slide */
const GAIT: Record<FoxClip, number> = { Survey: 0, Walk: 1.5, Run: 3.4 };
/** In `mixed`, each ring's clip from the middle out: mostly walkers, with runners and foxes standing about */
const RING_CLIPS: readonly FoxClip[] = ['Walk', 'Run', 'Walk', 'Survey', 'Run', 'Walk'];
/** The narrowest view, width over height, that shows the herd's middle from the landscape distance */
const FIT_ASPECT = 1.3;

const theme = themeFromUrl();
// Up before the renderer, so the page is never blank.
const loading = new LoadingScreen({ theme, label: 'Crowd mesh' });
const app = new Application();

await app.init({
  preference: rendererPreference,
  resizeTo: window,
  background: THEMES[theme].haze,
  antialias: true,
  autoStart: false,
  resolution: Math.min(window.devicePixelRatio, 2),
  autoDensity: true,
});
loading.progress(0.2);

const view3d = new View3D({ autoResize: true });
// The fog closes in past the herd's first rings, so a herd of thousands fades out rather than ending at an edge.
const stage = new ThemeStage(view3d, { theme, fog: { near: 16, far: 48 } });

app.stage.addChild(view3d);
// Shadows that follow the camera, in two slices: a single box fitted round thousands of moving foxes would spread one
// map over the whole herd, and the engine stops refitting a box round that many casters.
stage.key.shadow.cascades = 2;
stage.key.shadow.maxDistance = 40;

const fox = await loading.load(() => Assets.load<Scene3DSource>(model('gltf.Fox')));

// Once, at load: every pose of the three clips, 30 a second, in one texture any number of crowds can share.
const clips = bakeCrowd([{ source: fox, clips: ['Survey', 'Walk', 'Run'] }]);

// Slots for the largest herd the pane offers. autoUpdate: false leaves the clock to the frame loop below, and 'gpu'
// culling skips the foxes behind the camera, using bounds the bake padded to hold every pose.
const crowd = new CrowdMesh3D({ clips, size: MAX_FOXES, cull: 'gpu', autoUpdate: false, parent: view3d.root });
// The crowd's copy of the fur, which carries the crowd's shader bit. Fox.glb has no normals, which the engine shades
// with one fixed normal, so fully rough fur can't flash pale as the camera turns.
const [fur] = crowd.materials;

if (!(fur instanceof Material3D)) throw new Error("Fox.glb's fox_material isn't a Material3D");
fur.roughness = 1;

const settings: HerdSettings = { foxes: 1500, clip: 'mixed', crossfade: 0.4 };
const ids: number[] = [];
/** Per fox, by its index in `ids`: how far round its ring it is, and how fast it's going and blending towards */
const angle = new Float32Array(MAX_FOXES);
const speed = new Float32Array(MAX_FOXES);
const targetSpeed = new Float32Array(MAX_FOXES);

function getFoxClip(index: number): FoxClip {
  return settings.clip === 'mixed' ? RING_CLIPS[getHerdSeat(index).ring % RING_CLIPS.length] : settings.clip;
}

/**
 * Where in its clip a fox starts. Stepping by the golden ratio's fraction spreads the herd's start times evenly, so
 * neighbours don't move in step
 */
function getClipOffset(index: number): number {
  return (index * 0.618034) % 1;
}

/** Stands a fox at its angle round its ring, facing the way it goes */
function placeFox(index: number): void {
  const { radius } = getHerdSeat(index);

  // A fox faces +z, so at -angle it faces along the ring, anticlockwise seen from above.
  crowd.setTransform(
    ids[index],
    Math.cos(angle[index]) * radius,
    0,
    Math.sin(angle[index]) * radius,
    -angle[index],
    FOX_SCALE,
  );
}

function setFoxCount(count: number): void {
  while (ids.length < count) {
    const index = ids.length;
    const clip = getFoxClip(index);

    ids.push(crowd.add(fox));
    crowd.play(ids[index], clip, { offset: getClipOffset(index) });
    angle[index] = getHerdSeat(index).angle;
    speed[index] = targetSpeed[index] = GAIT[clip];
    placeFox(index);
  }
  // remove() hides the fox's slot for the next add, so shrinking and growing the herd rebuilds nothing.
  for (const id of ids.splice(count)) crowd.remove(id);
}

/** Blends every fox into the pane's clip, and its pace with it */
function playClip(): void {
  ids.forEach((id, index) => {
    const clip = getFoxClip(index);

    crowd.crossfade(id, clip, settings.crossfade, { offset: getClipOffset(index) });
    targetSpeed[index] = GAIT[clip];
  });
}

/** Carries each fox round its ring at its clip's pace. A standing fox keeps its place, so it uploads nothing */
function moveHerd(dt: number): void {
  // Over a crossfade a fox's pace changes as fast as a standing fox would reach a run in that time.
  const step = (GAIT.Run / Math.max(settings.crossfade, 0.05)) * dt;

  for (let index = 0; index < ids.length; index++) {
    const pace = speed[index] + Math.max(-step, Math.min(step, targetSpeed[index] - speed[index]));

    speed[index] = pace;
    if (pace === 0) continue;
    angle[index] += (pace / getHerdSeat(index).radius) * dt;
    placeFox(index);
  }
}

setFoxCount(settings.foxes);

view3d.camera.fov = 40;
view3d.camera.position.set(0, 13, 22);

const orbit = new OrbitCamera({
  view: view3d,
  target: { x: 0, y: 0.5, z: 0 },
  enableDamping: true,
  enablePan: false,
  minDistance: 6,
  maxDistance: 40,
  maxPolarAngle: Math.PI * 0.45,
});

// A portrait screen is narrower than the herd, so the camera and the fog back off until it fits.
fitPortrait({ renderer: app.renderer, orbit, stage, minAspect: FIT_ASPECT });

const pane = new ThemePane({ title: 'Crowd mesh', stage });
const controls = createControls({ pane, view3d, fur, settings, setFoxCount, playClip });

app.ticker.add((ticker) => {
  const dt = Math.min(ticker.deltaMS / 1000, 1 / 15);

  stage.update(dt);
  // One clock for the whole herd: every fox's clip time follows it on the GPU.
  crowd.update(ticker);
  moveHerd(dt);
  controls.update();
});

orbit.update();
app.render();
// The pane's draw counts read the frame drawn last, so this counts the first.
controls.update();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
