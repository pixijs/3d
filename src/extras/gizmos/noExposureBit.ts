import type { ShaderBit } from '../../core/shader/ShaderBit';

/**
 * Undoes the view's exposure on an unlit material, as three.js's `toneMapped: false` does; the
 * material also needs `_skipsToneCurve`, or the curve runs after this
 * @internal
 */
export const noExposureBit: ShaderBit = {
  name: 'noExposure',
  gpu: { fragment: { end: /* wgsl */ 'finalColor = albedo;' } },
  gl: { fragment: { end: /* glsl */ 'finalColor = albedo;' } },
};
