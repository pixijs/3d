/**
 * What the frame draws to explain a drag: a ghost of the held shape where the drag started, so the move, turn or
 * stretch shows against the pose it began from
 *
 * It reads the shapes and never changes them, so `index.ts` runs the same without it.
 */

import type { Container3D, Mesh3D } from '@pixi/3d';

import { GhostHelper } from '../shared/theme/GhostHelper';

/**
 * The ghost's size against its shape's. A hair smaller, so where the two share a face (a stretch keeps the sides, a
 * turn about y the top) the shape's own face wins the depth test instead of striping with the ghost's.
 */
const GHOST_INSET = 0.995;

export interface VisualsOptions {
  /** The shapes the gizmo can edit */
  shapes: readonly Mesh3D[];
  /** Where the ghosts go: the shapes' own parent, so a ghost's pose means what its shape's does */
  parent: Container3D;
}

export interface Visuals {
  /** Shows `shape`'s ghost at the shape's pose now */
  showStart(shape: Container3D | null): void;
  /** Hides every ghost */
  hideStart(): void;
}

export function createVisuals({ shapes, parent }: VisualsOptions): Visuals {
  // One per shape, built once and hidden, so a drag only moves and shows one.
  const ghosts = new Map<Container3D, GhostHelper>(
    shapes.map((source) => [source, new GhostHelper({ source, visible: false, parent })]),
  );

  return {
    showStart(shape) {
      if (!shape) return;
      const ghost = ghosts.get(shape);
      if (!ghost) return;

      ghost.position.copyFrom(shape.position);
      // Assigned whole, so the ghost turns by its quaternion: a turn from the gizmo leaves the shape's quaternion in use.
      ghost.quaternion = shape.quaternion;
      ghost.scale.copyFrom(shape.scale).multiplyScalar(GHOST_INSET);
      ghost.visible = true;
    },
    hideStart() {
      for (const ghost of ghosts.values()) ghost.visible = false;
    },
  };
}
