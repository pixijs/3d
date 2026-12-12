/**
 * The meshlet cull's WGSL and its three pipelines, which run one after another in one compute pass
 *
 * 1. `selectLevels`, a workgroup per mesh. It drops the mesh if it is hidden, casts no shadow in a shadow pass, or
 *    its sphere is wholly outside one of the six frustum planes. Then it picks a level from the sphere's radius on
 *    screen, claims that level's meshlets in the work list with `atomicAdd`, and writes them there, 64 threads side
 *    by side so the writes land together.
 * 2. `sizeWork`, one thread: the work count in workgroups, for the third dispatch.
 * 3. `cullMeshlets`, a thread per item of the work list, sized by `dispatchWorkgroupsIndirect`. It drops a meshlet
 *    wholly outside a plane, or one whose every triangle faces away from the eye: meshoptimizer's test for a cone
 *    with no apex, which holds every triangle's facing, so if the eye is behind all of them none can show. An
 *    orthographic camera, such as a sun's shadow map, has no eye, only a direction, and the test takes that. What
 *    survives goes into the visible list, each material's into its own range.
 */

import { MESH_ROW_SHIFT, MESHLET_MASK } from './meshletBits';

export const WORKGROUP_SIZE = 64;
/** Levels a mesh can draw at; a geometry with fewer repeats its coarsest */
export const LEVEL_COUNT = 4;
/** Bytes of the cull's inputs: six planes, eye, lodEye, flags, viewProj and viewport */
export const CULL_BYTES = 224;

/**
 * `cull.eye` is the camera's eye, or for an orthographic camera the way it looks. `cull.lodEye` is the view camera's
 * eye, which every pass picks levels from, so a stone's shadow matches it. Its `w` is the screen's height in pixels
 * over `2 tan(fov / 2)`, over `detail`: a sphere's radius times it over its distance is its size on screen against
 * `detail`. A `w` of 0 draws every mesh at level 0. `cull.flags` holds the facing test, 0 for none, 1 from the eye and
 * 2 along the way the camera looks; then 1 when every survivor goes in the first draw; 1 in a shadow pass; and the
 * index buffer's triangle cull, which `expandCulled.ts` runs: 0 for none, 2 in an orthographic shadow map, which
 * keeps what is nearer than its near plane, and 1 otherwise. `cull.viewProj` is the camera's world to clip matrix, as
 * its draws use it. `cull.viewport` is its target's size in pixels, the samples a pixel has along each axis, and -1
 * where the projection flips y, so a front face winds the other way on screen. The index dispatches read the struct
 * too
 */
export const CULL_STRUCT = /* wgsl */ `
struct Cull {
  planes: array<vec4<f32>, 6>,
  eye: vec4<f32>,
  lodEye: vec4<f32>,
  flags: vec4<u32>,
  viewProj: mat4x4<f32>,
  viewport: vec4<f32>,
};`;

const CULL_WGSL = /* wgsl */ `
const MESH_ROW_SHIFT: u32 = ${MESH_ROW_SHIFT}u;
const MESHLET_MASK: u32 = ${MESHLET_MASK}u;
const WORKGROUP_SIZE: u32 = ${WORKGROUP_SIZE}u;
const LAST_LEVEL: f32 = ${LEVEL_COUNT - 1}.0;

${CULL_STRUCT}
struct MeshRow { world: mat4x4<f32>, info: vec4<f32> };
struct MeshLevels { sphere: vec4<f32>, levels: array<vec2<u32>, ${LEVEL_COUNT}> };
struct MeshletBounds { sphere: vec4<f32>, cone: vec4<f32> };
struct WorkCounter { size: vec3<u32>, count: atomic<u32> };
struct WorkArgs { size: vec3<u32>, count: u32 };
struct DrawArgs { vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32 };

@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> meshes: array<MeshRow>;
@group(0) @binding(2) var<storage, read> meshLevels: array<MeshLevels>;
@group(0) @binding(3) var<storage, read> meshletBounds: array<MeshletBounds>;

@group(1) @binding(0) var<storage, read_write> workOut: array<u32>;
@group(1) @binding(1) var<storage, read_write> workCounter: WorkCounter;

@group(1) @binding(2) var<storage, read> work: array<u32>;
@group(1) @binding(3) var<storage, read> workArgs: WorkArgs;
@group(1) @binding(4) var<storage, read_write> drawArgs: array<DrawArgs>;
@group(1) @binding(5) var<storage, read_write> visible: array<u32>;

var<workgroup> claimed: vec3<u32>;

fn outside(centre: vec3<f32>, radius: f32) -> bool {
  for (var p = 0u; p < 6u; p = p + 1u) {
    if (dot(cull.planes[p].xyz, centre) + cull.planes[p].w < -radius) { return true; }
  }
  return false;
}

/** The mesh's first meshlet and meshlet count at the level it draws at; a count of 0 if it doesn't draw */
fn pickLevel(mesh: u32) -> vec2<u32> {
  let row = meshes[mesh];
  if (row.info.z == 0.0 || (cull.flags.z == 1u && row.info.w == 0.0)) { return vec2<u32>(0u); }

  let sphere = meshLevels[mesh].sphere;
  let centre = (row.world * vec4<f32>(sphere.xyz, 1.0)).xyz;
  let radius = sphere.w * row.info.x;
  if (outside(centre, radius)) { return vec2<u32>(0u); }

  // 1 at detail, where level 1 takes over, then 1/2 where level 2 does, and so on.
  let size = radius * cull.lodEye.w / max(distance(centre, cull.lodEye.xyz), radius);
  let level = select(u32(clamp(ceil(-log2(size)), 0.0, LAST_LEVEL)), 0u, cull.lodEye.w == 0.0);
  return meshLevels[mesh].levels[level];
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn selectLevels(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  if (lane == 0u) {
    let range = pickLevel(group.x);
    claimed = vec3<u32>(atomicAdd(&workCounter.count, range.y), range);
  }
  let claim = workgroupUniformLoad(&claimed);
  for (var i = lane; i < claim.z; i = i + WORKGROUP_SIZE) {
    workOut[claim.x + i] = (group.x << MESH_ROW_SHIFT) | (claim.y + i);
  }
}

@compute @workgroup_size(1)
fn sizeWork() {
  workCounter.size.x = (atomicLoad(&workCounter.count) + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn cullMeshlets(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= workArgs.count) { return; }

  let item = work[id.x];
  let row = meshes[item >> MESH_ROW_SHIFT];
  let bounds = meshletBounds[item & MESHLET_MASK];
  let centre = (row.world * vec4<f32>(bounds.sphere.xyz, 1.0)).xyz;
  let radius = bounds.sphere.w * row.info.x;
  if (outside(centre, radius)) { return; }

  let axis = normalize((row.world * vec4<f32>(bounds.cone.xyz, 0.0)).xyz);
  let toMeshlet = centre - cull.eye.xyz;
  let facesAway = select(
    dot(toMeshlet, axis) >= bounds.cone.w * length(toMeshlet) + radius,
    dot(cull.eye.xyz, axis) >= bounds.cone.w,
    cull.flags.x == 2u
  );
  if (cull.flags.x != 0u && facesAway) { return; }

  let draw = select(u32(row.info.y), 0u, cull.flags.y == 1u);
  let slot = drawArgs[draw].firstInstance + atomicAdd(&drawArgs[draw].instanceCount, 1u);
  visible[slot] = item;
}
`;

/** The three pipelines and the bind group layouts `MeshletCullState` makes its groups for */
export interface CullPipelines {
  selectLevels: GPUComputePipeline;
  sizeWork: GPUComputePipeline;
  cullMeshlets: GPUComputePipeline;
  /** Group 0 of all three: the inputs, the mesh rows, the mesh levels, the meshlet bounds */
  shared: GPUBindGroupLayout;
  /** Group 1 of the first two: the work list and its counter, both written */
  select: GPUBindGroupLayout;
  /** Group 1 of the third: the work list and its counter, read, then the draw args and the visible list */
  cull: GPUBindGroupLayout;
}

/**
 * Builds the pipelines with layouts of their own: the first two dispatches write the work list that the third reads,
 * so its group 1 differs, and an `'auto'` layout would tie each group to one pipeline
 */
export function createCullPipelines(device: GPUDevice): CullPipelines {
  const module = device.createShaderModule({ code: CULL_WGSL, label: 'meshlet_cull' });
  const layout = (first: number, types: GPUBufferBindingType[]) =>
    device.createBindGroupLayout({
      entries: types.map((type, i) => ({ binding: first + i, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
    });
  const shared = layout(0, ['uniform', 'read-only-storage', 'read-only-storage', 'read-only-storage']);
  const select = layout(0, ['storage', 'storage']);
  const cull = layout(2, ['read-only-storage', 'read-only-storage', 'storage', 'storage']);
  const pipeline = (group1: GPUBindGroupLayout, entryPoint: string) =>
    device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [shared, group1] }),
      compute: { module, entryPoint },
      label: `meshlet_${entryPoint}`,
    });

  return {
    selectLevels: pipeline(select, 'selectLevels'),
    sizeWork: pipeline(select, 'sizeWork'),
    cullMeshlets: pipeline(cull, 'cullMeshlets'),
    shared,
    select,
    cull,
  };
}
