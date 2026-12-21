import { previousPositionBit } from '../../core/shader/bits/previousModelMatrixBit';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import type { ShaderCompilerPlugin } from '../../core/shader/ShaderCompilerPlugin';

/** Goes ahead of the first bit in `deform`, so it holds the vertex before this render's morph and skinning move it */
const meshPreviousPositionBit: ShaderBit = {
  name: 'meshPreviousPosition',
  gpu: {
    vertex: {
      deform: /* wgsl */ `var previousPosition = position;`,
    },
  },
  gl: {
    vertex: {
      deform: /* glsl */ `vec4 previousPosition = position;`,
    },
  },
};

/**
 * Swaps `previousPositionBit`, by name, in a shader that morphs or skins, and adds each deforming bit's previous-render
 * twin after it. A mesh that does neither keeps the bit, so a material that moves `position` reads as no motion
 * @internal
 */
export function createPreviousPositionPlugin(
  twins: readonly (readonly [deforming: ShaderBit, previous: ShaderBit])[],
): ShaderCompilerPlugin {
  const previousTwins = new Map(twins.map(([deforming, previous]) => [deforming.name, previous]));

  return {
    collectData(context): void {
      const bits = context.bits;
      const firstDeforming = bits.findIndex((bit) => previousTwins.has(bit.name));
      const replaced = bits.findIndex((bit) => bit.name === previousPositionBit.name);
      if (firstDeforming < 0 || replaced < 0) return;

      context.bits = bits.flatMap((bit, i) => {
        if (i === replaced) return [];
        const previous = previousTwins.get(bit.name);
        if (!previous) return [bit];
        return i === firstDeforming ? [meshPreviousPositionBit, bit, previous] : [bit, previous];
      });
    },
  };
}
