/** Office shells with inset glass, projecting concrete slabs, vertical fins and rooftop machinery. */
import { builder } from './architecture';
import { paint, randomStream } from './atlas';

const { steel, ink, roof, amber, ice, rose } = paint;
export const STOREY = 4.2;
type Kit = ReturnType<typeof builder>;

// Keep the grid of structural bays in register with the eight pairs of panes in each atlas tile.
function curtainWall(kit: Kit, type: number, y: number, w: number, d: number, floors: number, light: number) {
  const { elevation, box } = kit;
  const h = floors * STOREY;
  const slab = 0.54;
  const wallHeight = h - slab;
  const ribs = type % 3 !== 1;
  const ledge = type % 4 === 2 ? 1.05 : 0.42;
  for (let side = 0; side < 4; side++) {
    const span = side % 2 ? d : w;
    const { panel, trim } = elevation(side, (side % 2 ? w : d) / 2);
    // A second panel restarts the atlas on the tallest uninterrupted wall.
    for (let row = 0; row < floors; row += 16) {
      const count = Math.min(16, floors - row);
      panel(0, y + row * STOREY, 0, span, count * STOREY, type % 8, count);
    }
    const step = ribs ? 1 : 2;
    for (let bay = -4; bay <= 4; bay += step) {
      const x = (bay * span) / 8;
      const main = bay % 4 === 0;
      const depth = main ? 0.91 : ribs ? 0.42 : 0.23;
      trim(x, y, depth / 2 - 0.04, main ? 0.5 : 0.19, wallHeight, depth, main ? steel : ink);
      if (main && type % 4 === 0) trim(x, y + 0.35, depth, 0.09, wallHeight - 0.35, 0.12, light);
    }
    if (type % 4 === 2) {
      for (let floor = 1; floor < floors; floor++) {
        const level = y + floor * STOREY;
        trim(0, level + 0.91, ledge - 0.04, span, 0.095, 0.13, roof);
        for (const x of [-0.46, 0, 0.46]) trim(x * span, level, ledge - 0.04, 0.1, 0.92, 0.12, steel);
      }
    }
  }
  for (let floor = 1; floor < floors; floor++) {
    const level = y + floor * STOREY;
    box(0, level - 0.25, 0, w + 2 * ledge, 0.36, d + 2 * ledge, steel, roof);
  }
  box(0, y + wallHeight, 0, w + 1.6, slab, d + 1.6, ink, roof);
  if (type % 3 !== 0) box(0, y + h - 0.31, 0, w + 1.68, 0.12, d + 1.68, light);
}

function roundTower(kit: Kit, y: number, floors: number, type: number, light: number) {
  const { drum, box } = kit;
  const h = floors * STOREY;
  // Drums and ribs have their own top faces. Stop them under the slab so only its top draws the roof.
  const slab = 0.6;
  const wallHeight = h - slab;
  drum(y, wallHeight, 15, 15, type % 8, 24);
  for (let i = 0; i < 24; i++) {
    const angle = (i * Math.PI) / 12;
    box(Math.sin(angle) * 15, y, Math.cos(angle) * 15, 0.39, wallHeight, 0.39, steel);
  }
  for (let floor = 1; floor < floors; floor++) {
    drum(y + floor * STOREY - 0.32, 0.39, 15.15, 15.75, steel, 24);
  }
  drum(y + wallHeight, slab, 16, 16, ink, 24);
  drum(y + h - 0.41, 0.18, 16.1, 16.1, light, 24);
  drum(y + h, 1.3, 12, 12, roof, 24);
}

function rooftop(kit: Kit, y: number, type: number) {
  const { box } = kit;
  box(0, y, 0, 10, 2.7, 9, steel, roof);
  box(0, y + 2.7, 0, 10.45, 0.21, 9.45, ink, roof);
  // Raised vents on skids with individual louvres, connected by a service duct.
  for (const x of [-2.65, 2.65]) {
    box(x, y + 2.91, 0, 3.65, 0.34, 6, ink);
    box(x, y + 3.25, 0, 3.25, 1.44, 5.7, roof, ink);
    for (let k = -4; k <= 4; k++) box(x, y + 4.69, k * 0.59, 3, 0.13, 0.21, steel);
  }
  box(0, y + 3.45, 0, 2.2, 0.8, 1.35, steel, roof);
  if (type % 3 === 1) {
    box(0, y + 3, 2, 0.68, 8, 0.68, ink);
    box(0, y + 11, 2, 0.26, 5, 0.26, roof);
    box(0, y + 16, 2, 0.54, 0.64, 0.54, rose);
    for (let k = 0; k < 3; k++) box(0, y + 8 + k, 2, 2.8 - k * 0.6, 0.15, 0.18, steel);
  }
}

export function office(type: number, floors: number) {
  const kit = builder();
  const rand = randomStream(53 + type * 351);
  const light = [rose, amber, ice][type % 3];
  const w = 22 + rand() * 13,
    d = 20 + rand() * 14;
  const steps = 1 + (type % 4);
  const top = floors * STOREY;

  if (type % 7 === 0) {
    roundTower(kit, 0, floors, type, light);
    rooftop(kit, top + 1.3, type);
  } else {
    for (let i = 0; i < steps; i++) {
      const start = Math.floor((i * floors) / steps);
      const end = Math.floor(((i + 1) * floors) / steps);
      curtainWall(kit, type, start * STOREY, w - i * 3, d - i * 2, end - start, light);
    }
    rooftop(kit, top, type);
  }
  return kit.geometry();
}
