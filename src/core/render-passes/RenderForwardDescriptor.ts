import type { Camera3D } from '../../scene/cameras/Camera3D';
import { getCameraData } from '../CameraData';
import type { PipeDraw } from '../DrawPipe';
import type { CullResults } from './CullResults';
import type { RenderSession } from './RenderSession';

/** @internal */
export interface RenderForwardDescriptor {
  readonly bit: number;

  /** Per pass, since passes on one bit share each batch's draw list but can each have their own camera */
  readonly cullResults: CullResults;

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
export function fillForwardDraw(draw: PipeDraw, desc: RenderForwardDescriptor, session: RenderSession): PipeDraw {
  const camera = desc.camera ?? session.view3d.camera;

  draw.passBit = desc.bit;
  draw.cameraData = getCameraData(camera);
  draw.cullFrustum = camera.cullFrustum;
  draw.cullResults = desc.cullResults;
  draw.sort = desc.sort;
  draw.cache = cachesDrawWork(desc);

  return draw;
}
