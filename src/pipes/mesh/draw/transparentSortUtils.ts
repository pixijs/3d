import type { Matrix4 } from '../../../math/matrix/Matrix4';
import type { Vector3 } from '../../../math/vector/Vector3';
import type { Mesh3DData } from '../batch/Mesh3DData';
import type { SortedMesh3DView } from '../batch/SortedMesh3DView';
import { MESH3D_STORE_STRIDE } from '../stores/Mesh3DDataStoreBuffer';

/** Scratch shared by every distance sort; `distU32` views `distF32`'s bits, which the full sort sorts as integers */
let scratchCap = 0;
let distBuf = new ArrayBuffer(0);
let distF32 = new Float32Array(distBuf);
let distU32 = new Uint32Array(distBuf);
let renderOrders = new Int32Array(0);

function ensureScratch(count: number): void {
  if (count <= scratchCap) return;
  scratchCap = Math.max(256, count + (count >> 1));
  distBuf = new ArrayBuffer(scratchCap * 4);
  distF32 = new Float32Array(distBuf);
  distU32 = new Uint32Array(distBuf);
  renderOrders = new Int32Array(scratchCap);
}

/**
 * Sorts by `renderOrder`, then back to front by squared distance to `cameraPos`
 *
 * Positions are store-row lanes 12 to 14: world space in the scene batch, batch-local in a {@link BatchedMesh3D}'s.
 * @internal
 */
export function calculateTransparentDistances(
  renderables: SortedMesh3DView<Mesh3DData>,
  transformData: Float32Array,
  cameraPos: Vector3,
): void {
  const order = renderables.beginForcedSort();
  if (!order) return;

  const count = renderables.count;
  ensureScratch(count);

  const camX = cameraPos.x;
  const camY = cameraPos.y;
  const camZ = cameraPos.z;
  const items = renderables.items;
  const dF32 = distF32;

  const first = items[order[0]];
  const firstOrder = first.renderOrder;
  let offset = first._storeIndex * MESH3D_STORE_STRIDE;
  let dx = transformData[offset + 12] - camX;
  let dy = transformData[offset + 13] - camY;
  let dz = transformData[offset + 14] - camZ;
  dF32[0] = dx * dx + dy * dy + dz * dz;

  let i = 1;
  for (; i < count; i++) {
    const renderable = items[order[i]];
    if (renderable.renderOrder !== firstOrder) break;
    offset = renderable._storeIndex * MESH3D_STORE_STRIDE;
    dx = transformData[offset + 12] - camX;
    dy = transformData[offset + 13] - camY;
    dz = transformData[offset + 14] - camZ;
    dF32[i] = dx * dx + dy * dy + dz * dz;
  }

  if (i === count) {
    renderables.finishForcedSort(dF32, distU32, renderOrders, firstOrder, firstOrder);
    return;
  }

  const ro = renderOrders;
  ro.fill(firstOrder, 0, i);
  let minOrder = firstOrder;
  let maxOrder = firstOrder;
  for (; i < count; i++) {
    const renderable = items[order[i]];
    const rOrder = renderable.renderOrder;
    ro[i] = rOrder;
    if (rOrder < minOrder) minOrder = rOrder;
    if (rOrder > maxOrder) maxOrder = rOrder;
    offset = renderable._storeIndex * MESH3D_STORE_STRIDE;
    dx = transformData[offset + 12] - camX;
    dy = transformData[offset + 13] - camY;
    dz = transformData[offset + 14] - camZ;
    dF32[i] = dx * dx + dy * dy + dz * dz;
  }

  renderables.finishForcedSort(dF32, distU32, ro, minOrder, maxOrder);
}

/**
 * Sorts a {@link BatchedMesh3D} by `renderOrder`, then back to front, transforming batch-local origins by `batchMatrix`
 * @internal
 */
export function calculateDistancesFromStore(
  renderables: SortedMesh3DView<Mesh3DData>,
  cameraPos: Vector3,
  storeF32: Float32Array,
  batchMatrix: Matrix4,
): void {
  const order = renderables.beginForcedSort();
  if (!order) return;

  const count = renderables.count;
  ensureScratch(count);

  const bm = batchMatrix.elements;
  const bm0 = bm[0];
  const bm1 = bm[1];
  const bm2 = bm[2];
  const bm4 = bm[4];
  const bm5 = bm[5];
  const bm6 = bm[6];
  const bm8 = bm[8];
  const bm9 = bm[9];
  const bm10 = bm[10];
  const tx0 = bm[12] - cameraPos.x;
  const ty0 = bm[13] - cameraPos.y;
  const tz0 = bm[14] - cameraPos.z;

  const items = renderables.items;
  const dF32 = distF32;

  const first = items[order[0]];
  const firstOrder = first.renderOrder;
  let s = first._storeIndex * MESH3D_STORE_STRIDE;
  let tx = storeF32[s + 12];
  let ty = storeF32[s + 13];
  let tz = storeF32[s + 14];
  let dx = bm0 * tx + bm4 * ty + bm8 * tz + tx0;
  let dy = bm1 * tx + bm5 * ty + bm9 * tz + ty0;
  let dz = bm2 * tx + bm6 * ty + bm10 * tz + tz0;
  dF32[0] = dx * dx + dy * dy + dz * dz;

  let i = 1;
  for (; i < count; i++) {
    const renderable = items[order[i]];
    if (renderable.renderOrder !== firstOrder) break;
    s = renderable._storeIndex * MESH3D_STORE_STRIDE;
    tx = storeF32[s + 12];
    ty = storeF32[s + 13];
    tz = storeF32[s + 14];
    dx = bm0 * tx + bm4 * ty + bm8 * tz + tx0;
    dy = bm1 * tx + bm5 * ty + bm9 * tz + ty0;
    dz = bm2 * tx + bm6 * ty + bm10 * tz + tz0;
    dF32[i] = dx * dx + dy * dy + dz * dz;
  }

  if (i === count) {
    renderables.finishForcedSort(dF32, distU32, renderOrders, firstOrder, firstOrder);
    return;
  }

  const ro = renderOrders;
  ro.fill(firstOrder, 0, i);
  let minOrder = firstOrder;
  let maxOrder = firstOrder;
  for (; i < count; i++) {
    const renderable = items[order[i]];
    const rOrder = renderable.renderOrder;
    ro[i] = rOrder;
    if (rOrder < minOrder) minOrder = rOrder;
    if (rOrder > maxOrder) maxOrder = rOrder;
    s = renderable._storeIndex * MESH3D_STORE_STRIDE;
    tx = storeF32[s + 12];
    ty = storeF32[s + 13];
    tz = storeF32[s + 14];
    dx = bm0 * tx + bm4 * ty + bm8 * tz + tx0;
    dy = bm1 * tx + bm5 * ty + bm9 * tz + ty0;
    dz = bm2 * tx + bm6 * ty + bm10 * tz + tz0;
    dF32[i] = dx * dx + dy * dy + dz * dz;
  }

  renderables.finishForcedSort(dF32, distU32, ro, minOrder, maxOrder);
}
