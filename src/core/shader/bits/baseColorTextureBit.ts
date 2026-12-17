import type { ShaderBit } from '../ShaderBit';
import { uvTransformBit } from './uvTransformBit';

/**
 * Reads the material's base colour texture once, into the fragment local `baseTex`
 *
 * {@link baseAlphaBit} and each material's colour bit read `baseTex` and require this bit, so the
 * texture is sampled once however many of them a shader lists. The sample is as uploaded,
 * premultiplied by its alpha, and is taken unconditionally: an unset slot holds `Texture.WHITE`,
 * which reads as `(1, 1, 1, 1)`.
 *
 * It samples at the UV set the texture is paired with, and the material's UV transform moves the first set, so it
 * requires {@link uvTransformBit}.
 * @category rendering
 * @advanced
 */
export const baseColorTextureBit: ShaderBit = {
  name: 'baseColorTexture',
  textures: ['baseColor'],
  requires: [uvTransformBit],
  gpu: { fragment: { material: 'let baseTex = sampleBaseColor(baseColorUV);' } },
  gl: { fragment: { material: 'vec4 baseTex = sampleBaseColor(baseColorUV);' } },
};
