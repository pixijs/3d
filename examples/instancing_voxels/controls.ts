/**
 * The pane and the pointer: a tap digs or builds a ball of blocks, a drag orbits, and the pane picks the brush and
 * shows what the pipe costs
 */

import type { Pointer3DEvent } from '@pixi/3d';

import type { ThemePane } from '../shared/theme/ThemePane';
import { BLOCK, fillIsland } from './terrain';
import { VOXEL_FACES } from './voxelFaces';
import type { VoxelPipe } from './VoxelPipe';
import type { VoxelVolume } from './VoxelVolume';

/** How far, in pixels, a press may move and still count as a tap rather than the start of an orbit */
const TAP_SLOP = 5;
/** Frames the remesh row holds an edit's numbers before it reads 0 again, so the eye can catch them */
const REMESH_HOLD = 60;

/** Where a tap would land, which `visuals.ts` frames */
export interface Cursor {
  /** Whether the pointer is over a block */
  active: boolean;
  /** The block the brush is centred on, in blocks from the volume's corner: the hit one, or for build the one in front */
  x: number;
  y: number;
  z: number;
  /** The brush's radius in blocks */
  radius: number;
}

export interface ControlsOptions {
  pane: ThemePane;
  voxels: VoxelPipe;
  /** The volume a tap edits */
  island: VoxelVolume;
  /** How many clouds drift over the island, and how to change it */
  clouds: { count: number; set(count: number): void };
}

interface Numbers {
  chunks: number;
  quads: number;
  pages: number;
  drawn: string;
  gpuMemory: string;
  remesh: string;
  draws: number;
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function createControls({ pane, voxels, island, clouds }: ControlsOptions): { cursor: Cursor; update(): void } {
  const brush = { tool: 'dig', radius: 3, block: BLOCK.leaves as number };
  const cursor: Cursor = { active: false, x: 0, y: 0, z: 0, radius: brush.radius };
  /** The press that may still become a tap: its pointer, -1 for none, and where it went down */
  const press = { id: -1, x: 0, y: 0 };

  /** Aims the brush from the hit: the hit volume puts the face it entered by in `triangleIndex` */
  function follow(e: Pointer3DEvent): void {
    const hit = e.hit3D;

    cursor.active = !!hit && hit.target === island;
    if (!hit || !cursor.active) return;

    const { axis, sign } = VOXEL_FACES[hit.triangleIndex];
    const size = island.blockSize;
    // Half a block back from the face lands inside the hit block; build steps one block out through the face instead.
    const along = brush.tool === 'build' ? sign * 0.5 : -sign * 0.5;

    cursor.x = Math.floor(hit.localPoint.x / size + (axis === 0 ? along : 0));
    cursor.y = Math.floor(hit.localPoint.y / size + (axis === 1 ? along : 0));
    cursor.z = Math.floor(hit.localPoint.z / size + (axis === 2 ? along : 0));
    cursor.radius = brush.radius;
  }

  /** Dig takes a ball out round the hit block; build adds one round the block in front of the face */
  function applyBrush(): void {
    const block = brush.tool === 'build' ? brush.block : 0;

    island.fillSphere(cursor.x + 0.5, cursor.y + 0.5, cursor.z + 0.5, brush.radius, block);
  }

  island.eventMode = 'static';
  island.cursor = 'crosshair';
  // Nothing here stops propagation, so the OrbitCamera on the view still sees every drag.
  island.on('pointermove', follow);
  island.on('pointerout', () => (cursor.active = false));
  island.on('pointerdown', (e) => {
    follow(e);
    // A second finger down makes it a pinch, which is never a tap.
    press.id = press.id === -1 ? e.pointerId : -1;
    press.x = e.global.x;
    press.y = e.global.y;
  });
  // Global, so a drag still counts after it leaves the island; another pointer moving is a pinch.
  island.on('globalpointermove', (e) => {
    if (press.id === -1) return;
    if (e.pointerId !== press.id || Math.hypot(e.global.x - press.x, e.global.y - press.y) > TAP_SLOP) press.id = -1;
  });
  island.on('pointerup', (e) => {
    if (e.pointerId !== press.id) return;
    press.id = -1;
    follow(e);
    if (cursor.active) applyBrush();
  });
  island.on('pointerupoutside', (e) => {
    if (e.pointerId === press.id) press.id = -1;
  });
  // Pixi sends no pointercancel, so the page's own ends a press the browser took over.
  window.addEventListener('pointercancel', (e) => {
    if (e.pointerId === press.id) press.id = -1;
  });

  pane.addBinding(brush, 'tool', { label: 'Tool', options: { Dig: 'dig', Build: 'build' } });
  pane.addBinding(brush, 'radius', { label: 'Brush radius', min: 1, max: 8, step: 0.5 });
  pane.addBinding(brush, 'block', {
    label: 'Block',
    options: { Leaves: BLOCK.leaves, Turf: BLOCK.grass, Soil: BLOCK.soil, Sand: BLOCK.sand, Stone: BLOCK.stone },
  });

  const scene = pane.addFolder({ title: 'Scene' });

  // Each cloud is a volume node of its own: adding one routes it to the pipe, removing one frees its pages.
  scene
    .addBinding(clouds, 'count', { label: 'Clouds', min: 0, max: 6, step: 1 })
    .on('change', (e) => clouds.set(e.value));
  scene.addBinding(voxels, 'cornerShading', { label: 'Corner shading', min: 0, max: 1 });
  // Off, every face is a quad of its own: watch Quads and Pages below.
  scene.addBinding(voxels.table, 'mergeFaces', { label: 'Merge faces' });

  const culling = pane.addFolder({ title: 'Culling' });

  // Frozen, the cull keeps the camera it had: orbit away and the pages it dropped show as holes.
  culling.addBinding(voxels, 'freezeCull', { label: 'Freeze cull' });
  culling.addBinding(voxels, 'tintChunks', { label: 'Tint chunks' });

  const numbers: Numbers = { chunks: 0, quads: 0, pages: 0, drawn: '', gpuMemory: '', remesh: '0 chunks', draws: 0 };
  const folder = pane.addFolder({ title: 'Numbers' });
  const format = (value: number): string => value.toFixed(0);

  folder.addBinding(numbers, 'chunks', { label: 'Chunks', readonly: true, format });
  folder.addBinding(numbers, 'quads', { label: 'Quads', readonly: true, format });
  folder.addBinding(numbers, 'pages', { label: 'Pages', readonly: true, format });
  // The pages the main camera's cull kept. On WebGPU the count lives on the GPU and arrives a few frames late.
  folder.addBinding(numbers, 'drawn', { label: 'Drawn', readonly: true });
  folder.addBinding(numbers, 'gpuMemory', { label: 'GPU memory', readonly: true });
  folder.addBinding(numbers, 'remesh', { label: 'Remesh', readonly: true });
  folder.addBinding(numbers, 'draws', { label: 'Voxel draws', readonly: true, format });

  pane.addButton({ title: 'Rebuild island' }).on('click', () => fillIsland(island));

  let hold = 0;

  return {
    cursor,
    update() {
      const { table } = voxels;

      numbers.chunks = table.chunkCount;
      numbers.quads = table.pages.quadCount;
      numbers.pages = table.pages.used;
      numbers.drawn =
        voxels.drawnPages < 0
          ? '–'
          : `${Math.round((100 * voxels.drawnPages) / Math.max(1, table.pages.used))}% of pages`;
      numbers.gpuMemory = megabytes(voxels.gpuBytes);
      if (table.remeshedChunks > 0) {
        numbers.remesh = `${table.remeshedChunks} chunks, ${table.remeshMs.toFixed(1)} ms`;
        hold = REMESH_HOLD;
      } else if (hold > 0 && --hold === 0) numbers.remesh = '0 chunks';
      numbers.draws = voxels.drawCallCount();
    },
  };
}
