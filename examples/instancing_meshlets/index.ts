/**
 * Meshlets: step 2, rings of stones in six materials, drawn by the meshlet pipe or the mesh pipe
 *
 * Controls: drag to orbit; the pane's `drawn by` row moves every stone between the two pipes. URL flags:
 * `?theme=light|dark`, `?renderer=webgl|webgpu`.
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
import { layOutRings, STONE_COLORS, STONE_SHAPES, stoneGeometry } from './scene';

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

// WebGL has no compute and no storage buffers, so there the view has no meshlet pipe and every stone stays a mesh.
const webgpu = app.renderer.type === RendererType.WEBGPU;
const meshlets = new MeshletPipe();
const view3d = new View3D({ autoResize: true, pipes: webgpu ? [meshlets] : [] });
const stage = new ThemeStage(view3d, { theme });

app.stage.addChild(view3d);

const geometries = Object.fromEntries(STONE_SHAPES.map((shape) => [shape, stoneGeometry(shape)]));
const materials = STONE_COLORS.map((color) => clayMaterial(color));
const settings = { drawnBy: webgpu ? 'meshlets' : 'mesh' };

const stones = layOutRings().map(
  (stone) =>
    new Mesh3D({
      geometry: geometries[stone.shape],
      material: materials[stone.color],
      renderPipeId: settings.drawnBy,
      castShadow: true,
      position: { x: stone.x, y: 0, z: stone.z },
      rotation: { x: stone.lean, y: stone.yaw, z: 0 },
      scale: { x: stone.scale, y: stone.scale, z: stone.scale },
      parent: view3d.root,
    }),
);

/** Moves every stone to the other pipe: the view detaches each from one and attaches it to the other at once */
function setDrawnBy(): void {
  for (const stone of stones) stone.renderPipeId = settings.drawnBy;
}

view3d.camera.fov = 40;
view3d.camera.position.set(0, 6, 17);

const orbit = new OrbitCamera({ view: view3d, target: { x: 0, y: 1.2, z: 0 }, enableDamping: true });

const pane = new ThemePane({ title: 'Meshlets', stage });

pane
  .addBinding(settings, 'drawnBy', {
    label: 'drawn by',
    options: { meshlets: 'meshlets', meshes: 'mesh' },
    disabled: !webgpu,
  })
  .on('change', setDrawnBy);

app.ticker.add((ticker) => {
  stage.update(Math.min(ticker.deltaMS / 1000, 1 / 15));
});

orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
