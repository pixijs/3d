/**
 * Voxels: an editable island of blocks drawn by a pipe of your own, with no mesh for any chunk
 *
 * Controls: tap to dig or build, drag to orbit. URL flags: `?theme=light|dark`, `?renderer=webgl|webgpu`.
 */

import { View3D } from '@pixi/3d';
import { OrbitCamera } from '@pixi/3d/extras';
import { Application } from 'pixi.js';

import { rendererPreference } from '../../playground/src/getPreference';
import { createClayMaterial } from '../shared/theme/clay';
import { LoadingScreen } from '../shared/theme/LoadingScreen';
import { loadPixiLogo } from '../shared/theme/logo';
import { CLAY, THEMES, themeFromUrl } from '../shared/theme/palette';
import { ThemePane } from '../shared/theme/ThemePane';
import { ThemeStage } from '../shared/theme/ThemeStage';
import { createControls } from './controls';
import { BLOCK, fillIsland } from './terrain';
import { createVisuals } from './visuals';
import { VoxelHitVolume } from './VoxelHitVolume';
import { VoxelPipe } from './VoxelPipe';
import { VoxelVolume } from './VoxelVolume';

/** A block's side in metres: near blocks read as blocks from the opening camera */
const BLOCK_SIZE = 0.125;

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

const palette: number[] = [];

palette[BLOCK.sand] = CLAY.orange;
palette[BLOCK.grass] = CLAY.lilac;
palette[BLOCK.soil] = CLAY.purple;
palette[BLOCK.stone] = CLAY.paleSky;
palette[BLOCK.snow] = CLAY.white;
palette[BLOCK.leaves] = CLAY.pink;
palette[BLOCK.cloud] = CLAY.white;

const voxels = new VoxelPipe({ material: createClayMaterial({ color: 'white' }), palette, castShadow: true });
const view3d = new View3D({ autoResize: true, pipes: [voxels] });
const stage = new ThemeStage(view3d, { theme, fog: { near: 24, far: 70 } });

app.stage.addChild(view3d);

const island = new VoxelVolume({
  label: 'island',
  chunks: { x: 8, y: 2, z: 8 },
  blockSize: BLOCK_SIZE,
  solidBelow: true,
  position: { x: -16, y: 0, z: -16 },
  parent: view3d.root,
});

island.hitVolume = new VoxelHitVolume(island);
fillIsland(island);

const logo = await loading.load(() => loadPixiLogo({ width: 3.4, castShadow: true }));

logo.root.position.set(0, 8, 6);
view3d.root.addChild(logo.root);

view3d.camera.fov = 40;
view3d.camera.position.set(0, 16, 30);

const orbit = new OrbitCamera({ view: view3d, target: { x: 0, y: 3, z: 0 }, enableDamping: true });

const pane = new ThemePane({ title: 'Voxels', stage });
const controls = createControls({ pane, voxels, island });
const visuals = createVisuals(island, controls.cursor);

app.ticker.add((ticker) => {
  stage.update(Math.min(ticker.deltaMS / 1000, 1 / 15));
  controls.update();
  visuals.update();
});

orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
