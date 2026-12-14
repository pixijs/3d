/** A fixed-height ground floor with deep display cases and a central pair of doors on each street. */
import { builder } from './architecture';
import { paint } from './atlas';

export const LOBBY_HEIGHT = 5.6;
const { ink, steel, roof, ice, amber, rose } = paint;
const LAMPS = [amber, ice, rose, amber];
type Kit = ReturnType<typeof builder>;
type Wall = ReturnType<Kit['elevation']>;

// A blade sign hung end-on to the street so the name still reads from the next block.
function blade({ face }: Kit, { trim, at }: Wall, style: number) {
  trim(15, 4.45, 0.65, 0.22, 0.16, 2.1, ink);
  trim(15, 4.61, 1.47, 0.2, 2.84, 0.72, steel);
  trim(15, 4.66, 1.84, 0.12, 2.74, 0.04, LAMPS[style]);
  for (const side of [-1, 1]) {
    const x = 15 + side * 0.11;
    face(
      at(x, 7.4, 1.47 + side * 0.31),
      at(x, 4.67, 1.47 + side * 0.31),
      at(x, 4.67, 1.47 - side * 0.31),
      at(x, 7.4, 1.47 - side * 0.31),
      paint.marquee + style,
    );
  }
}

// The display cases alternate between faceted pendants and small architectural models.
function display({ face }: Kit, { trim, at }: Wall, x: number, y: number, style: number, model: boolean) {
  if (model) {
    for (let i = -1; i <= 1; i++) {
      const height = i === 0 ? 0.95 : i < 0 ? 0.42 : 0.63;
      trim(x + i * 0.31, y, -1.52, 0.28, height, 0.4, style);
    }
    trim(x, y + 0.95, -1.52, 0.08, 0.26, 0.08, LAMPS[style]);
    return;
  }
  const top = at(x, y + 1.19, -1.52),
    tip = at(x, y + 0.18, -1.52);
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3,
      b = ((k + 1) * Math.PI) / 3;
    const left = at(x + Math.sin(a) * 0.47, y + 0.85, -1.52 + Math.cos(a) * 0.47);
    const right = at(x + Math.sin(b) * 0.47, y + 0.85, -1.52 + Math.cos(b) * 0.47);
    face(left, right, top, top, k % 2 ? roof : LAMPS[style]);
    face(right, left, tip, tip, k % 2 ? LAMPS[(style + 1) % 4] : steel);
  }
  trim(x, y + 1.19, -1.52, 0.025, 3.74 - y - 1.19, 0.025, ink);
}

export function arcade(style: number) {
  const kit = builder();
  const { box, elevation, geometry } = kit;
  const light = LAMPS[style];
  const stone = style % 2 === 0 ? roof : steel;

  // Only the overhead signs extend beyond the 40 metre footprint that walking tests.
  box(0, 0, 0, 35, 4.3, 35, ink);
  box(0, 0, 0, 39.9, 0.14, 39.9, steel, roof);
  box(0, 0.14, 0, 39.1, 0.13, 39.1, ink);
  box(0, 4.25, 0, 39.5, 1.12, 39.5, ink);
  box(0, 5.37, 0, 40, 0.23, 40, stone, roof);
  box(0, 5.06, 0, 39.75, 0.055, 39.75, light);
  for (const x of [-18.7, 18.7])
    for (const z of [-18.7, 18.7]) {
      box(x, 0.27, z, 2.35, 4.05, 2.35, stone);
      box(x, 0.27, z, 2.45, 0.55, 2.45, ink);
    }

  for (let side = 0; side < 4; side++) {
    const wall = elevation(side, 20);
    const { trim, panel } = wall;
    blade(kit, wall, style);
    // Tinted back walls are behind the shelves, lamps and three layers of window framing.
    for (const dir of [-1, 1]) {
      for (const bay of [6.75, 13.9]) {
        const x = bay * dir;
        panel(x, 0.42, -2.47, 7.16, 3.83, paint.lobby);
        trim(x, 0.27, -1.4, 7.14, 0.48, 2.22, steel);
        trim(x, 0.75, -1.41, 7.17, 0.09, 2.43, stone);
        trim(x, 3.82, -1.2, 7.12, 0.43, 2.09, stone);
        trim(x, 3.74, -1.62, 5.9, 0.08, 0.32, amber);
        for (const p of [-1, 1]) trim(x + p * 1.03, 0.84, -0.54, 0.075, 2.98, 0.15, ink);
        for (let i = -1; i <= 1; i++) {
          const u = x + i * 2.05;
          const h = 0.42 + ((i + style + side + 3) % 3) * 0.3;
          trim(u, 0.84, -1.52, 1.44, h, 1.04, ink);
          trim(u, h + 0.84, -1.52, 1.5, 0.05, 1.1, light);
          display(kit, wall, u, h + 0.89, style, bay < 10 === (style % 2 === 0));
        }
        trim(x, 3.11, -0.53, 7.12, 0.085, 0.19, ink);
        trim(x, 3.25, -0.31, 7.1, 0.13, 0.59, steel);
      }
      for (const u of [3.16, 10.34, 17.54]) {
        const x = dir * u;
        trim(x, 0.27, -1.32, 0.58, 4.03, 2.44, stone);
        trim(x, 0.27, -0.47, 0.75, 0.65, 0.91, ink);
        trim(x, 1.55, -0.08, 0.13, 1.86, 0.08, light);
      }
      // The corner columns carry the same fluting as the upper floors.
      for (let j = 0; j < 5; j++) trim(dir * (18.09 + j * 0.39), 0.82, -0.11, 0.16, 3.4, 0.19, j === 2 ? light : ink);

      // Double doors, transom, metal push bars and framing under the cantilevered marquee.
      panel(1.47 * dir, 0.27, -1.88, 2.94, 3.11, paint.door);
      trim(2.24 * dir, 0.27, -1.73, 0.1, 3.08, 0.29, steel);
      trim(0.15 * dir, 1.01, -1.72, 0.065, 1.15, 0.16, amber);
      trim(2.78 * dir, 0.27, -1.28, 0.28, 3.25, 2.36, ink);
      trim(2.78 * dir, 0.5, -0.08, 0.06, 2.52, 0.08, light);
    }
    trim(0, 0.27, -1.82, 0.12, 3.11, 0.17, ink);
    trim(0, 2.79, -1.8, 5.86, 0.1, 0.18, ink);
    trim(0, 3.35, -1.23, 6.97, 0.25, 2.45, ink);
    trim(0, 3.29, -0.95, 5.15, 0.06, 0.19, amber);
    trim(0, 3.6, -1.22, 6.5, 1.41, 2.17, steel);
    panel(0, 3.65, -0.12, 6.28, 1.28, paint.marquee + style);
    for (const dir of [-1, 1]) {
      for (let i = 0; i < 3; i++) trim(dir * 11.2, 4.4 + i * 0.2, -0.21, 15.2, 0.075, 0.25, steel);
    }
  }
  return geometry();
}
