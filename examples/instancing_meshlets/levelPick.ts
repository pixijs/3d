/**
 * The mesh path's level of detail: the meshlet cull's pick in JavaScript, setting each stone's `Mesh3D.geometry` as
 * the level of detail example does
 *
 * A stone's radius on screen over `detail` is 1 where level 1 takes over and 1/2 where level 2 does: the formula
 * `cullShader.ts` runs per mesh on the GPU. The stones never move, so each one's sphere in the world is measured once.
 */

import { Matrix4, Sphere } from '@pixi/3d';
import type { Camera3D, Geometry3D, Mesh3D } from '@pixi/3d';
import { DEG_TO_RAD } from 'pixi.js';

export class LevelPick {
  private readonly _spheres: Sphere[];
  /** Scratch for the camera's world matrix */
  private readonly _cameraWorld = new Matrix4();
  /** The eye the levels are picked from; a frozen cull keeps the one it froze with, as the meshlet cull does */
  private readonly _eye = { x: 0, y: 0, z: 0 };

  /**
   * @param _stones - The stones, each at its finest geometry and in the scene.
   * @param _levels - Each stone's levels, finest first.
   */
  constructor(
    private readonly _stones: readonly Mesh3D[],
    private readonly _levels: readonly (readonly Geometry3D[])[],
  ) {
    this._spheres = _stones.map((stone) =>
      stone.geometry.boundsSphere.applyMatrix4(stone.getGlobalTransform(), new Sphere()),
    );
  }

  /**
   * Sets each stone's geometry to the level its size on screen picks
   * @param camera - The view's camera.
   * @param height - The view's height in pixels.
   * @param detail - The radius on screen, in pixels, under which a stone drops a level; 0 keeps each at its finest.
   */
  public update(camera: Camera3D, height: number, detail: number): void {
    const eye = this._eye;
    const scale = detail > 0 ? height / (2 * Math.tan((camera.fov * DEG_TO_RAD) / 2)) / detail : 0;

    if (camera.cullFrustum === camera.frustum) {
      const world = camera.getGlobalTransform(this._cameraWorld).elements;

      eye.x = world[12];
      eye.y = world[13];
      eye.z = world[14];
    }
    for (let i = 0; i < this._stones.length; i++) {
      const levels = this._levels[i];
      const { center, radius } = this._spheres[i];
      const distance = Math.max(radius, Math.hypot(center.x - eye.x, center.y - eye.y, center.z - eye.z));
      const level = scale > 0 ? Math.ceil(-Math.log2((radius * scale) / distance)) : 0;

      this._stones[i].geometry = levels[Math.min(levels.length - 1, Math.max(0, level))];
    }
  }
}
