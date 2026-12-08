/**
 * How a pointer finds a block: the volume's own hit volume, which walks the ray block by block until it meets a
 * solid one
 *
 * The picker hands it the ray in the volume's local space, in metres. It clips the ray to the volume's box, then steps
 * from block to block along it (a few hundred steps at most, once per pointer event), and reports the face it
 * entered through.
 */

import type { HitResult3D, IHitVolume3D, Ray } from '@pixi/3d';

import { VOXEL_FACES } from './voxelFaces';
import type { VoxelVolume } from './VoxelVolume';

/** The face a ray enters a block through, per axis, going - then going +: going +x it enters by the -x face */
const ENTERED = [
  [0, 1],
  [2, 3],
  [4, 5],
];

const origin = [0, 0, 0];
const direction = [0, 0, 0];
const block = [0, 0, 0];
const step = [0, 0, 0];
const nextT = [0, 0, 0];
const deltaT = [0, 0, 0];
const extent = [0, 0, 0];

export class VoxelHitVolume implements IHitVolume3D {
  private readonly _volume: VoxelVolume;

  constructor(volume: VoxelVolume) {
    this._volume = volume;
  }

  /** A sphere round the node's origin that holds the whole box, whose corner sits at the origin */
  public get boundingRadiusSq(): number {
    const { sizeX, sizeY, sizeZ, blockSize } = this._volume;

    return (sizeX * sizeX + sizeY * sizeY + sizeZ * sizeZ) * blockSize * blockSize;
  }

  /**
   * The first solid block along the ray. A hit's `triangleIndex` is the face direction it entered through, 0 to 5:
   * the picker reports a hit's normal only when it has a triangle index, and blocks have no triangles
   */
  public raycast(localRay: Ray, out: HitResult3D): number {
    const volume = this._volume;
    const size = volume.blockSize;
    let enter = 0;
    let exit = Infinity;
    let face = -1;

    extent[0] = volume.sizeX;
    extent[1] = volume.sizeY;
    extent[2] = volume.sizeZ;
    origin[0] = localRay.origin.x / size;
    origin[1] = localRay.origin.y / size;
    origin[2] = localRay.origin.z / size;
    direction[0] = localRay.direction.x;
    direction[1] = localRay.direction.y;
    direction[2] = localRay.direction.z;

    // Clip the ray to the box, in blocks, and note which side it came in by.
    for (let a = 0; a < 3; a++) {
      if (direction[a] === 0) {
        if (origin[a] < 0 || origin[a] > extent[a]) return -1;
        continue;
      }

      const near = ((direction[a] > 0 ? 0 : extent[a]) - origin[a]) / direction[a];
      const far = ((direction[a] > 0 ? extent[a] : 0) - origin[a]) / direction[a];

      if (near > enter) {
        enter = near;
        face = ENTERED[a][direction[a] > 0 ? 1 : 0];
      }
      exit = Math.min(exit, far);
    }
    if (enter > exit) return -1;

    for (let a = 0; a < 3; a++) {
      const at = origin[a] + direction[a] * (enter + 1e-6);

      block[a] = Math.min(extent[a] - 1, Math.max(0, Math.floor(at)));
      step[a] = direction[a] > 0 ? 1 : -1;
      deltaT[a] = direction[a] === 0 ? Infinity : Math.abs(1 / direction[a]);
      nextT[a] = direction[a] === 0 ? Infinity : (block[a] + (direction[a] > 0 ? 1 : 0) - origin[a]) / direction[a];
    }

    let t = enter;

    while (t <= exit) {
      if (volume.get(block[0], block[1], block[2])) {
        // A ray that starts inside the box has entered no face; call it the top.
        const entered = face < 0 ? 2 : face;
        const { axis, sign } = VOXEL_FACES[entered];

        localRay.at(t * size, out.point);
        out.distance = t * size;
        out.normal.set(axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0);
        out.uv.set(0, 0);
        out.triangleIndex = entered;

        return out.distance;
      }

      t = Math.min(nextT[0], nextT[1], nextT[2]);

      // A ray through an edge or a corner crosses every tied axis at once. Stepping one would test a block the ray only
      // grazes. The face is the first tied axis's, x before y before z.
      for (let a = 2; a >= 0; a--) {
        if (nextT[a] !== t) continue;
        nextT[a] += deltaT[a];
        block[a] += step[a];
        face = ENTERED[a][step[a] > 0 ? 1 : 0];
        if (block[a] < 0 || block[a] >= extent[a]) return -1;
      }
    }

    return -1;
  }
}
