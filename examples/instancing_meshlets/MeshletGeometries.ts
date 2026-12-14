/**
 * Every geometry the meshlet pipe draws, once, in four shared buffers: the vertices, their UVs, each cluster's vertex
 * numbers and packed triangles, and each cluster's record. A geometry shared by a hundred stones is stored once, at
 * every level of detail `clusterDag.ts` builds for it
 */

import { getAttributeData } from '@pixi/3d';
import type { Geometry3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';

import { buildClusterDag } from './clusterDag';
import type { ClusterDag } from './clusterDag';
import type { ClusterJob, ClusterResult } from './clusterWorker';
import { CLUSTER_FLOATS, MESHLET_STRIDE, MESHLET_VERTICES } from './meshletLayout';

const STORAGE = BufferUsage.STORAGE | BufferUsage.COPY_DST;
/** The most worker threads a prebuild starts; it leaves one of the machine's for the page */
const MAX_WORKERS = 8;

/** A geometry's clusters and where they start in the shared buffers */
export interface PlacedGeometry {
  dag: ClusterDag;
  firstVertex: number;
  firstCluster: number;
}

export class MeshletGeometries {
  /** Four floats a vertex: position, then the packed normal */
  public vertices: Buffer | null = null;
  /** Two floats a vertex, in step with `vertices`; zeros for a geometry with no UVs */
  public uvs: Buffer | null = null;
  /** Per cluster: 64 vertex numbers in `vertices` followed by 64 packed triangles */
  public clusterData: Buffer | null = null;
  /** Per cluster: its bounds for the cull, and the errors and spheres its detail is picked by */
  public clusters: Buffer | null = null;

  private readonly _placed = new Map<Geometry3D, PlacedGeometry>();
  /**
   * Each geometry's clusters, built once. Weak, so a mesh that leaves and comes back, as the `drawn by` row does to
   * every stone, costs no second build, and a geometry nothing holds any more is still collected
   */
  private readonly _dags = new WeakMap<Geometry3D, ClusterDag>();

  /** Where a geometry the buffers hold sits */
  public get(geometry: Geometry3D): PlacedGeometry {
    return this._placed.get(geometry)!;
  }

  /**
   * Makes the buffers hold these geometries. If they hold every one already, as when a mesh joins or leaves with a
   * geometry another mesh uses, they stay as they are, with any geometry no mesh uses any more still in them.
   * Otherwise it frees them, lays these geometries out one after another, each once, and makes them again
   */
  public build(geometries: Iterable<Geometry3D>): void {
    let held = this.vertices !== null;

    for (const geometry of geometries) held &&= this._placed.has(geometry);
    if (held) return;
    this.free();

    let vertexCount = 0;
    let clusterCount = 0;

    for (const geometry of geometries) {
      if (this._placed.has(geometry)) continue;

      const dag = this._dag(geometry);

      this._placed.set(geometry, { dag, firstVertex: vertexCount, firstCluster: clusterCount });
      vertexCount += dag.vertices.length / 4;
      clusterCount += dag.count;
    }

    const vertices = new Float32Array(vertexCount * 4);
    const uvs = new Float32Array(vertexCount * 2);
    const clusterData = new Uint32Array(clusterCount * MESHLET_STRIDE);
    const clusters = new Float32Array(clusterCount * CLUSTER_FLOATS);

    for (const { dag, firstVertex, firstCluster } of this._placed.values()) {
      const first = firstCluster * MESHLET_STRIDE;

      vertices.set(dag.vertices, firstVertex * 4);
      if (dag.uvs) uvs.set(dag.uvs, firstVertex * 2);
      clusters.set(dag.clusters, firstCluster * CLUSTER_FLOATS);
      clusterData.set(dag.data, first);
      for (let c = 0; c < dag.count; c++) {
        for (let v = 0; v < MESHLET_VERTICES; v++) clusterData[first + c * MESHLET_STRIDE + v] += firstVertex;
      }
    }

    this.vertices = new Buffer({ data: vertices, usage: STORAGE, label: 'meshlet_vertices' });
    this.uvs = new Buffer({ data: uvs, usage: STORAGE, label: 'meshlet_uvs' });
    this.clusterData = new Buffer({ data: clusterData, usage: STORAGE, label: 'meshlet_cluster_data' });
    this.clusters = new Buffer({ data: clusters, usage: STORAGE, label: 'meshlet_clusters' });
  }

  /**
   * Builds these geometries' clusters on worker threads, several at once, and resolves when every one is in. The
   * `build` that first lays one out then finds it built; without this it builds it there, and the page waits
   */
  public async prebuild(geometries: Iterable<Geometry3D>): Promise<void> {
    const jobs = [...new Set(geometries)].filter((geometry) => !this._dags.has(geometry));

    // The largest first: the long builds start at once, and the short ones fill in round them.
    jobs.sort((a, b) => b.indexBuffer.data.length - a.indexBuffer.data.length);

    const threads = Math.min(jobs.length, MAX_WORKERS, Math.max(navigator.hardwareConcurrency - 1, 1));
    let next = 0;

    await Promise.all(
      Array.from({ length: threads }, () => {
        const worker = new Worker(new URL('./clusterWorker.ts', import.meta.url), { type: 'module' });

        return new Promise<void>((resolve, reject) => {
          const deal = (): void => {
            if (next === jobs.length) {
              resolve();

              return;
            }

            const job: ClusterJob = { id: next, ...clusterInputs(jobs[next++]) };
            const buffers = [job.positions.buffer, job.normals.buffer, job.indices.buffer];

            if (job.uvs) buffers.push(job.uvs.buffer);
            worker.postMessage(job, buffers);
          };

          worker.onmessage = (event: MessageEvent<ClusterResult>) => {
            this._dags.set(jobs[event.data.id], event.data.dag);
            deal();
          };
          worker.onerror = (event) => reject(new Error(`MeshletGeometries: a cluster worker failed, ${event.message}`));
          deal();
        }).finally(() => worker.terminate());
      }),
    );
  }

  /** Frees the buffers and forgets the layout; the built clusters stay */
  public free(): void {
    this.vertices?.destroy();
    this.uvs?.destroy();
    this.clusterData?.destroy();
    this.clusters?.destroy();
    this.vertices = this.uvs = this.clusterData = this.clusters = null;
    this._placed.clear();
  }

  private _dag(geometry: Geometry3D): ClusterDag {
    let dag = this._dags.get(geometry);

    if (!dag) {
      const { positions, normals, uvs, indices } = clusterInputs(geometry);

      dag = buildClusterDag(positions, normals, uvs, indices);
      this._dags.set(geometry, dag);
    }

    return dag;
  }
}

/**
 * What a geometry's clusters are built from, each a copy of its own: a worker takes them over, and a view into a
 * model's one big buffer would send the whole buffer along
 */
function clusterInputs(geometry: Geometry3D): Omit<ClusterJob, 'id'> {
  return {
    positions: getAttributeData(geometry, 'aPosition', 3),
    normals: getAttributeData(geometry, 'aNormal', 3),
    uvs: geometry.getAttribute('aUV') ? getAttributeData(geometry, 'aUV', 2) : null,
    indices: (geometry.indexBuffer.data as Uint32Array | Uint16Array).slice(),
  };
}
