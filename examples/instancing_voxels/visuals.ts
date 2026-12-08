/** The wire box on the block under the pointer, so a tap's target shows before the tap */

import { Box } from '@pixi/3d';

import { BoxHelper } from '../shared/theme/BoxHelper';
import type { Cursor } from './controls';
import type { VoxelVolume } from './VoxelVolume';

export function createVisuals(island: VoxelVolume, cursor: Cursor): { update(): void } {
  // A child of the volume, so the box is in the volume's own metres, corner at its origin.
  const wire = new BoxHelper({ color: 'accent', thickness: island.blockSize * 0.12, parent: island });
  const box = new Box();
  const size = island.blockSize;

  return {
    update() {
      wire.visible = cursor.active;
      if (!cursor.active) return;
      box.min.set(cursor.x * size, cursor.y * size, cursor.z * size);
      box.max.set((cursor.x + 1) * size, (cursor.y + 1) * size, (cursor.z + 1) * size);
      wire.setBox(box);
    },
  };
}
