import type { PointData } from 'pixi.js';

import type { Matrix4 } from '../matrix/Matrix4';

/**
 * Edits a projection or view-projection in place; the scales turn `offset` into NDC, Y up
 *
 * Takes the point and its scales, not their products: V8 allocates a computed number passed to a call it doesn't inline
 * @internal
 */
export function shiftProjection(projection: Matrix4, offset: PointData, scaleX: number, scaleY: number): void {
  const e = projection.elements;
  const x = offset.x * scaleX;
  const y = offset.y * scaleY;
  e[0] += x * e[3];
  e[4] += x * e[7];
  e[8] += x * e[11];
  e[12] += x * e[15];
  e[1] += y * e[3];
  e[5] += y * e[7];
  e[9] += y * e[11];
  e[13] += y * e[15];
}
