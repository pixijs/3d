/**
 * The scene node the voxel pipe draws: a box of blocks, one byte each, split into chunks of 32 × 32 × 32
 *
 * It holds CPU data only. Its `renderPipeId` routes it to the pipe whose `id` is 'voxels', which meshes its dirty
 * chunks and draws them. It is one node however many chunks it has, so moving it moves every chunk at once.
 */

import { Container3D } from '@pixi/3d';
import type { Container3DOptions } from '@pixi/3d';

import { CHUNK_SIZE } from './voxelFaces';

export interface VoxelVolumeOptions extends Container3DOptions {
  /** The volume's size in chunks along x, y and z */
  chunks: { x: number; y: number; z: number };
  /** A block's side in metres */
  blockSize: number;
  /** Whether the blocks below the volume count as solid, so its bottom faces never show; for ground */
  solidBelow?: boolean;
}

/** The pipe that draws every `VoxelVolume`; its `id` */
export const VOXEL_PIPE_ID = 'voxels';

export class VoxelVolume extends Container3D {
  public readonly chunksX: number = 0;
  public readonly chunksY: number = 0;
  public readonly chunksZ: number = 0;
  /** Blocks along x */
  public readonly sizeX: number = 0;
  public readonly sizeY: number = 0;
  public readonly sizeZ: number = 0;
  public readonly blockSize: number = 0;
  public readonly solidBelow: boolean;
  /** One byte per block, x fastest, then z, then y: 0 is empty, 1 to 255 a block type */
  public readonly voxels: Uint8Array;
  /** Chunk indices waiting to be meshed again, `dirtyCount` of them; the pipe drains it in its `update` */
  public readonly dirtyChunks: Uint32Array;
  public dirtyCount = 0;

  /** 1 while a chunk is in `dirtyChunks`, so it joins once */
  private readonly _dirtyFlags: Uint8Array;

  constructor(options: VoxelVolumeOptions) {
    const { chunks, blockSize, solidBelow = false, parent, ...rest } = options;

    // Without its parent: a node joins the scene as `super` adds it, and the pipe's attach reads the sizes below.
    super({ ...rest, renderPipeId: VOXEL_PIPE_ID });
    this.chunksX = chunks.x;
    this.chunksY = chunks.y;
    this.chunksZ = chunks.z;
    this.sizeX = chunks.x * CHUNK_SIZE;
    this.sizeY = chunks.y * CHUNK_SIZE;
    this.sizeZ = chunks.z * CHUNK_SIZE;
    this.blockSize = blockSize;
    this.solidBelow = solidBelow;
    this.voxels = new Uint8Array(this.sizeX * this.sizeY * this.sizeZ);

    const chunkCount = chunks.x * chunks.y * chunks.z;

    this.dirtyChunks = new Uint32Array(chunkCount);
    this._dirtyFlags = new Uint8Array(chunkCount);
    // Last, with every size set: joining the scene hands the volume to the pipe at once.
    parent?.addChild(this);
  }

  public get chunkCount(): number {
    return this.chunksX * this.chunksY * this.chunksZ;
  }

  /** The block at a position in blocks, 0 outside the volume, or 1 below it when `solidBelow` */
  public get(x: number, y: number, z: number): number {
    if (x < 0 || z < 0 || x >= this.sizeX || z >= this.sizeZ || y >= this.sizeY) return 0;
    if (y < 0) return this.solidBelow ? 1 : 0;

    return this.voxels[(y * this.sizeZ + z) * this.sizeX + x];
  }

  /** Writes one block and marks its chunk dirty, with the neighbours whose faces or corner shading it touches */
  public set(x: number, y: number, z: number, type: number): void {
    if (x < 0 || y < 0 || z < 0 || x >= this.sizeX || y >= this.sizeY || z >= this.sizeZ) return;

    this.voxels[(y * this.sizeZ + z) * this.sizeX + x] = type;
    this.markDirty(x - 1, y - 1, z - 1, x + 1, y + 1, z + 1);
  }

  /** Writes a ball of blocks, `type` 0 to dig; the centre and radius are in blocks */
  public fillSphere(cx: number, cy: number, cz: number, radius: number, type: number): void {
    const r2 = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const z0 = Math.max(0, Math.floor(cz - radius));
    const x1 = Math.min(this.sizeX - 1, Math.ceil(cx + radius));
    const y1 = Math.min(this.sizeY - 1, Math.ceil(cy + radius));
    const z1 = Math.min(this.sizeZ - 1, Math.ceil(cz + radius));
    const voxels = this.voxels;

    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        const row = (y * this.sizeZ + z) * this.sizeX;

        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          const dz = z + 0.5 - cz;

          if (dx * dx + dy * dy + dz * dz <= r2) voxels[row + x] = type;
        }
      }
    }

    this.markDirty(x0 - 1, y0 - 1, z0 - 1, x1 + 1, y1 + 1, z1 + 1);
  }

  /** Queues every chunk that holds a block in the box, given in blocks and inclusive */
  public markDirty(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    const cx0 = Math.max(0, Math.floor(x0 / CHUNK_SIZE));
    const cy0 = Math.max(0, Math.floor(y0 / CHUNK_SIZE));
    const cz0 = Math.max(0, Math.floor(z0 / CHUNK_SIZE));
    const cx1 = Math.min(this.chunksX - 1, Math.floor(x1 / CHUNK_SIZE));
    const cy1 = Math.min(this.chunksY - 1, Math.floor(y1 / CHUNK_SIZE));
    const cz1 = Math.min(this.chunksZ - 1, Math.floor(z1 / CHUNK_SIZE));

    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) this._queue((cy * this.chunksZ + cz) * this.chunksX + cx);
      }
    }
  }

  /** Queues every chunk, as a volume that just joined the pipe needs */
  public markAllDirty(): void {
    for (let i = 0; i < this.chunkCount; i++) this._queue(i);
  }

  /** Empties the queue once the pipe has meshed it */
  public clearDirty(): void {
    for (let i = 0; i < this.dirtyCount; i++) this._dirtyFlags[this.dirtyChunks[i]] = 0;
    this.dirtyCount = 0;
  }

  private _queue(chunk: number): void {
    if (this._dirtyFlags[chunk]) return;
    this._dirtyFlags[chunk] = 1;
    this.dirtyChunks[this.dirtyCount++] = chunk;
  }
}
