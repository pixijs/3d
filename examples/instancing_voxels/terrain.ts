/**
 * Fills the island and the clouds with blocks, from a seeded value noise, so every run builds the same world
 *
 * The island is hills of lilac over purple soil, orange sand at the shore, pale sky and white rock on the peaks and
 * pink trees, fading to nothing before the edge of its square so no straight edge shows.
 */

import type { VoxelVolume } from './VoxelVolume';

/** Block types; the pipe's palette gives each its colour */
export const BLOCK = { sand: 1, grass: 2, soil: 3, stone: 4, snow: 5, leaves: 6, cloud: 7 } as const;

/** Blocks of height for 1 of noise: the tallest hills reach about this high */
const HILL_HEIGHT = 58;
/** Where the shore starts, as a share of the half-width from the centre; the land falls to nothing by the edge */
const SHORE = 0.62;
/** Blocks of lilac turf and of soil under it, before stone */
const TURF_DEPTH = 1;
const SOIL_DEPTH = 5;
/** Heights in blocks where sand gives way to turf, and turf to stone and then snow */
const SAND_LINE = 4;
const STONE_LINE = 32;
const SNOW_LINE = 38;

function hash(x: number, z: number, seed: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 2147483647);

  h = Math.imul(h ^ (h >>> 13), 1274126177);

  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smoothly interpolated value noise on a unit grid, 0 to 1 */
function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = x - x0;
  const tz = z - z0;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash(x0, z0, seed);
  const b = hash(x0 + 1, z0, seed);
  const c = hash(x0, z0 + 1, seed);
  const d = hash(x0 + 1, z0 + 1, seed);

  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** Four octaves, each half the size and half the weight of the last, 0 to 1 */
function fractalNoise(x: number, z: number, seed: number): number {
  let sum = 0;
  let weight = 0.5;
  let scale = 1;

  for (let octave = 0; octave < 4; octave++) {
    sum += valueNoise(x * scale, z * scale, seed + octave) * weight;
    weight *= 0.5;
    scale *= 2;
  }

  return sum / 0.9375;
}

/** The ground's height in blocks at a column, 0 where there is none */
function islandHeight(x: number, z: number, size: number): number {
  const half = size / 2;
  const dx = (x - half) / half;
  const dz = (z - half) / half;
  // A wobbling coast, so the island isn't round.
  const coast = SHORE + 0.18 * (fractalNoise(x / 40, z / 40, 7) - 0.5);
  const fromCentre = Math.sqrt(dx * dx + dz * dz);
  const land = Math.min(1, Math.max(0, (1 - fromCentre / (coast + 0.3)) / 0.35));
  const hills = fractalNoise(x / 64, z / 64, 1);

  return Math.floor(land * land * (3 - 2 * land) * (4 + hills * hills * HILL_HEIGHT));
}

/** Pink balls of leaves on a few turf columns, picked by hash so the same ones grow every run */
function plantTrees(volume: VoxelVolume, heights: Uint8Array): void {
  const size = volume.sizeX;

  for (let z = 8; z < size - 8; z += 4) {
    for (let x = 8; x < size - 8; x += 4) {
      const h = heights[z * size + x];

      if (h <= SAND_LINE + 2 || h >= STONE_LINE - 4 || hash(x, z, 99) > 0.05) continue;

      const radius = 2.5 + hash(x, z, 5) * 1.5;

      for (let y = h; y < h + 3; y++) volume.set(x, y, z, BLOCK.soil);
      volume.fillSphere(x + 0.5, h + 3 + radius * 0.6, z + 0.5, radius, BLOCK.leaves);
    }
  }
}

/** Fills a square volume with the island: hills in the middle falling to a sandy shore */
export function fillIsland(volume: VoxelVolume): void {
  const size = volume.sizeX;
  const voxels = volume.voxels;
  const heights = new Uint8Array(size * size);
  const layer = size * size;

  voxels.fill(0);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const h = Math.min(volume.sizeY - 8, islandHeight(x, z, size));

      heights[z * size + x] = h;

      for (let y = 0; y < h; y++) {
        const depth = h - 1 - y;
        let type: number = BLOCK.stone;

        if (h <= SAND_LINE) type = BLOCK.sand;
        else if (h >= SNOW_LINE && depth < 2) type = BLOCK.snow;
        else if (h >= STONE_LINE) type = BLOCK.stone;
        else if (depth < TURF_DEPTH) type = BLOCK.grass;
        else if (depth < TURF_DEPTH + SOIL_DEPTH) type = BLOCK.soil;

        voxels[y * layer + z * size + x] = type;
      }
    }
  }

  plantTrees(volume, heights);
  volume.markAllDirty();
}

/** Fills a volume with a cloud: overlapping balls along its middle, cut flat underneath */
export function fillCloud(volume: VoxelVolume, seed: number): void {
  const base = 6;
  const midZ = volume.sizeZ / 2;
  const puffs = 7;

  volume.voxels.fill(0);
  for (let i = 0; i < puffs; i++) {
    const t = (i + 0.5) / puffs;
    const radius = 3 + 6 * Math.sin(t * Math.PI) * (0.6 + 0.4 * hash(i, seed, 3));

    volume.fillSphere(
      6 + t * (volume.sizeX - 12),
      base + radius * 0.25,
      midZ + (hash(i, seed, 4) - 0.5) * 10,
      radius,
      BLOCK.cloud,
    );
  }
  // Every layer under the base goes, which leaves the flat bottom clouds have.
  volume.voxels.fill(0, 0, base * volume.sizeZ * volume.sizeX);
  volume.markAllDirty();
}
