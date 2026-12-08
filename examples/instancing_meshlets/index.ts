/**
 * Meshlets: step 4, rings of stones in six materials, drawn by the meshlet pipe or the mesh pipe, the meshlets culled
 * on the GPU per camera and shadow map
 *
 * Controls: drag to orbit; the pane's `drawn by` row moves every stone between the two pipes, `freeze cull` pins the
 * camera the cull tests against, and `cone cull` turns the facing test off and on. URL flags:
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
import { MESHLET_TRIANGLES } from './buildMeshlets';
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
const settings = { drawnBy: webgpu ? 'meshlets' : 'mesh', freezeCull: false };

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

/**
 * Culls against a copy of what the camera sees now, while the camera moves on: both pipes cull against the camera's
 * `cullFrustum`, so the mesh path drops whole stones and the meshlet path drops meshlets
 */
function freezeCull(): void {
  const camera = view3d.camera;

  camera.cullFrustum = settings.freezeCull ? camera.frustum.clone() : camera.frustum;
}

/** The pane's read-only rows; -1 shows a dash, while the meshlet pipe draws nothing or its first count is on its way */
const drawn = { meshlets: -1, triangles: -1, draws: -1 };

function readCounts(): void {
  const on = settings.drawnBy === 'meshlets';

  drawn.meshlets = on ? meshlets.drawnMeshlets : -1;
  // Every stone's meshlets are full, 48,768 triangles in 762 of them, so this is exact.
  drawn.triangles = drawn.meshlets < 0 ? -1 : drawn.meshlets * MESHLET_TRIANGLES;
  drawn.draws = on ? meshlets.drawCallCount() : -1;
}

/** A row's count beside the scene's total */
function ofTotal(total: () => number): (count: number) => string {
  return (count) => (count < 0 ? '–' : `${count.toLocaleString()} of ${total().toLocaleString()}`);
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
pane.addBinding(settings, 'freezeCull', { label: 'freeze cull' }).on('change', freezeCull);
pane.addBinding(meshlets, 'coneCull', { label: 'cone cull', disabled: !webgpu });
pane.addBinding(drawn, 'meshlets', { readonly: true, format: ofTotal(() => meshlets.store.itemCount) });
pane.addBinding(drawn, 'triangles', { readonly: true, format: ofTotal(() => meshlets.store.triangleCount) });
pane.addBinding(drawn, 'draws', {
  label: 'draw calls',
  readonly: true,
  format: (count: number) => (count < 0 ? '–' : count.toFixed(0)),
});

app.ticker.add((ticker) => {
  stage.update(Math.min(ticker.deltaMS / 1000, 1 / 15));
  readCounts();
});

orbit.update();
app.render();
document.body.appendChild(app.canvas);
await loading.finish();
app.start();
