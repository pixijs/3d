/** A seeded street grid, two downtown clusters and a skyline of shared tower designs. */
import type { Geometry3D } from '@pixi/3d';

import { arcade, LOBBY_HEIGHT } from './arcade';
import { builder } from './architecture';
import { paint, randomStream } from './atlas';
import { avenue, lanterns, marketLane, waterfront } from './furniture';
import { observatory, TOWER } from './observatory';
import { office, STOREY } from './towers';

const { ink, steel, roof, rose, amber, ice, sign } = paint;
export const LOT = 48;
export const BANK = 116;
export const BRIDGE = 168;
export const FOOTBRIDGE = BRIDGE + 18;
const ROWS = 32;
const COLUMNS = 25;
export const CITY_EDGE = BANK + LOT * COLUMNS + 15;
export const CITY_END = LOT * (ROWS + 0.5);
export const FIRST_OFFICE = BANK + 10 + LOT / 2;
export const FIRST_ROAD = FIRST_OFFICE - LOT / 2;
export const RAIL_CROSSINGS = [BRIDGE, BRIDGE - 528, BRIDGE + 528, BRIDGE - 1056];
export const RAIL_PIERS = [135, 183, 231, 279, 327];

function twinGate() {
  const { box, elevation, geometry } = builder();
  for (const side of [-1, 1]) {
    const x = side * 23;
    box(x, 0, 0, 24, 142, 34, 1);
    for (let floor = 1; floor < 28; floor++) box(x, floor * 5, 0, 25.2, 0.33, 35.2, steel, roof);
    for (let wall = 0; wall < 4; wall++) {
      const width = wall % 2 ? 34 : 24;
      const { trim, panel } = elevation(wall, wall % 2 ? 12 : 17, x);
      for (let i = -4; i <= 4; i++) trim((width * i) / 8, 0, 0.4, 0.24, 142, 0.9, steel);
      trim(0, 4.32, 0.7, width, 0.35, 2.5, ink);
      trim(0, 4.42, 1.97, width, 0.09, 0.08, ice);
      trim(0, 0, 0.56, 6.32, 4.32, 1.18, ink);
      panel(0, 0, 1.16, 5.7, 3.42, paint.door);
      trim(0, 0, 1.21, 0.12, 3.42, 0.14, steel);
      for (const direction of [-1, 1]) trim(2.92 * direction, 0.1, 1.2, 0.09, 3.4, 0.13, ice);
    }
    box(x, 142, 0, 23, 11, 32, 3);
    for (const edge of [-1, 1]) {
      box(x + edge * 12, 0, 18, 1, 145, 1, ice);
      box(x + edge * 12, 0, -18, 1, 145, 1, ice);
    }
  }
  box(0, 119, 0, 75, 26, 37, ink);
  for (let i = -7; i <= 7; i++) box(i * 4.8, 118.6, 0, 0.46, 0.48, 36.9, steel);
  box(0, 145, 0, 76, 1.2, 38, rose);
  for (const side of [-1, 1]) box(0, 120, side * 18.65, 61, 24, 0.15, sign);
  return geometry();
}

export interface Place {
  geometry: Geometry3D;
  x: number;
  y: number;
  z: number;
  height: number;
}

export function createCity() {
  const rand = randomStream(879);
  const lobbies = Array.from({ length: 4 }, (_, style) => arcade(style));
  // Reuse each design in three storey counts so a low block never has high-rise windows squashed into it.
  const offices = new Map<number, Geometry3D>();
  const lots: Place[] = [];
  const streets = builder();
  const lamps = avenue();
  const strings = lanterns(false);
  const market = lanterns(true);
  const width = CITY_EDGE - BANK,
    length = CITY_END * 2;
  for (const side of [-1, 1]) {
    const middle = side * (BANK + width / 2);
    const rail = waterfront(side, false);
    const landing = waterfront(side, true);
    streets.box(middle, -2, 0, width, 4.92, length, steel, ink);
    streets.box(side * (BANK + 3), 3, 0, 6, 1, length, steel, paint.paving);
    streets.box(side * BANK, 2, 0, 0.3, 0.6, length, amber);
    for (let col = 0; col < COLUMNS; col++) {
      const x = side * (FIRST_OFFICE + LOT * col);
      for (let row = -ROWS; row <= ROWS; row++) {
        const z = row * LOT;
        lots.push({ geometry: lamps, x: x - (side * LOT) / 2, y: 3, z, height: 1 });
        if (row < ROWS)
          lots.push({ geometry: marketLane(col, row) ? market : strings, x, y: 3, z: z + LOT / 2, height: 1 });
        if (col === 0)
          lots.push({
            geometry: Math.abs(z - FOOTBRIDGE) < LOT / 2 ? landing : rail,
            x: side * BANK,
            y: 4,
            z,
            height: 1,
          });
        if (col === 0 && row === -2 && side < 0) continue;
        if (col < 2 && row === 0 && side > 0) continue;
        const core = Math.exp(-((col - 4) ** 2 + (row + 3) ** 2) / 22);
        const outer = Math.exp(-((col - 13) ** 2 + (Math.abs(row) - 12) ** 2) / 50);
        const quay = col === 0 || (row > 0 && col < 3);
        const height = 0.13 + (quay ? 0.33 : 0.63 + core * 1.58 + outer * 1.35) * rand() ** 2;
        const type = Math.floor(rand() * 36);
        const body = height * 107 - LOBBY_HEIGHT;
        const floors = body < 28 ? 4 : body < 74 ? 11 : 26;
        const key = type * 100 + floors;
        let geometry = offices.get(key);
        if (!geometry) {
          geometry = office(type, floors);
          offices.set(key, geometry);
        }
        lots.push(
          { geometry: lobbies[type % 4], x, y: 3, z, height: 1 },
          { geometry, x, y: 3 + LOBBY_HEIGHT, z, height: body / (floors * STOREY) },
        );
      }
    }
  }
  lots.push(
    { geometry: observatory(), ...TOWER, height: 1 },
    { geometry: twinGate(), x: 174, y: 3, z: 0, height: 1 },
    { geometry: streets.geometry(), x: 0, y: 0, z: 0, height: 1 },
  );
  return lots;
}
