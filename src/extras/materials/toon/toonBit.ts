import { baseAlphaBit } from '../../../core/shader/bits/baseAlphaBit';
import { baseColorTextureBit } from '../../../core/shader/bits/baseColorTextureBit';
import { createLightingBit } from '../../../core/shader/createLightingBit';
import type { ShaderBit } from '../../../core/shader/ShaderBit';

/**
 * Sets up the inputs {@link toonLightingBit} reads
 *
 * Tints `albedo` by the base colour and its texture, then declares a normalised `viewDir` and the
 * `bands`, `specularSize`, `rimPower` and `rimIntensity` scalars from the material buffer. It
 * requires {@link baseColorTextureBit}, which declares `baseTex`, and {@link baseAlphaBit}, which
 * sets `alpha`. `baseTex` is premultiplied, so this bit divides it by its alpha first.
 * @category extras:materials
 * @advanced
 */
export const toonMaterialBit: ShaderBit = {
  name: 'toonMaterial',

  requires: [baseColorTextureBit, baseAlphaBit],

  bindings: {
    material: {
      baseColor: 'vec4<f32>',
      bands: 'f32',
      specularSize: 'f32',
      rimPower: 'f32',
      rimIntensity: 'f32',
      alphaCutoff: 'f32',
    },
  },

  gpu: {
    fragment: {
      material: /*wgsl*/ `
  var baseColor = material.baseColor;

  baseColor *= vec4<f32>(baseTex.rgb / max(baseTex.a, 0.001), baseTex.a);

  albedo *= baseColor.rgb;

  var viewDir = normalize(camera.uCameraPosition.xyz - input.vPosition);
  let bands = max(material.bands, 1.0);
  let specularSize = material.specularSize;
  let rimPower = material.rimPower;
  let rimIntensity = material.rimIntensity;
`,
    },
  },

  gl: {
    fragment: {
      material: /*glsl*/ `
  vec4 baseColor = material.baseColor;

  baseColor *= vec4(baseTex.rgb / max(baseTex.a, 0.001), baseTex.a);

  albedo *= baseColor.rgb;

  vec3 viewDir = normalize(uCameraPosition.xyz - vPosition);
  float bands = max(material.bands, 1.0);
  float specularSize = material.specularSize;
  float rimPower = material.rimPower;
  float rimIntensity = material.rimIntensity;
`,
    },
  },
};

/**
 * Cel-shaded lighting: quantised diffuse bands, a stepped specular highlight and a rim term
 *
 * Needs the `viewDir` and toon values {@link toonMaterialBit} declares, so use the two together.
 * It's built with {@link createLightingBit}, which supplies the light loop and shadows.
 * @category extras:materials
 * @advanced
 */
export const toonLightingBit = createLightingBit({
  name: 'toonLighting',

  preLighting: {
    gpu: /*wgsl*/ `
  var diffuseLight = vec3<f32>(0.0);
  var specLight = vec3<f32>(0.0);

  let ambientColor = global.uGlobalLightParams.xyz;
  diffuseLight += ambientColor * 0.4;
`,
    gl: /*glsl*/ `
  vec3 diffuseLight = vec3(0.0);
  vec3 specLight = vec3(0.0);

  diffuseLight += uGlobalLightParams.xyz * 0.4;
`,
  },

  perLight: {
    gpu: /*wgsl*/ `
    let litAmount = nDotL * attenuation * shadow;

    let quantized = floor(litAmount * bands + 0.5) / bands;
    diffuseLight += light.color * quantized;

    let halfVector = normalize(viewDir + lightDir);
    let nDotH = max(dot(normal, halfVector), 0.0);
    let specStep = smoothstep(1.0 - specularSize - 0.02, 1.0 - specularSize, nDotH)
      * clamp(specularSize / 0.02, 0.0, 1.0);
    specLight += light.color * specStep * shadow * step(0.01, litAmount);
`,
    gl: /*glsl*/ `
    float litAmount = nDotL * attenuation * shadow;

    float quantized = floor(litAmount * bands + 0.5) / bands;
    diffuseLight += light.color * quantized;

    vec3 halfVector = normalize(viewDir + lightDir);
    float nDotH = max(dot(normal, halfVector), 0.0);
    float specStep = smoothstep(1.0 - specularSize - 0.02, 1.0 - specularSize, nDotH)
      * clamp(specularSize / 0.02, 0.0, 1.0);
    specLight += light.color * specStep * shadow * step(0.01, litAmount);
`,
  },

  postLighting: {
    gpu: /*wgsl*/ `
  let nDotV = max(dot(normal, viewDir), 0.0);
  let rimFactor = pow(1.0 - nDotV, rimPower) * rimIntensity;

  finalColor = albedo * diffuseLight + specLight * 0.5 + vec3<f32>(rimFactor);
`,
    gl: /*glsl*/ `
  float nDotV = max(dot(normal, viewDir), 0.0);
  float rimFactor = pow(1.0 - nDotV, rimPower) * rimIntensity;

  finalColor = albedo * diffuseLight + specLight * 0.5 + vec3(rimFactor);
`,
  },
});
