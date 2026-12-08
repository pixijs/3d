/** The wire box round the blocks a tap would change, so its reach shows before the tap */

import { Box } from '@pixi/3d';

import { BoxHelper } from '../shared/theme/BoxHelper';
import type { Cursor } from './controls';
import type { VoxelVolume } from './VoxelVolume';

export function createVisuals(island: VoxelVolume, cursor: Cursor): { update(): void } {
  // A child of the volume, so the box is in the volume's own metres, corner at its origin.
  const wire = new BoxHelper({ color: 'accent', thickness: island.blockSize * 0.4, parent: island });
  const box = new Box();
  const size = island.blockSize;

  return {
    update() {
      wire.visible = cursor.active;
      if (!cursor.active) return;

      // Every block whose centre is within the radius of the brush's: whole blocks from the centre's block outward.
      const reach = Math.floor(cursor.radius);

      box.min.set((cursor.x - reach) * size, (cursor.y - reach) * size, (cursor.z - reach) * size);
      box.max.set((cursor.x + reach + 1) * size, (cursor.y + reach + 1) * size, (cursor.z + reach + 1) * size);
      wire.setBox(box);
    },
  };
}
