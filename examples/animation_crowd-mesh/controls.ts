/**
 * The pane: the herd's size with its draw calls read out, and the clip every fox crossfades into, with how long the
 * crossfade takes
 *
 * Foxes and Clip call functions from `index.ts`, so the engine calls the lesson makes stay there; Crossfade only sets a
 * value they read. Draws and Shadow draws are read-only and measured: a `RenderGraphDebugger` capture counts the draws
 * that bind the crowd's fur, in the view's passes and the shadow pass, once the herd has been drawn at its new size.
 */

import type { Material3D, View3D } from '@pixi/3d';
import { RenderGraphDebugger } from '@pixi/3d/extras';

import type { ThemePane } from '../shared/theme/ThemePane';
import { MAX_FOXES } from './scene';

const HERD_CLIPS = ['mixed', 'Survey', 'Walk', 'Run'] as const;

export type HerdClip = (typeof HERD_CLIPS)[number];

/** The pane's values */
export interface HerdSettings {
  foxes: number;
  clip: HerdClip;
  /** Seconds each fox takes to blend into a new clip */
  crossfade: number;
}

export interface ControlsOptions {
  pane: ThemePane;
  /** The view whose frames the draw counts read */
  view3d: View3D;
  /** The crowd's fur, whose draws the counts look for */
  fur: Material3D;
  settings: HerdSettings;
  setFoxCount(count: number): void;
  playClip(): void;
}

/**
 * Updates from a size change to its count: the next frame draws the new herd, and the update after reads that frame,
 * since a capture reads the frame drawn last. A capture allocates, so it runs once per change rather than every frame.
 */
const COUNT_DELAY = 2;

/** A read-only row that shows a count */
const COUNT_ROW = { readonly: true, format: (value: number) => value.toFixed(0) } as const;

export function createControls(options: ControlsOptions): { update(): void } {
  const { pane, view3d, fur, settings } = options;
  const debug = new RenderGraphDebugger({ view: view3d });
  const draws = { view: 0, shadow: 0 };
  // index.ts calls update() once after drawing the first frame, which counts that frame.
  let countIn = 1;

  pane.addBinding(settings, 'foxes', { label: 'Foxes', min: 1, max: MAX_FOXES, step: 1 }).on('change', ({ value }) => {
    options.setFoxCount(value);
    countIn = COUNT_DELAY;
  });
  pane.addBinding(draws, 'view', { label: 'Draws', ...COUNT_ROW });
  pane.addBinding(draws, 'shadow', { label: 'Shadow draws', ...COUNT_ROW });
  pane
    .addBinding(settings, 'clip', {
      label: 'Clip',
      options: Object.fromEntries(HERD_CLIPS.map((clip) => [clip, clip])),
    })
    .on('change', () => options.playClip());
  pane.addBinding(settings, 'crossfade', { label: 'Crossfade', min: 0, max: 1, step: 0.05 });

  /** Counts the draws that bind the fur in the frame drawn last */
  function countDraws(): void {
    const frame = debug.capture();

    if (!frame) return;
    draws.view = 0;
    draws.shadow = 0;
    for (const batch of frame.batches) {
      for (const pass of batch.passes) {
        for (const draw of pass.draws) {
          if (!draw.materialIds.includes(fur.uid)) continue;
          if (pass.name === 'shadow') draws.shadow++;
          else draws.view++;
        }
      }
    }
  }

  return {
    update() {
      if (countIn > 0 && --countIn === 0) countDraws();
    },
  };
}
