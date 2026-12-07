import type { MaterialShaderInputs } from '../../core/shader/MaterialShaderInputs';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import { BLADE_TEXTURE_WIDTH } from './grassField';

/**
 * Visible chunks per row of the WebGL list texture
 * @internal
 */
export const CHUNK_TEXTURE_WIDTH = 256;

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
 * A blade shrinks to nothing between its own cutoff distance and this many times it; the culls keep a patch's chunks
 * out to the same multiple
 * @internal
 */
export const GRASS_FADE_END = 1.5;

/**
 * How much more of the ground far blades cover than a field drawn whole, before they widen: the blades past their
 * cutoff but not yet gone add half their band's share. Blades widen by the distance over this times the thin distance
 * @internal
 */
export const GRASS_COVERAGE = (1 + GRASS_FADE_END) / 2;

/**
 * How far a blade's normal tips up. Each vertex tips it towards the side of the bent blade the camera sees there, which
 * is the side the rasteriser calls the back when it's negative, so a double-sided material's flip turns it up. A side
 * picked once per blade would miss where a bent blade shows its front at the root and its back at the tip
 */
const NORMAL_RISE = 1.5;

/**
 * A blade's rank is its place in its patch, 0 to 1; it draws whole out to the thin distance over its rank, so a far
 * patch keeps its low ranks. `grassThin` returns how much to scale its width and its height
 */
const SWAY_WGSL = /* wgsl */ `
const GRASS_LEAN: f32 = ${GRASS_LEAN.toFixed(3)};
const GRASS_GUST: f32 = ${GRASS_GUST.toFixed(3)};
const GRASS_NORMAL_RISE: f32 = ${NORMAL_RISE.toFixed(3)};
const GRASS_FADE_END: f32 = ${GRASS_FADE_END.toFixed(3)};
const GRASS_COVERAGE: f32 = ${GRASS_COVERAGE.toFixed(3)};
const GRASS_CULL_EYE: u32 = 6u;

fn grassSway(blade: vec4<f32>, facing: vec2<f32>) -> vec2<f32> {
  let wind = pipe.uGrassWind;
  let gust = 1.0 + GRASS_GUST * sin(wind.w * 1.9 + dot(blade.xy, wind.xy) * 0.4 + blade.z * 0.3);
  return wind.xy * (wind.z * gust) + facing * GRASS_LEAN;
}

fn grassThin(root: vec2<f32>, rank: f32, eye: vec3<f32>) -> vec2<f32> {
  let thinDistance = pipe.uGrassBlade.w;
  let toEye = distance(eye, vec3<f32>(root.x, 0.0, root.y));
  let cutoff = thinDistance / rank;
  let keep = select(0.0, 1.0 - smoothstep(cutoff, cutoff * GRASS_FADE_END, toEye), rank < 1.0);
  return vec2<f32>(keep * max(1.0, toEye / (thinDistance * GRASS_COVERAGE)), keep);
}
`;

const SWAY_GLSL = /* glsl */ `
const float GRASS_LEAN = ${GRASS_LEAN.toFixed(3)};
const float GRASS_GUST = ${GRASS_GUST.toFixed(3)};
const float GRASS_NORMAL_RISE = ${NORMAL_RISE.toFixed(3)};
const float GRASS_FADE_END = ${GRASS_FADE_END.toFixed(3)};
const float GRASS_COVERAGE = ${GRASS_COVERAGE.toFixed(3)};
const int GRASS_BLADE_TEXTURE_WIDTH = ${BLADE_TEXTURE_WIDTH};
const int GRASS_CHUNK_TEXTURE_WIDTH = ${CHUNK_TEXTURE_WIDTH};

vec2 grassSway(vec4 blade, vec2 facing) {
  float gust = 1.0 + GRASS_GUST * sin(uGrassWind.w * 1.9 + dot(blade.xy, uGrassWind.xy) * 0.4 + blade.z * 0.3);
  return uGrassWind.xy * (uGrassWind.z * gust) + facing * GRASS_LEAN;
}

vec2 grassThin(vec2 root, float rank, vec3 eye) {
  float toEye = distance(eye, vec3(root.x, 0.0, root.y));
  float cutoff = uGrassBlade.w / rank;
  float keep = rank < 1.0 ? 1.0 - smoothstep(cutoff, cutoff * GRASS_FADE_END, toEye) : 0.0;
  return vec2(keep * max(1.0, toEye / (uGrassBlade.w * GRASS_COVERAGE)), keep);
}
`;

/**
 * Must match the uniform group `GrassPipe` builds, field for field: `uGrassWind` is the wind's direction on the
 * ground, its strength and the time, and `uGrassBlade` the blades per patch, the blades per chunk, the chunks per
 * patch and the thin distance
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
      uGrassVisibleChunks: { type: 'storage<u32>', visibility: 'vertex' },
      uGrassCull: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      header: SWAY_WGSL,
      source: /* wgsl */ `@vertex
fn mainVertex(input: VertexInput, @builtin(instance_index) slot: u32) -> VertexOutput {
  var output: VertexOutput;

  let bladesPerPatch = u32(pipe.uGrassBlade.x);
  let bladesPerChunk = u32(pipe.uGrassBlade.y);
  let chunksPerPatch = u32(pipe.uGrassBlade.z);
  let chunk = uGrassVisibleChunks[slot / bladesPerChunk];
  let bladeInPatch = (chunk % chunksPerPatch) * bladesPerChunk + slot % bladesPerChunk;
  let blade = uGrassBlades[(chunk / chunksPerPatch) * bladesPerPatch + min(bladeInPatch, bladesPerPatch - 1u)];
  let size = grassThin(blade.xy, (f32(bladeInPatch) + 0.5) / pipe.uGrassBlade.x, uGrassCull[GRASS_CULL_EYE].xyz);
  let height = blade.w * size.y;
  let facing = vec2<f32>(sin(blade.z), cos(blade.z));
  let sway = grassSway(blade, facing);
  let rise = input.aPosition.y;
  let shorten = inverseSqrt(1.0 + dot(sway, sway) * rise * rise);
  let lean = sway * (rise * rise * height * shorten);
  let across = input.aPosition.x * size.x;

  var position = vec4<f32>(
    facing.y * across + lean.x,
    rise * height * shorten,
    -facing.x * across + lean.y,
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
      uGrassEye: 'vec4<f32>',
      uGrassBlades: 'texture_2d<f32>',
      uGrassVisibleChunks: 'texture_2d<u32>',
    },
  },
  gl: {
    vertex: {
      header: SWAY_GLSL,
      source: /* glsl */ `void main() {
  int bladesPerPatch = int(uGrassBlade.x);
  int bladesPerChunk = int(uGrassBlade.y);
  int chunksPerPatch = int(uGrassBlade.z);
  int visibleSlot = gl_InstanceID / bladesPerChunk;
  ivec2 chunkTexel = ivec2(visibleSlot % GRASS_CHUNK_TEXTURE_WIDTH, visibleSlot / GRASS_CHUNK_TEXTURE_WIDTH);
  int chunk = int(texelFetch(uGrassVisibleChunks, chunkTexel, 0).r);
  int bladeInPatch = (chunk % chunksPerPatch) * bladesPerChunk + gl_InstanceID % bladesPerChunk;
  int bladeIndex = (chunk / chunksPerPatch) * bladesPerPatch + min(bladeInPatch, bladesPerPatch - 1);
  ivec2 bladeTexel = ivec2(bladeIndex % GRASS_BLADE_TEXTURE_WIDTH, bladeIndex / GRASS_BLADE_TEXTURE_WIDTH);
  vec4 blade = texelFetch(uGrassBlades, bladeTexel, 0);
  vec2 size = grassThin(blade.xy, (float(bladeInPatch) + 0.5) / uGrassBlade.x, uGrassEye.xyz);
  float height = blade.w * size.y;
  vec2 facing = vec2(sin(blade.z), cos(blade.z));
  vec2 sway = grassSway(blade, facing);
  float rise = aPosition.y;
  float shorten = inversesqrt(1.0 + dot(sway, sway) * rise * rise);
  vec2 lean = sway * (rise * rise * height * shorten);
  float across = aPosition.x * size.x;

  vec4 position = vec4(
    facing.y * across + lean.x,
    rise * height * shorten,
    -facing.x * across + lean.y,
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
 * The WebGL twin of `grassBitsGpu`: the blades and the visible list are textures, read with `texelFetch`, and the eye
 * is a uniform `GrassDrawGl` sets before each draw, where WebGPU reads it from the camera's cull buffer
 * @internal
 */
export const grassBitsGl: readonly ShaderBit[] = [grassBitGl];

/**
 * The blade carries `aUV`, which the engine's own bit reads; the vertex stage sets the normal itself. One object,
 * since `compileMaterialShader` compares it by identity
 * @internal
 */
export const grassInputs: MaterialShaderInputs = { uv: 'float32x2' };
