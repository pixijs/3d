/**
 * Points sorted into a grid of cells, to find the nearest one nothing has taken yet
 *
 * A cluster grows through the triangles that share its vertices, and a group through the clusters that share its
 * border. A mesh made of separate parts, as a building's windows or a tree's leaves are, runs out of both at once;
 * the grid then hands over the nearest part instead, so parts with no edge in common still fill a cluster and a group.
 */

/** Cells along the longest side of the grid, at most */
const MAX_CELLS = 64;
/** How many cells away the search looks before it gives up: about this many times the points' usual spacing */
const REACH = 4;

export class PointGrid {
  private readonly _min = [Infinity, Infinity, Infinity];
  private readonly _cells = [1, 1, 1];
  private readonly _edge: number;
  /** Where each cell's points start in `_items`, and how many of them were free when last looked at */
  private readonly _start: Uint32Array;
  private readonly _free: Uint32Array;
  private readonly _items: Uint32Array;

  /**
   * @param _points - Three floats a point.
   * @param count - How many points.
   * @param _taken - A byte per point, 1 once it is taken. The caller sets it; the grid only reads it.
   */
  constructor(
    private readonly _points: Float32Array,
    count: number,
    private readonly _taken: Uint8Array,
  ) {
    const min = this._min;
    const max = [-Infinity, -Infinity, -Infinity];

    for (let i = 0; i < count * 3; i++) {
      min[i % 3] = Math.min(min[i % 3], _points[i]);
      max[i % 3] = Math.max(max[i % 3], _points[i]);
    }

    const x = max[0] - min[0];
    const y = max[1] - min[1];
    const z = max[2] - min[2];
    const longest = Math.max(x, y, z);

    // Points on a surface: a cell as wide as their usual spacing, so it holds about one.
    this._edge = Math.max(Math.sqrt((x * y + y * z + z * x) / count), longest / MAX_CELLS) || 1;
    for (let axis = 0; axis < 3; axis++) {
      this._cells[axis] = Math.min(Math.floor((max[axis] - min[axis]) / this._edge) + 1, MAX_CELLS);
    }

    const cells = this._cells[0] * this._cells[1] * this._cells[2];

    this._start = new Uint32Array(cells + 1);
    this._free = new Uint32Array(cells);
    this._items = new Uint32Array(count);
    for (let p = 0; p < count; p++) this._free[this._cellOf(p)]++;
    for (let c = 0; c < cells; c++) this._start[c + 1] = this._start[c] + this._free[c];

    const next = this._start.slice(0, cells);

    for (let p = 0; p < count; p++) this._items[next[this._cellOf(p)]++] = p;
  }

  /** The nearest point to here that isn't taken, or -1 when none is within reach */
  public nearest(x: number, y: number, z: number): number {
    const [nx, ny, nz] = this._cells;
    const cx = this._along(x, 0);
    const cy = this._along(y, 1);
    const cz = this._along(z, 2);
    let best = -1;
    let bestSquared = Infinity;

    for (let ring = 0; ring <= REACH; ring++) {
      // Every point in this ring of cells is at least a ring less one away.
      if (best >= 0 && bestSquared <= ((ring - 1) * this._edge) ** 2) break;
      for (let k = Math.max(cz - ring, 0); k <= Math.min(cz + ring, nz - 1); k++) {
        for (let j = Math.max(cy - ring, 0); j <= Math.min(cy + ring, ny - 1); j++) {
          const inside = Math.abs(k - cz) < ring && Math.abs(j - cy) < ring;

          for (let i = Math.max(cx - ring, 0); i <= Math.min(cx + ring, nx - 1); i++) {
            // Cells nearer than the ring were searched on an earlier one.
            if (inside && Math.abs(i - cx) < ring) continue;

            const cell = (k * ny + j) * nx + i;
            let end = this._start[cell] + this._free[cell];

            for (let at = this._start[cell]; at < end;) {
              const point = this._items[at];

              if (this._taken[point]) {
                this._items[at] = this._items[--end];
                this._free[cell]--;
                continue;
              }

              const squared =
                (this._points[point * 3] - x) ** 2 +
                (this._points[point * 3 + 1] - y) ** 2 +
                (this._points[point * 3 + 2] - z) ** 2;

              if (squared < bestSquared) {
                bestSquared = squared;
                best = point;
              }
              at++;
            }
          }
        }
      }
    }

    return best;
  }

  private _along(value: number, axis: number): number {
    return Math.max(0, Math.min(Math.floor((value - this._min[axis]) / this._edge), this._cells[axis] - 1));
  }

  private _cellOf(point: number): number {
    const i = this._along(this._points[point * 3], 0);
    const j = this._along(this._points[point * 3 + 1], 1);
    const k = this._along(this._points[point * 3 + 2], 2);

    return (k * this._cells[1] + j) * this._cells[0] + i;
  }
}
