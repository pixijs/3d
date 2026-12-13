/**
 * The helmets: a model with textures, drawn by the same pipe as the stones
 *
 * The pipe takes any `Mesh3D`. It reads the geometry's positions, normals and UVs once, and draws through the mesh's
 * own material, here DamagedHelmet's `Material3D` with its five maps. A node's `renderPipeId` is fixed when it is
 * made and a `Model3D` makes its meshes for the mesh pipe, so the lesson makes a `Mesh3D` of its own per helmet from
 * the file's geometry and material.
 */

import { Mesh3D, Model3D, Quaternion } from '@pixi/3d';
import type { Scene3DSource } from '@pixi/3d';

import type { Prop, StonePlacement } from './scene';
import { simplifyLevels } from './simplifyLevels';

/** A helmet's size against the file's, which is two metres across, and how high its middle floats, in metres */
const HELMET_SCALE = 0.7;
const HELMET_HEIGHT = 1.1;
const UP = { x: 0, y: 1, z: 0 };

/**
 * A helmet for each place, facing out from the middle
 * @param source - DamagedHelmet.glb, loaded.
 * @param places - Where stones would have stood.
 */
export function helmetProps(source: Scene3DSource, places: readonly StonePlacement[]): Prop[] {
  const mesh = new Model3D({ source }).getChildByLabel(/damagedHelmet/, true);

  if (!(mesh instanceof Mesh3D)) throw new Error('DamagedHelmet.glb: expected a mesh labelled damagedHelmet');

  const levels = simplifyLevels(mesh.geometry);
  // The file's node stands the helmet upright; each helmet then turns to face away from the middle.
  const upright = new Quaternion().copyFrom(mesh.quaternion);

  return places.map((place) => ({
    levels,
    material: mesh.material,
    place: {
      position: { x: place.x, y: HELMET_HEIGHT, z: place.z },
      quaternion: new Quaternion().setFromAxisAngle(UP, Math.atan2(place.x, place.z)).multiply(upright),
      scale: HELMET_SCALE,
    },
  }));
}
