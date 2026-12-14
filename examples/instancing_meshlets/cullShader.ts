/**
 * The cluster cull's WGSL: Phase 1 (`selectClusters`, `sizeWork`, `emitRanges`, `cullClusters`) and Phase 2
 * (`sizeRetest`, `cullLate` in `occlusionTest.ts`); `cullPipelines.ts` makes their pipelines
 *
 * 1. `selectClusters`, a thread per mesh. Drops hidden, non-casting, frustum-culled or occluded meshes, then picks
 *    the start of the mesh's sorted cluster list whose parent error could still show. It writes a short run to
 *    `workOut` itself and leaves a long one in `rangesOut`, so a mesh the camera can't see costs one thread, not a
 *    workgroup. When counting or running two-phase Phase 1, an occluded mesh goes on marked with `HIDDEN_MESH` so
 *    Phase 1 writes only its LOD/frustum/cone survivors into `retestOut` for Phase 2 to re-test against this frame's
 *    depth.
 * 2. `sizeWork`, one thread: the work count in workgroups for `cullClusters`.
 * 3. `emitRanges`, a workgroup per long run, its 64 lanes writing the run to `workOut` side by side.
 * 4. `cullClusters`, a thread per work item. Keeps clusters whose own error fits and parent error does not, drops
 *    frustum- and cone-culled clusters, and either writes occluded clusters into `retestOut` (two-phase Phase 1) or
 *    drops them, emitting survivors into `visible` and `drawArgs`.
 */

import { ROOT_ERROR } from './meshletLayout';
import { LATE_CULL_WGSL, OCCLUSION_TEST_WGSL } from './occlusionTest';

export const WORKGROUP_SIZE = 64;
/** Bytes of the cull's inputs: planes, eye, detailEye, flags, viewProj, viewport, detail, occView, occProj, occVP */
export const CULL_BYTES = 384;
/** Bytes of the work list's counter: dispatch workgroup counts, then items claimed */
export const WORK_ARGS_BYTES = 16;
/** Bytes of what a cull counts: triangles, hidden, dropped and drawn clusters */
export const STATS_BYTES = 16;
/** Bytes of a long run of a mesh's clusters: its mesh, its first cluster, how many, and where they go in the work */
export const RANGE_BYTES = 16;
/** Workgroups a dispatch can take along one axis; a longer list wraps onto the second */
export const MAX_WORKGROUPS = 65535;
/**
 * The longest run of clusters the thread that picked it writes itself; a longer one gets a workgroup. Measured on a
 * city of 52,300 meshes: 4, 16, 64 and 256 read within 4% of each other, the longer the better, and 0 read worst
 */
const SHORT_RUN = 256;

/**
 * `cull.eye` is the eye or orthographic look direction. `cull.detailEye` is the detail eye and pixels-per-metre over
 * allowed error (`0` for finest). `cull.flags` holds facing (`0/1/2`), single-draw (`0/1`), pass bits (`1` shadow,
 * `2` counting, `4` occlusion, `8` two-phase Phase 1, `16` meshes show their own material's faces), and triangle-cull
 * mode (`0/1/2`). `cull.viewProj` and
 * `cull.viewport` are this pass's camera; `cull.detail` holds `[near, isOrtho, occNear, occOrtho]`, and `cull.view`,
 * `cull.projection` and `cull.occViewProj` belong to the bound `DepthPyramid`
 */
export const CULL_STRUCT = /* wgsl */ `
struct Cull {
  planes: array<vec4<f32>, 6>,
  eye: vec4<f32>,
  detailEye: vec4<f32>,
  flags: vec4<u32>,
  viewProj: mat4x4<f32>,
  viewport: vec4<f32>,
  detail: vec4<f32>,
  view: mat4x4<f32>,
  projection: vec4<f32>,
  occViewProj: mat4x4<f32>,
};`;

export const CULL_WGSL = /* wgsl */ `
const WORKGROUP_SIZE: u32 = ${WORKGROUP_SIZE}u;
const MAX_WORKGROUPS: u32 = ${MAX_WORKGROUPS}u;
const SHORT_RUN: u32 = ${SHORT_RUN}u;
const ROOT_ERROR: f32 = ${ROOT_ERROR};
const HIDDEN_MESH: u32 = 0x80000000u;

${CULL_STRUCT}
struct MeshRow { world: mat4x4<f32>, info: vec4<f32> };
struct MeshGeometry { sphere: vec4<f32>, detailSphere: vec4<f32>, clusters: vec4<u32> };
struct Cluster { sphere: vec4<f32>, cone: vec4<f32>, own: vec4<f32>, parent: vec4<f32>, errors: vec4<f32> };
struct WorkCounter { size: vec3<u32>, count: atomic<u32> };
struct WorkDone { size: vec3<u32>, count: u32 };
// The count comes first with two ones after it, so the list's head is the indirect dispatch that reads it.
struct RangesOut { count: atomic<u32>, high: u32, deep: u32, unused: u32, items: array<vec4<u32>> };
struct RangesDone { count: u32, high: u32, deep: u32, unused: u32, items: array<vec4<u32>> };
struct RetestOut { size: vec3<u32>, count: atomic<u32>, items: array<vec2<u32>> };
struct RetestDone { size: vec3<u32>, count: u32, items: array<vec2<u32>> };
struct Stats { triangles: atomic<u32>, hidden: atomic<u32>, dropped: atomic<u32>, drawn: atomic<u32> };
struct DrawArgs { vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32 };

@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> meshes: array<MeshRow>;
@group(0) @binding(2) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(3) var pyramid: texture_2d<f32>;

@group(1) @binding(0) var<storage, read_write> workOut: array<vec2<u32>>;
@group(1) @binding(1) var<storage, read_write> workCounter: WorkCounter;
@group(1) @binding(2) var<storage, read> work: array<vec2<u32>>;
@group(1) @binding(3) var<storage, read> workDone: WorkDone;
@group(1) @binding(4) var<storage, read_write> drawArgs: array<DrawArgs>;
@group(1) @binding(5) var<storage, read_write> visible: array<vec2<u32>>;
@group(1) @binding(6) var<storage, read_write> stats: Stats;
@group(1) @binding(7) var<storage, read> meshGeometry: array<MeshGeometry>;
@group(1) @binding(8) var<storage, read_write> retestOut: RetestOut;
@group(1) @binding(9) var<storage, read> retestDone: RetestDone;
@group(1) @binding(10) var<storage, read_write> rangesOut: RangesOut;
@group(1) @binding(11) var<storage, read> rangesDone: RangesDone;

fn outside(centre: vec3<f32>, radius: f32) -> bool {
  for (var p = 0u; p < 6u; p = p + 1u) {
    if (dot(cull.planes[p].xyz, centre) + cull.planes[p].w < -radius) { return true; }
  }
  return false;
}

${OCCLUSION_TEST_WGSL}
fn shownError(error: f32, centre: vec3<f32>, radius: f32) -> f32 {
  let nearest = max(distance(centre, cull.detailEye.xyz) - radius, cull.detail.x);
  return error * cull.detailEye.w / select(nearest, 1.0, cull.detail.y != 0.0);
}

fn pickClusters(mesh: u32) -> vec3<u32> {
  if (mesh >= arrayLength(&meshes)) { return vec3<u32>(0u); }
  let row = meshes[mesh];
  if (row.info.z == 0.0 || ((cull.flags.z & 1u) != 0u && row.info.w == 0.0)) { return vec3<u32>(0u); }

  let geometry = meshGeometry[mesh];
  let centre = (row.world * vec4<f32>(geometry.sphere.xyz, 1.0)).xyz;
  let reach = geometry.sphere.w * row.info.x;
  if (outside(centre, reach)) { return vec3<u32>(0u); }
  let behind = hidden(centre, reach);
  if (behind && (cull.flags.z & 10u) == 0u) { return vec3<u32>(0u); }

  let first = geometry.clusters.x;
  var count = geometry.clusters.y;
  var low = count;
  if (cull.detailEye.w != 0.0) {
    let around = (row.world * vec4<f32>(geometry.detailSphere.xyz, 1.0)).xyz;
    let most = shownError(row.info.x, around, geometry.detailSphere.w * row.info.x);
    low = 0u;
    while (low < count) {
      let middle = (low + count) / 2u;
      let error = clusters[first + middle].errors.y;
      if (error >= ROOT_ERROR || error * most > 0.999) { low = middle + 1u; } else { count = middle; }
    }
  }
  return vec3<u32>(first, low, select(0u, HIDDEN_MESH, behind));
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn selectClusters(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let mesh = id.x + id.y * groups.x * WORKGROUP_SIZE;
  let range = pickClusters(mesh);
  if (range.y == 0u) { return; }

  let room = arrayLength(&workOut);
  let start = atomicAdd(&workCounter.count, range.y);
  if (start + range.y > room) { atomicAdd(&stats.dropped, start + range.y - max(start, room)); }
  if (range.y > SHORT_RUN) {
    // One dispatch axis holds the long runs; past it, or past the list's room, a run is written here after all.
    let slot = atomicAdd(&rangesOut.count, 1u);
    if (slot < min(arrayLength(&rangesOut.items), MAX_WORKGROUPS)) {
      rangesOut.items[slot] = vec4<u32>(mesh | range.z, range.x, range.y, start);
      return;
    }
    atomicSub(&rangesOut.count, 1u);
  }
  let end = min(start + range.y, room);
  for (var at = start; at < end; at = at + 1u) {
    workOut[at] = vec2<u32>(mesh | range.z, range.x + at - start);
  }
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn emitRanges(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  let range = rangesDone.items[group.x];
  let end = min(range.w + range.z, arrayLength(&workOut));
  for (var at = range.w + lane; at < end; at = at + WORKGROUP_SIZE) {
    workOut[at] = vec2<u32>(range.x, range.y + at - range.w);
  }
}

@compute @workgroup_size(1)
fn sizeWork() {
  let items = min(atomicLoad(&workCounter.count), arrayLength(&workOut));
  let groups = (items + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
  workCounter.size = vec3<u32>(min(groups, MAX_WORKGROUPS), (groups + MAX_WORKGROUPS - 1u) / MAX_WORKGROUPS, 1u);
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn cullClusters(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let index = id.x + id.y * groups.x * WORKGROUP_SIZE;
  if (index >= min(workDone.count, arrayLength(&work))) { return; }

  let item = vec2<u32>(work[index].x & ~HIDDEN_MESH, work[index].y);
  let row = meshes[item.x];
  let cluster = clusters[item.y];
  let scale = row.info.x;

  if (cull.detailEye.w == 0.0) {
    if (cluster.errors.x != 0.0) { return; }
  } else {
    let own = (row.world * vec4<f32>(cluster.own.xyz, 1.0)).xyz;
    if (shownError(cluster.errors.x * scale, own, cluster.own.w * scale) > 1.0) { return; }
    let parent = (row.world * vec4<f32>(cluster.parent.xyz, 1.0)).xyz;
    if (cluster.errors.y < ROOT_ERROR &&
        shownError(cluster.errors.y * scale, parent, cluster.parent.w * scale) <= 1.0) { return; }
  }

  let centre = (row.world * vec4<f32>(cluster.sphere.xyz, 1.0)).xyz;
  let radius = cluster.sphere.w * scale;
  if (outside(centre, radius)) { return; }

  let axis = normalize((row.world * vec4<f32>(cluster.cone.xyz, 0.0)).xyz);
  let toCluster = centre - cull.eye.xyz;
  let facesAway = select(
    dot(toCluster, axis) >= cluster.cone.w * length(toCluster) + radius,
    dot(cull.eye.xyz, axis) >= cluster.cone.w,
    cull.flags.x == 2u
  );
  // A mesh whose material shows both faces is seen from behind too.
  let bothFaces = row.info.z == 2.0 && (cull.flags.z & 16u) != 0u;
  if (cull.flags.x != 0u && !bothFaces && facesAway) { return; }

  let counting = (cull.flags.z & 2u) != 0u;
  let twoPhase = (cull.flags.z & 8u) != 0u;
  if ((work[index].x & HIDDEN_MESH) != 0u || hidden(centre, radius)) {
    if (twoPhase) {
      let slot = atomicAdd(&retestOut.count, 1u);
      if (slot < arrayLength(&retestOut.items)) { retestOut.items[slot] = item; }
      else { atomicAdd(&stats.dropped, 1u); }
    } else if (counting) {
      atomicAdd(&stats.hidden, 1u);
    }
    return;
  }

  let draw = select(u32(row.info.y), 0u, cull.flags.y == 1u);
  let slot = drawArgs[draw].firstInstance + atomicAdd(&drawArgs[draw].instanceCount, 1u);
  if (slot >= arrayLength(&visible)) {
    atomicSub(&drawArgs[draw].instanceCount, 1u);
    atomicAdd(&stats.dropped, 1u);
    return;
  }
  visible[slot] = item;
  if (counting) {
    atomicAdd(&stats.triangles, u32(cluster.errors.z));
    atomicAdd(&stats.drawn, 1u);
  }
}

${LATE_CULL_WGSL}
`;
