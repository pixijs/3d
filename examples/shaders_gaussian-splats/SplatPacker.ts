/**
 * Packs splats one at a time into the eight words a splat that `SplatData` describes, and measures the cloud as it
 * goes; scene.ts builds the tree with it, and a loader for capture files would too
 */

import { Vector3 } from '@pixi/3d';

import { COVARIANCE_SCALE } from './GaussianSplats3D';
import type { SplatData } from './GaussianSplats3D';

/** How far a splat's square reaches from its centre, in standard deviations: the corners at 2, times the root of 2 */
const QUAD_REACH = 2 * Math.SQRT2;

const floatBits = new Float32Array(1);
const intBits = new Uint32Array(floatBits.buffer);

/** A float as a half float's bits, rounded; covariances here are scaled up, so only round-off flushes to zero */
function toHalf(value: number): number {
  floatBits[0] = value;

  const bits = intBits[0];
  const exponent = ((bits >>> 23) & 0xff) - 112;

  if (exponent <= 0) return 0;

  return ((bits >>> 16) & 0x8000) | ((exponent << 10) + (((bits & 0x7fffff) + 0x1000) >> 13));
}

export class SplatPacker {
  private readonly _words: Uint32Array;
  private readonly _floats: Float32Array;
  /** The next splat's covariance so far, times `COVARIANCE_SCALE`: xx, xy, xz, yy, yz and zz */
  private readonly _covariance = new Float64Array(6);
  private readonly _low = new Vector3(Infinity, Infinity, Infinity);
  private readonly _high = new Vector3(-Infinity, -Infinity, -Infinity);
  private _count = 0;
  private _largest = 0;

  constructor(capacity: number) {
    this._words = new Uint32Array(capacity * 8);
    this._floats = new Float32Array(this._words.buffer);
  }

  /** Adds one axis of the next splat's ellipsoid: a unit vector, and its standard deviation in metres */
  public addAxis(axis: Vector3, deviation: number): void {
    const variance = deviation * deviation * COVARIANCE_SCALE;
    const covariance = this._covariance;

    covariance[0] += variance * axis.x * axis.x;
    covariance[1] += variance * axis.x * axis.y;
    covariance[2] += variance * axis.x * axis.z;
    covariance[3] += variance * axis.y * axis.y;
    covariance[4] += variance * axis.y * axis.z;
    covariance[5] += variance * axis.z * axis.z;
    this._largest = Math.max(this._largest, deviation);
  }

  /** Writes the next splat from the axes added since the last: its centre, its colour as the screen shows it, 0 to 1 */
  public write(centre: Vector3, color: Vector3, opacity: number): void {
    const at = this._count++ * 8;
    const words = this._words;
    const covariance = this._covariance;
    const byte = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 255);

    this._floats[at] = centre.x;
    this._floats[at + 1] = centre.y;
    this._floats[at + 2] = centre.z;
    // Red lowest, as `unpack4x8unorm` reads them.
    words[at + 3] = (byte(color.x) | (byte(color.y) << 8) | (byte(color.z) << 16) | (byte(opacity) << 24)) >>> 0;
    words[at + 4] = toHalf(covariance[0]) | (toHalf(covariance[1]) << 16);
    words[at + 5] = toHalf(covariance[2]) | (toHalf(covariance[3]) << 16);
    words[at + 6] = toHalf(covariance[4]) | (toHalf(covariance[5]) << 16);
    covariance.fill(0);
    this._low.min(centre);
    this._high.max(centre);
  }

  /** The cloud: the splats written so far, a sphere round their centres, and the cull's margin */
  public finish(): SplatData {
    const middle = this._low.clone().add(this._high).multiplyScalar(0.5);

    return {
      words: this._words.subarray(0, this._count * 8),
      count: this._count,
      center: [middle.x, middle.y, middle.z],
      radius: middle.distanceTo(this._high),
      cullMargin: this._largest * QUAD_REACH,
    };
  }
}
