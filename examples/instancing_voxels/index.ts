/**
 * Voxels: a `DrawPipe` of your own that draws an editable world of blocks, with no mesh for any chunk
 *
 * Each `VoxelVolume` is one scene node holding a box of blocks, and its `renderPipeId` routes it to `VoxelPipe`. The
 * pipe meshes chunks into 8-byte quads in shared pages, and draws every page a camera can see in one draw: a compute
 * cull and an indirect draw on WebGPU, a CPU cull and an instanced draw on WebGL. The clay material's lighting,
 * shadows and fog come through `compileMaterialShader`. The idea to leave with: an edit remeshes only the chunks it
 * touched, and moving a volume costs one matrix.
 *
 * Controls: tap to dig or build, drag to orbit; the pane picks the brush, adds clouds and shows what the pipe costs.
 * URL flags: `?theme=light|dark`, `?renderer=webgl|webgpu`.
 */

import { View3D } from '@pixi/3d';
import { OrbitCamera } from '@pixi/3d/extras';
import { Application } from 'pixi.js';

import { rendererPreference } from '../../playground/src/getPreference';
import { createClayMaterial } from '../shared/theme/clay';
import { fitPortrait } from '../shared/theme/fitPortrait';
import { LoadingScreen } from '../shared/theme/LoadingScreen';
import { loadPixiLogo } from '../shared/theme/logo';
import { THEMES, themeFromUrl } from '../shared/theme/palette';
import { ThemePane } from '../shared/theme/ThemePane';
import { ThemeStage } from '../shared/theme/ThemeStage';
import { createControls } from './controls';
import { blockPalette, CAMERA, CLOUD_WRAP, cloudPosition, LOGO_POSITION } from './scene';
import { fillCloud, fillIsland } from './terrain';
import { createVisuals } from './visuals';
import { VoxelHitVolume } from './VoxelHitVolume';
import { VoxelPipe } from './VoxelPipe';
import { VoxelVolume } from './VoxelVolume';

/** A block's side in metres: near blocks read as blocks from the opening camera */
const BLOCK_SIZE = 0.125;
/** Metres a second the clouds drift: slow enough to watch the Remesh row stay at 0 while they move */
const CLOUD_SPEED = 0.5;

const theme = themeFromUrl();
const loading = new LoadingScreen({ theme, label: 'Voxels' });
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

// One pipe draws every volume. White clay, so the palette's colours, baked into each quad, are the colours you see.
const voxels = new VoxelPipe({
  material: createClayMaterial({ color: 'white' }),
  palette: blockPalette(),
  castShadow: true,
});
const view3d = new View3D({ autoResize: true, pipes: [voxels] });

// The camera Freeze cull holds and the pane counts; the shadow cascades and any other camera cull as usual.
voxels.mainCamera = view3d.camera;
const stage = new ThemeStage(view3d, { theme, fog: { near: 24, far: 70 } });

app.stage.addChild(view3d);

// 8 × 2 × 8 chunks of 32³ blocks in one node. Joining the scene routes it to the pipe, which meshes every chunk once.
const island = new VoxelVolume({
  label: 'island',
  chunks: { x: 8, y: 2, z: 8 },
  blockSize: BLOCK_SIZE,
  solidBelow: true,
  position: { x: -16, y: 0, z: -16 },
  parent: view3d.root,
});

// Blocks have no triangles to pick, so the volume walks the pointer's ray block by block.
island.hitVolume = new VoxelHitVolume(island);
fillIsland(island);

const logo = await loading.load(() => loadPixiLogo({ width: 3.4, castShadow: true }));

logo.root.position.copyFrom(LOGO_POSITION);
view3d.root.addChild(logo.root);

view3d.camera.fov = CAMERA.fov;
view3d.camera.position.copyFrom(CAMERA.position);

const orbit = new OrbitCamera({
  view: view3d,
  target: CAMERA.target,
  enableDamping: true,
  enablePan: false,
  minDistance: 8,
  maxDistance: 60,
  // Stays above the sea.
  maxPolarAngle: Math.PI * 0.46,
});

fitPortrait({ renderer: app.renderer, orbit, stage, minAspect: 1.25 });

const clouds: VoxelVolume[] = [];

/** Adds or removes clouds. A new volume reaches the pipe as it joins the scene; a destroyed one gives its pages back */
function setClouds(count: number): void {
  while (clouds.length < count) {
    const i = clouds.length;
    const cloud = new VoxelVolume({
      chunks: { x: 2, y: 1, z: 1 },
      blockSize: BLOCK_SIZE,
      position: cloudPosition(i),
      parent: view3d.root,
    });

    fillCloud(cloud, i + 1);
    clouds.push(cloud);
  }
  while (clouds.length > count) clouds.pop()!.destroy();
}

setClouds(2);

const pane = new ThemePane({ title: 'Voxels', stage });
const controls = createControls({ pane, voxels, island, clouds: { count: clouds.length, set: setClouds } });
const visuals = createVisuals(island, controls.cursor);

app.ticker.add((ticker) => {
  const dt = Math.min(ticker.deltaMS / 1000, 1 / 15);

  // Moving a volume writes its matrix and nothing else: no chunk is meshed again.
  for (const cloud of clouds) {
    cloud.position.x += dt * CLOUD_SPEED;
    if (cloud.position.x > CLOUD_WRAP.at) cloud.position.x -= CLOUD_WRAP.by;
  }
  stage.update(dt);
  controls.update();
  visuals.update();
});

orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
