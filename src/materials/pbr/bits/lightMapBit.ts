import type { ShaderBit } from '../../../core/shader/ShaderBit';

/**
 * Runs in `lobePreLighting`, after every material bit has set `albedo` and `metallic`, and reads `pbrLightingBit`'s
 * `albedoOverPI`. The texel is linear irradiance, as Three.js reads a light map, so it takes no colour decode; dividing
 * by alpha undoes pixi's premultiplied upload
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
