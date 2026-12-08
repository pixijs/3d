/**
 * Meshlets: step 1, one stone drawn by the meshlet pipe beside the same stone drawn by the mesh pipe
 *
 * Controls: drag to orbit. URL flags: `?theme=light|dark`, `?renderer=webgl|webgpu`.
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
import { MeshletPipe } from './MeshletPipe';
import { stoneGeometry } from './scene';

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

const webgpu = app.renderer.type === RendererType.WEBGPU;
const meshlets = new MeshletPipe();
const view3d = new View3D({ autoResize: true, pipes: webgpu ? [meshlets] : [] });
const stage = new ThemeStage(view3d, { theme });

app.stage.addChild(view3d);

const geometry = stoneGeometry('fluted');
const material = clayMaterial('pink');

new Mesh3D({
  geometry,
  material,
  renderPipeId: webgpu ? 'meshlets' : 'mesh',
  position: { x: -0.8, y: 0, z: 0 },
  parent: view3d.root,
});
new Mesh3D({ geometry, material, castShadow: true, position: { x: 0.8, y: 0, z: 0 }, parent: view3d.root });

view3d.camera.fov = 40;
view3d.camera.position.set(0, 2.2, 7);

const orbit = new OrbitCamera({ view: view3d, target: { x: 0, y: 1.1, z: 0 }, enableDamping: true });

new ThemePane({ title: 'Meshlets', stage });

app.ticker.add((ticker) => {
  stage.update(Math.min(ticker.deltaMS / 1000, 1 / 15));
});

orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
