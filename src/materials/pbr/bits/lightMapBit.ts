import type { ShaderBit } from '../../../core/shader/ShaderBit';

/**
 * Reads `albedoOverPI` from `pbrLightingBit`. The texel is linear, so it takes no colour decode. Dividing by alpha
 * undoes pixi's premultiplied upload
 * @internal
 */
export const lightMapBit: ShaderBit = {
  name: 'lightMap',

  textures: ['lightMap'],

  bindings: {
    material: {
      lightMapIntensity: 'f32',
    },
  },

  gpu: {
    fragment: {
      lobePreLighting: /*wgsl*/ `
  let lightMapTex = sampleLightMap(lightMapUV);
  ambient += lightMapTex.rgb / max(lightMapTex.a, 0.001) * material.lightMapIntensity * albedoOverPI * (1.0 - metallic);
`,
    },
  },

  gl: {
    fragment: {
      lobePreLighting: /*glsl*/ `
  vec4 lightMapTex = sampleLightMap(lightMapUV);
  ambient += lightMapTex.rgb / max(lightMapTex.a, 0.001) * material.lightMapIntensity * albedoOverPI * (1.0 - metallic);
`,
    },
  },
};
