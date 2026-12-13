/**
 * The props the meshlet lesson stands on: four shapes of carved standing stone, high-poly on purpose
 *
 * Each stone is a slab with a flat foot and a rounded crown, carved with grooves and worn bumps that need the
 * triangles. The grid is welded, with one vertex at each pole and no seam, since the stones carry no UVs, and the
 * normals come from the triangles around each vertex.
 */

import { Geometry3D } from '@pixi/3d';
import type { BaseMaterial3D, Container3DOptions } from '@pixi/3d';

import type { ClayColor } from '../shared/theme/palette';
import type { DetailLevel } from './simplifyLevels';

/** The four carvings, one geometry each */
export const STONE_SHAPES = ['fluted', 'banded', 'twisted', 'knobbly'] as const;

export type StoneShape = (typeof STONE_SHAPES)[number];

/** The tall stone in the middle, then one colour a ring, outwards and round again: six materials in all */
export const STONE_COLORS: readonly ClayColor[] = ['pink', 'purple', 'sky', 'orange', 'lilac', 'paleSky'];

/** Stones in the first ring; each ring out holds this many more, so the stones stand about as far apart in each */
export const FIRST_RING_COUNT = 8;
/** The first ring's radius and the step out to each next one, in metres: room to walk between the stones */
const FIRST_RING = 3;
const RING_STEP = 2.2;
/** How much bigger the middle stone stands than a ring stone */
const CENTRE_SCALE = 1.7;

/** Where one stone stands and how: everything a `Mesh3D` needs but its material */
export interface StonePlacement {
  shape: StoneShape;
  /** Which of {@link STONE_COLORS}: 0 for the middle stone, the ring's number after that */
  color: number;
  x: number;
  z: number;
  /** Turn about y, in radians: each stone shows its broad face to the middle, give or take a little */
  yaw: number;
  /** Tilt away from upright, in radians, as old stones settle */
  lean: number;
  scale: number;
}

/** One thing that stands in the scene: its geometry at each level of detail, its material and where it stands */
export interface Prop {
  /** Finest first; the meshlet pipe takes the finest alone, and the mesh path swaps between them */
  levels: readonly DetailLevel[];
  material: BaseMaterial3D;
  place: Pick<Container3DOptions, 'position' | 'rotation' | 'quaternion' | 'scale'>;
}

/** A stone for each place, of its shape's levels and its colour's material */
export function stoneProps(
  places: readonly StonePlacement[],
  levels: Record<string, readonly DetailLevel[]>,
  materials: readonly BaseMaterial3D[],
): Prop[] {
  return places.map((stone) => ({
    levels: levels[stone.shape],
    material: materials[stone.color],
    place: {
      position: { x: stone.x, y: 0, z: stone.z },
      rotation: { x: stone.lean, y: stone.yaw, z: 0 },
      scale: stone.scale,
    },
  }));
}

/**
 * The tall stone in the middle and rings round it, each stone placed from its number alone, so runs match: 121
 * stones in five rings, 529 in eleven
 */
export function layOutRings(rings: number): StonePlacement[] {
  const stones: StonePlacement[] = [{ shape: 'twisted', color: 0, x: 0, z: 0, yaw: 0.4, lean: 0, scale: CENTRE_SCALE }];

  for (let ring = 0; ring < rings; ring++) {
    const count = FIRST_RING_COUNT * (ring + 1);
    const radius = FIRST_RING + ring * RING_STEP;
    // Each ring starts half a step round from the last, so stones don't line up in spokes.
    const offset = ring * 0.5 * ((Math.PI * 2) / count);

    for (let i = 0; i < count; i++) {
      const n = stones.length;
      const angle = offset + (i / count) * Math.PI * 2;
      const r = radius + (hash(n, 1) - 0.5) * 0.5;

      stones.push({
        shape: STONE_SHAPES[(i + ring) % STONE_SHAPES.length],
        color: 1 + (ring % (STONE_COLORS.length - 1)),
        x: Math.cos(angle) * r,
        z: Math.sin(angle) * r,
        yaw: Math.PI / 2 - angle + (hash(n, 2) - 0.5) * 0.6,
        lean: (hash(n, 3) - 0.5) * 0.12,
        scale: 0.8 + 0.35 * hash(n, 4),
      });
    }
  }

  return stones;
}

/** A number from 0 to 1 that looks random but is the same for the same stone and salt on every run */
function hash(n: number, salt: number): number {
  const x = Math.sin(n * 127.1 + salt * 311.7) * 43758.5453;

  return x - Math.floor(x);
}

/** Segments round a stone and from its foot to its crown: 48,768 triangles */
const AROUND = 192;
const UP = 128;
/** A stone's height and its half width and half depth, in metres: a slab taller than a person's shoulder */
const HEIGHT = 2.2;
const HALF_WIDTH = 0.5;
const HALF_DEPTH = 0.3;
/** Under 1 squares the slab's corners off a circle; nearer 0 makes it boxier */
const SQUARENESS = 0.6;

/** How far in, as a share of the radius, each shape's carving cuts at a point round the stone and up it */
const CARVINGS: Record<StoneShape, (angle: number, up: number) => number> = {
  // Fourteen narrow vertical grooves.
  fluted: (angle) => -0.08 * Math.pow(0.5 + 0.5 * Math.cos(14 * angle), 6),
  // Seven rings round the body, fading out over the crown.
  banded: (_angle, up) => -0.09 * Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * 7 * up), 8) * smoothstep(0.85, 0.6, up),
  // Eight grooves that wind a third of a turn from foot to crown.
  twisted: (angle, up) => -0.08 * Math.pow(0.5 + 0.5 * Math.cos(8 * (angle + 2.4 * up)), 6),
  // Worn lumps.
  knobbly: (angle, up) =>
    0.07 * Math.sin(6 * angle + 1.3) * Math.sin(5 * Math.PI * up + 0.7) + 0.03 * Math.sin(13 * angle + 9 * up),
};

/**
 * One stone's geometry, at full detail: the only one the scene makes. The meshlet pipe builds every coarser level
 * from it, and `simplifyLevels` does the same for the mesh path
 * @param shape - Which carving.
 */
export function stoneGeometry(shape: StoneShape): Geometry3D {
  const around = AROUND;
  const up = UP;
  const rings = up - 1;
  const vertexCount = rings * around + 2;
  const top = vertexCount - 1;
  const positions = new Float32Array(vertexCount * 3);
  const carve = CARVINGS[shape];

  positions.set([0, 0, 0], 0);
  positions.set([0, HEIGHT, 0], top * 3);

  for (let ring = 0; ring < rings; ring++) {
    const t = (ring + 1) / up;
    const s = t * Math.PI;
    // Near-vertical walls down to a flat foot, and a rounder crown.
    const profile = Math.pow(Math.sin(s), 0.12 + 0.48 * smoothstep(0.3, 0.9, t)) * (1 - 0.25 * t);
    const y = (HEIGHT * (1 - Math.cos(s))) / 2;

    for (let step = 0; step < around; step++) {
      const angle = (step / around) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // Weathering every shape shares, so no two faces of a stone are the same.
      const wear = 0.035 * Math.sin(3 * angle + 4 * t) + 0.02 * Math.sin(7 * angle - 9 * t + 1);
      const radius = profile * (1 + carve(angle, t) + wear);
      const v = (1 + ring * around + step) * 3;

      positions[v] = Math.sign(cos) * Math.pow(Math.abs(cos), SQUARENESS) * HALF_WIDTH * radius;
      positions[v + 1] = y;
      positions[v + 2] = Math.sign(sin) * Math.pow(Math.abs(sin), SQUARENESS) * HALF_DEPTH * radius;
    }
  }

  const indices = new Uint32Array((around * 2 + (rings - 1) * around * 2) * 3);
  const ringStart = (ring: number): number => 1 + ring * around;
  let i = 0;

  // Counter-clockwise seen from outside, so each triangle's front faces out; clay draws front faces only.
  for (let step = 0; step < around; step++) {
    const next = (step + 1) % around;

    indices.set([0, ringStart(0) + step, ringStart(0) + next], i);
    indices.set([top, ringStart(rings - 1) + next, ringStart(rings - 1) + step], i + 3);
    i += 6;

    for (let ring = 0; ring < rings - 1; ring++) {
      const a = ringStart(ring) + step;
      const b = ringStart(ring) + next;
      const c = ringStart(ring + 1) + step;
      const d = ringStart(ring + 1) + next;

      indices.set([a, c, b, b, c, d], i);
      i += 6;
    }
  }

  return new Geometry3D({ positions, indices, normals: smoothNormals(positions, indices) });
}

/** Each vertex's normal: the sum of its triangles' facings, each weighted by the triangle's area */
function smoothNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);

  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const abX = positions[b] - positions[a];
    const abY = positions[b + 1] - positions[a + 1];
    const abZ = positions[b + 2] - positions[a + 2];
    const acX = positions[c] - positions[a];
    const acY = positions[c + 1] - positions[a + 1];
    const acZ = positions[c + 2] - positions[a + 2];
    const nX = abY * acZ - abZ * acY;
    const nY = abZ * acX - abX * acZ;
    const nZ = abX * acY - abY * acX;

    for (const v of [a, b, c]) {
      normals[v] += nX;
      normals[v + 1] += nY;
      normals[v + 2] += nZ;
    }
  }

  for (let v = 0; v < normals.length; v += 3) {
    const length = Math.hypot(normals[v], normals[v + 1], normals[v + 2]) || 1;

    normals[v] /= length;
    normals[v + 1] /= length;
    normals[v + 2] /= length;
  }

  return normals;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));

  return t * t * (3 - 2 * t);
}
