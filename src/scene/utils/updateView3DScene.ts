import { getCameraData } from '../../core/CameraData';
import { prepareCamera } from '../../core/prepareCamera';
import type { RenderSession } from '../../core/render-passes/RenderSession';
import { validateCamera } from '../../core/validateCamera';
import type { View3D } from '../View3D';
import { updateView3DTransforms } from './updateView3DTransforms';

/**
 * Settles the transforms and the view camera, ahead of the pipes' own updates
 * @returns `false` when the view camera is fully off-screen, and the caller draws nothing
 * @internal
 */
export function updateView3DScene(view3d: View3D, session: RenderSession): boolean {
  updateView3DTransforms(view3d);
  validateCamera(view3d);

  prepareCamera(view3d.camera, session);
  const frame = getCameraData(view3d.camera).frame;
  if (frame.width <= 0 || frame.height <= 0) return false;

  view3d._syncShadowSampling();

  return true;
}
