/**
 * What a sort sees, for one cloud and one camera, on both backends: the numbers the GPU's sort reads, which the CPU
 * sort on WebGL reads too, and the test that skips a sort when nothing it sees has changed
 */

import { Matrix4 } from '@pixi/3d';
import type { PipeDrawOptions } from '@pixi/3d';

import type { GaussianSplats3D } from './GaussianSplats3D';
import { SORT_BLOCK, SORT_PARAMS_BYTES } from './splatSort';

/** `SortParams` as `fillSortParams` writes it, refilled each sort; the GPU copies it and the CPU reads it at once */
const sortParams = new Float32Array(SORT_PARAMS_BYTES / 4);
const sortCounts = new Uint32Array(sortParams.buffer);
const viewFromLocal = new Matrix4();

/**
 * The sort's inputs for one cloud seen by one camera, in `SortParams`'s layout: the frustum's planes moved into the
 * cloud's own space, so the test needs no matrix; the row that gives a centre's distance in front of the camera; the
 * cloud's depth range, which the keys spread over; the budget, in splats and in blocks; and the cull's margin
 */
export function fillSortParams(options: PipeDrawOptions, cloud: GaussianSplats3D): Float32Array {
  const world = cloud.worldTransform.elements;
  const planes = options.cullFrustum.planesData;
  const { center, radius, cullMargin, count } = cloud.data;

  for (let p = 0; p < 24; p += 4) {
    // A plane is a row, so in the cloud's space it is the row times the world matrix, a dot with each column.
    for (let j = 0; j < 4; j++) {
      sortParams[p + j] =
        planes[p] * world[j * 4] +
        planes[p + 1] * world[j * 4 + 1] +
        planes[p + 2] * world[j * 4 + 2] +
        planes[p + 3] * world[j * 4 + 3];
    }

    const length = Math.hypot(sortParams[p], sortParams[p + 1], sortParams[p + 2]);

    for (let j = 0; j < 4; j++) sortParams[p + j] /= length;
  }

  const e = viewFromLocal.multiplyMatrices(options.cameraData.view, cloud.worldTransform).elements;
  // The view is rigid, so the cloud's largest scale is the largest of these three columns.
  const reach =
    radius * Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
  const budget = Math.min(cloud.budget, count);

  sortParams[24] = -e[2];
  sortParams[25] = -e[6];
  sortParams[26] = -e[10];
  sortParams[27] = -e[14];
  sortParams[28] =
    sortParams[24] * center[0] + sortParams[25] * center[1] + sortParams[26] * center[2] + sortParams[27] + reach;
  sortParams[29] = 65534 / (2 * reach);
  sortCounts[30] = budget;
  sortCounts[31] = Math.ceil(budget / SORT_BLOCK);
  sortParams[32] = cullMargin * cloud.splatScale;

  return sortParams;
}

/**
 * Whether a camera's last sort of a cloud is out of date, recording what the next one sees when it is. `last` holds
 * the view-projection, the world matrix, the budget and the splat scale; a still camera on a still cloud sorts nothing.
 * With `follow` off, only a new budget sorts again, so the order stays where the camera was
 */
export function needsSort(
  last: Float64Array,
  options: PipeDrawOptions,
  cloud: GaussianSplats3D,
  follow: boolean,
): boolean {
  const viewProjection = options.cameraData.viewProjection.elements;
  const world = cloud.worldTransform.elements;
  let changed = last[32] !== cloud.budget;

  for (let i = 0; follow && !changed && i < 16; i++) {
    changed = last[i] !== viewProjection[i] || last[16 + i] !== world[i];
  }
  if (follow) changed ||= last[33] !== cloud.splatScale;
  if (!changed) return false;

  last.set(viewProjection);
  last.set(world, 16);
  last[32] = cloud.budget;
  last[33] = cloud.splatScale;

  return true;
}
