import type { InstanceDataOptions } from '../../core/batcher/instanceDataLayout';
import type { ShaderBit } from '../../core/shader/ShaderBit';

/**
 * The per-slot fields `crowdBit` reads; `CrowdMesh3D` writes them. `crowdClip` and `crowdPreviousClip` are the playing
 * clip and the one it fades from: the block's first column and row in the bake, its last frame, and its duration in
 * seconds, negative for a clip that plays once. `crowdPlayback` is each clip's animation speed and its time at clock 0,
 * so a clip's time is `clock * animationSpeed + timeAtClockZero`. `crowdFade` is the clock when a crossfade ends and 1
 * over its length; a 0 length leaves the playing clip alone in the pose
 * @internal
 */
export const CROWD_INSTANCE_DATA = {
  crowdClip: { value: [0, 0, 0, 1], type: 'vec4<f32>' },
  crowdPreviousClip: { value: [0, 0, 0, 1], type: 'vec4<f32>' },
  crowdPlayback: { value: [0, 0, 0, 0], type: 'vec4<f32>' },
  crowdFade: { value: [0, 0, 0, 0], type: 'vec4<f32>' },
} as const satisfies InstanceDataOptions;

/**
 * The joint reads skip a weight of 0 past the first two, which most vertices leave unused. Each weight is tested on its
 * own, since glTF doesn't sort them. The clip time is the rule `CrowdMesh3D` repeats on the CPU in `getClipTime`; keep
 * the two in step
 */
const SKIN_WGSL = /* wgsl */ `
fn sampleCrowdJoint(u: f32, row: f32, texelHeight: f32) -> mat3x4<f32> {
  return mat3x4<f32>(
    sampleCrowdClipsDirect(vec2<f32>(u, row * texelHeight)),
    sampleCrowdClipsDirect(vec2<f32>(u, (row + 1.0) * texelHeight)),
    sampleCrowdClipsDirect(vec2<f32>(u, (row + 2.0) * texelHeight)),
  );
}

fn sampleCrowdSkin(
  clip: vec4<f32>,
  playback: vec2<f32>,
  clock: f32,
  texel: vec2<f32>,
  joints: vec4<u32>,
  weights: vec4<f32>,
) -> mat3x4<f32> {
  let played = (clock * playback.x + playback.y) / abs(clip.w);
  let phase = select(clamp(played, 0.0, 1.0), fract(played), clip.w > 0.0);
  let u = (clip.x + phase * clip.z + 0.5) * texel.x;
  let rows = vec4<f32>(joints * 3u) + clip.y + 0.5;
  var skin = sampleCrowdJoint(u, rows.x, texel.y) * weights.x + sampleCrowdJoint(u, rows.y, texel.y) * weights.y;
  if (weights.z != 0.0) { skin += sampleCrowdJoint(u, rows.z, texel.y) * weights.z; }
  if (weights.w != 0.0) { skin += sampleCrowdJoint(u, rows.w, texel.y) * weights.w; }
  return skin;
}
`;

/** The prototype comes first: GLSL's vertex header sits above the texture getters the functions call */
const SKIN_GLSL = /* glsl */ `
vec4 sampleCrowdClipsDirect(vec2 uv);

mat3x4 sampleCrowdJoint(float u, float row, float texelHeight) {
  return mat3x4(
    sampleCrowdClipsDirect(vec2(u, row * texelHeight)),
    sampleCrowdClipsDirect(vec2(u, (row + 1.0) * texelHeight)),
    sampleCrowdClipsDirect(vec2(u, (row + 2.0) * texelHeight)));
}

mat3x4 sampleCrowdSkin(vec4 clip, vec2 playback, float clock, vec2 texel, uvec4 joints, vec4 weights) {
  float played = (clock * playback.x + playback.y) / abs(clip.w);
  float phase = clip.w > 0.0 ? fract(played) : clamp(played, 0.0, 1.0);
  float u = (clip.x + phase * clip.z + 0.5) * texel.x;
  vec4 rows = vec4(joints * 3u) + clip.y + 0.5;
  mat3x4 skin = sampleCrowdJoint(u, rows.x, texel.y) * weights.x + sampleCrowdJoint(u, rows.y, texel.y) * weights.y;
  if (weights.z != 0.0) { skin += sampleCrowdJoint(u, rows.z, texel.y) * weights.z; }
  if (weights.w != 0.0) { skin += sampleCrowdJoint(u, rows.w, texel.y) * weights.w; }
  return skin;
}
`;

/** The `if` samples the clip a crossfade leaves only during the fade; every vertex of a slot takes the same side */
const DEFORM_WGSL = /* wgsl */ `
  var crowdRows = sampleCrowdSkin(instance.crowdClip, instance.crowdPlayback.xy, material.crowdClock,
    material.crowdTexelSize, input.aJoints, input.aWeights);
  let crowdWeight = clamp(1.0 + (material.crowdClock - instance.crowdFade.x) * instance.crowdFade.y, 0.0, 1.0);
  if (crowdWeight < 1.0) {
    crowdRows = crowdRows * crowdWeight + sampleCrowdSkin(instance.crowdPreviousClip, instance.crowdPlayback.zw,
      material.crowdClock, material.crowdTexelSize, input.aJoints, input.aWeights) * (1.0 - crowdWeight);
  }
  position = vec4<f32>(position * crowdRows, position.w);
  normal = vec4<f32>(normal, 0.0) * crowdRows;
  tangent = vec4<f32>(tangent, 0.0) * crowdRows;
`;

const DEFORM_GLSL = /* glsl */ `
  mat3x4 crowdRows = sampleCrowdSkin(instance.crowdClip, instance.crowdPlayback.xy, material.crowdClock,
    material.crowdTexelSize, uvec4(aJoints), aWeights);
  float crowdWeight = clamp(1.0 + (material.crowdClock - instance.crowdFade.x) * instance.crowdFade.y, 0.0, 1.0);
  if (crowdWeight < 1.0) {
    crowdRows = crowdRows * crowdWeight + sampleCrowdSkin(instance.crowdPreviousClip, instance.crowdPlayback.zw,
      material.crowdClock, material.crowdTexelSize, uvec4(aJoints), aWeights) * (1.0 - crowdWeight);
  }
  position = vec4(position * crowdRows, position.w);
  normal = vec4(normal, 0.0) * crowdRows;
  tangent = vec4(tangent, 0.0) * crowdRows;
`;

/**
 * Poses a `CrowdMesh3D` slot from the baked clips: it samples the playing clip, and during a crossfade the clip it
 * leaves, and skins the vertex with them as `skinningBitGpu` does with a skeleton's bones. `'shape'`, so shadows move
 * with the pose. The texture's linear filter blends the two frames either side of the clip time
 * @internal
 */
export const crowdBit: ShaderBit = {
  name: 'crowd',
  level: 'shape',
  attributes: { aJoints: 'uint8x4', aWeights: 'float32x4' },
  textures: ['crowdClips'],
  bindings: {
    material: { crowdClock: 'f32', crowdTexelSize: 'vec2<f32>' },
    instance: Object.fromEntries(Object.entries(CROWD_INSTANCE_DATA).map(([name, field]) => [name, field.type])),
  },
  gpu: {
    header: SKIN_WGSL,
    vertex: { deform: DEFORM_WGSL },
  },
  gl: {
    vertex: { header: SKIN_GLSL, deform: DEFORM_GLSL },
  },
};
