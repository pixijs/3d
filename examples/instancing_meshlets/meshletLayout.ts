/**
 * The sizes every part of the meshlet pipe agrees on: what a cluster holds, and how its data is laid out in the
 * buffers the CPU builds and the GPU reads
 */

/** Maximum triangles a cluster holds */
export const MESHLET_TRIANGLES = 64;
/** Maximum unique vertices a cluster holds, matching one compute workgroup lane per vertex */
export const MESHLET_VERTICES = 64;
/** Words per cluster in the cluster data: 64 vertex numbers followed by 64 packed triangles */
export const MESHLET_STRIDE = MESHLET_VERTICES + MESHLET_TRIANGLES;
/** Corners a cluster draws when every triangle slot is drawn: three per slot */
export const MESHLET_CORNERS = MESHLET_TRIANGLES * 3;
/** Floats of a cluster's bounds as `clusterTriangles` writes them: a sphere, then a cone axis and cutoff */
export const MESHLET_BOUNDS_FLOATS = 8;
/**
 * Floats a cluster's record takes: its sphere and cone for the cull, then the sphere of the group it was made from
 * and of its parent group, then its error, its parent's, and its triangle count
 */
export const CLUSTER_FLOATS = 20;
/** The parent error of a cluster with no parent: it is the coarsest its part of the mesh gets */
export const ROOT_ERROR = 1e30;
/**
 * An index of the indexed draw holds a vertex's slot in its cluster in the low 6 bits, as a cluster has 64, and the
 * cluster's place in the visible list above them
 */
export const SLOT_SHIFT = 6;
