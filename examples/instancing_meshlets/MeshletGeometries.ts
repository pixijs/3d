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
import { CLUSTER_FLOATS, MESHLET_STRIDE, MESHLET_VERTICES } from './meshletLayout';

const STORAGE = BufferUsage.STORAGE | BufferUsage.COPY_DST;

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

  /** Where a geometry passed to the last `build` sits */
  public get(geometry: Geometry3D): PlacedGeometry {
    return this._placed.get(geometry)!;
  }

  /** Frees the buffers, then lays out these geometries one after another, each once, and makes them again */
  public build(geometries: Iterable<Geometry3D>): void {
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
      dag = buildClusterDag(
        getAttributeData(geometry, 'aPosition', 3),
        getAttributeData(geometry, 'aNormal', 3),
        geometry.getAttribute('aUV') ? getAttributeData(geometry, 'aUV', 2) : null,
        geometry.indexBuffer.data as Uint32Array | Uint16Array,
      );
      this._dags.set(geometry, dag);
    }

    return dag;
  }
}
