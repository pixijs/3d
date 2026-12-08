/**
 * Gaussian splats: a scene node of your own, drawn by a pipe that sorts it on the GPU every frame
 *
 * A cloud of splats is a `GaussianSplats3D`, a `Container3D` whose `renderPipeId` names the view's
 * `GaussianSplatPipe`, so the view hands the cloud to the pipe and it moves, turns and hides like any node. Each
 * frame the pipe culls the splats and sorts the survivors back to front in a compute pass (on WebGL, on the CPU),
 * then draws them blended in the transparent pass, where they test the depth the meshes wrote.
 *
 * Controls: drag to orbit; the pane turns the sort and the spin off, and sets the splats' size and how many draw.
 * URL flags: `?theme=light|dark`, `?renderer=webgl|webgpu`.
 */

import { Mesh3D, View3D } from '@pixi/3d';
import { OrbitCamera } from '@pixi/3d/extras';
import { Application } from 'pixi.js';

import { rendererPreference } from '../../playground/src/getPreference';
import { clayMaterial } from '../shared/theme/clay';
import { fitPortrait } from '../shared/theme/fitPortrait';
import { LoadingScreen } from '../shared/theme/LoadingScreen';
import { THEMES, themeFromUrl } from '../shared/theme/palette';
import { clayGeometry } from '../shared/theme/shapes';
import { ThemePane } from '../shared/theme/ThemePane';
import { ThemeStage } from '../shared/theme/ThemeStage';
import { GaussianSplatPipe } from './GaussianSplatPipe';
import { GaussianSplats3D } from './GaussianSplats3D';
import { createBlossomTree } from './scene';

const TITLE = 'Gaussian splats';
/** Splats the tree is made of, and how many draw when the page opens */
const TREE_SPLATS = 600_000;
const START_BUDGET = 300_000;
/** The tree's turn, in radians a second */
const SPIN_SPEED = 0.15;
/** The clay ball, about half a metre across, half sunk into the edge of the canopy */
const BALL = { x: 0.72, y: 2.4, z: 1.97, scale: 0.5 };
/** The narrowest view, width over height, that shows the whole tree from the landscape distance */
const FIT_ASPECT = 1.1;

const theme = themeFromUrl();
// Up before the renderer, so the page is never blank.
const loading = new LoadingScreen({ theme, label: TITLE });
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

// The pipe goes in the view's `pipes` option: a view takes its pipes only when it is made.
const splatPipe = new GaussianSplatPipe();
const view3d = new View3D({ autoResize: true, pipes: [splatPipe] });
const stage = new ThemeStage(view3d, { theme });

app.stage.addChild(view3d);

// The cloud: a node like any other, which the view hands to the pipe because of its `renderPipeId`.
const cloud = new GaussianSplats3D({ data: createBlossomTree(TREE_SPLATS), parent: view3d.root });

cloud.budget = START_BUDGET;
loading.progress(0.6);

// An ordinary mesh in the canopy, a child of the cloud so it turns with it. The meshes draw first and write depth, and
// the splats test it: petals in front of the ball cover it softly, and the ball hides the petals behind it.
new Mesh3D({
  geometry: clayGeometry('sphere'),
  material: clayMaterial('sky'),
  position: { x: BALL.x, y: BALL.y, z: BALL.z },
  scale: BALL.scale,
  parent: cloud,
});

view3d.camera.fov = 40;
view3d.camera.position.set(0, 2.6, 9);

const orbit = new OrbitCamera({
  view: view3d,
  target: { x: 0, y: 1.6, z: 0 },
  enableDamping: true,
  enablePan: false,
  minDistance: 4,
  maxDistance: 16,
  maxPolarAngle: Math.PI * 0.48,
});

// A portrait screen is narrower than the tree, so the camera and the fog back off until it fits.
fitPortrait({ renderer: app.renderer, orbit, stage, minAspect: FIT_ASPECT });

const pane = new ThemePane({ title: TITLE, stage });
const motion = { spin: true };

// Off, each camera keeps its last order as you orbit: far petals draw over near ones, and the trunk shows through.
pane.addBinding(splatPipe, 'sort', { label: 'Sort' });
// With the spin off and the camera still, the pipe skips the sort.
pane.addBinding(motion, 'spin', { label: 'Spin' });
// Small enough, the canopy falls apart into single ellipses, which shows what a splat is.
pane.addBinding(cloud, 'splatScale', { label: 'Scale', min: 0.1, max: 1.5, step: 0.01 });
// The splats were shuffled when the tree was made, so any first stretch of them is an even sample of it.
pane.addBinding(cloud, 'budget', { label: 'Budget', min: 50_000, max: TREE_SPLATS, step: 1024 });
pane.addBinding(splatPipe, 'drawnCount', { label: 'Drawn', readonly: true, format: (n: number) => n.toFixed(0) });

app.ticker.add((ticker) => {
  const dt = Math.min(ticker.deltaMS / 1000, 1 / 15);

  stage.update(dt);
  if (motion.spin) cloud.rotation.y += dt * SPIN_SPEED;
});

// The canvas joins with its first frame already drawn, then the loading screen dissolves onto it.
orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
