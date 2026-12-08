/**
 * The page store: every quad the pipe draws, in pages of 32, on the CPU, with what changed since the last upload
 *
 * A page belongs to one chunk and one face direction. Its header says which: chunk x (10 bits), y (6) and z (10) and
 * the face (3) in word 0; the volume's row (8 bits) and the quads in use (8 bits from bit 8) in word 1. A page with no
 * quads in use is free, and every cull skips it. The backends upload the dirty page ranges as they are.
 */

import type { ChunkMesh } from './meshChunk';
import { PAGE_QUADS } from './voxelFaces';

/** Ranges kept apart before they merge into one; a big edit uploads one span rather than many small ones */
const MAX_RANGES = 32;

export class VoxelPages {
  /** Pages the store holds; it doubles when it runs out */
  public capacity = 0;
  /** Two words per quad, `PAGE_QUADS` quads per page */
  public quads: Uint32Array;
  /** Two words per page */
  public headers: Uint32Array;
  /** Pages in use */
  public used = 0;
  /** Quads in use, across every page */
  public quadCount = 0;
  /** Goes up when the arrays are made again, so a backend makes new GPU buffers and drops what it bound */
  public version = 0;
  /** Each page's next page in its chunk's list for one face direction, or -1 at the end */
  public next: Int32Array;
  /** Dirty page ranges, start inclusive and end exclusive; `rangeCount` of them */
  public readonly rangeStarts = new Int32Array(MAX_RANGES);
  public readonly rangeEnds = new Int32Array(MAX_RANGES);
  public rangeCount = 0;

  private _free: Int32Array;
  private _freeCount = 0;

  constructor(capacity: number) {
    this.quads = new Uint32Array(0);
    this.headers = new Uint32Array(0);
    this.next = new Int32Array(0);
    this._free = new Int32Array(0);
    this._grow(capacity);
  }

  /**
   * Writes one chunk's quads into its pages, reusing the ones it has, taking more from the free stack or giving the
   * extra back. `heads` holds the first page of each face's list for every chunk of the volume, -1 for none
   */
  public writeChunk(
    heads: Int32Array,
    chunk: number,
    chunkX: number,
    chunkY: number,
    chunkZ: number,
    row: number,
    mesh: ChunkMesh,
  ): void {
    for (let f = 0; f < 6; f++) {
      const count = mesh.counts[f];
      const source = mesh.quads[f];
      const headSlot = chunk * 6 + f;
      const word0 = (chunkX | (chunkY << 10) | (chunkZ << 16) | (f << 26)) >>> 0;
      let previous = -1;
      let page = heads[headSlot];

      for (let first = 0; first < count; first += PAGE_QUADS) {
        if (page === -1) {
          page = this._take();
          if (previous === -1) heads[headSlot] = page;
          else this.next[previous] = page;
        }

        const inPage = Math.min(PAGE_QUADS, count - first);

        this.quads.set(source.subarray(first * 2, (first + inPage) * 2), page * PAGE_QUADS * 2);
        this.quadCount += inPage - this._inUse(page);
        this.headers[page * 2] = word0;
        this.headers[page * 2 + 1] = row | (inPage << 8);
        this._markDirty(page);
        previous = page;
        page = this.next[page];
      }

      if (previous === -1) heads[headSlot] = -1;
      else this.next[previous] = -1;
      this._release(page);
    }
  }

  /** Gives back every page of a volume's chunks, as a volume that leaves the pipe needs */
  public releaseVolume(heads: Int32Array): void {
    for (let i = 0; i < heads.length; i++) {
      this._release(heads[i]);
      heads[i] = -1;
    }
  }

  /** Forgets the dirty ranges once a backend has uploaded them */
  public clearDirty(): void {
    this.rangeCount = 0;
  }

  /** The quads in use in a page */
  private _inUse(page: number): number {
    return (this.headers[page * 2 + 1] >> 8) & 0xff;
  }

  /** Frees a page and every page after it in its list */
  private _release(page: number): void {
    while (page !== -1) {
      const after = this.next[page];

      this.quadCount -= this._inUse(page);
      this.headers[page * 2] = 0;
      this.headers[page * 2 + 1] = 0;
      this.next[page] = -1;
      this._free[this._freeCount++] = page;
      this.used--;
      this._markDirty(page);
      page = after;
    }
  }

  private _take(): number {
    if (this._freeCount === 0) this._grow(this.capacity * 2);

    this.used++;

    return this._free[--this._freeCount];
  }

  /** Extends the last range when the page follows it, as pages taken in a row do; merges all when the list is full */
  private _markDirty(page: number): void {
    const last = this.rangeCount - 1;

    if (last >= 0 && page >= this.rangeStarts[last] && page <= this.rangeEnds[last]) {
      if (page === this.rangeEnds[last]) this.rangeEnds[last]++;

      return;
    }

    if (this.rangeCount < MAX_RANGES) {
      this.rangeStarts[this.rangeCount] = page;
      this.rangeEnds[this.rangeCount++] = page + 1;

      return;
    }

    let start = page;
    let end = page + 1;

    for (let i = 0; i < this.rangeCount; i++) {
      start = Math.min(start, this.rangeStarts[i]);
      end = Math.max(end, this.rangeEnds[i]);
    }

    this.rangeStarts[0] = start;
    this.rangeEnds[0] = end;
    this.rangeCount = 1;
  }

  /** Makes the arrays again at a new size, keeping every page; the free stack hands out the lowest page first */
  private _grow(capacity: number): void {
    const old = this.capacity;
    const quads = new Uint32Array(capacity * PAGE_QUADS * 2);
    const headers = new Uint32Array(capacity * 2);
    const next = new Int32Array(capacity).fill(-1);
    const free = new Int32Array(capacity);

    quads.set(this.quads);
    headers.set(this.headers);
    next.set(this.next);
    free.set(this._free.subarray(0, this._freeCount));
    for (let page = capacity - 1; page >= old; page--) free[this._freeCount++] = page;

    this.quads = quads;
    this.headers = headers;
    this.next = next;
    this._free = free;
    this.capacity = capacity;
    this.version++;
    this.rangeStarts[0] = 0;
    this.rangeEnds[0] = capacity;
    this.rangeCount = 1;
  }
}
