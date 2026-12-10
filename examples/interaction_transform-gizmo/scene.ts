/**
 * The props the gizmo edits: three clay shapes standing on the floor, the cube in the middle turned a little
 *
 * Nothing here knows about the gizmo; `index.ts` selects a shape and hands it over.
 */

import { Mesh3D } from '@pixi/3d';
import type { Container3D } from '@pixi/3d';

import { clayMaterial } from '../shared/theme/clay';
import type { ClayColor } from '../shared/theme/palette';
import { clayGeometry } from '../shared/theme/shapes';
import type { ClayShape } from '../shared/theme/shapes';

/** A shape, its colour, where it stands on the floor and how far it's turned about y, in degrees */
interface Prop {
  readonly shape: ClayShape;
  readonly color: ClayColor;
  readonly x: number;
  readonly z: number;
  readonly turn: number;
}

/**
 * The cube is turned 30°, so its own axes part from the world's and the space row shows the difference. It's orange,
 * where the gizmo's red, green and blue all show.
 */
const PROPS: readonly Prop[] = [
  { shape: 'pyramid', color: 'sky', x: -2.3, z: 0.3, turn: 0 },
  { shape: 'cube', color: 'orange', x: 0, z: 0, turn: 30 },
  { shape: 'torus', color: 'lilac', x: 2.3, z: 0.3, turn: 0 },
];

/**
 * The shapes, each standing on the floor and taking pointer events so a tap can pick it; the cube is `shapes[1]`
 *
 * Picked by their triangles, so a tap through the torus's hole reaches the floor.
 */
export function createShapes(parent: Container3D): Mesh3D[] {
  return PROPS.map(({ shape, color, x, z, turn }) => {
    const geometry = clayGeometry(shape);

    return new Mesh3D({
      geometry,
      material: clayMaterial(color),
      position: { x, y: -geometry.bounds3D.min.y, z },
      angle: { x: 0, y: turn, z: 0 },
      eventMode: 'static',
      cursor: 'pointer',
      hitVolume: 'geometry',
      parent,
    });
  });
}
