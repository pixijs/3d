import { BigPool } from 'pixi.js';

import type { Mesh3DBatch } from '../batch/Mesh3DBatch';
import { CullResult } from './CullResult';

/**
 * One pass's or one shadow cascade's pooled {@link CullResult}s, one per batch. The mesh pipe's WebGPU adaptor keeps
 * one per `PipeDrawOptions.passUid` and hands them back with {@link CullResults.release}, so no bundle outlives its
 * survivor buffer.
 * @internal
 */
export class CullResults {
  private readonly _byBatch: Record<number, CullResult | undefined> = Object.create(null);

  public ensure(batch: Mesh3DBatch): CullResult {
    return (this._byBatch[batch.uid] ??= BigPool.get(CullResult));
  }

  /** Never mints; `undefined` means prepare never minted one, so there is nothing to draw */
  public get(batch: Mesh3DBatch): CullResult | undefined {
    return this._byBatch[batch.uid];
  }

  /** Walks every result, so `MeshAdaptorGpu.update` calls it only when the batch list changed */
  public removeDetached(batches: readonly Mesh3DBatch[]): void {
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
  }
}
