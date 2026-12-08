/**
 * The pipe's CPU side: the volumes it draws, a row each in the volume table, each chunk's page lists, and the meshing
 * that fills them
 *
 * A volume's row is its world matrix with the block size in it, so shaders work in blocks, then a chunk's bounding
 * radius, the volume's visibility and half a chunk's side, in world units. Rewriting a row is all that moving a volume
 * costs; only an edit meshes a chunk again.
 */

import { ChunkMesh, meshChunk } from './meshChunk';
import { CHUNK_SIZE, MAX_VOLUMES, VOLUME_ROW_VEC4S } from './voxelFaces';
import { VoxelPages } from './VoxelPages';
import type { VoxelVolume } from './VoxelVolume';

/** Pages the store starts with, a multiple of the WebGL textures' rows; it doubles when it runs out */
const FIRST_CAPACITY = 2048;
const ROW_FLOATS = VOLUME_ROW_VEC4S * 4;

/** A volume the pipe draws: its row in the volume table, and the first page of each chunk's list per face */
export interface VolumeRecord {
  readonly volume: VoxelVolume;
  readonly row: number;
  readonly heads: Int32Array;
}

export class VolumeTable {
  public readonly pages = new VoxelPages(FIRST_CAPACITY);
  /** Every volume's row, `VOLUME_ROW_VEC4S` vec4s each */
  public readonly rows = new Float32Array(MAX_VOLUMES * ROW_FLOATS);
  public readonly records: VolumeRecord[] = [];
  /** The chunks this frame's `remesh` did and the milliseconds it took: 0 unless a volume's blocks changed */
  public remeshedChunks = 0;
  public remeshMs = 0;

  private readonly _palette = new Uint32Array(256);
  private readonly _freeRows: number[] = [];
  private readonly _mesh = new ChunkMesh();
  private _mergeFaces = true;

  /** `palette` holds each block type's colour as 0xrrggbb, indexed by type */
  constructor(palette: readonly number[]) {
    palette.forEach((color, type) => (this._palette[type] = color));
    for (let row = MAX_VOLUMES - 1; row >= 0; row--) this._freeRows.push(row);
  }

  /** Whether alike faces merge into one quad; changing it meshes every volume again */
  public get mergeFaces(): boolean {
    return this._mergeFaces;
  }
  public set mergeFaces(value: boolean) {
    if (value === this._mergeFaces) return;
    this._mergeFaces = value;
    this.markAllDirty();
  }

  /** Chunks across every volume */
  public get chunkCount(): number {
    let count = 0;

    for (const record of this.records) count += record.volume.chunkCount;

    return count;
  }

  /** Gives a volume a row and empty page lists, and queues all its chunks */
  public add(volume: VoxelVolume): void {
    const row = this._freeRows.pop();

    if (row === undefined) throw new Error(`[VoxelPipe] A view draws at most ${MAX_VOLUMES} volumes.`);

    this.records.push({ volume, row, heads: new Int32Array(volume.chunkCount * 6).fill(-1) });
    volume.markAllDirty();
  }

  /** Puts a volume's pages back on the free stack and its row back in the pool */
  public remove(volume: VoxelVolume): void {
    const index = this.records.findIndex((record) => record.volume === volume);
    const record = this.records[index];

    this.pages.releaseVolume(record.heads);
    this.rows.fill(0, record.row * ROW_FLOATS, (record.row + 1) * ROW_FLOATS);
    this._freeRows.push(record.row);
    this.records.splice(index, 1);
  }

  /** Writes every volume's row from its node; returns how many rows the upload needs */
  public writeRows(): number {
    let rowCount = 0;

    for (const record of this.records) {
      this._writeRow(record);
      rowCount = Math.max(rowCount, record.row + 1);
    }

    return rowCount;
  }

  /** Remeshes every chunk an edit queued, and times it */
  public remesh(): void {
    const start = performance.now();
    let chunks = 0;

    for (const record of this.records) {
      const volume = record.volume;

      for (let i = 0; i < volume.dirtyCount; i++) {
        const chunk = volume.dirtyChunks[i];
        const x = chunk % volume.chunksX;
        const z = Math.floor(chunk / volume.chunksX) % volume.chunksZ;
        const y = Math.floor(chunk / (volume.chunksX * volume.chunksZ));

        meshChunk(volume, x, y, z, this._palette, this._mesh, this._mergeFaces);
        this.pages.writeChunk(record.heads, chunk, x, y, z, record.row, this._mesh);
        chunks++;
      }
      volume.clearDirty();
    }

    this.remeshedChunks = chunks;
    this.remeshMs = performance.now() - start;
  }

  /** Queues every chunk of every volume, as new GPU memory or a new mesher setting needs */
  public markAllDirty(): void {
    for (const record of this.records) record.volume.markAllDirty();
  }

  private _writeRow({ volume, row }: VolumeRecord): void {
    const m = volume.worldTransform.elements;
    const out = this.rows;
    const base = row * ROW_FLOATS;
    const size = volume.blockSize;
    let scale = 0;

    for (let i = 0; i < 16; i++) out[base + i] = i < 12 ? m[i] * size : m[i];
    for (let c = 0; c < 3; c++) scale = Math.max(scale, Math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]));
    out[base + 16] = Math.sqrt(3) * (CHUNK_SIZE / 2) * size * scale;
    out[base + 17] = volume.worldVisible ? 1 : 0;
    out[base + 18] = (CHUNK_SIZE / 2) * size * scale;
  }
}
