/**
 * The meshlet benches' scene: the example's 529 carved stones on a ground, drawn by its `MeshletPipe` or by the
 * engine's mesh pipe, under `FxaaEffect` as the example draws them. The same `Mesh3D`s either way; only their
 * `renderPipeId` differs, as the example's `drawn by` row does. Each knob is one of the benches' variant knobs;
 * `change` names what an arm turns off.
 *
 * `view` is `'near'`, the example's opening one, 13 m up and 19 m back; `'whole'`, which stands back until every ring
 * is on screen; `'low'`, a few metres up, where the stones in front hide some of the ones behind; or `'ground'`, at a
 * walker's eye among the outer rings, where they hide most. An `error` of 0 draws every stone at its finest, 25.8
 * million triangles. Both paths draw the coarsest detail whose error stays under `error` pixels: the meshlet pipe per
 * cluster on the GPU, and the mesh path per stone in JavaScript, in `update`, where it costs, from levels the same
 * simplifier made. The sun casts over a fixed box, so neither path takes the light's fit. `shadows` says whether the
 * shadow map is drawn every frame, as it is when something moves; kept from the first frame, as the example keeps
 * it; or off. The camera stands still, where the meshlet pipe's cull has nothing new to do and is left out, or with
 * `orbit` circles the stones once in 40 seconds, where the cull runs every frame and the mesh path's stones change
 * level as they near, so its kept shadow map is drawn again.
 */

import { Box, Material3D, Mesh3D, PlaneGeometry, Vector3 } from '@pixi/3d';
import { FxaaEffect } from '@pixi/3d/extras';

import { LevelPick } from '../examples/instancing_meshlets/levelPick';
import { MeshletPipe } from '../examples/instancing_meshlets/MeshletPipe';
import { layOutRings, STONE_COLORS, STONE_SHAPES, stoneGeometry } from '../examples/instancing_meshlets/scene';
import { simplifyLevels } from '../examples/instancing_meshlets/simplifyLevels';
import type { DetailLevel } from '../examples/instancing_meshlets/simplifyLevels';
import { clayMaterial } from '../examples/shared/theme/clay';
import type { PixiStage } from './stage.ts';

/** A type, not an interface, so it meets benchy's `Knobs` record */
export type MeshletKnobs = {
  /** The stones' `renderPipeId`, `'meshlets'` or `'mesh'`, or `'none'` for no stones */
  pipe: string;
  /** The largest error a stone's surface may show, in pixels; 0 draws the finest */
  error: number;
  /** Where the camera stands: `'near'`, `'whole'`, `'low'` or `'ground'` */
  view: string;
  /** Whether the camera circles the stones from there, at that height */
  orbit: boolean;
  /** The sun's shadow map: `'drawn'` every frame, `'kept'` from the first one, or `'off'` */
  shadows: string;
  /**
   * What the arm turns off, its parts joined with `+`: `'none'`; `'no-cone'`, no facing test; `'no-shadow-cone'`,
   * none in the shadow map; `'no-index'`, an instance per cluster in place of the index buffer the cull fills;
   * `'no-triangles'`, the index buffer keeps the triangles the rasterizer would drop; `'no-occlusion'`, the cull
   * keeps what last frame's depth hides; `'cull-only'`, the cull and no draw
   */
  change: string;
};

export const meshlets = new MeshletPipe();
/** The pipe's own draw, which a `cull-only` run swaps for nothing */
const drawMeshlets = meshlets.draw.bind(meshlets);
/** Where each view's camera stands; all look at the middle stone */
const CAMERAS: Record<string, [number, number, number]> = {
  near: [0, 13, 19],
  whole: [0, 50, 54],
  low: [-7.5, 3.4, 21.3],
  ground: [0, 1, 22.7],
};
/** Seconds an orbiting camera takes to circle the stones */
const ORBIT_SECONDS = 40;
const LOOK_AT = { x: 0, y: 0.5, z: 0 };
/** Each shape's levels for the mesh path, finest first, made on the first run: the simplifier loads first */
let levels: Record<string, DetailLevel[]> | null = null;

// The simplifier both paths build their detail with loads before any scene is made.
await MeshletPipe.ready;

/** A bench's `create`: the scene for one variant's knobs */
export function createMeshletScene(stage: PixiStage, knobs: MeshletKnobs) {
  const { pipe, error, view: from, orbit, shadows, change } = knobs;
  const { view, lights, renderer } = stage;
  const materials = STONE_COLORS.map((color) => clayMaterial(color));
  const changes = change.split('+');

  levels ??= Object.fromEntries(STONE_SHAPES.map((shape) => [shape, simplifyLevels(stoneGeometry(shape))]));
  meshlets.pixelError = error;
  meshlets.shadowError = error;
  meshlets.coneCull = !changes.includes('no-cone');
  meshlets.shadowCone = !changes.includes('no-shadow-cone');
  meshlets.indexed = !changes.includes('no-index');
  meshlets.triangleCull = !changes.includes('no-triangles');
  meshlets.occlusion = !changes.includes('no-occlusion');
  meshlets.draw = changes.includes('cull-only') ? () => {} : drawMeshlets;
  view.shadowQuality = 'medium';
  view.shadowFilter = 'pcf';
  lights.sun.castShadow = shadows !== 'off';
  lights.sun.shadow.update = shadows === 'kept' ? 'manual' : 1;
  lights.sun.position.set(-10, 30, 20);
  lights.sun.lookAt({ x: 0, y: 0, z: 0 });
  lights.sun.shadow.bounds = new Box(new Vector3(-30, 0, -30), new Vector3(30, 4, 30));

  const ground = new Mesh3D({
    geometry: new PlaneGeometry({ width: 80, height: 80 }),
    material: new Material3D({ baseColor: 0xe8e4f0, roughness: 0.85 }),
    castShadow: false,
    rotation: { x: -Math.PI / 2, y: 0, z: 0 },
    parent: view.root,
  });
  const placements = pipe === 'none' ? [] : layOutRings(11);
  const stones = placements.map(
    (stone) =>
      new Mesh3D({
        geometry: levels![stone.shape][0].geometry,
        material: materials[stone.color],
        renderPipeId: pipe,
        castShadow: true,
        position: { x: stone.x, y: 0, z: stone.z },
        rotation: { x: stone.lean, y: stone.yaw, z: 0 },
        scale: { x: stone.scale, y: stone.scale, z: stone.scale },
        parent: view.root,
      }),
  );
  const levelPick = new LevelPick(
    stones,
    placements.map((stone) => levels![stone.shape]),
  );

  const fxaa = new FxaaEffect();

  view.passes = [fxaa];
  const [x, y, z] = CAMERAS[from];
  const radius = Math.hypot(x, z);
  const start = Math.atan2(x, z);

  view.camera.fov = 40;
  view.camera.position.set(x, y, z);
  view.camera.lookAt(LOOK_AT);
  lights.sun.refreshShadows();

  return {
    simulate(seconds: number) {
      if (!orbit) return;

      const angle = start + (seconds / ORBIT_SECONDS) * Math.PI * 2;

      view.camera.position.set(Math.sin(angle) * radius, y, Math.cos(angle) * radius);
      view.camera.lookAt(LOOK_AT);
    },
    update() {
      // A stone at another level casts another shadow, so a kept map is drawn again, as the example does.
      if (pipe === 'mesh' && levelPick.update(view.camera, renderer.canvas.height, error)) lights.sun.refreshShadows();
    },
    destroy() {
      view.passes = [];
      fxaa.destroy();
      lights.sun.shadow.update = 1;
      for (const stone of stones) stone.destroy();
      ground.destroy({ geometry: true, material: true });
      for (const material of materials) material.destroy();
    },
  };
}
