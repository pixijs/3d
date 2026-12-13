/**
 * The mesh path's level of detail: the meshlet cull's test in JavaScript, for a whole mesh at a time, setting each
 * mesh's `Mesh3D.geometry` as the level of detail example does
 *
 * A level's error in metres, times the pixels a metre covers a metre away, over the mesh's distance, is its error on
 * screen: the formula `cullShader.ts` runs per cluster on the GPU. Each mesh takes the coarsest level whose error
 * stays under the one allowed. The meshes never move, so each one's sphere in the world is measured once.
 */

import { Matrix4, Sphere } from '@pixi/3d';
import type { Camera3D, Mesh3D } from '@pixi/3d';
import { DEG_TO_RAD } from 'pixi.js';

import type { DetailLevel } from './simplifyLevels';

export class LevelPick {
  private readonly _spheres: Sphere[];
  /** Each mesh's largest scale, which its levels' errors grow by */
  private readonly _scales: number[];
  /** Scratch for the camera's world matrix */
  private readonly _cameraWorld = new Matrix4();
  /** The eye the levels are picked from; a frozen cull keeps the one it froze with, as the meshlet cull does */
  private readonly _eye = { x: 0, y: 0, z: 0 };

  /**
   * @param _meshes - The meshes, each at its finest geometry and in the scene.
   * @param _levels - Each mesh's levels, finest first.
   */
  constructor(
    private readonly _meshes: readonly Mesh3D[],
    private readonly _levels: readonly (readonly DetailLevel[])[],
  ) {
    this._spheres = _meshes.map((mesh) =>
      mesh.geometry.boundsSphere.applyMatrix4(mesh.getGlobalTransform(), new Sphere()),
    );
    this._scales = _meshes.map((mesh, index) => this._spheres[index].radius / mesh.geometry.boundsSphere.radius);
  }

  /**
   * Sets each mesh's geometry to the coarsest level that shows no more than the error allowed
   * @param camera - The view's camera.
   * @param height - The view's height in physical pixels.
   * @param pixelError - The largest error a level may show, in pixels; 0 keeps each mesh at its finest.
   * @returns Whether any mesh changed level, which a shadow map kept from an earlier frame doesn't show.
   */
  public update(camera: Camera3D, height: number, pixelError: number): boolean {
    const eye = this._eye;
    const scale = pixelError > 0 ? height / (2 * Math.tan((camera.fov * DEG_TO_RAD) / 2)) / pixelError : 0;

    if (camera.cullFrustum === camera.frustum) {
      const world = camera.getGlobalTransform(this._cameraWorld).elements;

      eye.x = world[12];
      eye.y = world[13];
      eye.z = world[14];
    }
    let changed = false;

    for (let i = 0; i < this._meshes.length; i++) {
      const levels = this._levels[i];
      const { center, radius } = this._spheres[i];
      const nearest = Math.max(Math.hypot(center.x - eye.x, center.y - eye.y, center.z - eye.z) - radius, camera.near);
      // The error a level may have, in the geometry's units, to stay under the error allowed from here.
      const allowed = scale > 0 ? nearest / (scale * this._scales[i]) : 0;
      let level = 0;

      while (level + 1 < levels.length && levels[level + 1].error <= allowed) level++;
      if (this._meshes[i].geometry === levels[level].geometry) continue;
      this._meshes[i].geometry = levels[level].geometry;
      changed = true;
    }

    return changed;
  }
}
