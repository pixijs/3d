import type { VertexFormat } from 'pixi.js';

import type { ShaderBit } from './ShaderBit';

/**
 * What a pipe's draw gives a material's shader, as a mesh gives its own
 *
 * The first five name the standard attributes the pipe's geometry carries. The engine's own bits
 * then declare and read each one, so the pipe's vertex stage leaves it alone. A pipe that works a
 * value out itself, such as a normal, sets the local in its vertex stage and leaves the field out.
 * @category rendering
 * @advanced
 */
export interface MaterialShaderInputs {
  /** Whether the geometry has `aNormal`, read into `normal` */
  normal?: boolean;
  /** The format of the geometry's `aUV`, read into `uv`; a normal map is read only with it or with `pipeUv` */
  uv?: VertexFormat;
  /**
   * Whether the pipe's own vertex stage sets `uv`, as a pipe that reads its vertices from a buffer of its own does, so
   * a normal map is read as it is with `uv`. Leave `uv` out with it
   */
  pipeUv?: boolean;
  /**
   * The format of the geometry's `aUV1`, the second UV set, read into `vUV1` when a texture of the material samples
   * that set; a normal map on that set is read with it too
   */
  uv1?: VertexFormat;
  /** Whether the geometry has `aTangent`, for a normal map and for anisotropy */
  tangent?: boolean;
  /** Whether the geometry has `aColor`, which tints a material that has `vertexColors` on */
  color?: boolean;
  /**
   * A bit that turns the draw to face the camera, listed with the material's shape bits; none when left out. The mesh
   * pipe passes its billboard bit for a mesh's `billboardMode`
   */
  billboardBit?: ShaderBit;
  /**
   * Bits that shape the geometry, listed after `billboardBit` and ahead of the material's bits, which a pass with a
   * level filters as it does the material's. The mesh pipe passes its geometry's `extraBits`
   */
  shapeBits?: readonly ShaderBit[];
  /** Whether the draw receives shadows; `true` when left out */
  receiveShadow?: boolean;
}
