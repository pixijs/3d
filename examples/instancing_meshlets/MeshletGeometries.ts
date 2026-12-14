/**
 * Every geometry the meshlet pipe draws, once, in four shared buffers: the vertices, their UVs, each cluster's vertex
 * numbers and packed triangles, and each cluster's record. A geometry shared by a hundred stones is stored once, at
 * every level of detail `clusterDag.ts` builds for it
 */

import { getAttributeData } from '@pixi/3d';
import type { Geometry3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { buildClusterDag } from './clusterDag';
import type { ClusterDag } from './clusterDag';
import type { ClusterJob, ClusterResult } from './clusterWorker';
import { CLUSTER_FLOATS, MESHLET_STRIDE, MESHLET_VERTICES } from './meshletLayout';

const STORAGE = BufferUsage.STORAGE | BufferUsage.COPY_DST;
/** How much room the buffers get when a new geometry outgrows them, against what they then hold */
const GROWTH = 1.5;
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
  /** Vertices and clusters laid out so far, those of geometries no mesh uses any more among them */
  private _vertexCount = 0;
  private _clusterCount = 0;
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
   * Makes the buffers hold these geometries. One they hold stays where it is, so a mesh that joins or leaves with a
   * geometry another mesh uses costs nothing here. A new one goes after the last, and while the buffers have room
   * only its part is uploaded; when they don't, they are made again with room for half as much again. A geometry no
   * mesh uses any more keeps its place until a new one arrives and over half of what the buffers hold is unused:
   * then they are made again with the used ones alone. Returns whether that moved the geometries they held
   */
  public build(renderer: WebGPURenderer, geometries: Iterable<Geometry3D>): boolean {
    const used = new Set(geometries);
    let fresh: Geometry3D[] = [];
    let kept = 0;

    for (const geometry of used) {
      const placed = this._placed.get(geometry);

      if (placed) kept += placed.dag.count;
      else fresh.push(geometry);
    }
    if (this.vertices && fresh.length === 0) return false;

    const relaid = kept * 2 < this._clusterCount;

    if (relaid) {
      this.free();
      fresh = [...used];
    }

    const firstVertex = this._vertexCount;
    const firstCluster = this._clusterCount;

    for (const geometry of fresh) {
      const dag = this._dag(geometry);

      this._placed.set(geometry, { dag, firstVertex: this._vertexCount, firstCluster: this._clusterCount });
      this._vertexCount += dag.vertices.length / 4;
      this._clusterCount += dag.count;
    }

    const roomy =
      !!this.vertices &&
      this._vertexCount * 4 <= this.vertices.data.length &&
      this._clusterCount * CLUSTER_FLOATS <= this.clusters!.data.length;

    if (!roomy) {
      // The first layout fits exactly, so a scene whose geometries never change pays for no spare room.
      const scale = this.vertices ? GROWTH : 1;
      const vertexRoom = Math.ceil(this._vertexCount * scale);
      const clusterRoom = Math.ceil(this._clusterCount * scale);

      this.vertices = resized(this.vertices, new Float32Array(vertexRoom * 4), 'meshlet_vertices');
      this.uvs = resized(this.uvs, new Float32Array(vertexRoom * 2), 'meshlet_uvs');
      this.clusterData = resized(
        this.clusterData,
        new Uint32Array(clusterRoom * MESHLET_STRIDE),
        'meshlet_cluster_data',
      );
      this.clusters = resized(this.clusters, new Float32Array(clusterRoom * CLUSTER_FLOATS), 'meshlet_clusters');
    }

    const vertices = this.vertices!.data as Float32Array;
    const uvs = this.uvs!.data as Float32Array;
    const clusterData = this.clusterData!.data as Uint32Array;
    const clusters = this.clusters!.data as Float32Array;

    for (const geometry of fresh) {
      const { dag, firstVertex: vertex, firstCluster: cluster } = this._placed.get(geometry)!;
      const first = cluster * MESHLET_STRIDE;

      vertices.set(dag.vertices, vertex * 4);
      if (dag.uvs) uvs.set(dag.uvs, vertex * 2);
      clusters.set(dag.clusters, cluster * CLUSTER_FLOATS);
      clusterData.set(dag.data, first);
      for (let c = 0; c < dag.count; c++) {
        for (let v = 0; v < MESHLET_VERTICES; v++) clusterData[first + c * MESHLET_STRIDE + v] += vertex;
      }
    }
    // A buffer just made uploads all it holds when it is first asked for; one with room takes the new part alone.
    if (!roomy) return relaid;

    const queue = renderer.gpu.device.queue;
    const vertexCount = this._vertexCount - firstVertex;
    const clusterCount = this._clusterCount - firstCluster;
    const write = (buffer: Buffer, data: Float32Array | Uint32Array, first: number, count: number): void =>
      queue.writeBuffer(renderer.buffer.getGPUBuffer(buffer), first * 4, data, first, count);

    write(this.vertices!, vertices, firstVertex * 4, vertexCount * 4);
    write(this.uvs!, uvs, firstVertex * 2, vertexCount * 2);
    write(this.clusterData!, clusterData, firstCluster * MESHLET_STRIDE, clusterCount * MESHLET_STRIDE);
    write(this.clusters!, clusters, firstCluster * CLUSTER_FLOATS, clusterCount * CLUSTER_FLOATS);

    return false;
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
    this._vertexCount = this._clusterCount = 0;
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

/** A storage buffer over `data`, which starts with what `old` held, as far as it reaches; `old` is freed */
function resized(old: Buffer | null, data: Float32Array | Uint32Array, label: string): Buffer {
  if (old) {
    data.set((old.data as Float32Array | Uint32Array).subarray(0, data.length));
    old.destroy();
  }

  return new Buffer({ data, usage: STORAGE, label });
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
