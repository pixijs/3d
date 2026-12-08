/**
 * The props the lesson needs but doesn't teach: each block type's colour, where the logo and the clouds stand, and
 * where the camera starts
 */

import type { PointData3D } from '@pixi/3d';

import { CLAY, DARK_ORANGE } from '../shared/theme/palette';
import { BLOCK } from './terrain';

/** Where the camera starts and what it looks at: the whole island, a little from above, with sky over the clouds */
export const CAMERA = { fov: 40, position: { x: 0, y: 17, z: 33 }, target: { x: 0, y: 2.5, z: -1 } };

/** The logo hovers in front of the tallest hill */
export const LOGO_POSITION: PointData3D = { x: 0, y: 8, z: 6 };

/** The x past which a drifting cloud wraps round to the far side, and how far it jumps back */
export const CLOUD_WRAP = { at: 28, by: 64 };

/**
 * Each block type's colour, by its number. Sand is the amber `DARK_ORANGE`, the orange that holds on both themes: the
 * colours are baked into the quads, so they don't follow a theme change the way a material does.
 */
export function blockPalette(): number[] {
  const palette: number[] = [];

  palette[BLOCK.sand] = DARK_ORANGE;
  palette[BLOCK.grass] = CLAY.lilac;
  palette[BLOCK.soil] = CLAY.purple;
  palette[BLOCK.stone] = CLAY.paleSky;
  palette[BLOCK.snow] = CLAY.white;
  palette[BLOCK.leaves] = CLAY.pink;
  palette[BLOCK.cloud] = CLAY.white;

  return palette;
}

/** Cloud `i`'s first corner: spread along x, at three heights, over the island but behind the logo */
export function cloudPosition(i: number): PointData3D {
  return { x: -30 + ((i * 23) % 56), y: 8.5 + (i % 3) * 0.7, z: -14 + ((i * 7) % 15) };
}
