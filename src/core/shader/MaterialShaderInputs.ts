import type { VertexFormat } from 'pixi.js';

import type { ShaderBit } from './ShaderBit';

/**
 * What a pipe's draw gives a material's shader, as a mesh gives its own
 *
 * The first four name the standard attributes the pipe's geometry carries. The engine's own bits
 * then declare and read each one, so the pipe's vertex stage leaves it alone. A pipe that works a
 * value out itself, such as a normal, sets the local in its vertex stage and leaves the field out.
 * @category rendering
 * @advanced
 */
export interface MaterialShaderInputs {
  /** Whether the geometry has `aNormal`, read into `normal` */
  normal?: boolean;
  /** The format of the geometry's `aUV`, read into `uv`; a normal map is read only with it */
  uv?: VertexFormat;
  /** Whether the geometry has `aTangent`, for a normal map and for anisotropy */
  tangent?: boolean;
  /** Whether the geometry has `aColor`, which tints a material that has `vertexColors` on */
  color?: boolean;
  /**
   * A bit that turns the draw to face the camera, listed with the material's shape bits; none when left out. The mesh
   * pipe passes its billboard bit for a mesh's `billboardMode`
   */
  billboard?: ShaderBit;
  /** Whether the draw receives shadows; `true` when left out */
  receiveShadow?: boolean;
}
