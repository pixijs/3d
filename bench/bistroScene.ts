/**
 * The Bistro benches' scene: Amazon Lumberyard Bistro as `data/bistro.ts` loads it, its solid meshes drawn by the
 * meshlet example's `MeshletPipe` or by the engine's mesh pipe, under `FxaaEffect`. The same `Mesh3D`s either way;
 * only their `renderPipeId` differs. Its glass and its blended decals go to the mesh pipe in every arm, since only
 * that pipe has the passes that draw them.
 *
 * The mesh pipe draws every mesh at the detail the file gives it, as it would for anyone who loads the file. The
 * meshlet pipe draws the coarsest clusters whose error stays under `error` pixels, or the finest at 0.
 *
 * `view` is `'street'`, where the file's own camera stands, at a walker's eye looking down the street; `'square'`,
 * a few metres up over the crossing, looking at the bistro; or `'above'`, high enough that the whole scene is on
 * screen. With `move` the camera travels from there: along the street and back, or round the scene. `shadows` says
 * whether the sun's shadow map is drawn every frame, kept from the first, or off.
 */

import { Box, Mesh3D, Vector3 } from '@pixi/3d';
import { FxaaEffect } from '@pixi/3d/extras';

import { MeshletPipe } from '../examples/instancing_meshlets/MeshletPipe';
import { BISTRO_BOUNDS, BISTRO_CAMERA, BISTRO_SUN, loadBistro } from './data/bistro.ts';
import type { PixiStage } from './stage.ts';

/** A type, not an interface, so it meets benchy's `Knobs` record */
export type BistroKnobs = {
  /** The solid meshes' `renderPipeId`, `'meshlets'` or `'mesh'` */
  pipe: string;
  /** The largest error a surface may show, in pixels; 0 draws the finest. The mesh pipe always draws the finest */
  error: number;
  /** Where the camera stands: `'street'`, `'square'` or `'above'` */
  view: string;
  /** Whether the camera travels from there */
  move: boolean;
  /** The sun's shadow map: `'drawn'` every frame, `'kept'` from the first one, or `'off'` */
  shadows: string;
};

export const meshlets = new MeshletPipe();

/** Metres the street view's camera travels along the street before it turns back */
const STREET_RUN = 30;
/** Seconds a moving camera takes to come back to where it started */
export const MOVE_SECONDS = 20;
/** Where the still views stand and what they look at */
const VIEWS: Record<string, { from: [number, number, number]; at: [number, number, number] }> = {
  street: {
    from: [BISTRO_CAMERA.position.x, BISTRO_CAMERA.position.y, BISTRO_CAMERA.position.z],
    at: [
      BISTRO_CAMERA.position.x + BISTRO_CAMERA.direction.x * 10,
      BISTRO_CAMERA.position.y + BISTRO_CAMERA.direction.y * 10,
      BISTRO_CAMERA.position.z + BISTRO_CAMERA.direction.z * 10,
    ],
  },
  square: { from: [-14, 9, 18], at: [3, 3, 2] },
  above: { from: [-70, 75, 95], at: [3, 0, 12] },
};

// The simplifier the pipe builds its detail with loads before any scene is made.
await MeshletPipe.ready;

/** A bench's `create`: the scene for one variant's knobs */
export async function createBistroScene(stage: PixiStage, knobs: BistroKnobs) {
  const { pipe, error, view: from, move, shadows } = knobs;
  const { view, lights } = stage;
  const bistro = await loadBistro();
  const { min, max } = BISTRO_BOUNDS;

  meshlets.pixelError = error;
  meshlets.shadowError = error;
  view.shadowQuality = 'medium';
  view.shadowFilter = 'pcf';
  lights.sun.castShadow = shadows !== 'off';
  lights.sun.shadow.update = shadows === 'kept' ? 'manual' : 1;
  lights.sun.position.set(-BISTRO_SUN.x * 120, -BISTRO_SUN.y * 120, -BISTRO_SUN.z * 120);
  lights.sun.lookAt({ x: 0, y: 0, z: 0 });
  lights.sun.shadow.bounds = new Box(new Vector3(min.x, min.y, min.z), new Vector3(max.x, max.y, max.z));

  const meshes = bistro.parts.map(
    (part) =>
      new Mesh3D({
        geometry: part.geometry,
        material: part.material,
        renderPipeId: part.solid ? pipe : 'mesh',
        castShadow: part.solid,
        position: part.position,
        quaternion: part.quaternion,
        scale: part.scale,
        parent: view.root,
      }),
  );
  const fxaa = new FxaaEffect();
  const spot = VIEWS[from];
  const eye = { x: spot.from[0], y: spot.from[1], z: spot.from[2] };
  const aim = { x: spot.at[0], y: spot.at[1], z: spot.at[2] };
  const radius = Math.hypot(spot.from[0] - spot.at[0], spot.from[2] - spot.at[2]);
  const start = Math.atan2(spot.from[0] - spot.at[0], spot.from[2] - spot.at[2]);

  view.passes = [fxaa];
  view.camera.fov = 45;
  view.camera.near = 0.1;
  view.camera.far = 600;
  view.camera.position.set(eye.x, eye.y, eye.z);
  view.camera.lookAt(aim);
  lights.sun.refreshShadows();

  return {
    simulate(seconds: number) {
      if (!move) return;

      const turn = (seconds / MOVE_SECONDS) * Math.PI * 2;

      if (from === 'street') {
        // Along the street and back, the way the camera looks.
        const along = (1 - Math.cos(turn)) * 0.5 * STREET_RUN;

        eye.x = spot.from[0] + BISTRO_CAMERA.direction.x * along;
        eye.z = spot.from[2] + BISTRO_CAMERA.direction.z * along;
        aim.x = spot.at[0] + BISTRO_CAMERA.direction.x * along;
        aim.z = spot.at[2] + BISTRO_CAMERA.direction.z * along;
      } else {
        eye.x = spot.at[0] + Math.sin(start + turn) * radius;
        eye.z = spot.at[2] + Math.cos(start + turn) * radius;
      }
    },
    update() {
      view.camera.position.set(eye.x, eye.y, eye.z);
      view.camera.lookAt(aim);
    },
    destroy() {
      view.passes = [];
      fxaa.destroy();
      lights.sun.shadow.update = 1;
      for (const mesh of meshes) mesh.destroy();
    },
  };
}
