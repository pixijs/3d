/**
 * A worker thread that builds one geometry's clusters per message, so a scene's worth of them build side by side
 * and the page keeps drawing meanwhile. `MeshletGeometries.prepare` starts a few of these and deals them the jobs
 */

import { buildClusterDag, clusterDagReady } from './clusterDag';
import type { ClusterDag } from './clusterDag';

/** A geometry to build, as `buildClusterDag` takes it; `id` comes back with the result */
export interface ClusterJob {
  id: number;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array | null;
  indices: Uint32Array | Uint16Array;
}

/** What the worker posts back: the job's `id` and its clusters */
export interface ClusterResult {
  id: number;
  dag: ClusterDag;
}

addEventListener('message', (event: MessageEvent<ClusterJob>) => {
  const { id, positions, normals, uvs, indices } = event.data;

  // The simplifier loads once; every message after that finds it ready.
  void clusterDagReady.then(() => {
    const dag = buildClusterDag(positions, normals, uvs, indices);
    const result: ClusterResult = { id, dag };
    const buffers = [dag.vertices.buffer, dag.data.buffer, dag.clusters.buffer];

    if (dag.uvs) buffers.push(dag.uvs.buffer);
    // Handed over, not copied: the worker has no more use for them.
    postMessage(result, { transfer: buffers });
  });
});
