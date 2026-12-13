/**
 * The occlusion cull's own depth: a draw of what the camera showed last frame, depth only, and the depth pyramid the
 * cull tests against
 *
 * A pipe can't read the frame's depth, so it draws its own before the cull, in `prepare`. What it draws is last
 * frame's index buffer, which is still on the GPU, with this frame's camera and transforms. Those are real triangles
 * where they are now, so whatever they hide is hidden, however the camera or the meshes moved: a cluster that comes
 * into view is never a frame late. The pyramid's first level is the depth scaled down to a power of two at most half
 * its size, and each level after it halves the one before; every texel keeps the farthest depth of the texels it
 * covers, so a sphere nearer than the texels under it could still show. A dispatch makes several levels at once, in
 * memory its workgroup shares: four from the depth, then three at a time.
 */

import { CULL_STRUCT } from './cullShader';
import { MESHLET_STRIDE, MESHLET_VERTICES, SLOT_SHIFT } from './meshletLayout';

/** The format of the pipe's own depth */
export const OCCLUDER_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';
/** The pyramid's format: one float, which a compute pass can write */
export const PYRAMID_FORMAT: GPUTextureFormat = 'r32float';
/** Threads a side of the reduce's workgroup */
export const REDUCE_GROUP = 8;

const OCCLUDER_WGSL = /* wgsl */ `
${CULL_STRUCT}
struct MeshRow { world: mat4x4<f32>, info: vec4<f32> };

@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> visible: array<vec2<u32>>;
@group(0) @binding(2) var<storage, read> meshes: array<MeshRow>;
@group(0) @binding(3) var<storage, read> meshletData: array<u32>;
@group(0) @binding(4) var<storage, read> vertices: array<vec4<f32>>;

@vertex
fn drawOccluder(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  let item = visible[index >> ${SLOT_SHIFT}u];
  let vertex = meshletData[item.y * ${MESHLET_STRIDE}u + (index & ${MESHLET_VERTICES - 1}u)];
  let mesh = meshes[item.x];
  // A mesh hidden since last frame hides nothing: its triangles shrink to a point off screen.
  if (mesh.info.z == 0.0) { return vec4<f32>(2.0, 2.0, 2.0, 1.0); }
  return cull.viewProj * (mesh.world * vec4<f32>(vertices[vertex].xyz, 1.0));
}
`;

/** Three coarser levels from the workgroup's 8 by 8 texels in `block`, each texel the farthest of the four under it */
const FOLD_WGSL = /* wgsl */ `
/** The workgroup's texels of the finest level it handles; each coarser level's then take every 2nd, 4th and 8th */
var<workgroup> block: array<f32, ${REDUCE_GROUP * REDUCE_GROUP}>;

fn fold(slot: u32, step: u32) -> f32 {
  return max(
    max(block[slot], block[slot + step]),
    max(block[slot + step * ${REDUCE_GROUP}u], block[slot + step * ${REDUCE_GROUP + 1}u])
  );
}

/** Every thread calls it, with its own texel of the finest level already in its slot of the block */
fn foldLevels(texel: vec2<u32>, lane: vec2<u32>) {
  let slot = lane.y * ${REDUCE_GROUP}u + lane.x;
  workgroupBarrier();
  if (all(lane % vec2<u32>(2u) == vec2<u32>(0u))) {
    block[slot] = fold(slot, 1u);
    textureStore(level1, texel / 2u, vec4<f32>(block[slot]));
  }
  workgroupBarrier();
  if (all(lane % vec2<u32>(4u) == vec2<u32>(0u))) {
    block[slot] = fold(slot, 2u);
    textureStore(level2, texel / 4u, vec4<f32>(block[slot]));
  }
  workgroupBarrier();
  if (all(lane == vec2<u32>(0u))) { textureStore(level3, texel / 8u, vec4<f32>(fold(slot, 4u))); }
}
`;

const REDUCE_WGSL = /* wgsl */ `
@group(0) @binding(0) var depth: texture_depth_2d;
@group(0) @binding(1) var level0: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(2) var level1: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(3) var level2: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(4) var level3: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(5) var nearest: sampler;
${FOLD_WGSL}
/** The first four levels: each texel of the first is the farthest of the depth pixels it covers, rounded outward */
@compute @workgroup_size(${REDUCE_GROUP}, ${REDUCE_GROUP})
fn reduceDepth(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) lane: vec3<u32>) {
  let size = textureDimensions(level0);
  let texel = group.xy * ${REDUCE_GROUP}u + lane.xy;
  var farthest = 0.0;
  if (all(texel < size)) {
    let full = textureDimensions(depth);
    let low = texel * full / size;
    let high = min(((texel + 1u) * full + size - 1u) / size, full);
    // Four pixels a read: a gather at the corner four pixels share returns all four.
    let corner = 1.0 / vec2<f32>(full);
    for (var y = low.y; y < high.y; y = y + 2u) {
      for (var x = low.x; x < high.x; x = x + 2u) {
        let four = textureGather(depth, nearest, vec2<f32>(vec2<u32>(x + 1u, y + 1u)) * corner);
        farthest = max(farthest, max(max(four.x, four.y), max(four.z, four.w)));
      }
    }
    textureStore(level0, texel, vec4<f32>(farthest));
  }
  block[lane.y * ${REDUCE_GROUP}u + lane.x] = farthest;
  foldLevels(texel, lane.xy);
}
`;

const HALVE_WGSL = /* wgsl */ `
@group(0) @binding(0) var finer: texture_2d<f32>;
@group(0) @binding(1) var level1: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(2) var level2: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(3) var level3: texture_storage_2d<${PYRAMID_FORMAT}, write>;
${FOLD_WGSL}
/** Three levels from the one before them */
@compute @workgroup_size(${REDUCE_GROUP}, ${REDUCE_GROUP})
fn halveLevels(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) lane: vec3<u32>) {
  let texel = group.xy * ${REDUCE_GROUP}u + lane.xy;
  var farthest = 0.0;
  if (all(texel < textureDimensions(finer))) { farthest = textureLoad(finer, texel, 0).x; }
  block[lane.y * ${REDUCE_GROUP}u + lane.x] = farthest;
  foldLevels(texel, lane.xy);
}
`;

/** The depth draw and the two reduces, each with a layout of its own that its pipeline hands out */
export interface OccluderPipelines {
  /** Group 0: the cull's inputs, the visible list, the mesh rows, the clusters' data and the vertices */
  draw: GPURenderPipeline;
  /** Group 0: the depth, the pyramid's first four levels, then `nearest` */
  reduceDepth: GPUComputePipeline;
  /** Group 0: a level, then the three after it */
  halveLevels: GPUComputePipeline;
  /** The sampler the reduce gathers depth with */
  nearest: GPUSampler;
}

export function createOccluderPipelines(device: GPUDevice): OccluderPipelines {
  const compute = (code: string, entryPoint: string, layout: GPUPipelineLayout | 'auto') =>
    device.createComputePipeline({
      layout,
      compute: { module: device.createShaderModule({ code, label: `meshlet_${entryPoint}` }), entryPoint },
      label: `meshlet_${entryPoint}`,
    });
  const level: GPUStorageTextureBindingLayout = { access: 'write-only', format: PYRAMID_FORMAT };
  const visibility = GPUShaderStage.COMPUTE;
  // By hand: an `'auto'` layout takes the sampler for a filtering one, which a depth texture can't be read with.
  const reduceLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility, texture: { sampleType: 'depth' } },
      ...[1, 2, 3, 4].map((binding) => ({ binding, visibility, storageTexture: level })),
      { binding: 5, visibility, sampler: { type: 'non-filtering' } },
    ],
  });

  return {
    // Both faces: a triangle is in the way whichever side faces the camera, and last frame's buffer holds few backs.
    draw: device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: device.createShaderModule({ code: OCCLUDER_WGSL, label: 'meshlet_occluder' }),
        entryPoint: 'drawOccluder',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: OCCLUDER_DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
      label: 'meshlet_occluder',
    }),
    reduceDepth: compute(REDUCE_WGSL, 'reduceDepth', device.createPipelineLayout({ bindGroupLayouts: [reduceLayout] })),
    halveLevels: compute(HALVE_WGSL, 'halveLevels', 'auto'),
    nearest: device.createSampler(),
  };
}
