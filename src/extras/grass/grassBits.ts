import type { MaterialShaderInputs } from '../../core/shader/MaterialShaderInputs';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import { BLADE_TEXTURE_WIDTH } from './grassField';

/**
 * Visible patches per row of the WebGL list texture
 * @internal
 */
export const PATCH_TEXTURE_WIDTH = 256;

/**
 * A blade's own lean along its facing, per metre of its height; the patch radius in `GrassPipe` counts it
 * @internal
 */
export const GRASS_LEAN = 0.25;

/**
 * How far a gust swings the wind's bend either side of its strength, as a share of it; the patch radius counts it
 * @internal
 */
export const GRASS_GUST = 0.5;

/**
 * How far a blade's normal tips up. Each vertex tips it towards the side of the bent blade the camera sees there, which
 * is the side the rasteriser calls the back when it's negative, so a double-sided material's flip turns it up. A side
 * picked once per blade would miss where a bent blade shows its front at the root and its back at the tip
 */
const NORMAL_RISE = 1.5;

const SWAY_WGSL = /* wgsl */ `
const GRASS_LEAN: f32 = ${GRASS_LEAN.toFixed(3)};
const GRASS_GUST: f32 = ${GRASS_GUST.toFixed(3)};
const GRASS_NORMAL_RISE: f32 = ${NORMAL_RISE.toFixed(3)};

fn grassSway(blade: vec4<f32>, facing: vec2<f32>) -> vec2<f32> {
  let wind = pipe.uGrassWind;
  let gust = 1.0 + GRASS_GUST * sin(wind.w * 1.9 + dot(blade.xy, wind.xy) * 0.4 + blade.z * 0.3);
  return wind.xy * (wind.z * gust) + facing * GRASS_LEAN;
}
`;

const SWAY_GLSL = /* glsl */ `
const float GRASS_LEAN = ${GRASS_LEAN.toFixed(3)};
const float GRASS_GUST = ${GRASS_GUST.toFixed(3)};
const float GRASS_NORMAL_RISE = ${NORMAL_RISE.toFixed(3)};
const int GRASS_BLADE_TEXTURE_WIDTH = ${BLADE_TEXTURE_WIDTH};
const int GRASS_PATCH_TEXTURE_WIDTH = ${PATCH_TEXTURE_WIDTH};

vec2 grassSway(vec4 blade, vec2 facing) {
  float gust = 1.0 + GRASS_GUST * sin(uGrassWind.w * 1.9 + dot(blade.xy, uGrassWind.xy) * 0.4 + blade.z * 0.3);
  return uGrassWind.xy * (uGrassWind.z * gust) + facing * GRASS_LEAN;
}
`;

/**
 * Must match the uniform group `GrassPipe` builds, field for field: `uGrassWind` is the wind's direction on the
 * ground, its strength and the time, and `uGrassBlade.x` the blades per patch
 */
const pipeUniforms = {
  uGrassWind: 'vec4<f32>',
  uGrassBlade: 'vec4<f32>',
} as const;

const grassBitGpu: ShaderBit = {
  name: 'grassPipe',
  attributes: { aPosition: 'float32x3' },
  bindings: {
    pipe: {
      ...pipeUniforms,
      uGrassBlades: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
      uGrassVisiblePatches: { type: 'storage<u32>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      header: SWAY_WGSL,
      source: /* wgsl */ `@vertex
fn mainVertex(input: VertexInput, @builtin(instance_index) slot: u32) -> VertexOutput {
  var output: VertexOutput;

  let bladesPerPatch = u32(pipe.uGrassBlade.x);
  let patchIndex = uGrassVisiblePatches[slot / bladesPerPatch];
  let blade = uGrassBlades[patchIndex * bladesPerPatch + slot % bladesPerPatch];
  let facing = vec2<f32>(sin(blade.z), cos(blade.z));
  let sway = grassSway(blade, facing);
  let rise = input.aPosition.y;
  let shorten = inverseSqrt(1.0 + dot(sway, sway) * rise * rise);
  let lean = sway * (rise * rise * blade.w * shorten);

  var position = vec4<f32>(
    facing.y * input.aPosition.x + lean.x,
    rise * blade.w * shorten,
    -facing.x * input.aPosition.x + lean.y,
    1.0
  );
  let bentFace = vec3<f32>(facing.x, -2.0 * rise * dot(facing, sway), facing.y);
  let toCamera = camera.uCameraPosition.xyz - vec3<f32>(blade.x + position.x, position.y, blade.y + position.z);
  let cameraSide = select(-1.0, 1.0, dot(bentFace, toCamera) >= 0.0);
  var normal = normalize(vec3<f32>(facing.x, cameraSide * GRASS_NORMAL_RISE, facing.y));
  var tangent = vec3<f32>(0.0);
  var uv = vec2<f32>(0.0);
  var modelMatrix = mat4x4<f32>(
    vec4<f32>(1.0, 0.0, 0.0, 0.0),
    vec4<f32>(0.0, 1.0, 0.0, 0.0),
    vec4<f32>(0.0, 0.0, 1.0, 0.0),
    vec4<f32>(blade.x, 0.0, blade.y, 1.0)
  );

  {{vertexInput}}

  {{vertexBeforeTransform}}

  var worldPosition = modelMatrix * position;
  let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
  var worldNormal = modelMatrix3 * normal;
  var clipPosition = camera.uViewProjectionMatrix * worldPosition;

  {{vertexAfterTransform}}

  {{vertexEnd}}

  output.position = clipPosition;
  output.vPosition = worldPosition.xyz;
  output.vNormal = worldNormal;
  output.vUV = uv;

  return output;
}`,
    },
  },
};

const grassBitGl: ShaderBit = {
  name: 'grassPipeGl',
  attributes: { aPosition: 'float32x3' },
  bindings: {
    pipe: {
      ...pipeUniforms,
      uGrassBlades: 'texture_2d<f32>',
      uGrassVisiblePatches: 'texture_2d<u32>',
    },
  },
  gl: {
    vertex: {
      header: SWAY_GLSL,
      source: /* glsl */ `void main() {
  int bladesPerPatch = int(uGrassBlade.x);
  int visibleSlot = gl_InstanceID / bladesPerPatch;
  ivec2 patchTexel = ivec2(visibleSlot % GRASS_PATCH_TEXTURE_WIDTH, visibleSlot / GRASS_PATCH_TEXTURE_WIDTH);
  int patchIndex = int(texelFetch(uGrassVisiblePatches, patchTexel, 0).r);
  int bladeIndex = patchIndex * bladesPerPatch + gl_InstanceID % bladesPerPatch;
  ivec2 bladeTexel = ivec2(bladeIndex % GRASS_BLADE_TEXTURE_WIDTH, bladeIndex / GRASS_BLADE_TEXTURE_WIDTH);
  vec4 blade = texelFetch(uGrassBlades, bladeTexel, 0);
  vec2 facing = vec2(sin(blade.z), cos(blade.z));
  vec2 sway = grassSway(blade, facing);
  float rise = aPosition.y;
  float shorten = inversesqrt(1.0 + dot(sway, sway) * rise * rise);
  vec2 lean = sway * (rise * rise * blade.w * shorten);

  vec4 position = vec4(
    facing.y * aPosition.x + lean.x,
    rise * blade.w * shorten,
    -facing.x * aPosition.x + lean.y,
    1.0
  );
  vec3 bentFace = vec3(facing.x, -2.0 * rise * dot(facing, sway), facing.y);
  vec3 toCamera = uCameraPosition.xyz - vec3(blade.x + position.x, position.y, blade.y + position.z);
  float cameraSide = dot(bentFace, toCamera) >= 0.0 ? 1.0 : -1.0;
  vec3 normal = normalize(vec3(facing.x, cameraSide * GRASS_NORMAL_RISE, facing.y));
  vec3 tangent = vec3(0.0);
  vec2 uv = vec2(0.0);
  mat4 modelMatrix = mat4(1.0);
  modelMatrix[3] = vec4(blade.x, 0.0, blade.y, 1.0);

  {{input}}

  {{storeAccess}}

  {{beforeTransform}}

  vec4 worldPosition = modelMatrix * position;
  mat3 modelMatrix3 = mat3(modelMatrix);
  vec3 worldNormal = modelMatrix3 * normal;
  gl_Position = uViewProjectionMatrix * worldPosition;

  {{afterTransform}}

  {{end}}

  vPosition = worldPosition.xyz;
  vNormal = worldNormal;
  vUV = uv;
}`,
    },
  },
};

/**
 * What `GrassPipe` gives `compileMaterialShader` on WebGPU; kept as one array, since the call compares it by identity
 * @internal
 */
export const grassBitsGpu: readonly ShaderBit[] = [grassBitGpu];

/**
 * The WebGL twin of `grassBitsGpu`: the blades and the visible list are textures, read with `texelFetch`
 * @internal
 */
export const grassBitsGl: readonly ShaderBit[] = [grassBitGl];

/**
 * The blade carries `aUV`, which the engine's own bit reads; the vertex stage sets the normal itself. One object,
 * since `compileMaterialShader` compares it by identity
 * @internal
 */
export const grassInputs: MaterialShaderInputs = { uv: 'float32x2' };
