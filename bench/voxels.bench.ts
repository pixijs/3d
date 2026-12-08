/**
 * `voxels`: what the voxel example's island costs to draw through its own `DrawPipe`, against a `Mesh3D` per chunk
 * from the same mesher. The island is one `VoxelVolume` of 8 × 2 × 8 chunks of 32³ blocks, about 64,000 merged
 * quads, with two clouds drifting over it, under a camera that circles it from the example's opening distance, so
 * every frame culls again. The ladder: `pipe` (the island through `VoxelPipe`, no shadows), `pipe-shadow` (the sun
 * casts and the island draws into its shadow map too) and `mesh-cpu-cull` (the same quads as a `Mesh3D` per chunk,
 * four vertices and six indices each, with the same corner shading table baked into the vertex colours, no shadows).
 * The mesh arm keeps the engine's default cull, which is the practical baseline: its 72 meshes are under the 128 the
 * engine culls on the GPU from, so they cull on the CPU. The pipe has no main camera here, so it reads nothing back.
 * One difference stays: the pipe's colour bit adds a small brightness change per block, which the mesh doesn't.
 *
 * `voxels edit`: what a tap costs. `pipe` against `pipe-edit`, which digs a ball of radius 4 out of the island every
 * frame at a point that wanders over it and puts the last ball back, so each frame remeshes the chunks the two balls
 * touch and uploads their page ranges. The pipe does that in its `update`, inside the render, so it lands in
 * `cpu.render`.
 */

import { Container3D, Geometry3D, Material3D, Mesh3D, srgbToLinear } from '@pixi/3d';
import { frame } from 'benchy';

import { ChunkMesh, meshChunk } from '../examples/instancing_voxels/meshChunk.ts';
import { blockPalette, CAMERA, cloudPosition } from '../examples/instancing_voxels/scene.ts';
import { fillCloud, fillIsland } from '../examples/instancing_voxels/terrain.ts';
import { OCCLUSION } from '../examples/instancing_voxels/voxelBitGpu.ts';
import { CHUNK_SIZE, VOXEL_FACES } from '../examples/instancing_voxels/voxelFaces.ts';
import { VoxelPipe } from '../examples/instancing_voxels/VoxelPipe.ts';
import { VoxelVolume } from '../examples/instancing_voxels/VoxelVolume.ts';
import type { PixiStage } from './stage.ts';

/** As the example: a block's side in metres, and how fast the clouds drift */
const BLOCK_SIZE = 0.125;
const CLOUD_SPEED = 0.5;
const CLOUDS = 2;
/** The ball `pipe-edit` digs each frame, in blocks */
const DIG_RADIUS = 4;
/** The camera's distance from the island's middle, as the example opens */
const ORBIT = CAMERA.position.z - CAMERA.target.z;

/** A type, not an interface: benchy hands the knobs as a record, which an interface can't be assigned from */
type Knobs = { draw: string; shadow: boolean; edit: boolean };

/**
 * The pipe, handed to the stage's view through the bench's `options`, since a view takes its pipes when it is made.
 * Each job runs in a tab of its own, so each gets a new one. On the mesh arm it has no volumes and makes no GPU
 * memory.
 */
const voxels = new VoxelPipe({ material: new Material3D({ roughness: 0.9 }), palette: blockPalette() });

/** A chunk's quads as triangles: the corners the vertex stage would build, with the shading in the vertex colours */
function chunkGeometry(mesh: ChunkMesh, linear: Float32Array): Geometry3D | null {
  let quads = 0;

  for (let f = 0; f < 6; f++) quads += mesh.counts[f];
  if (quads === 0) return null;

  const positions = new Float32Array(quads * 12);
  const normals = new Float32Array(quads * 12);
  const colors = new Uint8Array(quads * 16);
  const indices = quads * 4 > 65535 ? new Uint32Array(quads * 6) : new Uint16Array(quads * 6);
  const corner = [0, 0, 0];
  let v = 0;
  let i = 0;

  for (let f = 0; f < 6; f++) {
    const { axis, sign, first, second } = VOXEL_FACES[f];
    const words = mesh.quads[f];

    for (let q = 0; q < mesh.counts[f]; q++) {
      const word0 = words[q * 2];
      const word1 = words[q * 2 + 1];
      const width = ((word0 >>> 15) & 31) + 1;
      const height = ((word0 >>> 20) & 31) + 1;
      const flip = (word0 >>> 25) & 1;
      const type = word1 & 0xffffff;

      for (let k = 0; k < 4; k++, v++) {
        // The flip turns the corner order one step, as the vertex stage does, which moves the diagonal.
        const c = (k + flip) & 3;
        const shade = OCCLUSION[(word1 >>> (24 + c * 2)) & 3];

        corner[0] = word0 & 31;
        corner[1] = (word0 >>> 5) & 31;
        corner[2] = (word0 >>> 10) & 31;
        if (sign > 0) corner[axis] += 1;
        if (c === 1 || c === 2) corner[first] += width;
        if (c >= 2) corner[second] += height;
        for (let a = 0; a < 3; a++) {
          positions[v * 3 + a] = corner[a] * BLOCK_SIZE;
          normals[v * 3 + a] = a === axis ? sign : 0;
        }
        colors[v * 4] = Math.round(linear[(type >>> 16) & 255] * shade * 255);
        colors[v * 4 + 1] = Math.round(linear[(type >>> 8) & 255] * shade * 255);
        colors[v * 4 + 2] = Math.round(linear[type & 255] * shade * 255);
        colors[v * 4 + 3] = 255;
      }
      for (const k of [0, 1, 2, 0, 2, 3]) indices[i++] = v - 4 + k;
    }
  }

  return new Geometry3D({ positions, normals, colors, indices });
}

/** A volume as a node with a `Mesh3D` per chunk that has blocks, each at its chunk's corner so it culls on its own */
function meshVolume(volume: VoxelVolume, palette: Uint32Array, material: Material3D): Container3D {
  const root = new Container3D({ position: volume.position });
  const mesh = new ChunkMesh();
  const linear = new Float32Array(256).map((_, i) => srgbToLinear(i / 255));

  for (let y = 0; y < volume.chunksY; y++) {
    for (let z = 0; z < volume.chunksZ; z++) {
      for (let x = 0; x < volume.chunksX; x++) {
        const geometry = chunkGeometry(meshChunk(volume, x, y, z, palette, mesh), linear);
        const side = CHUNK_SIZE * BLOCK_SIZE;

        if (geometry)
          new Mesh3D({ geometry, material, position: { x: x * side, y: y * side, z: z * side }, parent: root });
      }
    }
  }

  return root;
}

/** The highest block in a column, or -1 */
function top(volume: VoxelVolume, x: number, z: number): number {
  for (let y = volume.sizeY - 1; y >= 0; y--) if (volume.get(x, y, z)) return y;

  return -1;
}

function createScene({ view, lights }: PixiStage, { draw, shadow, edit }: Knobs) {
  const pipe = draw === 'pipe' ? voxels : null;

  // The pipe always offers depth draws; this says whether it takes part in the shadow pass.
  voxels.castShadow = shadow;
  view.shadowQuality = 'medium';
  view.shadowFilter = 'pcf';
  lights.sun.castShadow = shadow;
  lights.sun.position.set(-20, 30, 10);
  lights.sun.lookAt({ x: 0, y: 0, z: 0 });
  view.camera.fov = CAMERA.fov;

  // The pipe's volumes join the scene; the mesh rung's only feed the mesher and stay out of it.
  const parent = pipe ? view.root : undefined;
  const island = new VoxelVolume({
    chunks: { x: 8, y: 2, z: 8 },
    blockSize: BLOCK_SIZE,
    solidBelow: true,
    position: { x: -16, y: 0, z: -16 },
    parent,
  });
  const clouds: VoxelVolume[] = [];

  fillIsland(island);
  for (let i = 0; i < CLOUDS; i++) {
    const cloud = new VoxelVolume({
      chunks: { x: 2, y: 1, z: 1 },
      blockSize: BLOCK_SIZE,
      position: cloudPosition(i),
      parent,
    });

    fillCloud(cloud, i + 1);
    clouds.push(cloud);
  }

  const meshMaterial = new Material3D({ roughness: 0.9, vertexColors: true });
  const table = new Uint32Array(256);

  blockPalette().forEach((color, type) => (table[type] = color));

  const meshed = pipe ? [] : [island, ...clouds].map((volume) => meshVolume(volume, table, meshMaterial));
  const drifting = pipe ? clouds : meshed.slice(1);

  if (!pipe) view.root.addChild(...meshed);

  const original = island.voxels.slice();
  let last: { x: number; y: number; z: number } | null = null;

  /** Puts the island's blocks in the last ball's box back as they began */
  function restore({ x, y, z }: { x: number; y: number; z: number }): void {
    const reach = DIG_RADIUS + 1;
    const x0 = Math.max(0, x - reach);
    const x1 = Math.min(island.sizeX - 1, x + reach);

    for (let by = Math.max(0, y - reach); by <= Math.min(island.sizeY - 1, y + reach); by++) {
      for (let bz = Math.max(0, z - reach); bz <= Math.min(island.sizeZ - 1, z + reach); bz++) {
        const row = (by * island.sizeZ + bz) * island.sizeX;

        island.voxels.set(original.subarray(row + x0, row + x1 + 1), row + x0);
      }
    }
    island.markDirty(x - reach - 1, y - reach - 1, z - reach - 1, x + reach + 1, y + reach + 1, z + reach + 1);
  }

  return {
    simulate(seconds: number) {
      const angle = seconds * 0.4;
      view.camera.position.set(Math.sin(angle) * ORBIT, CAMERA.position.y, Math.cos(angle) * ORBIT);
      view.camera.lookAt({ x: 0, y: CAMERA.target.y, z: 0 });
      drifting.forEach((cloud, i) => (cloud.position.x = cloudPosition(i).x + seconds * CLOUD_SPEED));

      if (!edit) return;
      if (last) restore(last);

      const x = Math.round(island.sizeX / 2 + 70 * Math.sin(seconds * 1.3));
      const z = Math.round(island.sizeZ / 2 + 70 * Math.cos(seconds * 0.9));
      const y = Math.max(0, top(island, x, z));

      island.fillSphere(x + 0.5, y + 0.5, z + 0.5, DIG_RADIUS, 0);
      last = { x, y, z };
    },
    update() {},
    destroy() {
      // The volumes leave the pipe with their nodes; the pipe goes with the tab.
      for (const node of [island, ...clouds, ...meshed]) node.destroy({ children: true, geometry: true });
      meshMaterial.destroy();
    },
  };
}

frame('voxels', {
  variants: {
    pipe: { draw: 'pipe', shadow: false, edit: false },
    'pipe-shadow': { draw: 'pipe', shadow: true, edit: false },
    'mesh-cpu-cull': { draw: 'mesh', shadow: false, edit: false },
  },
  primary: 'gpu.frame',
  options: { pipes: [voxels] },
  create(stage: PixiStage, knobs: Knobs) {
    return createScene(stage, knobs);
  },
});

frame('voxels edit', {
  variants: {
    pipe: { draw: 'pipe', shadow: false, edit: false },
    'pipe-edit': { draw: 'pipe', shadow: false, edit: true },
  },
  primary: 'cpu.frame',
  options: { pipes: [voxels] },
  create(stage: PixiStage, knobs: Knobs) {
    return createScene(stage, knobs);
  },
});
