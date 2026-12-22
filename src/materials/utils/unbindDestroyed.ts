import type { BindGroup, BindResource } from 'pixi.js';

interface BindGroupKeys {
  resources: Record<number, BindResource | null>;
  _rekey(index: number, id: number): void;
}

/**
 * Empties each slot whose resource was destroyed, as pixi does for a watched resource; calls pixi's
 * private `_rekey` until pixi has a `BindGroup.refresh()`
 * @internal
 */
export function unbindDestroyed(group: BindGroup): void {
  const keyed = group as unknown as BindGroupKeys;
  const resources = keyed.resources;
  const keys = group._resourceKeys;

  for (let i = 0; i < keys.length; i++) {
    const index = keys[i];
    if (!resources[index]?.destroyed) continue;

    resources[index] = null;
    keyed._rekey(index, -1);
  }
}
