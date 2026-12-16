import { collectTextures } from '../../../materials/utils/validateMaterialTextureSlots';
import { materialBindingsBit } from '../../shader/bits/materialBindingsBit';
import type { MaterialShaderForm } from '../../shader/bits/materialBindingsBit';
import { capitalize } from '../../shader/codegen/parseBindingType';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';

/**
 * `sampleXDirect` passes zero gradients so it is legal in the vertex stage; `index` must number
 * textures as `materialBindingsBit` does
 */
function textureGetters(funcName: string, index: number, isArray: boolean): string[] {
  const pair = `uMaterialTexture${index}, uMaterialSampler${index}`;
  const [param, layer] = isArray ? [', layer: i32', ', layer'] : ['', ''];

  return [
    `fn ${funcName}Direct(uv: vec2<f32>${param}) -> vec4<f32> {`,
    `  return textureSampleGrad(${pair}, uv${layer}, vec2<f32>(0.0), vec2<f32>(0.0));`,
    `}`,
    `fn ${funcName}Grad(uv: vec2<f32>${param}, ddx: vec2<f32>, ddy: vec2<f32>) -> vec4<f32> {`,
    `  return textureSampleGrad(${pair}, uv${layer}, ddx, ddy);`,
    `}`,
    `fn ${funcName}(uv: vec2<f32>${param}) -> vec4<f32> {`,
    `  return textureSample(${pair}, uv${layer});`,
    `}`,
  ];
}

/**
 * Puts the form's `materialBindingsBit` at the front of `context.bits`, a list `compileWgslSource` builds per compile,
 * so the caller's array is untouched. The `<name>UV` lines open the material slot, ahead of the bits' code, as
 * material plugins run before `wgslStageSlotsPlugin`. They index `context.inputs.textureUvSets` by texture position,
 * which `validateMaterialTextureSlots` holds to the material's slot order.
 * A template with no `vUV` or `vUV1` varying, such as a pass's own, gets no `<name>UV` line that would read it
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
      const slots = collectTextures(context.bits);
      const uvSets = context.inputs.textureUvSets;
      const varyings = new Set(context.bits.flatMap((bit) => Object.keys(bit.interStage ?? {})));
      const lines: string[] = [];
      const uvLines: string[] = [];

      for (let i = 0; i < slots.length; i++) {
        const { name, type } = slots[i];
        lines.push(...textureGetters(`sample${capitalize(name)}`, i, type === 'texture_2d_array<f32>'));
        const varying = uvSets?.[i] === 1 ? 'vUV1' : 'vUV';
        if (varyings.has(varying)) uvLines.push(`let ${name}UV = input.${varying};`);
      }

      return { textureGetters: lines.join('\n'), fragmentMaterial: uvLines.join('\n  ') };
    },
  };
}
