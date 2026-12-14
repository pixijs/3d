/** Repeatable blocks of street furniture. Shop streets get hanging lamps, the waterfront gets flowering trees. */
import { builder } from './architecture';
import { enamel, paint } from './atlas';

type Kit = ReturnType<typeof builder>;
type Point = [number, number, number];
const { steel, ink, ice, rose, amber, roof } = paint;
const { chrome, rubber, copper, blossom, berry, plum } = enamel;
export const POST = 2.67;
export const POST_Z = 15;

function lamp({ box }: Kit, x: number, z: number, side: number) {
  box(x, 0, z, 0.39, 0.17, 0.39, ink);
  box(x, 0.17, z, 0.24, 0.81, 0.24, steel);
  box(x, 0.98, z, 0.14, 3.45, 0.14, ink);
  box(x, 0.9, z, 0.26, 0.06, 0.26, amber);
  box(x, 4.35, z, 0.16, 0.76, 0.16, steel, steel, side * 0.64);
  box(x + side * 1.03, 5.08, z, 1.34, 0.16, 0.38, ink, chrome);
  box(x + side * 1.07, 5, z, 1.12, 0.09, 0.32, amber);
  box(x + side * 0.73, 5.23, z, 0.7, 0.1, 0.32, steel);
  // Outward-facing banners, clear of the walking lane below.
  box(x - side * 0.41, 3.88, z, 1.05, 0.08, 0.08, chrome);
  box(x - side * 0.49, 2.36, z, 0.65, 1.51, 0.065, side > 0 ? paint.red : enamel.blue);
  box(x - side * 0.49, 2.48, z, 0.67, 0.07, 0.08, side > 0 ? rose : ice);
  for (let i = -1; i <= 1; i++) box(x - side * 0.49 + i * 0.14, 2.92, z, 0.07, i === 0 ? 0.68 : 0.41, 0.08, amber);
}

// Two jagged rings and a crown break up the silhouette, without alpha-tested foliage.
function flowers({ face }: Kit, x: number, y: number, z: number, r: number) {
  const top: Point = [x, y + r * 0.91, z],
    bottom: Point = [x, y - r * 0.68, z];
  function ring(i: number, high: boolean): Point {
    const a = (i * Math.PI) / 3 + (high ? 0.31 : 0);
    const size = r * (high ? 0.8 : 1) * (i % 2 === 0 ? 1 : 0.88);
    return [x + Math.sin(a) * size, y + r * ((high ? 0.38 : -0.22) + 0.13 * (i % 2)), z + Math.cos(a) * size];
  }
  for (let i = 0; i < 6; i++) {
    const a = ring(i, false),
      b = ring(i + 1, false),
      c = ring(i + 1, true),
      d = ring(i, true);
    face(a, b, c, d, i % 3 ? berry : blossom);
    face(d, c, top, top, blossom);
    face(b, a, bottom, bottom, plum);
  }
}

function planter(kit: Kit, x: number, z: number) {
  const { box } = kit;
  box(x, 0, z, 1.24, 0.52, 2.32, ink);
  box(x, 0.52, z, 1.31, 0.095, 2.4, roof);
  box(x, 0.615, z, 1.15, 0.05, 2.23, enamel.jade);
  box(x, 0.65, z, 0.24, 2.88, 0.27, copper, ink, 0.18);
  for (const side of [-1, 1]) {
    box(x + 0.1, 2.04, z, 0.13, 1.05, 0.14, ink, ink, side * 0.99);
    flowers(kit, x + side * 1.09, 3.55, z + side * 0.48, 1.24);
    flowers(kit, x - side * 0.55, 3.64, z + side * 1.21, 1.1);
  }
  flowers(kit, x + 0.13, 4.38, z, 1.49);
}

function bench({ box }: Kit, x: number, z: number, side: number) {
  for (const end of [-1, 1]) box(x, 0, z + end * 0.92, 0.49, 0.46, 0.15, rubber);
  for (let i = -1; i <= 1; i++) {
    box(x + i * 0.17, 0.46, z, 0.15, 0.08, 2.5, copper);
    box(x + side * 0.26, 0.8 + i * 0.15, z, 0.09, 0.13, 2.5, copper);
  }
  for (const end of [-1, 1]) box(x + side * 0.31, 0.48, z + end * 0.92, 0.1, 0.55, 0.15, rubber);
}

export function waterfront(side: number, landing: boolean) {
  const kit = builder();
  const { box } = kit;
  for (const z of [-12, 12]) {
    lamp(kit, side, z, side);
    if (landing && z < 0) continue;
    planter(kit, side, z + 7);
    bench(kit, side, z + 2.8, side);
  }
  for (let z = -24; z < 24; z += 3) {
    if (landing && z >= -9 && z < -3) continue;
    box(side * 0.2, 0, z, 0.1, 1.12, 0.1, steel);
    box(side * 0.2, 1.06, z + 1.5, 0.14, 0.09, 3, chrome);
    box(side * 0.2, 0.48, z + 1.5, 0.06, 0.08, 3, steel);
    box(side * 0.2, 0.94, z, 0.13, 0.13, 0.13, amber);
  }
  return kit.geometry();
}

export function avenue() {
  const kit = builder();
  const { box } = kit;
  for (const side of [-1, 1]) {
    for (const z of [-POST_Z, POST_Z]) lamp(kit, side * POST, z, -side);
    // A pair of illuminated crossing bollards frames the zebra stripes.
    for (const z of [-19, 19]) {
      box(side * POST, 0, z, 0.21, 0.94, 0.21, ink);
      box(side * POST, 0.74, z, 0.22, 0.11, 0.22, ice);
    }
  }
  return kit.geometry();
}

// An arch of pendant lights across each pedestrian lane, tied to the façades at either end.
export function lanterns(market: boolean) {
  const kit = builder();
  const { box, face, geometry } = kit;
  for (const x of market ? [-16, -8, 0, 8, 16] : [-12, 12]) {
    for (let i = -4; i <= 4; i++) {
      const y = 4.2 + i * i * 0.066;
      if (i < 4) {
        const h = 4.2 + (i + 1) ** 2 * 0.066;
        const a: Point = [x, y, i],
          b: Point = [x, h, i + 1],
          c: Point = [x, h + 0.05, i + 1],
          d: Point = [x, y + 0.05, i];
        face(a, b, c, d, ink);
        face(b, a, d, c, ink);
      }
      if (Math.abs(i) === 4) continue;
      box(x, y - 0.2, i, 0.055, 0.45, 0.055, steel);
      box(x, y - 0.68, i, 0.34, 0.51, 0.34, i % 3 === 0 ? amber : rose);
      box(x, y - 0.75, i, 0.28, 0.07, 0.28, ink);
      box(x, y - 0.19, i, 0.35, 0.07, 0.35, ink);
    }
  }
  if (market) {
    for (const x of [-11, 11]) {
      for (const side of [-1, 1]) stall(kit, x, side);
    }
  }
  return geometry();
}

export function marketLane(col: number, row: number) {
  return col >= 0 && col < 8 && row % 6 === 0;
}

// Counter, cook, slatted awning, hot food trays and a row of stools.
function stall({ box, elevation }: Kit, x: number, side: number) {
  const shade = side > 0 ? paint.red : enamel.blue;
  const { trim, panel } = elevation(side > 0 ? 2 : 0, -3, x);
  trim(0, 0, 0.48, 5.8, 0.93, 0.85, shade);
  trim(0, 0.9, 0.54, 6, 0.12, 1.02, copper);
  trim(0, 0.78, 0.93, 5.8, 0.06, 0.1, amber);
  for (const end of [-1, 1]) {
    trim(end * 2.74, 0, 0.17, 0.12, 2.67, 0.14, ink);
    trim(end * 2.36, 1.86, 0.95, 0.4, 0.62, 0.4, amber);
    trim(end * 2.36, 2.44, 0.95, 0.43, 0.18, 0.43, ink);
    trim(end * 2.36, 1.8, 0.95, 0.43, 0.08, 0.43, ink);
  }
  trim(0, 2.59, 0.24, 6.42, 0.19, 2.16, ink);
  for (let i = -6; i <= 6; i++) {
    trim(i * 0.48, 2.51, 0.3, 0.47, 0.34, 2.19, i % 2 ? shade : enamel.pearl);
    trim(i * 0.48, 2.18, 1.28, 0.46, 0.39, 0.12, shade);
  }
  panel(0, 2.21, 1.4, 2.64, 0.44, x > 0 ? paint.marquee + 3 : paint.marquee + 2);
  for (let i = -2; i <= 2; i++) {
    trim(i, 0, 1.52, 0.15, 0.55, 0.15, ink);
    trim(i, 0.51, 1.52, 0.49, 0.09, 0.49, shade);
    trim(i, 1.03, 0.61, 0.65, 0.05, 0.46, steel);
    for (let j = -1; j <= 1; j++) trim(i + j * 0.19, 1.08, 0.62, 0.17, 0.12, 0.17, j % 2 ? enamel.ochre : enamel.coral);
  }
  box(x, 0.7, side * 3.45, 0.58, 0.79, 0.35, steel);
  box(x, 1.49, side * 3.45, 0.36, 0.34, 0.33, enamel.skin);
  for (const s of [-1, 1]) {
    trim(s * 0.086, 1.64, -0.27, 0.04, 0.05, 0.02, rubber);
    trim(s * 0.31, 1.09, -0.22, 0.15, 0.32, 0.65, enamel.pearl);
  }
  trim(0, 1.79, -0.45, 0.45, 0.18, 0.4, enamel.pearl);
  const seat = side * (x > 0 ? 1 : -1);
  for (const s of [-1, 1]) {
    trim(seat + s * 0.12, 0.49, 1.31, 0.19, 0.22, 0.68, ink);
    trim(seat + s * 0.12, 0.05, 1.11, 0.19, 0.49, 0.21, ink);
    trim(seat + s * 0.28, 1.07, 1.32, 0.13, 0.16, 0.52, enamel.skin);
  }
  trim(seat, 0.67, 1.48, 0.49, 0.64, 0.36, side > 0 ? enamel.teal : enamel.ochre);
  trim(seat, 1.3, 1.42, 0.32, 0.32, 0.34, enamel.tan);
  trim(seat, 1.52, 1.47, 0.36, 0.17, 0.39, rubber);
  trim(seat, 1.3, 1.59, 0.36, 0.24, 0.15, rubber);
}
