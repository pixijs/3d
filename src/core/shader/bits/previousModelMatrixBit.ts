import type { ShaderBit } from '../ShaderBit';

/**
 * Declares `previousModelMatrix` as `modelMatrix`, which reads as no motion, for a pipe that keeps no previous
 * transform. It fills `end`, after the slots where a bit may edit `modelMatrix`. The mesh pipe's
 * `previousModelMatrixPlugin` swaps it, by name, for a bit that reads the batch store's previous rows
 * @internal
 */
export const previousModelMatrixBit: ShaderBit = {
  name: 'previousModelMatrix',
  gpu: {
    vertex: {
      end: /* wgsl */ `
  let previousModelMatrix = modelMatrix;`,
    },
  },
  gl: {
    vertex: {
      end: /* glsl */ `
  mat4 previousModelMatrix = modelMatrix;`,
    },
  },
};

/**
 * Declares `previousPosition`, the local position at the view's previous render, as `position`, which reads as no
 * motion, for a shader that neither morphs nor skins. It fills `end`, after the slots where a bit may move `position`.
 * In a mesh shader that does either, the mesh pipe's `createPreviousPositionPlugin` swaps it, by name
 * @internal
 */
export const previousPositionBit: ShaderBit = {
  name: 'previousPosition',
  gpu: {
    vertex: {
      end: /* wgsl */ `
  let previousPosition = position;`,
    },
  },
  gl: {
    vertex: {
      end: /* glsl */ `
  vec4 previousPosition = position;`,
    },
  },
};

/** @internal */
export function readsPreviousModelMatrix(bit: ShaderBit): boolean {
  if (bit.name === previousModelMatrixBit.name) return true;
  const requires = bit.requires;
  if (!requires) return false;
  for (let i = 0; i < requires.length; i++) if (readsPreviousModelMatrix(requires[i])) return true;
  return false;
}
