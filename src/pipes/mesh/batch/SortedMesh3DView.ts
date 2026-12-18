import type { Mesh3DData } from './Mesh3DData';

/** Change flag: the item's entry in the last order is stale, since it left or re-keyed */
const REMOVED = 1;

/** Change flag: the item needs a place in the next order, since it arrived or re-keyed */
const PENDING = 2;

/**
 * Shifts per item the insertion sort may spend before it gives up for the full sort; kept low, since the full
 * sort is faster once items move more than a few places each
 */
const SMALL_INSERTION_SHIFT_BUDGET = 6;
const LARGE_INSERTION_SHIFT_BUDGET = 2;
const LARGE_INSERTION_CUTOFF = 1024;
const SMALL_FULL_SORT_CUTOFF = 512;

/**
 * Most frames the insertion sort skips after a failure; it backs off since it keeps failing while the camera turns
 * fast, or while two cameras sort the view in turn
 */
const MAX_INSERTION_BACKOFF = 64;

/** Bias for 21-bit signed `renderOrder` (-1000000 to 1000000) in the wide-range radix pass */
const RENDER_ORDER_BIAS = 1 << 20;

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Scratch shared across `SortedMesh3DView` distance sorts, since only one pass sorts at a time */
let forcedScratchCap = 0;
let forcedKeyA = new Uint32Array(0);
let forcedKeyB = new Uint32Array(0);
let forcedIdxA = new Uint32Array(0);
let forcedIdxB = new Uint32Array(0);
let forcedU64Buf = new ArrayBuffer(0);
let forcedU64 = new BigUint64Array(forcedU64Buf);
let forcedU64AsU32 = new Uint32Array(forcedU64Buf);

const hist11Lo = new Uint32Array(2048);
const hist11Mid = new Uint32Array(2048);
const hist9Hi = new Uint32Array(512);
const histOrderLo = new Uint32Array(2048);
const histOrderHi = new Uint32Array(1024);

function ensureForcedScratch(count: number): void {
  if (count <= forcedScratchCap) return;
  forcedScratchCap = Math.max(256, count + (count >> 1));
  forcedKeyA = new Uint32Array(forcedScratchCap);
  forcedKeyB = new Uint32Array(forcedScratchCap);
  forcedIdxA = new Uint32Array(forcedScratchCap);
  forcedIdxB = new Uint32Array(forcedScratchCap);
  forcedU64Buf = new ArrayBuffer(forcedScratchCap * 8);
  forcedU64 = new BigUint64Array(forcedU64Buf);
  forcedU64AsU32 = new Uint32Array(forcedU64Buf);
}

/** Sorts descending by `distSq` (farthest first); returns -1 when shifts exceed `budget` */
function insertionSortUniform(indices: Uint32Array, distSq: Float32Array, count: number, budget: number): number {
  let shifts = 0;

  for (let i = 1; i < count; i++) {
    const d = distSq[i];
    if (distSq[i - 1] >= d) continue;

    const index = indices[i];
    let j = i - 1;
    do {
      distSq[j + 1] = distSq[j];
      indices[j + 1] = indices[j];
      j--;
    } while (j >= 0 && distSq[j] < d);
    distSq[j + 1] = d;
    indices[j + 1] = index;

    shifts += i - 1 - j;
    if (shifts > budget) return -1;
  }

  return shifts;
}

/** Sorts ascending by `renderOrders`, then descending by `distSq`; returns -1 when shifts exceed `budget` */
function insertionSortMixed(
  indices: Uint32Array,
  distSq: Float32Array,
  renderOrders: Int32Array,
  count: number,
  budget: number,
): number {
  let shifts = 0;

  for (let i = 1; i < count; i++) {
    const order = renderOrders[i];
    const d = distSq[i];
    const prevOrder = renderOrders[i - 1];
    if (prevOrder < order || (prevOrder === order && distSq[i - 1] >= d)) continue;

    const index = indices[i];
    let j = i - 1;
    do {
      renderOrders[j + 1] = renderOrders[j];
      distSq[j + 1] = distSq[j];
      indices[j + 1] = indices[j];
      j--;
    } while (j >= 0 && (renderOrders[j] > order || (renderOrders[j] === order && distSq[j] < d)));
    renderOrders[j + 1] = order;
    distSq[j + 1] = d;
    indices[j + 1] = index;

    shifts += i - 1 - j;
    if (shifts > budget) return -1;
  }

  return shifts;
}

/**
 * Sorts by `renderOrders` ascending, stably, so items with the same `renderOrder` keep their distance order
 *
 * `srcLocal` lists positions in `order`, farthest first; `out` gets `order[position]` for each, in the new order.
 */
function applyRenderOrderPasses(
  srcLocal: Uint32Array,
  order: Uint32Array,
  out: Uint32Array,
  renderOrders: Int32Array,
  count: number,
  minOrder: number,
  maxOrder: number,
): void {
  const range = maxOrder - minOrder;

  if (range < 2048) {
    const bins = range + 1;
    histOrderLo.fill(0, 0, bins);
    for (let i = 0; i < count; i++) histOrderLo[renderOrders[srcLocal[i]] - minOrder]++;
    let sum = 0;
    for (let b = 0; b < bins; b++) {
      const c = histOrderLo[b];
      histOrderLo[b] = sum;
      sum += c;
    }
    for (let i = 0; i < count; i++) {
      const local = srcLocal[i];
      out[histOrderLo[renderOrders[local] - minOrder]++] = order[local];
    }
    return;
  }

  histOrderLo.fill(0);
  histOrderHi.fill(0);
  for (let i = 0; i < count; i++) {
    const v = (renderOrders[srcLocal[i]] + RENDER_ORDER_BIAS) >>> 0;
    histOrderLo[v & 0x7ff]++;
    histOrderHi[v >>> 11]++;
  }

  let s0 = 0;
  let s1 = 0;
  let skip0 = false;
  let skip1 = false;
  for (let b = 0; b < 2048; b++) {
    const c = histOrderLo[b];
    if (c === count) skip0 = true;
    histOrderLo[b] = s0;
    s0 += c;
  }
  for (let b = 0; b < 1024; b++) {
    const c = histOrderHi[b];
    if (c === count) skip1 = true;
    histOrderHi[b] = s1;
    s1 += c;
  }

  let cur = srcLocal;
  const tmp = cur === forcedIdxA ? forcedIdxB : forcedIdxA;
  if (!skip0) {
    for (let i = 0; i < count; i++) {
      const local = cur[i];
      const v = (renderOrders[local] + RENDER_ORDER_BIAS) >>> 0;
      tmp[histOrderLo[v & 0x7ff]++] = local;
    }
    cur = tmp;
  }
  if (!skip1) {
    for (let i = 0; i < count; i++) {
      const local = cur[i];
      const v = (renderOrders[local] + RENDER_ORDER_BIAS) >>> 0;
      out[histOrderHi[v >>> 11]++] = order[local];
    }
  } else {
    for (let i = 0; i < count; i++) out[i] = order[cur[i]];
  }
}

/**
 * One pass's sorted view of a batch's items: after a sort, `items[indices[i]]` is the i-th in draw order
 *
 * Both sorts start from the last order, so a frame with few changes costs close to one pass over it.
 * @internal
 */
export class SortedMesh3DView<T extends Mesh3DData> {
  /** The batch's item array, shared with its other views, so never copied */
  public items: T[];

  public count = 0;

  /** Whether `indices` needs a sort */
  public dirty = true;

  /**
   * Bumped when a sort may have changed the order; the insertion sort in `finishForcedSort` bumps it only
   * when an entry moved, since each bump rebuilds a distance-sorted pass's draws
   */
  public orderDirtyId = 0;

  public indices: Uint32Array;

  /** Item indices in add order, each removal filled by the last entry; current between sorts, unlike `indices` */
  public renderableIndices: Uint32Array;

  /** Float64, so a 53-bit key stays exact */
  private _sortKeys: Float64Array;

  private _localIndices: Uint32Array;

  private readonly _uidToLocal = new Map<number, number>();

  /** Entries of `indices` the last sort left in order, or -1 when there's no order to start from */
  private _sortedCount = -1;

  private _sortedKeys: Float64Array;

  private _mergeIndices: Uint32Array;

  private _mergeKeys: Float64Array;

  private _changes = new Uint8Array(0);

  private _hasChanges = false;

  /**
   * Uids flagged {@link PENDING} since the last sort, the first `_pendingCount` of them; counted rather
   * than truncated, so it keeps its storage
   */
  private readonly _pending: number[] = [];

  private _pendingCount = 0;

  private _orderForced = false;

  private _tryInsertion = false;

  private _insertionSkip = 0;

  private _insertionBackoff = 0;

  constructor(items: T[], initialCapacity = 32) {
    this.items = items;
    this.renderableIndices = new Uint32Array(initialCapacity);
    this._sortKeys = new Float64Array(initialCapacity);
    this._localIndices = new Uint32Array(initialCapacity);
    this.indices = new Uint32Array(initialCapacity);
    this._sortedKeys = new Float64Array(initialCapacity);
    this._mergeIndices = new Uint32Array(initialCapacity);
    this._mergeKeys = new Float64Array(initialCapacity);
  }

  /** Whether the last order came from a forced sort, so it holds no key order to merge into or keep commands against */
  public get orderForced(): boolean {
    return this._orderForced;
  }

  /** The item index of a member, or -1 when the view doesn't hold it */
  public indexOf(uid: number): number {
    const local = this._uidToLocal.get(uid);

    return local === undefined ? -1 : this.renderableIndices[local];
  }

  public add(uid: number, renderableIndex: number, sortKey: number): void {
    const local = this.count++;

    if (local >= this.renderableIndices.length) {
      this._grow(Math.max(this.renderableIndices.length * 2, 256));
    }

    this.renderableIndices[local] = renderableIndex;
    this._sortKeys[local] = sortKey;
    this._uidToLocal.set(uid, local);
    this.dirty = true;

    if (this._sortedCount >= 0) this._markPending(uid, renderableIndex);
  }

  public remove(uid: number): void {
    const local = this._uidToLocal.get(uid);

    if (local === undefined) return;

    const renderableIndex = this.renderableIndices[local];
    const lastLocal = --this.count;

    if (local !== lastLocal) {
      const lastRenderableIdx = this.renderableIndices[lastLocal];
      const lastKey = this._sortKeys[lastLocal];
      const lastUid = this._getUidAtLocal(lastLocal);

      this.renderableIndices[local] = lastRenderableIdx;
      this._sortKeys[local] = lastKey;
      this._uidToLocal.set(lastUid, local);
    }

    this._uidToLocal.delete(uid);
    this.dirty = true;

    if (this._sortedCount >= 0) {
      this._setChange(renderableIndex, REMOVED);
      this._changes[renderableIndex] &= ~PENDING;
    }
  }

  /** Updates an item's sort key, leaving the view clean when the key is unchanged, as it is after most material swaps */
  public updateKey(uid: number, key: number): void {
    const local = this._uidToLocal.get(uid);
    if (local === undefined) return;
    if (this._sortKeys[local] === key) return;
    this._sortKeys[local] = key;
    this.dirty = true;

    if (this._sortedCount >= 0) {
      const renderableIndex = this.renderableIndices[local];
      this._setChange(renderableIndex, REMOVED);
      this._markPending(uid, renderableIndex);
    }
  }

  /** Sorts by key into `indices` if anything changed, patching the last order when few items moved */
  public sort(): void {
    const count = this.count;
    if (count === 0) {
      this._resetOrder(0);
      return;
    }
    if (!this.dirty) return;

    if (this._sortedCount < 0 || this._orderForced || this._pendingCount > count >> 1 || !this._patchOrder()) {
      this._sortFull();
    }
    this.orderDirtyId++;

    this._orderForced = false;
    this.dirty = false;
  }

  /**
   * Starts a distance sort, returning the item indices in the order to fill distances in, or `null` when empty
   *
   * It returns `indices`, the last order, when the insertion sort will try it. Otherwise it returns
   * `renderableIndices`, so a full sort reads items and stores in sequence. Read it before {@link finishForcedSort},
   * which may change it.
   */
  public beginForcedSort(): Uint32Array | null {
    const count = this.count;
    if (count === 0) {
      this._resetOrder(0);
      this.orderDirtyId++;
      this._tryInsertion = false;
      return null;
    }

    let tryInsertion = false;
    if (this._orderForced && this._sortedCount === count && !this._hasChanges) {
      if (this._insertionSkip > 0) this._insertionSkip--;
      else tryInsertion = true;
    }
    this._tryInsertion = tryInsertion;

    return tryInsertion ? this.indices : this.renderableIndices;
  }

  /**
   * Finishes a sort started by {@link beginForcedSort}, ordering by `renderOrders` ascending then `distSq` descending
   *
   * `distBits` must alias `distSq`'s buffer as `Uint32Array`; when `minOrder === maxOrder`, `renderOrders` is unread.
   * May mutate `distSq` and `renderOrders` in place.
   */
  public finishForcedSort(
    distSq: Float32Array,
    distBits: Uint32Array,
    renderOrders: Int32Array,
    minOrder: number,
    maxOrder: number,
  ): void {
    const count = this.count;
    if (count === 0) return;

    if (this._tryInsertion) {
      const budget =
        count * (count < LARGE_INSERTION_CUTOFF ? SMALL_INSERTION_SHIFT_BUDGET : LARGE_INSERTION_SHIFT_BUDGET);
      const shifts =
        minOrder === maxOrder
          ? insertionSortUniform(this.indices, distSq, count, budget)
          : insertionSortMixed(this.indices, distSq, renderOrders, count, budget);

      if (shifts >= 0) {
        this._insertionBackoff = 0;
        if (shifts > 0) this.orderDirtyId++;
        this._orderForced = true;
        this.dirty = false;
        return;
      }

      this._insertionBackoff = Math.min(MAX_INSERTION_BACKOFF, Math.max(1, this._insertionBackoff * 2));
      this._insertionSkip = this._insertionBackoff;
      this._sortForcedFull(this.indices, distBits, renderOrders, minOrder, maxOrder);
    } else {
      this._sortForcedFull(this.renderableIndices, distBits, renderOrders, minOrder, maxOrder);
    }

    this.orderDirtyId++;
    this._resetOrder(count);
    this._orderForced = true;
    this.dirty = false;
  }

  public clear(): void {
    this.orderDirtyId++;
    this.count = 0;
    this._uidToLocal.clear();
    this.dirty = true;
    this._resetOrder(-1);
    this._orderForced = false;
    this._tryInsertion = false;
    this._insertionSkip = 0;
    this._insertionBackoff = 0;
  }

  /** The comparators here and in `_patchOrder` return -1, 0 or 1, because V8 boxes each key difference that isn't a small integer */
  private _sortFull(): void {
    const count = this.count;
    const keys = this._sortKeys;
    const localIndices = this._localIndices;
    const renderableIndices = this.renderableIndices;
    const indices = this.indices;
    const sortedKeys = this._sortedKeys;

    for (let i = 0; i < count; i++) {
      localIndices[i] = i;
    }

    localIndices.subarray(0, count).sort((a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : 0));

    for (let i = 0; i < count; i++) {
      const local = localIndices[i];
      indices[i] = renderableIndices[local];
      sortedKeys[i] = keys[local];
    }
    this.orderDirtyId++;

    this._resetOrder(count);
  }

  /** Sorts into `indices`; distances must be non-negative, since it sorts their float32 bits as integers */
  private _sortForcedFull(
    order: Uint32Array,
    distBits: Uint32Array,
    renderOrders: Int32Array,
    minOrder: number,
    maxOrder: number,
  ): void {
    const count = this.count;
    const out = this.indices;
    const mixedOrder = minOrder !== maxOrder;
    ensureForcedScratch(count);

    if (IS_LITTLE_ENDIAN && count < SMALL_FULL_SORT_CUTOFF) {
      const u32 = forcedU64AsU32;
      for (let i = 0; i < count; i++) {
        u32[i * 2] = i;
        u32[i * 2 + 1] = ~distBits[i] & 0x7fffffff;
      }
      forcedU64.subarray(0, count).sort();

      const safeOrder = order === out ? (forcedKeyA.set(order.subarray(0, count)), forcedKeyA) : order;
      if (!mixedOrder) {
        for (let i = 0; i < count; i++) out[i] = safeOrder[u32[i * 2]];
      } else {
        const locals = forcedIdxA;
        for (let i = 0; i < count; i++) locals[i] = u32[i * 2];
        applyRenderOrderPasses(locals, safeOrder, out, renderOrders, count, minOrder, maxOrder);
      }
      return;
    }

    const kA = forcedKeyA;
    const kB = forcedKeyB;
    const iA = forcedIdxA;
    const iB = forcedIdxB;

    hist11Lo.fill(0);
    hist11Mid.fill(0);
    hist9Hi.fill(0);

    if (!mixedOrder) {
      for (let i = 0; i < count; i++) {
        const k = ~distBits[i] & 0x7fffffff;
        kA[i] = k;
        iA[i] = order[i];
        hist11Lo[k & 0x7ff]++;
        hist11Mid[(k >>> 11) & 0x7ff]++;
        hist9Hi[k >>> 22]++;
      }
    } else {
      for (let i = 0; i < count; i++) {
        const k = ~distBits[i] & 0x7fffffff;
        kA[i] = k;
        iA[i] = i;
        hist11Lo[k & 0x7ff]++;
        hist11Mid[(k >>> 11) & 0x7ff]++;
        hist9Hi[k >>> 22]++;
      }
    }

    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let skip0 = false;
    let skip1 = false;
    let skip2 = false;
    for (let b = 0; b < 2048; b++) {
      const c0 = hist11Lo[b];
      if (c0 === count) skip0 = true;
      hist11Lo[b] = s0;
      s0 += c0;

      const c1 = hist11Mid[b];
      if (c1 === count) skip1 = true;
      hist11Mid[b] = s1;
      s1 += c1;
    }
    for (let b = 0; b < 512; b++) {
      const c2 = hist9Hi[b];
      if (c2 === count) skip2 = true;
      hist9Hi[b] = s2;
      s2 += c2;
    }

    let srcK = kA;
    let dstK = kB;
    let srcI = iA;
    let dstI = iB;

    if (!skip0) {
      if (skip1 && skip2 && !mixedOrder) {
        for (let i = 0; i < count; i++) out[hist11Lo[srcK[i] & 0x7ff]++] = srcI[i];
        return;
      }
      for (let i = 0; i < count; i++) {
        const k = srcK[i];
        const d = hist11Lo[k & 0x7ff]++;
        dstK[d] = k;
        dstI[d] = srcI[i];
      }
      const tk = srcK;
      srcK = dstK;
      dstK = tk;
      const ti = srcI;
      srcI = dstI;
      dstI = ti;
    }

    if (!skip1) {
      if (skip2 && !mixedOrder) {
        for (let i = 0; i < count; i++) out[hist11Mid[(srcK[i] >>> 11) & 0x7ff]++] = srcI[i];
        return;
      }
      for (let i = 0; i < count; i++) {
        const k = srcK[i];
        const d = hist11Mid[(k >>> 11) & 0x7ff]++;
        dstK[d] = k;
        dstI[d] = srcI[i];
      }
      const tk = srcK;
      srcK = dstK;
      dstK = tk;
      const ti = srcI;
      srcI = dstI;
      dstI = ti;
    }

    if (!skip2) {
      if (!mixedOrder) {
        for (let i = 0; i < count; i++) out[hist9Hi[srcK[i] >>> 22]++] = srcI[i];
        return;
      }
      for (let i = 0; i < count; i++) {
        dstI[hist9Hi[srcK[i] >>> 22]++] = srcI[i];
      }
      srcI = dstI;
    }

    if (!mixedOrder) {
      out.set(srcI.subarray(0, count));
    } else {
      const safeOrder = order === out ? (forcedKeyA.set(order.subarray(0, count)), forcedKeyA) : order;
      applyRenderOrderPasses(srcI, safeOrder, out, renderOrders, count, minOrder, maxOrder);
    }
  }

  /**
   * Merges the sorted pending items into the last order; equal keys keep the last order, newcomers after
   * @returns `false` when the patched order doesn't account for every item, so the caller sorts in full
   */
  private _patchOrder(): boolean {
    const count = this.count;
    const keys = this._sortKeys;
    const renderableIndices = this.renderableIndices;
    if (this._changes.length < this.items.length) this._growChanges(this.items.length);
    const changes = this._changes;

    const arriving = this._localIndices;
    let arrivingCount = 0;
    for (let p = 0; p < this._pendingCount; p++) {
      const local = this._uidToLocal.get(this._pending[p]);
      if (local === undefined) continue;
      const renderableIndex = renderableIndices[local];
      if ((changes[renderableIndex] & PENDING) === 0) continue;
      changes[renderableIndex] &= ~PENDING;
      arriving[arrivingCount++] = local;
    }
    if (arrivingCount > 1)
      arriving.subarray(0, arrivingCount).sort((a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : 0));

    const previous = this.indices;
    const previousKeys = this._sortedKeys;
    const previousCount = this._sortedCount;
    const merged = this._mergeIndices;
    const mergedKeys = this._mergeKeys;
    let i = 0;
    let j = 0;
    let o = 0;

    for (;;) {
      while (i < previousCount && (changes[previous[i]] & REMOVED) !== 0) i++;
      if (i < previousCount && (j === arrivingCount || previousKeys[i] <= keys[arriving[j]])) {
        merged[o] = previous[i];
        mergedKeys[o++] = previousKeys[i++];
      } else if (j < arrivingCount) {
        const local = arriving[j++];
        merged[o] = renderableIndices[local];
        mergedKeys[o++] = keys[local];
      } else break;
    }
    if (o !== count) return false;

    this.indices = merged;
    this._mergeIndices = previous;
    this._sortedKeys = mergedKeys;
    this._mergeKeys = previousKeys;
    this._resetOrder(count);
    return true;
  }

  /**
   * Flags an item for a place in the next order, dropping the order once the pending list outgrows
   * the view, so a view that never sorts doesn't grow it forever
   */
  private _markPending(uid: number, renderableIndex: number): void {
    if (!this._setChange(renderableIndex, PENDING)) return;
    this._pending[this._pendingCount++] = uid;
    if (this._pendingCount > this.renderableIndices.length) this._resetOrder(-1);
  }

  /** Sets a change flag on an item index; returns whether it was newly set */
  private _setChange(renderableIndex: number, flag: number): boolean {
    if (renderableIndex >= this._changes.length) this._growChanges(renderableIndex + 1);
    const changes = this._changes;
    const flags = changes[renderableIndex];
    if ((flags & flag) !== 0) return false;
    changes[renderableIndex] = flags | flag;
    this._hasChanges = true;
    return true;
  }

  /** Grows `_changes`; a patch grows it to the item array's length first, since the merge reading past its end is slow */
  private _growChanges(minLength: number): void {
    const grown = new Uint8Array(Math.max(minLength, this._changes.length * 2, 256));
    grown.set(this._changes);
    this._changes = grown;
  }

  private _resetOrder(sortedCount: number): void {
    if (this._hasChanges) {
      this._changes.fill(0);
      this._hasChanges = false;
      this._pendingCount = 0;
    }
    this._sortedCount = sortedCount;
  }

  private _getUidAtLocal(local: number): number {
    const renderableIdx = this.renderableIndices[local];
    return this.items[renderableIdx].uid;
  }

  private _grow(newCapacity: number): void {
    const oldRI = this.renderableIndices;
    const oldKeys = this._sortKeys;

    this.renderableIndices = new Uint32Array(newCapacity);
    this._sortKeys = new Float64Array(newCapacity);
    this._localIndices = new Uint32Array(newCapacity);
    this.indices = new Uint32Array(newCapacity);
    this._sortedKeys = new Float64Array(newCapacity);
    this._mergeIndices = new Uint32Array(newCapacity);
    this._mergeKeys = new Float64Array(newCapacity);

    this.renderableIndices.set(oldRI);
    this._sortKeys.set(oldKeys);

    this._resetOrder(-1);
  }
}
