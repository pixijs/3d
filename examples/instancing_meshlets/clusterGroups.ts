/**
 * Splits the clusters that cover a surface into groups of neighbours, and says which vertices sit on a border between
 * two groups
 *
 * `buildClusterDag` simplifies each group as one piece of mesh and keeps those border vertices where they are, so a
 * group drawn coarse still meets a neighbour drawn fine with no crack. Two clusters are neighbours when they share a
 * vertex, counted by position, so a UV seam doesn't part them. Clusters that share a vertex with nothing, the
 * separate parts of a mesh, are grouped with the nearest others instead, or each would stay a cluster of its own at
 * every level and the mesh would never draw with fewer.
 */

import { MESHLET_VERTICES } from './meshletLayout';
import { PointGrid } from './PointGrid';

/** A group under this share of the size asked for joins a neighbour, as a small group is mostly locked border */
const SMALL_GROUP = 0.5;
/** How far past the size asked for a group may grow by taking a small one in */
const GROUP_SLACK = 1.5;

/** What `groupClusters` reads of a cluster */
export interface GroupedCluster {
  /** Its 64 vertex numbers, the unused ones repeating the last */
  data: Uint32Array;
  /** Its sphere's centre in the first three floats */
  bounds: Float32Array;
}

/**
 * Groups clusters greedily: each group starts at the first cluster with no group and takes, one at a time, the
 * cluster sharing the most vertices with it. Small groups then join a neighbour, or the nearest other small groups
 * @param clusters - The clusters, which together cover the surface once.
 * @param weld - Each vertex's first vertex at the same position.
 * @param size - Clusters a group aims for.
 * @returns Each group's clusters, as indices into `clusters`.
 */
export function groupClusters(clusters: readonly GroupedCluster[], weld: Uint32Array, size: number): number[][] {
  const links = linkClusters(clusters, weld);
  const groupOf = new Int32Array(clusters.length).fill(-1);
  const groups: number[][] = [];
  /** Vertices each cluster with no group shares with the group being grown */
  const shared = new Map<number, number>();

  for (let seed = 0; seed < clusters.length; seed++) {
    if (groupOf[seed] >= 0) continue;

    const group: number[] = [];
    let next = seed;

    shared.clear();
    while (next >= 0) {
      group.push(next);
      groupOf[next] = groups.length;
      shared.delete(next);
      for (const [other, count] of links[next]) {
        if (groupOf[other] < 0) shared.set(other, (shared.get(other) ?? 0) + count);
      }
      next = -1;
      if (group.length === size) break;

      let most = 0;

      for (const [other, count] of shared) {
        if (count > most) {
          most = count;
          next = other;
        }
      }
    }
    groups.push(group);
  }

  return gatherLooseGroups(clusters, mergeSmallGroups(groups, groupOf, links, size), size);
}

/**
 * Marks the vertices two groups share, which the simplifier must leave alone
 * @param clusters - The clusters `groups` indexes.
 * @param groups - Each group's clusters.
 * @param weld - Each vertex's first vertex at the same position.
 * @param owner - Scratch, a slot per vertex, all -1; left that way.
 * @param locked - A byte per vertex, all 0: set to 1 for each position two groups share. The caller clears it.
 */
export function lockGroupBorders(
  clusters: readonly GroupedCluster[],
  groups: readonly number[][],
  weld: Uint32Array,
  owner: Int32Array,
  locked: Uint8Array,
): void {
  for (let g = 0; g < groups.length; g++) {
    for (const cluster of groups[g]) {
      const data = clusters[cluster].data;

      for (let v = 0; v < MESHLET_VERTICES; v++) {
        const position = weld[data[v]];

        if (owner[position] < 0) owner[position] = g;
        else if (owner[position] !== g) locked[position] = 1;
      }
    }
  }
  for (const cluster of clusters) {
    for (let v = 0; v < MESHLET_VERTICES; v++) owner[weld[cluster.data[v]]] = -1;
  }
}

/** For each cluster, the clusters it shares a position with and how many */
function linkClusters(clusters: readonly GroupedCluster[], weld: Uint32Array): Map<number, number>[] {
  const users = new Map<number, number[]>();
  const links: Map<number, number>[] = [];

  for (let c = 0; c < clusters.length; c++) {
    const data = clusters[c].data;

    links.push(new Map());
    for (let v = 0; v < MESHLET_VERTICES; v++) {
      const position = weld[data[v]];
      const list = users.get(position);

      if (!list) users.set(position, [c]);
      // A cluster lists a position twice across a seam, and repeats its last vertex in unused slots.
      else if (list[list.length - 1] !== c) list.push(c);
    }
  }
  for (const list of users.values()) {
    for (const a of list) {
      for (const b of list) if (a !== b) links[a].set(b, (links[a].get(b) ?? 0) + 1);
    }
  }

  return links;
}

/** Moves each small group into the neighbour it shares the most vertices with, while that neighbour has room */
function mergeSmallGroups(
  groups: number[][],
  groupOf: Int32Array,
  links: readonly Map<number, number>[],
  size: number,
): number[][] {
  const shared = new Map<number, number>();

  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];

    if (group.length === 0 || group.length >= size * SMALL_GROUP) continue;
    shared.clear();
    for (const cluster of group) {
      for (const [other, count] of links[cluster]) {
        const into = groupOf[other];

        if (into !== g) shared.set(into, (shared.get(into) ?? 0) + count);
      }
    }

    let best = -1;
    let most = 0;

    for (const [into, count] of shared) {
      if (count > most && groups[into].length + group.length <= size * GROUP_SLACK) {
        most = count;
        best = into;
      }
    }
    if (best < 0) continue;
    for (const cluster of group) {
      groups[best].push(cluster);
      groupOf[cluster] = best;
    }
    groups[g] = [];
  }

  return groups.filter((group) => group.length > 0);
}

/**
 * Joins each group still small, which shares no vertex with a group that has room, with the nearest other small
 * groups until it is the size asked for
 */
function gatherLooseGroups(clusters: readonly GroupedCluster[], groups: number[][], size: number): number[][] {
  const loose = groups.filter((group) => group.length < size * SMALL_GROUP);

  if (loose.length < 2) return groups;

  const centres = new Float32Array(loose.length * 3);
  const taken = new Uint8Array(loose.length);

  loose.forEach((group, g) => {
    for (const cluster of group) {
      for (let axis = 0; axis < 3; axis++) centres[g * 3 + axis] += clusters[cluster].bounds[axis] / group.length;
    }
  });

  const grid = new PointGrid(centres, loose.length, taken);

  for (let g = 0; g < loose.length; g++) {
    if (taken[g]) continue;
    taken[g] = 1;

    const group = loose[g];

    while (group.length < size) {
      const next = grid.nearest(centres[g * 3], centres[g * 3 + 1], centres[g * 3 + 2]);

      if (next < 0) break;
      taken[next] = 1;
      for (const cluster of loose[next]) group.push(cluster);
      loose[next].length = 0;
    }
  }

  return groups.filter((group) => group.length > 0);
}
