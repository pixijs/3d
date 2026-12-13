/**
 * The pane: which pipe draws the stones and how, the error allowed, how the meshlet pipe draws, the cull's switches,
 * and what the cull kept
 *
 * The rows that move stones between pipes or pin the cull call an action from `index.ts`, so every engine call the
 * lesson teaches stays there. The counts come from the meshlet pipe, read back from the GPU a few frames late.
 */

import type { ThemePane } from '../shared/theme/ThemePane';
import type { MeshletPipe } from './MeshletPipe';

/** The pipes a stone can be drawn by, as `renderPipeId`s */
export type StonePipe = 'meshlets' | 'mesh';

/** The lesson's actions in `index.ts` */
export interface ControlActions {
  /** Hands every stone to the pipe with this id */
  drawBy: (pipeId: StonePipe) => void;
  /** Pins the cull to what the camera sees now, or lets it follow the camera again */
  freezeCull: (on: boolean) => void;
  /** Draws the kept shadow map again, after a row changed what it shows */
  refreshShadows: () => void;
}

export interface ControlsOptions {
  pane: ThemePane;
  meshlets: MeshletPipe;
  /** The pipe the stones start in */
  drawnBy: StonePipe;
  /** Whether the view has the meshlet pipe, which needs WebGPU; without it the meshlet rows are greyed out */
  webgpu: boolean;
  actions: ControlActions;
}

/** A dash for a count the pipe can't give: the stones are meshes, or the first read-back hasn't landed */
const NONE = '–';

export function createControls({ pane, meshlets, drawnBy, webgpu, actions }: ControlsOptions): { update(): void } {
  const rows = { drawnBy, show: 'materials', freezeCull: false };
  /** -1 shows a dash */
  const drawn = { clusters: -1, triangles: -1, draws: -1 };
  const ofTotal = (total: () => number) => (count: number) =>
    count < 0 ? NONE : `${count.toLocaleString()} of ${total().toLocaleString()}`;

  pane
    .addBinding(rows, 'drawnBy', {
      label: 'drawn by',
      options: { meshlets: 'meshlets', meshes: 'mesh' },
      disabled: !webgpu,
    })
    .on('change', ({ value }) => actions.drawBy(value));
  pane
    .addBinding(rows, 'show', { options: { materials: 'materials', meshlets: 'meshlets' }, disabled: !webgpu })
    .on('change', ({ value }) => (meshlets.showMeshlets = value === 'meshlets'));
  // Both pipes read it: the meshlet cull per cluster on the GPU, and the lesson's pick per stone for the mesh path.
  pane.addBinding(meshlets, 'pixelError', { label: 'pixel error', min: 0, max: 8, step: 0.25 });
  pane
    .addBinding(meshlets, 'shadowError', { label: 'shadow error', min: 0, max: 8, step: 0.25, disabled: !webgpu })
    .on('change', actions.refreshShadows);

  const draw = pane.addFolder({ title: 'draw' });

  draw.addBinding(meshlets, 'indexed', { label: 'indexed draw', disabled: !webgpu });

  const cull = pane.addFolder({ title: 'cull' });

  cull.addBinding(rows, 'freezeCull', { label: 'freeze cull' }).on('change', ({ value }) => actions.freezeCull(value));
  cull.addBinding(meshlets, 'coneCull', { label: 'cone cull', disabled: !webgpu });
  cull.addBinding(meshlets, 'shadowCone', { label: 'shadow cone', disabled: !webgpu });
  cull.addBinding(meshlets, 'triangleCull', { label: 'triangle cull', disabled: !webgpu });
  cull.addBinding(meshlets, 'occlusion', { disabled: !webgpu });

  const counts = pane.addFolder({ title: 'drawn' });

  counts.addBinding(drawn, 'clusters', { readonly: true, format: ofTotal(() => meshlets.store.visibleRoom) });
  counts.addBinding(drawn, 'triangles', { readonly: true, format: ofTotal(() => meshlets.store.triangleCount) });
  counts.addBinding(drawn, 'draws', {
    label: 'draw calls',
    readonly: true,
    format: (count: number) => (count < 0 ? NONE : count.toFixed(0)),
  });

  return {
    update() {
      const on = rows.drawnBy === 'meshlets';

      drawn.clusters = on ? meshlets.drawnClusters : -1;
      drawn.triangles = on ? meshlets.drawnTriangles : -1;
      drawn.draws = on ? meshlets.drawCallCount() : -1;
    },
  };
}
