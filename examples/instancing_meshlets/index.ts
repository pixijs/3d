/**
 * Meshlets: a draw pipe of your own that draws ordinary `Mesh3D`s as meshlets, small patches of 64 triangles each,
 * culled on the GPU and drawn with one indexed draw per material, from an index buffer the GPU fills
 *
 * The view takes a `MeshletPipe` in `pipes`, and every stone made with `renderPipeId: 'meshlets'` goes to it instead
 * of the engine's mesh pipe. The stones stay plain nodes with a geometry, a material and a transform; only who draws
 * them changes, so the `drawn by` row is an A/B that makes the same stones for the other pipe. The pipe picks each stone's level of detail and culls each patch
 * against the camera on the GPU, dropping the ones that face away, which a mesh pipe that culls whole meshes can't do.
 * For the mesh pipe, the lesson picks the same levels in JavaScript and swaps each stone's geometry.
 *
 * Controls: drag to orbit. The pane switches the pipe, colours each meshlet, sets the level of detail, switches how the
 * meshlet pipe draws, pins the cull and turns its tests off and on. URL flags: `?theme=light|dark`,
 * `?renderer=webgl|webgpu`.
 */

import { Mesh3D, View3D } from '@pixi/3d';
import { OrbitCamera } from '@pixi/3d/extras';
import { Application, RendererType } from 'pixi.js';

import { rendererPreference } from '../../playground/src/getPreference';
import { clayMaterial } from '../shared/theme/clay';
import { LoadingScreen } from '../shared/theme/LoadingScreen';
import { THEMES, themeFromUrl } from '../shared/theme/palette';
import { ThemePane } from '../shared/theme/ThemePane';
import { ThemeStage } from '../shared/theme/ThemeStage';
import { createControls } from './controls';
import type { StonePipe } from './controls';
import { LevelPick } from './levelPick';
import { MeshletPipe } from './MeshletPipe';
import { layOutRings, STONE_COLORS, STONE_SHAPES, stoneLevels } from './scene';
import { createVisuals } from './visuals';

/** Rings of stones round the middle one: 529 stones */
const RINGS = 11;
/** A stone's radius on screen, in pixels, under which it drops a level */
const DETAIL = 40;

const theme = themeFromUrl();
const loading = new LoadingScreen({ theme, label: 'Meshlets' });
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

// Four carved shapes at four levels each, 48,768 triangles at the finest and 768 at the coarsest, shared by every stone
// of that shape, in six clay colours.
const levels = Object.fromEntries(STONE_SHAPES.map((shape) => [shape, stoneLevels(shape)]));
const materials = STONE_COLORS.map((color) => clayMaterial(color));

loading.progress(0.6);

// The cull is a compute pass and the vertices are read from storage buffers, both WebGPU only. On WebGL the view has
// no meshlet pipe, and every stone stays with the mesh pipe. The pipe takes each finest geometry's coarser levels.
const webgpu = app.renderer.type === RendererType.WEBGPU;
const meshlets = new MeshletPipe({
  levels: new Map(Object.values(levels).map(([finest, ...coarser]) => [finest, coarser])),
});

meshlets.detail = DETAIL;

const view3d = new View3D({ autoResize: true, pipes: webgpu ? [meshlets] : [] });
const stage = new ThemeStage(view3d, { theme });
let drawnBy: StonePipe = webgpu ? 'meshlets' : 'mesh';

app.stage.addChild(view3d);

const placements = layOutRings(RINGS);
const placedLevels = placements.map((stone) => levels[stone.shape]);

/** Makes every stone at its finest, for the pipe with this id: a node keeps the pipe it was made with */
function makeStones(pipeId: StonePipe): Mesh3D[] {
  return placements.map(
    (stone) =>
      new Mesh3D({
        geometry: levels[stone.shape][0],
        material: materials[stone.color],
        renderPipeId: pipeId,
        castShadow: true,
        position: { x: stone.x, y: 0, z: stone.z },
        rotation: { x: stone.lean, y: stone.yaw, z: 0 },
        scale: { x: stone.scale, y: stone.scale, z: stone.scale },
        parent: view3d.root,
      }),
  );
}

let stones = makeStones(drawnBy);
// For the mesh pipe, the same levels picked in JavaScript.
let levelPick = new LevelPick(stones, placedLevels);

// Past 256 casters the engine fits the shadow box once and warns, so the stage keeps it over the stones instead.
stage.shadowOverFloor();
view3d.camera.fov = 40;
view3d.camera.position.set(0, 13, 19);

const orbit = new OrbitCamera({ view: view3d, target: { x: 0, y: 0.5, z: 0 }, enableDamping: true });
const visuals = createVisuals({ view3d });

/**
 * Hands the stones to the other pipe. A node's `renderPipeId` is fixed when it is made, so the old stones go, and the
 * view detaches each from its pipe; the new ones, the same but for the id, attach to the other. The geometries and
 * materials are shared, so nothing is built again but the nodes
 */
function drawBy(pipeId: StonePipe): void {
  drawnBy = pipeId;
  for (const stone of stones) stone.destroy();
  stones = makeStones(pipeId);
  levelPick = new LevelPick(stones, placedLevels);
}

/**
 * Culls against a copy of what the camera sees now while the camera moves on. Every pipe culls against the camera's
 * `cullFrustum`, so the mesh pipe keeps or drops whole stones and the meshlet pipe keeps or drops patches
 */
function freezeCull(on: boolean): void {
  const camera = view3d.camera;

  camera.cullFrustum = on ? camera.frustum.clone() : camera.frustum;
  if (on) visuals.pin();
}

const pane = new ThemePane({ title: 'Meshlets', stage });
const controls = createControls({ pane, meshlets, drawnBy, webgpu, actions: { drawBy, freezeCull } });

app.ticker.add((ticker) => {
  if (drawnBy === 'mesh') levelPick.update(view3d.camera, view3d.height, meshlets.detail);
  stage.update(Math.min(ticker.deltaMS / 1000, 1 / 15));
  visuals.update();
  controls.update();
});

orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
