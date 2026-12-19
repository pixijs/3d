import { CASCADE_BLEND_FRACTION } from '../../render-passes/shadow/csmUtils';
import { MAX_SHADOW_SLOTS } from '../../render-passes/shadow/shadowPassUtils';
import type { ShadowFilter } from '../../render-passes/shadow/shadowPassUtils';
import { SHADOW_TAPS } from '../../shader/bits/shadowTaps';
import type { ShadowTap } from '../../shader/bits/shadowTaps';
import type { ShaderBit } from '../../shader/ShaderBit';

function fmt(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : `${n}`;
}

function pcfBody(taps: readonly ShadowTap[]): string {
  const spread = taps.some(([x, y]) => x !== 0 || y !== 0);
  const tap = ([x, y]: ShadowTap): string =>
    x === 0 && y === 0 ? 'uv' : `uv + vec2(${fmt(x)}, ${fmt(y)}) * texelSize`;

  const lines: string[] = ['      float currentDepth = depth - params.x / lightSpacePos.w;'];
  if (spread) lines.push('      float texelSize = 1.0 / params.z;');
  lines.push('      float fl = float(layer);', '');

  if (taps.length === 1) {
    lines.push(`      return texture(uShadowMap, vec4(${tap(taps[0])}, fl, currentDepth));`);
  } else {
    const terms = taps.map((t) => `        texture(uShadowMap, vec4(${tap(t)}, fl, currentDepth))`).join(' +\n');
    lines.push(`      float shadow =\n${terms};`, '', `      return shadow / ${fmt(taps.length)};`);
  }

  return lines.join('\n');
}

function cascadeBlend(fraction: number): string {
  if (fraction === 0) return '      return shadow;';

  return /*glsl*/ `      if (cascadeIndex == last) {
        return shadow;
      }

      vec3 hot = vec3(float(cascadeIndex == 0), float(cascadeIndex == 1), float(cascadeIndex == 2));
      float splitFar = dot(splits, hot);
      float splitNear = dot(splits, vec3(hot.y, hot.z, 0.0));

      float band = max((splitFar - splitNear) * ${fmt(fraction)}, 1e-4);
      float blend = clamp((viewDepth - splitFar + band) / band, 0.0, 1.0);

      if (blend <= 0.0) {
        return shadow;
      }

      float next = sampleShadowLayer(idx + 1, shadowMatrix(idx + 1), worldPos, normal, uShadowData[(idx + 1) * 6 + 4].xyz, NdotL);

      return mix(shadow, next, blend);`;
}

/**
 * The GLSL twin of `createShadowBitGpu`. Light-space depth is in [-1, 1], since `ShadowRenderPassGl` keeps GL's
 * clip range, so it maps to [0, 1]; GL's texture and clip `y` agree, so unlike WebGPU there's no flip.
 * Dividing the bias by `w` makes it a fraction of the surface's distance from a spot light only
 * while `updateSpotShadowMatrices` keeps the near plane at 1.
 * Slots are read from `uShadowData` in place, never copied into a struct: Adreno holds struct locals at half
 * precision even under `highp`, which moves a cascade's lookup by up to a metre far from the origin.
 */
function createShadowBitGl(filter: ShadowFilter): ShaderBit {
  return {
    name: `shadowGl:${filter}`,
    bindings: {
      global: {
        uShadowMap: 'texture_depth_2d_array',
        uShadowData: `array<vec4<f32>, ${MAX_SHADOW_SLOTS * 6}>`,
      },
    },
    gl: {
      header: /*glsl*/ `

    mat4 shadowMatrix(int index) {
      int offset = index * 6;
      return mat4(
        uShadowData[offset + 0],
        uShadowData[offset + 1],
        uShadowData[offset + 2],
        uShadowData[offset + 3]
      );
    }

    float sampleShadowLayer(int layer, mat4 lightSpaceMatrix, vec3 worldPos, vec3 normal, vec3 params, float NdotL) {
      vec3 biasedPos = worldPos + normal * (params.y * (1.0 - NdotL));
      vec4 lightSpacePos = lightSpaceMatrix * vec4(biasedPos, 1.0);
      vec3 projPos = lightSpacePos.xyz / lightSpacePos.w;

      vec2 uv = projPos.xy * 0.5 + 0.5;
      float depth = projPos.z * 0.5 + 0.5;

      vec3 uvd = vec3(uv, depth);
      if (any(notEqual(clamp(uvd, 0.0, 1.0), uvd))) {
        return 1.0;
      }

${pcfBody(SHADOW_TAPS[filter])}
    }

    float calculateShadow(
      Light light,
      vec3 worldPos,
      vec3 normal,
      float NdotL
    ) {
      int baseIndex = int(light.shadowDataIndex);

      if (baseIndex == -1) {
        return 1.0;
      }

      vec4 baseParams = uShadowData[baseIndex * 6 + 4];
      int last = int(baseParams.w) - 1;

      if (last < 1) {
        return sampleShadowLayer(baseIndex, shadowMatrix(baseIndex), worldPos, normal, baseParams.xyz, NdotL);
      }

      float viewDepth = -(uViewMatrix * vec4(worldPos, 1.0)).z;
      vec3 splits = uShadowData[baseIndex * 6 + 5].xyz;

      vec3 crossed = step(splits, vec3(viewDepth));
      int cascadeIndex = int(min(dot(crossed, vec3(1.0)), float(last)));

      int idx = baseIndex + cascadeIndex;
      float shadow = sampleShadowLayer(idx, shadowMatrix(idx), worldPos, normal, uShadowData[idx * 6 + 4].xyz, NdotL);

${cascadeBlend(CASCADE_BLEND_FRACTION[filter])}
    }
  `,
    },
  };
}

/** @internal */
export const shadowBitsGl: Record<ShadowFilter, ShaderBit> = {
  hard: createShadowBitGl('hard'),
  pcf: createShadowBitGl('pcf'),
  'pcf-high': createShadowBitGl('pcf-high'),
};
