/**
 * `raycast-all`: `View3D.raycastAll` from the camera through 8 points a frame, judged on `cpu.update`, where the
 * casts run. Every mesh is passive: `raycastAll` needs no `eventMode`, and walks every visible mesh.
 *
 * - `field`: `picking-large`'s field, 4096 cubes on a 32 × 16 × 8 grid over the view, so its numbers compare with
 *   `picking-large --variant field`, which finds only the nearest hit and only among interactive meshes.
 * - `field-16k`: the same view filled with 16,384 smaller cubes on a 64 × 32 × 8 grid, for how the walk scales.
 * - `level`: those 16,384 cubes merged into one mesh of 196,608 triangles, as an editor merges a level, so each
 *   cast walks the mesh's bvh and returns every triangle it crosses. The bvh is built before timing starts.
 */

import { CubeGeometry, Geometry3D, Material3D, Mesh3D, Ray } from '@pixi/3d';
import type { RaycastHit3D } from '@pixi/3d';
import { frame } from 'benchy';

import type { PixiStage } from './stage.ts';

const CASTS = 8;
const FRAMES = 60;
const LAYERS = 8;

/** One cube's corners and triangles, as `CubeGeometry` would give with no normals or UVs */
const CUBE_CORNERS = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1];
const CUBE_TRIANGLES = [
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3,
];

frame('raycast-all', {
  variants: {
    field: { cols: 32, rows: 16, merged: false },
    'field-16k': { cols: 64, rows: 32, merged: false },
    level: { cols: 64, rows: 32, merged: true },
  },
  primary: 'cpu.update',
  create({ view, rng }: PixiStage, { cols, rows, merged }) {
    const camera = view.camera;
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    const pixelsPerTan = view.height / 2 / tanHalf;
    const aspect = view.width / view.height;
    const halfHeight = camera.position.z * tanHalf;
    const spacing = Math.min((1.8 * halfHeight * aspect) / cols, (1.8 * halfHeight) / rows);
    const halfSize = (spacing * 0.8) / 2;
    const material = new Material3D({ baseColor: 0x4f9ed9 });
    const count = cols * rows * LAYERS;

    const centre = (i: number): [number, number, number] => [
      ((i % cols) - (cols - 1) / 2) * spacing,
      ((Math.floor(i / cols) % rows) - (rows - 1) / 2) * spacing,
      (Math.floor(i / (cols * rows)) - (LAYERS - 1) / 2) * spacing,
    ];

    let geometry: Geometry3D;
    if (merged) {
      const positions = new Float32Array(count * 24);
      const indices = new Uint32Array(count * 36);
      for (let i = 0; i < count; i++) {
        const [x, y, z] = centre(i);
        for (let c = 0; c < 8; c++) {
          positions[i * 24 + c * 3] = x + CUBE_CORNERS[c * 3]! * halfSize;
          positions[i * 24 + c * 3 + 1] = y + CUBE_CORNERS[c * 3 + 1]! * halfSize;
          positions[i * 24 + c * 3 + 2] = z + CUBE_CORNERS[c * 3 + 2]! * halfSize;
        }
        for (let k = 0; k < 36; k++) indices[i * 36 + k] = i * 8 + CUBE_TRIANGLES[k]!;
      }
      geometry = new Geometry3D({ positions, indices });
      geometry.buildBvh();
      view.root.addChild(new Mesh3D({ geometry, material, castShadow: false, receiveShadow: false }));
    } else {
      geometry = new CubeGeometry({ width: 1, height: 1, depth: 1 });
      for (let i = 0; i < count; i++) {
        const [x, y, z] = centre(i);
        const mesh = new Mesh3D({ geometry, material, castShadow: false, receiveShadow: false });
        mesh.position.set(x, y, z);
        mesh.scale.set(halfSize * 2);
        view.root.addChild(mesh);
      }
    }

    const points: { x: number; y: number }[] = [];
    for (let i = 0; i < CASTS * FRAMES; i++) {
      points.push({
        x: view.width / 2 + rng.range(-0.9 * tanHalf * aspect, 0.9 * tanHalf * aspect) * pixelsPerTan,
        y: view.height / 2 + rng.range(-0.9 * tanHalf, 0.9 * tanHalf) * pixelsPerTan,
      });
    }

    const ray = new Ray();
    const hits: RaycastHit3D[] = [];
    let first = 0;

    return {
      simulate(seconds) {
        first = (Math.round(seconds * 60) % FRAMES) * CASTS;
      },
      update() {
        const end = first + CASTS;
        for (let i = first; i < end; i++) view.raycastAll(view.screenToRay(points[i]!, ray, true), hits);
      },
      destroy() {
        geometry.destroy();
        material.destroy();
      },
    };
  },
});
