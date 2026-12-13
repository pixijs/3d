/**
 * The terrain bench's scene: rolling ground 160 m a side, 2.1 million triangles, with the camera at a walker's eye on
 * it. It is what the stones can't show: one mesh far bigger than the screen, where no single level of detail fits,
 * because the ground at the camera's feet needs every triangle and the far hills need few.
 *
 * `draw` says who draws it. `'meshlets'` is one `Mesh3D` in the example's `MeshletPipe`, which picks each cluster's
 * detail by its own distance. `'mesh'` is the same `Mesh3D` in the engine's mesh pipe, which has the whole ground or
 * nothing, at one level: the finest, since the camera stands inside it. `'tiles'` is what an app does by hand without
 * meshlets: the ground cut into 64 tiles, each a `Mesh3D` with levels of its own picked per tile, which the mesh pipe
 * culls against the frustum; its levels leave the tiles' edges free, so neighbours at different levels gap, which a
 * shipped terrain would have to stitch. `orbit` walks the camera in a circle, and `shadows` is as in
 * `meshletScene.ts`.
 */

import { Box, Geometry3D, Material3D, Mesh3D, Vector3 } from '@pixi/3d';
import { FxaaEffect } from '@pixi/3d/extras';

import { LevelPick } from '../examples/instancing_meshlets/levelPick';
import { simplifyLevels } from '../examples/instancing_meshlets/simplifyLevels';
import type { DetailLevel } from '../examples/instancing_meshlets/simplifyLevels';
import { meshlets } from './meshletScene.ts';
import type { PixiStage } from './stage.ts';

/** A type, not an interface, so it meets benchy's `Knobs` record */
export type TerrainKnobs = {
  /** `'meshlets'`, `'mesh'` or `'tiles'` */
  draw: string;
  /** Whether the camera walks a circle round the middle */
  orbit: boolean;
  /** The sun's shadow map: `'drawn'` every frame or `'kept'` from the first one */
  shadows: string;
};

/** The ground's side in metres, the quads along it, and the tiles along it for the tiled path */
const SIZE = 160;
const QUADS = 1024;
const TILES = 8;
/** How high the hills reach either way, in metres, with room to spare: the shadow box's height */
const RELIEF = 12;
const EYE_HEIGHT = 1.7;
/** The circle the camera stands on and walks, in metres from the middle, and the seconds a lap takes */
const WALK_RADIUS = 30;
const LAP_SECONDS = 40;
/** The step a normal is measured over, in metres */
const SLOPE_STEP = 0.05;

/** The whole ground as one geometry, and its tiles with their levels, each made on first use and kept */
let whole: Geometry3D | null = null;
let tiles: DetailLevel[][] | null = null;

/** The ground's height at a place: hills, then ripples down to a couple of metres across, which need the triangles */
function heightAt(x: number, z: number): number {
  return (
    6 * Math.sin(x * 0.05) * Math.cos(z * 0.04) +
    2.5 * Math.sin(x * 0.13 + 1.3) * Math.sin(z * 0.11 + 0.7) +
    0.9 * Math.sin(x * 0.37 + z * 0.29) +
    0.35 * Math.sin(x * 0.9 - z * 0.7 + 2) * Math.cos(z * 1.1) +
    0.12 * Math.sin(x * 2.3 + 0.5) * Math.sin(z * 2.6 + 1.1)
  );
}

/** A square of the ground from a corner, `quads` quads a side, in world space */
function patch(x0: number, z0: number, size: number, quads: number): Geometry3D {
  const side = quads + 1;
  const positions = new Float32Array(side * side * 3);
  const normals = new Float32Array(side * side * 3);
  const indices = new Uint32Array(quads * quads * 6);

  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const x = x0 + (i / quads) * size;
      const z = z0 + (j / quads) * size;
      const at = (j * side + i) * 3;
      const slopeX = (heightAt(x + SLOPE_STEP, z) - heightAt(x - SLOPE_STEP, z)) / (2 * SLOPE_STEP);
      const slopeZ = (heightAt(x, z + SLOPE_STEP) - heightAt(x, z - SLOPE_STEP)) / (2 * SLOPE_STEP);
      const length = Math.hypot(slopeX, 1, slopeZ);

      positions.set([x, heightAt(x, z), z], at);
      normals.set([-slopeX / length, 1 / length, -slopeZ / length], at);
    }
  }
  for (let j = 0; j < quads; j++) {
    for (let i = 0; i < quads; i++) {
      const corner = j * side + i;

      indices.set(
        [corner, corner + side, corner + 1, corner + 1, corner + side, corner + side + 1],
        (j * quads + i) * 6,
      );
    }
  }

  return new Geometry3D({ positions, normals, indices });
}

/** The ground as tiles, each with its levels, finest first */
function makeTiles(): DetailLevel[][] {
  const out: DetailLevel[][] = [];
  const tile = SIZE / TILES;

  for (let j = 0; j < TILES; j++) {
    for (let i = 0; i < TILES; i++) {
      out.push(simplifyLevels(patch(i * tile - SIZE / 2, j * tile - SIZE / 2, tile, QUADS / TILES)));
    }
  }

  return out;
}

/** The bench's `create`: the scene for one variant's knobs */
export function createTerrainScene(stage: PixiStage, { draw, orbit, shadows }: TerrainKnobs) {
  const { view, lights, renderer } = stage;
  const material = new Material3D({ baseColor: 0x9fb48a, roughness: 0.9 });
  const levels =
    draw === 'tiles'
      ? (tiles ??= makeTiles())
      : [[{ geometry: (whole ??= patch(-SIZE / 2, -SIZE / 2, SIZE, QUADS)), error: 0 }]];
  const meshes = levels.map(
    (tile) =>
      new Mesh3D({
        geometry: tile[0].geometry,
        material,
        renderPipeId: draw === 'meshlets' ? 'meshlets' : 'mesh',
        castShadow: true,
        parent: view.root,
      }),
  );
  const levelPick = new LevelPick(meshes, levels);
  const fxaa = new FxaaEffect();
  const target = { x: 0, y: heightAt(0, 0) + EYE_HEIGHT, z: 0 };

  function stand(angle: number): void {
    const x = Math.sin(angle) * WALK_RADIUS;
    const z = Math.cos(angle) * WALK_RADIUS;

    view.camera.position.set(x, heightAt(x, z) + EYE_HEIGHT, z);
    view.camera.lookAt(target);
  }

  meshlets.pixelError = 1;
  meshlets.shadowError = 1;
  view.passes = [fxaa];
  view.shadowQuality = 'medium';
  view.shadowFilter = 'pcf';
  view.camera.fov = 50;
  view.camera.near = 0.1;
  view.camera.far = 400;
  lights.sun.castShadow = true;
  lights.sun.shadow.update = shadows === 'kept' ? 'manual' : 1;
  lights.sun.position.set(-40, 60, 30);
  lights.sun.lookAt({ x: 0, y: 0, z: 0 });
  lights.sun.shadow.bounds = new Box(
    new Vector3(-SIZE / 2, -RELIEF, -SIZE / 2),
    new Vector3(SIZE / 2, RELIEF, SIZE / 2),
  );
  stand(0);
  lights.sun.refreshShadows();

  return {
    simulate(seconds: number) {
      if (orbit) stand((seconds / LAP_SECONDS) * Math.PI * 2);
    },
    update() {
      // A tile at another level casts another shadow, so a kept map is drawn again.
      if (draw === 'tiles' && levelPick.update(view.camera, renderer.canvas.height, 1)) lights.sun.refreshShadows();
    },
    destroy() {
      view.passes = [];
      fxaa.destroy();
      lights.sun.shadow.update = 1;
      for (const mesh of meshes) mesh.destroy();
      material.destroy();
    },
  };
}
