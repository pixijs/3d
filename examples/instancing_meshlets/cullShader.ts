/**
 * The cluster cull's WGSL, three dispatches that run one after another in one compute pass; `cullPipelines.ts` makes
 * their pipelines
 *
 * 1. `selectClusters`, a workgroup per mesh. It drops the mesh if it is hidden, casts no shadow in a shadow pass, its
 *    sphere is wholly outside one of the six frustum planes, or last frame's triangles hide it, as `occlusionTest.ts`
 *    tests; on a frame whose counts are read back, a mesh those triangles hide goes on with a mark, so the third
 *    dispatch counts what it would have drawn. Then it works out how much of the mesh's cluster list could show. A
 *    cluster shows only while its parent's error is too big to hide, and the list is sorted by that error, so a mesh
 *    far away needs only the start of it. The workgroup claims that many items of the work list with `atomicAdd` and
 *    writes them, 64 threads side by side so the writes land together.
 * 2. `sizeWork`, one thread: the work count in workgroups, for the third dispatch.
 * 3. `cullClusters`, a thread per item of the work list, sized by `dispatchWorkgroupsIndirect`. It keeps a cluster
 *    whose own error is too small to see from this camera and whose parent's is not, which picks each part of each
 *    mesh's level of detail. Then it drops a cluster wholly outside a plane, one whose every triangle faces away
 *    from the eye, or one hidden behind last frame's triangles. The facing test is meshoptimizer's for a cone with
 *    no apex, which holds every triangle's facing, so if the eye is behind all of them none can show. An
 *    orthographic camera, such as a sun's shadow map, has no eye, only a direction, and the test takes that. What
 *    survives goes into the visible list, each material's into its own range.
 *
 * An item is a mesh's row and a cluster's number, two `u32`s, the row's top bit the mark, so there can be two
 * billion meshes and four billion clusters. Both lists have an end, though: an item past it is left out and counted,
 * never written.
 */

import { ROOT_ERROR } from './meshletLayout';
import { OCCLUSION_TEST_WGSL } from './occlusionTest';

export const WORKGROUP_SIZE = 64;
/** Bytes of the cull's inputs: six planes, eye, detailEye, flags, viewProj, viewport, detail, view and projection */
export const CULL_BYTES = 320;
/** Bytes of the work list's counter: a dispatch's three workgroup counts, then the items claimed */
export const WORK_ARGS_BYTES = 16;
/**
 * Bytes of what a cull counts: the triangles of the clusters it kept, the clusters the occlusion test alone dropped,
 * and the clusters either list had no room for
 */
export const STATS_BYTES = 12;
/** Workgroups a dispatch can take along one axis; a longer list wraps onto the second */
const MAX_WORKGROUPS = 65535;

/**
 * `cull.eye` is the camera's eye, or for an orthographic camera the way it looks. `cull.detailEye` is the eye detail
 * is measured from, and its `w` how many pixels of the camera's target a metre covers one metre away, over the error
 * allowed in pixels: an error in metres times it, over the distance, is the error on screen against the one
 * allowed. A `w` of 0 draws every mesh at its finest. `cull.detail` holds the nearest a sphere counts as being, and 1
 * for an orthographic camera, where a metre covers the same pixels at any distance. `cull.flags` holds the facing
 * test, 0 for none, 1 from the eye and 2 along the way the camera looks; then 1 when every survivor goes in the first
 * draw; then bit 0 in a shadow pass, bit 1 when the cull counts for a read-back and bit 2 when the depth pyramid
 * holds last frame's triangles to test against; and the index buffer's triangle cull, which `expandCulled.ts` runs:
 * 0 for none, 2 in an orthographic shadow map, which keeps what is nearer than its near plane, and 1 otherwise.
 * `cull.viewProj` is the camera's world to clip matrix, as its draws use it. `cull.viewport` is its target's size in
 * pixels, the samples a pixel has along each axis, and -1 where the projection flips y, so a front face winds the
 * other way on screen. `cull.view` is its world to view matrix, and `cull.projection` its projection's x and y
 * scales, then its x and y offsets, which carry a sphere's outline to the screen. The index dispatches and the
 * occluders' draw read the struct too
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
};`;

export const CULL_WGSL = /* wgsl */ `
const WORKGROUP_SIZE: u32 = ${WORKGROUP_SIZE}u;
const MAX_WORKGROUPS: u32 = ${MAX_WORKGROUPS}u;
const ROOT_ERROR: f32 = ${ROOT_ERROR};
/** Set in an item's mesh when the occlusion test dropped the whole mesh and its clusters are only counted */
const HIDDEN_MESH: u32 = 0x80000000u;

${CULL_STRUCT}
struct MeshRow { world: mat4x4<f32>, info: vec4<f32> };
struct MeshGeometry { sphere: vec4<f32>, detailSphere: vec4<f32>, clusters: vec4<u32> };
struct Cluster { sphere: vec4<f32>, cone: vec4<f32>, own: vec4<f32>, parent: vec4<f32>, errors: vec4<f32> };
struct WorkCounter { size: vec3<u32>, count: atomic<u32> };
/** The counter as the third dispatch reads it: it sizes that dispatch, so nothing in it may write it */
struct WorkDone { size: vec3<u32>, count: u32 };
struct Stats { triangles: atomic<u32>, hidden: atomic<u32>, dropped: atomic<u32> };
struct DrawArgs { vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32 };

@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> meshes: array<MeshRow>;
@group(0) @binding(2) var<storage, read> meshGeometry: array<MeshGeometry>;
@group(0) @binding(3) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(4) var pyramid: texture_2d<f32>;

@group(1) @binding(0) var<storage, read_write> workOut: array<vec2<u32>>;
@group(1) @binding(1) var<storage, read_write> workCounter: WorkCounter;

@group(1) @binding(2) var<storage, read> work: array<vec2<u32>>;
@group(1) @binding(3) var<storage, read> workDone: WorkDone;
@group(1) @binding(4) var<storage, read_write> drawArgs: array<DrawArgs>;
@group(1) @binding(5) var<storage, read_write> visible: array<vec2<u32>>;
@group(1) @binding(6) var<storage, read_write> stats: Stats;

/** Where the mesh's items start in the work list, its first cluster, how many could show, and HIDDEN_MESH or 0 */
var<workgroup> claimed: vec4<u32>;

fn outside(centre: vec3<f32>, radius: f32) -> bool {
  for (var p = 0u; p < 6u; p = p + 1u) {
    if (dot(cull.planes[p].xyz, centre) + cull.planes[p].w < -radius) { return true; }
  }
  return false;
}

${OCCLUSION_TEST_WGSL}
/** An error in metres as it shows from the nearest point of its sphere, against the error allowed: over 1 shows */
fn shownError(error: f32, centre: vec3<f32>, radius: f32) -> f32 {
  let nearest = max(distance(centre, cull.detailEye.xyz) - radius, cull.detail.x);
  return error * cull.detailEye.w / select(nearest, 1.0, cull.detail.y != 0.0);
}

/**
 * The mesh's first cluster, how many of its clusters could show from here, and HIDDEN_MESH if the occlusion test
 * dropped it whole; a count of 0 if it doesn't draw
 */
fn pickClusters(mesh: u32) -> vec3<u32> {
  if (mesh >= arrayLength(&meshes)) { return vec3<u32>(0u); }
  let row = meshes[mesh];
  if (row.info.z == 0.0 || ((cull.flags.z & 1u) != 0u && row.info.w == 0.0)) { return vec3<u32>(0u); }

  let geometry = meshGeometry[mesh];
  let centre = (row.world * vec4<f32>(geometry.sphere.xyz, 1.0)).xyz;
  let reach = geometry.sphere.w * row.info.x;
  if (outside(centre, reach)) { return vec3<u32>(0u); }
  // On a frame that is read back a hidden mesh's clusters still take every other test, so the count says what the
  // pass would draw with nothing hidden.
  let behind = hidden(centre, reach);
  if (behind && (cull.flags.z & 2u) == 0u) { return vec3<u32>(0u); }

  let first = geometry.clusters.x;
  var count = geometry.clusters.y;
  var low = count;
  if (cull.detailEye.w != 0.0) {
    // No error shows more than from the nearest point of the sphere round every cluster's. The list is sorted by
    // parent error, so the clusters whose parent can still show too much from there are its start. A hair under 1,
    // so rounding never leaves out a cluster the exact test would keep.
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
fn selectClusters(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  let mesh = group.x + group.y * MAX_WORKGROUPS;
  let room = arrayLength(&workOut);
  if (lane == 0u) {
    let range = pickClusters(mesh);
    var start = 0u;
    if (range.y > 0u) {
      start = atomicAdd(&workCounter.count, range.y);
      if (start + range.y > room) { atomicAdd(&stats.dropped, start + range.y - max(start, room)); }
    }
    claimed = vec4<u32>(start, range);
  }
  let claim = workgroupUniformLoad(&claimed);
  let end = min(claim.x + claim.z, room);
  for (var at = claim.x + lane; at < end; at = at + WORKGROUP_SIZE) {
    workOut[at] = vec2<u32>(mesh | claim.w, claim.y + at - claim.x);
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

  // The cluster shows where its own error is too small to see and its parent's is not. With no error allowed, only
  // the finest show, which have none.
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
  if (cull.flags.x != 0u && facesAway) { return; }

  // Last, so what it drops is what would have drawn.
  let counting = (cull.flags.z & 2u) != 0u;
  if ((work[index].x & HIDDEN_MESH) != 0u || hidden(centre, radius)) {
    if (counting) { atomicAdd(&stats.hidden, 1u); }
    return;
  }

  let draw = select(u32(row.info.y), 0u, cull.flags.y == 1u);
  let slot = drawArgs[draw].firstInstance + atomicAdd(&drawArgs[draw].instanceCount, 1u);
  if (slot >= arrayLength(&visible)) {
    // No room: the draw's count steps back, so it never reads past the list.
    atomicSub(&drawArgs[draw].instanceCount, 1u);
    atomicAdd(&stats.dropped, 1u);
    return;
  }
  visible[slot] = item;
  if (counting) { atomicAdd(&stats.triangles, u32(cluster.errors.z)); }
}
`;
