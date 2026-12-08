/**
 * Most direct commands a run of one pipeline, texture set and geometry records before it merges, on both backends;
 * lower values cost frame time in distance-sorted passes (`bench/transparency.bench.ts`)
 * @internal
 */
export const MERGE_THRESHOLD = 16;

/**
 * Where a mesh draw binds the mesh draw path's stores, the index of `'pipe'` in `ENGINE_BIND_GROUPS`
 * (`bitRegistry.ts`)
 * @internal
 */
export const PIPE_GROUP = 2;

/**
 * Where a mesh draw binds its material, the index of `'batch'` in `ENGINE_BIND_GROUPS`; it comes last
 * because a draw that reads no material binds nothing there, and a layout can't skip a group
 * @internal
 */
export const MATERIAL_GROUP = 3;
