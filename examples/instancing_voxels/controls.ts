/** The pane: what the culling does and what the pipe costs */

import type { ThemePane } from '../shared/theme/ThemePane';
import type { VoxelPipe } from './VoxelPipe';

export interface ControlsOptions {
  pane: ThemePane;
  voxels: VoxelPipe;
}

/** What the Numbers folder shows, refreshed each frame from the pipe */
interface Numbers {
  chunks: number;
  quads: number;
  pages: number;
  gpuMemory: string;
  remesh: string;
  draws: number;
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function createControls({ pane, voxels }: ControlsOptions): { update(): void } {
  const culling = pane.addFolder({ title: 'Culling' });

  // Frozen, the cull keeps the camera it had: orbit away and the pages it dropped show as holes.
  culling.addBinding(voxels, 'freezeCull', { label: 'Freeze cull' });
  culling.addBinding(voxels, 'tintChunks', { label: 'Tint chunks' });

  const numbers: Numbers = { chunks: 0, quads: 0, pages: 0, gpuMemory: '', remesh: '', draws: 0 };
  const folder = pane.addFolder({ title: 'Numbers' });
  const format = (value: number): string => value.toFixed(0);

  folder.addBinding(numbers, 'chunks', { label: 'Chunks', readonly: true, format });
  folder.addBinding(numbers, 'quads', { label: 'Quads', readonly: true, format });
  folder.addBinding(numbers, 'pages', { label: 'Pages', readonly: true, format });
  folder.addBinding(numbers, 'gpuMemory', { label: 'GPU memory', readonly: true });
  folder.addBinding(numbers, 'remesh', { label: 'Last remesh', readonly: true });
  folder.addBinding(numbers, 'draws', { label: 'Voxel draws', readonly: true, format });

  return {
    update() {
      numbers.chunks = voxels.chunkCount;
      numbers.quads = voxels.pages.quadCount;
      numbers.pages = voxels.pages.used;
      numbers.gpuMemory = megabytes(voxels.gpuBytes);
      numbers.remesh = `${voxels.remeshedChunks} chunks, ${voxels.remeshMs.toFixed(1)} ms`;
      numbers.draws = voxels.drawCallCount();
    },
  };
}
