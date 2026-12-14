/** The river's observation tower, built from a single continuous radial profile. */
import { builder } from './architecture';
import { enamel, paint } from './atlas';

export const TOWER = { x: -150, y: 3, z: -96 };
export const MAST_LIGHT = 248;
const { ink, roof, steel, amber, ice, rose } = paint;
const { chrome, glass, rubber } = enamel;
const SEGMENTS = 96;

type Point = [number, number, number];

function point(i: number, r: number, y: number): Point {
  const angle = ((i % SEGMENTS) * 2 * Math.PI) / SEGMENTS;
  return [r * Math.sin(angle), y, r * Math.cos(angle)];
}

export function observatory() {
  const { face, box, elevation, geometry } = builder();
  let radius = 22;
  let level = 0;
  let floor = 0;

  // Join consecutive edges, including the undersides. No two rings cap the same disc.
  function band(y: number, r: number, tile: number, accent = tile, period = 1) {
    for (let i = 0; i < SEGMENTS; i++) {
      face(
        point(i, radius, level),
        point(i + 1, radius, level),
        point(i + 1, r, y),
        point(i, r, y),
        i % period === 0 ? accent : tile,
      );
    }
    level = y;
    radius = r;
  }

  // Keep one texture row per storey. The narrower shaft spans one pane over two facets.
  function windows(y: number, r: number, tile: number, bay: number) {
    const width = r < 15 ? 2 : 1;
    for (let i = 0; i < SEGMENTS; i++) {
      const left = point(i, radius, level),
        right = point(i + 1, radius, level);
      const topRight = point(i + 1, r, y),
        topLeft = point(i, r, y);
      const column = (Math.floor(i / width) + floor * 7) % 16;
      if (i % bay === 0) face(left, right, topRight, topLeft, steel);
      else
        face(
          left,
          right,
          topRight,
          topLeft,
          tile,
          1 / (16 * width),
          1,
          (floor % 16) * 16 + column + (i % width) / width,
        );
    }
    floor++;
    level = y;
    radius = r;
  }

  // A fin projects beyond the glass, following the taper between its two seats.
  function fins(lo: number, r0: number, hi: number, r1: number, step: number, depth: number, lit = false) {
    for (let i = 0; i < SEGMENTS; i += step) {
      const a = point(i, r0 - 0.1, lo),
        b = point(i + 1, r0 - 0.1, lo);
      const c = point(i + 1, r1 - 0.1, hi),
        d = point(i, r1 - 0.1, hi);
      const e = point(i, r0 + depth, lo),
        f = point(i + 1, r0 + depth, lo);
      const g = point(i + 1, r1 + depth, hi),
        h = point(i, r1 + depth, hi);
      face(a, e, h, d, ink);
      face(f, b, c, g, ink);
      face(e, f, g, h, lit && i % 24 === 0 ? ice : i % (step * 3) === 0 ? chrome : steel);
      face(a, b, f, e, ink);
      face(h, g, c, d, chrome);
    }
  }

  // Three floors behind the fluted podium, with a broad canopy over the doors.
  band(0.43, 22, ink);
  windows(4.4, 21.5, 4, 4);
  band(4.72, 23.75, ink);
  band(4.97, 23.75, amber);
  band(5.2, 21, steel);
  windows(8.6, 20.7, 1, 4);
  band(8.95, 20.7, ink);
  windows(12.4, 20, 1, 4);
  fins(0.43, 22, 12.4, 20, 4, 0.45);
  band(12.9, 20.6, chrome);
  band(13.2, 20.6, ice);
  band(14, 13, ink);
  const entry = elevation(1, 22);
  entry.trim(0, 0, 0, 6.6, 4.37, 0.81, ink);
  entry.panel(0, 0.1, 0.42, 5.85, 3.56, paint.door);
  entry.trim(0, 0.1, 0.43, 0.13, 3.6, 0.12, chrome);
  for (const side of [-1, 1]) {
    entry.trim(side * 3, 0.15, 0.44, 0.12, 3.48, 0.08, ice);
    entry.trim(side * 0.23, 1, 0.47, 0.08, 1.18, 0.12, amber);
  }
  entry.trim(0, 3.78, 0.38, 7.5, 0.13, 0.81, amber);

  // The core narrows by six metres over 36 floors. Recessed spandrels run between storeys.
  const shaft = 132 / 36;
  for (let i = 1; i <= 36; i++) {
    const y = 14 + i * shaft,
      r = 13 - i / 6;
    windows(y - 0.34, r, 1, 6);
    band(y, r, ink);
  }
  fins(14, 13, 146, 7, 6, 0.64, true);

  // Concentric recessed light tracks and radial ribs below the two-storey viewing gallery.
  band(146, 10, ink);
  band(146, 11, rose);
  band(146.55, 11.3, steel);
  band(148, 12.5, ink, chrome, 4);
  band(148, 14, steel);
  band(148.4, 14.4, ink);
  band(151.3, 18.6, roof, steel, 3);
  band(151.3, 20, ink, amber, 4);
  band(151.65, 20.2, chrome);
  band(154.8, 24.8, steel, ink, 3);
  band(154.8, 26, rose);
  band(155.35, 26.2, ink);
  band(158.8, 30.6, roof, steel, 3);
  band(158.8, 31.4, ink, ice, 3);
  band(160, 32, steel);
  band(160.9, 32, rose);
  band(161.4, 31.4, ink);
  windows(164.64, 30.9, 2, 4);
  band(164.98, 30.85, steel);
  windows(168.22, 30.35, 4, 4);
  fins(161.4, 31.4, 168.22, 30.35, 4, 0.59);
  band(168.4, 31.05, ink);
  band(168.86, 31.05, amber);
  band(169.65, 29.9, steel);

  // A ribbed crown with a maintenance walk around its shoulder.
  band(173.3, 23.1, ink, steel, 3);
  band(173.3, 24.2, roof);
  band(173.88, 24.2, steel);
  band(173.88, 22, roof);
  for (let i = 0; i < SEGMENTS; i += 2) {
    const [x, , z] = point(i, 24, 173.88);
    box(x, 173.88, z, 0.12, 1.01, 0.12, chrome);
  }
  band(174.55, 22, ink);
  band(175.38, 22, ice);
  band(176.1, 21.7, chrome);
  band(182.5, 10.9, steel, roof, 4);
  band(182.9, 10.9, ink);
  band(183.35, 10.9, amber);
  band(184.3, 7, steel);
  for (let i = 0; i < SEGMENTS; i++) {
    face(point(i, 24, 174.83), point(i + 1, 24, 174.83), point(i + 1, 24, 174.97), point(i, 24, 174.97), chrome);
  }

  // The antenna's four collars leave the slotted mast visible between the lights.
  for (let i = 0; i < 4; i++) {
    const y = 190 + i * 6,
      r = 10 - i;
    band(y - 0.4, r - 3, glass, chrome, 4);
    band(y, r, ink);
    band(y + 0.6, r, rose);
    band(y + 0.86, r - 0.5, steel);
    band(y + 0.86, r - 3.5, roof);
  }
  band(214, 3.5, glass, chrome, 4);
  band(215, 2.3, ink);
  for (let i = 1; i <= 5; i++) {
    const r = 2.3 - i * 0.32;
    band(215 + i * 6 - 0.6, r, i % 2 ? steel : roof, chrome, 12);
    band(215 + i * 6, r, ink);
  }
  band(246, 1.6, steel);
  band(246.6, 1.6, rubber);
  band(246.75, 1.23, chrome);
  for (let i = 0; i < 5; i++) {
    const h = 246.75 + i * 0.46;
    band(h + 0.33, 1.4, i === 2 ? amber : rose);
    band(h + 0.46, 1.23, rose);
  }
  fins(246.75, 1.3, 249.05, 1.3, 12, 0.19);
  band(249.05, 1.55, steel);
  band(249.25, 1.55, ink);
  const tip: Point = [0, 249.8, 0];
  for (let i = 0; i < SEGMENTS; i++) face(point(i, radius, level), point(i + 1, radius, level), tip, tip, chrome);
  return geometry();
}
