import { BigPool } from 'pixi.js';

import type { Mesh3DBatch } from '../batcher/Mesh3DBatch';
import type { MeshPipe } from '../MeshPipe';
import { CullResult } from './CullResult';

/**
 * One pass's or one shadow cascade's pooled {@link CullResult}s, one per batch. The mesh pipe's WebGPU
 * half keeps one per draw `owner` and hands them back with {@link CullResults.release}, so no bundle
 * outlives its survivor buffer.
 * @internal
 */
export class CullResults {
  /** The backend's frame count when its owner last drew; the backend frees the results once it falls far behind */
  public usedFrame = 0;

  private readonly _byBatch: Record<number, CullResult | undefined> = Object.create(null);
  private _lastMeshBatchesDirtyId = -1;

  public ensure(batch: Mesh3DBatch): CullResult {
    return (this._byBatch[batch.uid] ??= BigPool.get(CullResult));
  }

  /** Never mints; `undefined` means prepare never minted one, so there is nothing to draw */
  public get(batch: Mesh3DBatch): CullResult | undefined {
    return this._byBatch[batch.uid];
  }

  /** Sweeps only when the mesh pipe's `batchesDirtyId` has moved, so a steady frame costs one compare */
  public removeDetached(meshPipe: MeshPipe): void {
    const dirtyId = meshPipe.batchesDirtyId;
    if (this._lastMeshBatchesDirtyId === dirtyId) return;
    this._lastMeshBatchesDirtyId = dirtyId;

    const batches = meshPipe.batches;
    for (const key in this._byBatch) {
      const uid = +key;
      let present = false;
      for (let i = 0; i < batches.length; i++) {
        if (batches[i].uid === uid) {
          present = true;
          break;
        }
      }
      if (present) continue;
      BigPool.return(this._byBatch[uid]!);
      delete this._byBatch[uid];
    }
  }

  public release(): void {
    for (const key in this._byBatch) {
      BigPool.return(this._byBatch[key]!);
      delete this._byBatch[key];
    }
    this._lastMeshBatchesDirtyId = -1;
  }
}
