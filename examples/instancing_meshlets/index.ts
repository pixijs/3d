/**
 * Meshlets: a draw pipe of your own that draws ordinary `Mesh3D`s as meshlets, small clusters of 64 triangles each,
 * picked for detail and culled on the GPU, and drawn with one indexed draw per material, from an index buffer the GPU
 * fills
 *
 * The view takes a `MeshletPipe` in `pipes`, and every mesh made with `renderPipeId: 'meshlets'` goes to it instead
 * of the engine's mesh pipe: 521 carved stones in clay, and a ring of eight helmets from a file, with their textures.
 * They stay plain nodes with one full-detail geometry, a material and a transform; only who draws them changes, so
 * the `drawn by` row is an A/B that makes the same meshes for the other pipe. The pipe builds every coarser level
 * itself and, on the GPU, draws each part of each mesh at the coarsest level whose error stays under a pixel, then
 * drops the clusters and triangles the camera can't see. A mesh pipe can only swap a whole geometry, so for it the
 * lesson simplifies each geometry into levels and picks one per mesh in JavaScript.
 *
 * Controls: drag to orbit. The pane switches the pipe, colours each cluster, sets the error allowed, switches how the
 * meshlet pipe draws, pins the cull and turns its tests off and on. URL flags: `?theme=light|dark`,
 * `?renderer=webgl|webgpu`.
 */

import { Mesh3D, View3D } from '@pixi/3d';
import type { Scene3DSource } from '@pixi/3d';
import { FxaaEffect, OrbitCamera } from '@pixi/3d/extras';
import { Application, Assets, RendererType } from 'pixi.js';

import { rendererPreference } from '../../playground/src/getPreference';
import { model } from '../assets/manifest';
import { clayMaterial } from '../shared/theme/clay';
import { LoadingScreen } from '../shared/theme/LoadingScreen';
import { THEMES, themeFromUrl } from '../shared/theme/palette';
import { ThemePane } from '../shared/theme/ThemePane';
import { ThemeStage } from '../shared/theme/ThemeStage';
import { createControls } from './controls';
import type { StonePipe } from './controls';
import { helmetProps } from './helmets';
import { LevelPick } from './levelPick';
import { MeshletPipe } from './MeshletPipe';
import { FIRST_RING_COUNT, layOutRings, STONE_COLORS, STONE_SHAPES, stoneGeometry, stoneProps } from './scene';
import { simplifyLevels } from './simplifyLevels';
import { createVisuals } from './visuals';

/** Rings round the middle stone: 529 places, of which the first ring's eight take a helmet */
const RINGS = 11;
/** How far a stone's surface may sit from its full-detail one, in pixels on screen */
const PIXEL_ERROR = 1;

const theme = themeFromUrl();
const loading = new LoadingScreen({ theme, label: 'Meshlets' });
const app = new Application();

await app.init({
  preference: rendererPreference,
  resizeTo: window,
  background: THEMES[theme].haze,
  autoStart: false,
  resolution: Math.min(window.devicePixelRatio, 2),
  autoDensity: true,
});
loading.progress(0.2);

// Both paths simplify with meshoptimizer, which loads first, beside the helmet's file.
const [helmet] = await loading.load(
  () => Promise.all([Assets.load<Scene3DSource>(model('gltf.DamagedHelmet')), MeshletPipe.ready]),
  0.5,
);

// Four carved shapes of 48,768 triangles, each shared by every stone of that shape, in six clay colours. For the mesh
// pipe, each shape simplified whole into levels; the meshlet pipe builds its own detail from the finest alone.
const levels = Object.fromEntries(STONE_SHAPES.map((shape) => [shape, simplifyLevels(stoneGeometry(shape))]));
const materials = STONE_COLORS.map((color) => clayMaterial(color));
const places = layOutRings(RINGS);
// The first ring's places take a helmet each: 15,452 triangles, a `Material3D` with five maps.
const props = [
  ...stoneProps([places[0], ...places.slice(1 + FIRST_RING_COUNT)], levels, materials),
  ...helmetProps(helmet, places.slice(1, 1 + FIRST_RING_COUNT)),
];

loading.progress(0.7);

// The cull is a compute pass and the vertices are read from storage buffers, both WebGPU only. On WebGL the view has
// no meshlet pipe, and every stone stays with the mesh pipe.
const webgpu = app.renderer.type === RendererType.WEBGPU;
const meshlets = new MeshletPipe();

meshlets.pixelError = PIXEL_ERROR;
// The pipe builds a geometry's clusters when it first draws it, and the page waits while it does. Built ahead on
// worker threads, the five geometries build side by side and the loading screen keeps moving.
if (webgpu) await loading.load(() => meshlets.prebuild(props.map((prop) => prop.levels[0].geometry)), 0.9);

// One sample a pixel, smoothed after by FXAA: four samples a pixel cost a frame of small triangles a sixth more.
const view3d = new View3D({ autoResize: true, pipes: webgpu ? [meshlets] : [], passes: [new FxaaEffect()] });
const stage = new ThemeStage(view3d, { theme });
let drawnBy: StonePipe = webgpu ? 'meshlets' : 'mesh';

app.stage.addChild(view3d);

const propLevels = props.map((prop) => prop.levels);

/** Makes every mesh at its finest, for the pipe with this id: a node keeps the pipe it was made with */
function makeMeshes(pipeId: StonePipe): Mesh3D[] {
  return props.map(
    (prop) =>
      new Mesh3D({
        geometry: prop.levels[0].geometry,
        material: prop.material,
        renderPipeId: pipeId,
        castShadow: true,
        ...prop.place,
        parent: view3d.root,
      }),
  );
}

let meshes = makeMeshes(drawnBy);
// For the mesh pipe, the same levels picked in JavaScript.
let levelPick = new LevelPick(meshes, propLevels);

// Past 256 casters the engine fits the shadow box once and warns, so the stage keeps it over the stones instead.
stage.shadowOverFloor();
// Nothing here moves, so the key's shadow map is drawn once and kept until something that shows in it changes. The
// meshlet pipe picks a shadow's detail in the map's own texels, wherever the camera is, so its map never goes stale.
// A mesh has one geometry for every pass, so the mesh path's map is drawn again whenever a stone changes level.
stage.key.shadow.update = 'manual';
view3d.camera.fov = 40;
view3d.camera.position.set(0, 13, 19);

const orbit = new OrbitCamera({ view: view3d, target: { x: 0, y: 0.5, z: 0 }, enableDamping: true });
const visuals = createVisuals({ view3d });

/**
 * Hands the meshes to the other pipe. A node's `renderPipeId` is fixed when it is made, so the old meshes go, and the
 * view detaches each from its pipe; the new ones, the same but for the id, attach to the other. The geometries and
 * materials are shared, so nothing is built again but the nodes
 */
function drawBy(pipeId: StonePipe): void {
  drawnBy = pipeId;
  for (const mesh of meshes) mesh.destroy();
  meshes = makeMeshes(pipeId);
  levelPick = new LevelPick(meshes, propLevels);
  stage.key.refreshShadows();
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
const controls = createControls({
  pane,
  meshlets,
  drawnBy,
  webgpu,
  actions: { drawBy, freezeCull, refreshShadows: () => stage.key.refreshShadows() },
});

app.ticker.add((ticker) => {
  if (drawnBy === 'mesh' && levelPick.update(view3d.camera, app.canvas.height, meshlets.pixelError)) {
    stage.key.refreshShadows();
  }
  stage.update(Math.min(ticker.deltaMS / 1000, 1 / 15));
  visuals.update();
  controls.update();
});

orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
