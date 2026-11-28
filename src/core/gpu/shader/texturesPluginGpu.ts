import { collectTextureNames } from '../../../materials/utils/validateMaterialTextureSlots';
import { materialBindingsBit } from '../../shader/bits/materialBindingsBit';
import type { MaterialShaderForm } from '../../shader/bits/materialBindingsBit';
import { capitalize } from '../../shader/codegen/parseBindingType';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';

/**
 * `sampleXDirect` passes zero gradients so it is legal in the vertex stage; `index` must number
 * textures as `materialBindingsBit` does
 */
function textureGetters(funcName: string, index: number): string[] {
  const pair = `uMaterialTexture${index}, uMaterialSampler${index}`;

  return [
    `fn ${funcName}Direct(uv: vec2<f32>) -> vec4<f32> {`,
    `  return textureSampleGrad(${pair}, uv, vec2<f32>(0.0), vec2<f32>(0.0));`,
    `}`,
    `fn ${funcName}(uv: vec2<f32>) -> vec4<f32> {`,
    `  return textureSample(${pair}, uv);`,
    `}`,
  ];
}

/**
 * Puts the form's `materialBindingsBit` at the front of `context.bits`, a list `compileWgslSource`
 * builds per compile, so the caller's array is untouched. The `<name>UV` lines open the material slot,
 * ahead of the bits' code, as material plugins run before `wgslStageSlotsPlugin`. They index `getUvs1Bit`'s
 * per-slot sets by texture position, which `validateMaterialTextureSlots` holds to the material's slot order
 * @internal
 */
export function createTexturesPluginGpu(form: MaterialShaderForm): ShaderCompilerPlugin {
  return {
    collectData(context) {
      if (!context.bits.some((b) => b.name.startsWith('materialBindings:'))) {
        context.bits.unshift(materialBindingsBit(context.bits, form));
      }
    },

    injectCode(context) {
      const names = collectTextureNames(context.bits);
      const uvSets = context.bits.find((bit) => bit._textureUvSets)?._textureUvSets;
      const lines: string[] = [];
      const uvLines: string[] = [];

      for (let i = 0; i < names.length; i++) {
        lines.push(...textureGetters(`sample${capitalize(names[i])}`, i));
        uvLines.push(`let ${names[i]}UV = input.vUV${uvSets?.[i] || ''};`);
      }

      return { textureGetters: lines.join('\n'), fragmentMaterial: uvLines.join('\n  ') };
    },
  };
}
