import type { Camera3D } from '../../scene/cameras/Camera3D';
import { getCameraData } from '../CameraData';
import type { PipeDrawOptions } from '../DrawPipe';
import type { RenderSession } from './RenderSession';

/** @internal */
export interface RenderForwardDescriptor {
  readonly bit: number;

  /** The pass's `uid`: passes on one bit share each batch's draw list, so a pipe keys what it keeps per pass by this */
  readonly passUid: number;

  /** `null` for the view's own camera */
  readonly camera: Camera3D | null;

  readonly sort: 'key' | 'distance';

  /** Unset follows `sort`: a `'key'` pass caches and a `'distance'` pass doesn't */
  readonly cache?: 'auto' | 'never';
}

/** @internal */
export function cachesDrawWork(desc: RenderForwardDescriptor): boolean {
  return (desc.cache ?? (desc.sort === 'key' ? 'auto' : 'never')) === 'auto';
}

/**
 * Refills a view pipe's `draw` for a forward pass, from its camera or the view's
 * @internal
 */
export function fillForwardDraw(
  draw: PipeDrawOptions,
  desc: RenderForwardDescriptor,
  session: RenderSession,
): PipeDrawOptions {
  const camera = desc.camera ?? session.view3d.camera;

  draw.passBit = desc.bit;
  draw.cameraData = getCameraData(camera);
  draw.cullFrustum = camera.cullFrustum;
  draw.passUid = desc.passUid;
  draw.sort = desc.sort;
  draw.cache = cachesDrawWork(desc);

  return draw;
}
