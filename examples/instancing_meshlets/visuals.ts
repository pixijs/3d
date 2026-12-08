/**
 * The pinned camera's frustum, drawn down to the floor while `freeze cull` is on, so the reader sees what the cull
 * still tests against after orbiting away
 *
 * It reads the scene and never changes it, so `index.ts` runs the same without it.
 */

import { Camera3D } from '@pixi/3d';
import type { View3D } from '@pixi/3d';

import { FrustumHelper } from '../shared/theme/FrustumHelper';

/** How far the frustum's edges run: past the outer ring from anywhere the orbit reaches */
const FRUSTUM_LENGTH = 40;

export interface VisualsOptions {
  view3d: View3D;
}

export interface Visuals {
  /** Poses the frustum as the view's camera is now; call it as the cull is pinned */
  pin(): void;
  update(): void;
}

export function createVisuals({ view3d }: VisualsOptions): Visuals {
  /** A stand-in posed as the view's camera was when the cull was pinned, since the camera itself moves on */
  const pinned = new Camera3D();
  const frustum = new FrustumHelper({
    camera: pinned,
    view: view3d,
    floor: 0,
    length: FRUSTUM_LENGTH,
    fill: 0.08,
    size: 0.8,
    thickness: 0.05,
    color: 'accent',
    visible: false,
    parent: view3d.root,
  });

  return {
    pin() {
      const camera = view3d.camera;

      pinned.position.copyFrom(camera.position);
      pinned.quaternion.copyFrom(camera.quaternion);
      pinned.fov = camera.fov;
      pinned.near = camera.near;
      pinned.far = camera.far;
    },
    update() {
      frustum.visible = view3d.camera.cullFrustum !== view3d.camera.frustum;
      if (frustum.visible) frustum.update();
    },
  };
}
