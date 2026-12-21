import { glTexelAddress } from '../../../../core/buffers/dataTextureLayout';
import { previousModelMatrixBit } from '../../../../core/shader/bits/previousModelMatrixBit';
import type { ShaderBit } from '../../../../core/shader/ShaderBit';
import type { ShaderCompilerPlugin } from '../../../../core/shader/ShaderCompilerPlugin';

/**
 * Batch matrix included, as in the `modelMatrix` of `meshPipeVertexBitGl`, which declares the `storeTexel` it reads in
 * the same slot
 */
const meshPreviousModelMatrixBitGl: ShaderBit = {
  name: 'meshPreviousModelMatrixGl',
  bindings: {
    pipe: {
      uPreviousMeshStoreTexture: 'texture_2d<u32>',
    },
  },
  gl: {
    vertex: {
      header: /* glsl */ `
      mat4 fetchPreviousTransform(int texel) {
        return mat4(
          uintBitsToFloat(texelFetch(uPreviousMeshStoreTexture, ${glTexelAddress('texel')}, 0)),
          uintBitsToFloat(texelFetch(uPreviousMeshStoreTexture, ${glTexelAddress('texel + 1')}, 0)),
          uintBitsToFloat(texelFetch(uPreviousMeshStoreTexture, ${glTexelAddress('texel + 2')}, 0)),
          uintBitsToFloat(texelFetch(uPreviousMeshStoreTexture, ${glTexelAddress('texel + 3')}, 0)));
      }
      `,
      input: /* glsl */ `
  mat4 previousModelMatrix = fetchPreviousTransform(0) * fetchPreviousTransform(storeTexel);`,
    },
  },
};

/**
 * The GLSL twin of `previousModelMatrixPlugin`
 * @internal
 */
export const previousModelMatrixPluginGl: ShaderCompilerPlugin = {
  collectData(context): void {
    context.bits = context.bits.map((bit) =>
      bit.name === previousModelMatrixBit.name ? meshPreviousModelMatrixBitGl : bit,
    );
  },
};
