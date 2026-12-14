/**
 * The meshlet city benches' scene: the skyline of the meshlet city example, 13,075 buildings, lobbies, lamps and
 * quays of 122 shared designs, drawn by the meshlet example's `MeshletPipe` or by the engine's mesh pipe. The same
 * `Mesh3D`s either way; only their `renderPipeId` differs. `data/city/` is that example's generator, copied from the
 * `meshlet-city-demo` branch until the example lands.
 *
 * Everything shares one unlit `FlatMaterial` and one atlas, as in the example, and nothing casts a shadow: the
 * benches price a city's worth of instances, their cull and their draw, not its lighting. `copies` lays the whole
 * city out that many times side by side, so 4 is 52,300 meshes and 139 million triangles as placed.
 *
 * `view` is `'flight'`, 160 m up over the river looking across downtown; `'street'`, at a walker's eye on an avenue,
 * where towers hide towers; or `'top'`, straight down from high enough to see a whole copy. With `move` the camera
 * flies down the river and back, or along the avenue. The mesh pipe always draws full detail, as it would for
 * anyone; the meshlet pipe draws the coarsest clusters whose error stays under `error` pixels.
 */

import { FlatMaterial, Mesh3D } from '@pixi/3d';
import type { Texture } from 'pixi.js';

import { MeshletPipe } from '../examples/instancing_meshlets/MeshletPipe';
import { createAtlas } from './data/city/atlas.ts';
import { CITY_EDGE, CITY_END, createCity } from './data/city/scene.ts';
import type { Place } from './data/city/scene.ts';
import type { PixiStage } from './stage.ts';

/** A type, not an interface, so it meets benchy's `Knobs` record */
export type CityKnobs = {
  /** The meshes' `renderPipeId`, `'meshlets'` or `'mesh'` */
  pipe: string;
  /** The largest error a surface may show, in pixels; 0 draws the finest. The mesh pipe always draws the finest */
  error: number;
  /** Where the camera is: `'flight'`, `'street'` or `'top'` */
  view: string;
  /** Whether the camera travels from there */
  move: boolean;
  /** How many times the whole city is laid out, side by side */
  copies: number;
  /** What the arm turns off: `'none'`, or `'no-occlusion'` */
  change: string;
};

export const meshlets = new MeshletPipe();

/** Seconds a moving camera takes to come back to where it started */
export const CITY_SECONDS = 20;
/** Metres a moving camera travels before it turns back */
const RUN = 900;
/** Where each view's camera is and what it looks at; a moving camera carries both along z */
const VIEWS: Record<string, { from: [number, number, number]; at: [number, number, number] }> = {
  flight: { from: [0, 160, -700], at: [260, 40, -250] },
  street: { from: [164, 5, -620], at: [164, 12, -300] },
  top: { from: [600, 2600, 1], at: [600, 0, 0] },
};

/** The lots and the atlas, made on the first run: every run shares the geometries, so their clusters build once */
let city: { lots: Place[]; atlas: Texture } | null = null;

// The simplifier the pipe builds its detail with loads before any scene is made.
await MeshletPipe.ready;

/** A bench's `create`: the scene for one variant's knobs */
export async function createCityScene(stage: PixiStage, knobs: CityKnobs) {
  const { pipe, error, view: from, move, copies, change } = knobs;
  const { view, lights } = stage;

  city ??= { lots: createCity(), atlas: await createAtlas() };
  meshlets.pixelError = error;
  meshlets.occlusion = change !== 'no-occlusion';
  lights.sun.castShadow = false;

  const material = new FlatMaterial({ baseColorTexture: city.atlas });
  const meshes: Mesh3D[] = [];
  const side = Math.ceil(Math.sqrt(copies));

  for (let copy = 0; copy < copies; copy++) {
    const offsetX = (copy % side) * (CITY_EDGE * 2 + 60);
    const offsetZ = Math.floor(copy / side) * (CITY_END * 2 + 60);

    for (const { geometry, x, y, z, height } of city.lots) {
      meshes.push(
        new Mesh3D({
          geometry,
          material,
          renderPipeId: pipe,
          castShadow: false,
          position: { x: x + offsetX, y, z: z + offsetZ },
          scale: { x: 1, y: height, z: 1 },
          parent: view.root,
        }),
      );
    }
  }

  const spot = VIEWS[from];
  const eye = { x: spot.from[0], y: spot.from[1], z: spot.from[2] };
  const aim = { x: spot.at[0], y: spot.at[1], z: spot.at[2] };

  view.camera.fov = 45;
  view.camera.near = 0.5;
  view.camera.far = 9000;
  view.camera.position.set(eye.x, eye.y, eye.z);
  view.camera.lookAt(aim);

  return {
    simulate(seconds: number) {
      if (!move) return;

      const along = (1 - Math.cos((seconds / CITY_SECONDS) * Math.PI * 2)) * 0.5 * RUN;

      eye.z = spot.from[2] + along;
      aim.z = spot.at[2] + along;
    },
    update() {
      view.camera.position.set(eye.x, eye.y, eye.z);
      view.camera.lookAt(aim);
    },
    destroy() {
      for (const mesh of meshes) mesh.destroy();
      material.destroy();
    },
  };
}
