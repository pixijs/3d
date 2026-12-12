/**
 * The scene node this example teaches: a cloud of Gaussian splats that moves, turns and hides like any node
 *
 * It holds the splats and the two values the pane changes, and draws nothing itself. Its `renderPipeId` names the
 * pipe that draws it, so when the node joins a view's scene, the view hands it to that pipe's `attach`.
 */

import { Container3D } from '@pixi/3d';
import type { Container3DOptions } from '@pixi/3d';

/** The id `GaussianSplatPipe` answers to, and every cloud's `renderPipeId` */
export const SPLAT_PIPE_ID = 'splats';

/**
 * The covariance is stored times this, so a petal's thinnest variance, a few square millimetres, is still a normal
 * half float rather than one that has lost most of its precision
 */
export const COVARIANCE_SCALE = 1024;

/**
 * A cloud's splats, as scene.ts builds them, in shuffled order so any first stretch of them is an even sample
 *
 * Each splat is eight `u32`, the same bytes on both backends:
 *
 * - 0 to 2: its centre in the cloud's own space, as `f32` bits
 * - 3: its colour as the screen shows it, red, green and blue, then its opacity, a byte each
 * - 4 to 6: its covariance times `COVARIANCE_SCALE`, six entries as half floats, two a word: xx and xy, xz and yy,
 *   yz and zz
 * - 7: unused, which rounds a splat up to 32 bytes
 */
export interface SplatData {
  /** Eight `u32` a splat */
  words: Uint32Array;
  /** How many splats `words` holds */
  count: number;
  /** The centre of a sphere round every splat's centre, in the cloud's own space */
  center: [number, number, number];
  /** That sphere's radius */
  radius: number;
  /** The largest splat's reach, three standard deviations at a `splatScale` of 1, which the cull adds to the frustum */
  cullMargin: number;
}

export interface GaussianSplats3DOptions extends Container3DOptions {
  /** The splats, which the node keeps and never changes */
  data: SplatData;
}

/** A cloud of Gaussian splats in the scene, drawn by the view's `GaussianSplatPipe` */
export class GaussianSplats3D extends Container3D {
  public readonly data: SplatData;
  /** How many splats draw: the first `budget` of the shuffled data, so fewer still cover the whole cloud */
  public budget = 0;
  /** Multiplies every splat's size; below about 0.3 the cloud falls apart into single ellipses */
  public splatScale = 1;

  constructor(options: GaussianSplats3DOptions) {
    // A node takes its pipe's id as an option. With a `parent` in a view's scene, `super` hands the node to the pipe's
    // `attach` before the fields below are set; the pipe only keeps the node there and reads it from its next `update`.
    super({ ...options, renderPipeId: SPLAT_PIPE_ID });
    this.data = options.data;
    this.budget = options.data.count;
  }
}
