/**
 * A geometry in, its detail out: every level the pipe can draw it at, as one list of clusters of 64 triangles, each
 * knowing how wrong it is
 *
 * The finest clusters are the geometry cut up as it is. Then, level after level, neighbouring clusters are grouped,
 * each group is simplified to half its triangles with its border left alone, and the result is cut into clusters
 * again. The simplifier reports how far it moved the surface: the group's error. Each cluster stores the error and
 * sphere of the group it was made from, and of the group it went into, its parent. At draw time a cluster shows where
 * its own error is too small to see and its parent's is not, so each part of a mesh picks its own level, and since
 * groups keep their borders, a fine part meets a coarse one with no crack. This is Nanite's design, and
 * meshoptimizer's `clusterlod`.
 *
 * Errors only grow and spheres only widen from a cluster to its parent, so the test never shows a cluster and its
 * parent together. The clusters are sorted by their parent's error, largest first: a mesh far away needs only the
 * start of the list.
 */

import { MeshoptSimplifier } from 'meshoptimizer';

import { groupClusters, lockGroupBorders } from './clusterGroups';
import { clusterTriangles } from './clusterTriangles';
import type { Clustered } from './clusterTriangles';
import { GroupSimplifier } from './GroupSimplifier';
import { CLUSTER_FLOATS, MESHLET_BOUNDS_FLOATS, MESHLET_STRIDE, MESHLET_VERTICES, ROOT_ERROR } from './meshletLayout';
import { packVertices } from './meshletPack';

/** Resolves once meshoptimizer's simplifier has loaded; `buildClusterDag` needs it */
export const clusterDagReady: Promise<void> = MeshoptSimplifier.ready;

/** Clusters a group aims for: 1,024 triangles, simplified to 512 */
const GROUP_SIZE = 16;
/** Levels after which the build stops whatever is left; a mesh of a billion triangles takes about 25 */
const MAX_LEVELS = 64;

/** A sphere and an error: what a cluster's detail is measured by */
type Detail = readonly [x: number, y: number, z: number, radius: number, error: number];

/** A cluster while the DAG is built */
interface Node {
  /** 64 vertex numbers in the geometry, then 64 packed triangles */
  data: Uint32Array;
  /** The cull's sphere and cone */
  bounds: Float32Array;
  /** The group it was made from; a finest cluster's own sphere and no error */
  self: Detail;
  /** The group it went into, once that group was simplified */
  parent: Detail | null;
}

/** A geometry's vertices and every cluster of every level */
export interface ClusterDag {
  /** Four floats a vertex: position, then octahedral normal in two signed 16-bit lanes */
  vertices: Float32Array;
  /** Two floats a vertex, or null for a geometry with no UVs */
  uvs: Float32Array | null;
  /** `MESHLET_STRIDE` words a cluster: 64 vertex numbers in the geometry, then 64 packed triangles, 0 for unused */
  data: Uint32Array;
  /** `CLUSTER_FLOATS` a cluster, sorted by parent error, largest first */
  clusters: Float32Array;
  count: number;
  /** Clusters at the finest level, which is the most that ever draw at once */
  leafCount: number;
  /** Triangles at the finest level */
  triangleCount: number;
  /** A sphere round every cluster's detail spheres, which bounds how near any of them can be */
  detailSphere: readonly [x: number, y: number, z: number, radius: number];
}

/**
 * Builds a geometry's cluster DAG; await {@link clusterDagReady} first
 * @param positions - Three floats a vertex.
 * @param normals - Three floats a vertex, unit length.
 * @param uvs - Two floats a vertex, or null.
 * @param indices - Three vertex numbers a triangle.
 */
export function buildClusterDag(
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array | null,
  indices: ArrayLike<number>,
): ClusterDag {
  const vertexCount = positions.length / 3;
  const weld = MeshoptSimplifier.generatePositionRemap(positions, 3);
  const simplifier = new GroupSimplifier(positions, normals, uvs, weld);
  const owner = new Int32Array(vertexCount).fill(-1);
  const locked = new Uint8Array(vertexCount);
  const nodes: Node[] = [];
  let cut = addNodes(nodes, clusterTriangles(positions, indices, vertexCount, indices.length / 3, weld), null);
  const leafCount = cut.length;

  for (let level = 0; level < MAX_LEVELS; level++) {
    const groups = groupClusters(cut, weld, GROUP_SIZE);
    const next: Node[] = [];
    let simplified = false;

    lockGroupBorders(cut, groups, weld, owner, locked);
    for (const group of groups) {
      const members = group.map((cluster) => cut[cluster]);
      const coarser = simplifier.simplify(members, locked);

      // A group that can't be simplified stays in the cut, and gets other neighbours at the next level.
      if (!coarser) {
        for (const member of members) next.push(member);
        continue;
      }

      // A group of parts all smaller than the error simplifies to nothing: past that error it isn't drawn.
      const sphere = enclose(members);
      const parent: Detail = [...sphere, Math.max(coarser.error, ...members.map((member) => member.self[4]))];

      for (const member of members) member.parent = parent;
      for (const node of addNodes(nodes, coarser.clusters, parent)) next.push(node);
      simplified = true;
    }
    locked.fill(0);
    if (!simplified) break;
    cut = next;
  }

  return assemble(nodes, positions, normals, uvs, leafCount, indices.length / 3);
}

/** Appends freshly cut clusters; `self` is the group they were made from, or null for the finest level */
function addNodes(nodes: Node[], clustered: Clustered, self: Detail | null): Node[] {
  const added: Node[] = [];

  for (let c = 0; c < clustered.count; c++) {
    const bounds = clustered.bounds.subarray(c * MESHLET_BOUNDS_FLOATS, (c + 1) * MESHLET_BOUNDS_FLOATS);
    const node: Node = {
      data: clustered.data.subarray(c * MESHLET_STRIDE, (c + 1) * MESHLET_STRIDE),
      bounds,
      self: self ?? [bounds[0], bounds[1], bounds[2], bounds[3], 0],
      parent: null,
    };

    nodes.push(node);
    added.push(node);
  }

  return added;
}

/** A sphere round the detail spheres of these clusters: the middle of their box, out to the farthest of them */
function enclose(nodes: readonly Node[]): [number, number, number, number] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  for (const { self } of nodes) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], self[axis] - self[3]);
      max[axis] = Math.max(max[axis], self[axis] + self[3]);
    }
  }

  const x = (min[0] + max[0]) / 2;
  const y = (min[1] + max[1]) / 2;
  const z = (min[2] + max[2]) / 2;
  let radius = 0;

  for (const { self } of nodes) {
    radius = Math.max(radius, Math.hypot(self[0] - x, self[1] - y, self[2] - z) + self[3]);
  }

  return [x, y, z, radius];
}

/** Sorts the clusters by parent error, largest first, and lays them out as the GPU reads them */
function assemble(
  nodes: Node[],
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array | null,
  leafCount: number,
  triangleCount: number,
): ClusterDag {
  const count = nodes.length;
  const data = new Uint32Array(count * MESHLET_STRIDE);
  const clusters = new Float32Array(count * CLUSTER_FLOATS);
  // A root's parent is itself, so the detail sphere below, which encloses every parent, encloses the roots too.
  const parents = nodes.map((node) => node.parent ?? node.self);
  const order = nodes.map((_node, index) => index);

  order.sort((a, b) => parentError(nodes[b]) - parentError(nodes[a]) || a - b);
  for (let c = 0; c < count; c++) {
    const node = nodes[order[c]];
    const parent = parents[order[c]];
    const at = c * CLUSTER_FLOATS;
    let triangles = 0;

    for (let t = MESHLET_VERTICES; t < MESHLET_STRIDE; t++) triangles += node.data[t] === 0 ? 0 : 1;
    data.set(node.data, c * MESHLET_STRIDE);
    clusters.set(node.bounds, at);
    clusters.set(node.self.slice(0, 4), at + 8);
    clusters.set(parent.slice(0, 4), at + 12);
    clusters[at + 16] = node.self[4];
    clusters[at + 17] = parentError(node);
    clusters[at + 18] = triangles;
  }

  return {
    vertices: packVertices(positions, normals, positions.length / 3),
    uvs,
    data,
    clusters,
    count,
    leafCount,
    triangleCount,
    detailSphere: enclose(nodes.map((_node, index) => ({ ...nodes[index], self: parents[index] }))),
  };
}

function parentError(node: Node): number {
  return node.parent ? node.parent[4] : ROOT_ERROR;
}
