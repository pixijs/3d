/** Building kit. Pack every face of one design into a single indexed geometry, ready to share across lots. */
import { Geometry3D } from '@pixi/3d';

import { enamel, paint } from './atlas';

type Point = [number, number, number];
const { roof, steel } = paint;

export function builder() {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Counter-clockwise from bottom left. Leave a gutter around each tile for the smaller mip levels.
  function face(a: Point, b: Point, c: Point, d: Point, tile: number, span = 1, rows = 0, pane = 0) {
    const i = positions.length / 3;
    // The centre of each solid tile is free for a second finish. Solids read only the corner.
    const region = tile >= paint.paving ? tile - paint.paving + steel : tile;
    const inset = tile >= paint.paving ? 1 / 16 : 0.022;
    const swatch = tile >= enamel.rubber;
    const solid = swatch || (tile >= steel && tile < paint.sign);
    const size = solid ? 0 : (1 - inset * 2) / 4;
    // The observatory selects a single pane by its address in the 16-by-16 glazing grid.
    const u = swatch
      ? ((tile - enamel.rubber) * 24 + 12) / 2048
      : ((region % 4) + inset) / 4 + (size * (pane % 16)) / 16;
    const v = swatch ? (1536 - 12) / 2048 : (Math.floor(region / 4) + inset) / 4 + (size * Math.floor(pane / 16)) / 16;
    const r = u + size * span;
    const s = v + size * (rows ? rows / 16 : tile < steel ? Math.min(1, Math.max(0.07, (d[1] - a[1]) / 85)) : 1);
    positions.push(...a, ...b, ...c);
    if (c !== d) positions.push(...d);
    uvs.push(u, s, r, s, r, v);
    if (c !== d) uvs.push(u, v);
    const x = b[0] - a[0],
      y = b[1] - a[1],
      z = b[2] - a[2];
    const dx = d[0] - a[0],
      dy = d[1] - a[1],
      dz = d[2] - a[2];
    const nx = y * dz - z * dy,
      ny = z * dx - x * dz,
      nz = x * dy - y * dx;
    const length = Math.hypot(nx, ny, nz);
    for (let j = 0; j < (c === d ? 3 : 4); j++) normals.push(nx / length, ny / length, nz / length);
    indices.push(i, i + 1, i + 2);
    if (c !== d) indices.push(i, i + 2, i + 3);
  }

  // Y is the base of the piece. An offset at the top makes a leaning pylon or a cable.
  function box(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    depth: number,
    tile: number,
    top = tile < 8 ? roof : tile,
    lean = 0,
  ) {
    const l = x - w / 2,
      r = x + w / 2,
      f = z + depth / 2,
      b = z - depth / 2,
      t = y + h;
    const a: Point = [l, y, f],
      c: Point = [r, y, f],
      d: Point = [r, y, b],
      e: Point = [l, y, b];
    const A: Point = [l + lean, t, f],
      C: Point = [r + lean, t, f],
      D: Point = [r + lean, t, b],
      E: Point = [l + lean, t, b];
    face(a, c, C, A, tile);
    face(c, d, D, C, tile);
    face(d, e, E, D, tile);
    face(e, a, A, E, tile);
    if (top === paint.paving) {
      for (let end = b; end < f; end += 12) {
        face([l, t, end + 12], [r, t, end + 12], [r, t, end], [l, t, end], top);
      }
    } else face(A, C, D, E, top);
    face(e, d, c, a, tile < 8 ? steel : tile);
  }

  // Work from left to right on any of the four elevations. Positive depth always projects into the street.
  function elevation(side: number, distance: number, centre = 0) {
    const right = [1, 0, -1, 0][side];
    const front = [0, 1, 0, -1][side];
    function at(u: number, y: number, offset: number): Point {
      return [centre + right * u + front * (distance + offset), y, right * (distance + offset) - front * u];
    }
    function panel(u: number, y: number, offset: number, w: number, h: number, tile: number, rows = 0) {
      const l = u - w / 2,
        r = u + w / 2;
      face(at(l, y, offset), at(r, y, offset), at(r, y + h, offset), at(l, y + h, offset), tile, 1, rows);
    }
    function trim(u: number, y: number, offset: number, w: number, h: number, thickness: number, tile: number) {
      const [x, , z] = at(u, y, offset);
      box(x, y, z, right ? w : thickness, h, right ? thickness : w, tile);
    }
    return { at, panel, trim };
  }

  // A ring section with a sloping wall, for the observatory's flared decks and the round office towers.
  function drum(y: number, h: number, radius: number, endRadius: number, tile: number, segments = 32) {
    for (let i = 0; i < segments; i++) {
      const a = (i * 2 * Math.PI) / segments,
        b = ((i + 1) * 2 * Math.PI) / segments;
      const x = Math.sin(a),
        z = Math.cos(a),
        u = Math.sin(b),
        v = Math.cos(b);
      const p: Point = [x * radius, y, z * radius],
        q: Point = [u * radius, y, v * radius];
      const r: Point = [u * endRadius, y + h, v * endRadius],
        s: Point = [x * endRadius, y + h, z * endRadius];
      face(p, q, r, s, tile, 0.16);
      const top: Point = [0, y + h, 0],
        base: Point = [0, y, 0];
      // The caps have a single triangle per segment.
      face(s, r, top, top, tile < 8 ? roof : tile);
      face(q, p, base, base, tile < 8 ? steel : tile);
    }
  }
  function geometry() {
    return new Geometry3D({
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      uvs: new Float32Array(uvs),
      indices: new Uint32Array(indices),
      quantizeNormals: false,
    });
  }
  return { box, drum, face, elevation, geometry };
}
