import { collectTextures } from '../../../materials/utils/validateMaterialTextureSlots';
import { materialBindingsBit } from '../../shader/bits/materialBindingsBit';
import type { MaterialShaderForm } from '../../shader/bits/materialBindingsBit';
import { capitalize } from '../../shader/codegen/parseBindingType';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';

function textureGetters(funcName: string, index: number, isArray: boolean, isFragment: boolean): string[] {
  const [param, coord] = isArray ? [', int layer', 'vec3(uv, float(layer))'] : ['', 'uv'];
  const lines = [
    `vec4 ${funcName}Direct(vec2 uv${param}) {`,
    `  return textureLod(uMaterialTexture${index}, ${coord}, 0.0);`,
    `}`,
    `vec4 ${funcName}Grad(vec2 uv${param}, vec2 ddx, vec2 ddy) {`,
    `  return textureGrad(uMaterialTexture${index}, ${coord}, ddx, ddy);`,
    `}`,
  ];
  if (isFragment) {
    lines.push(`vec4 ${funcName}(vec2 uv${param}) {`, `  return texture(uMaterialTexture${index}, ${coord});`, `}`);
  }

  return lines;
}

/**
 * Adds the same `materialBindingsBit` as `createTexturesPluginGpu`, sampler entries included, so both backends give
 * texture `t` the same binding index. The `<name>UV` lines index `context.inputs.textureUvSets` by texture position,
 * which `validateMaterialTextureSlots` holds to the material's slot order.
 * A template with no `vUV` or `vUV1` varying, such as a pass's own, gets no `<name>UV` line that would read it
 * @internal
 */
export function createTexturesPluginGl(form: MaterialShaderForm): ShaderCompilerPlugin {
  return {
    collectData(context) {
      if (!context.bits.some((b) => b.name.startsWith('materialBindings:'))) {
        context.bits.unshift(materialBindingsBit(context.bits, form));
      }
    },

    injectCode(context): Record<string, string> {
      const slots = collectTextures(context.bits);
      const uvSets = context.inputs.textureUvSets;
      const varyings = new Set(context.bits.flatMap((bit) => Object.keys(bit.interStage ?? {})));
      const lines: string[] = [];
      const uvLines: string[] = [];
      const isFragment = context.stage === 'fragment';

      for (let i = 0; i < slots.length; i++) {
        const { name, type } = slots[i];
        lines.push(...textureGetters(`sample${capitalize(name)}`, i, type === 'texture_2d_array<f32>', isFragment));
        const varying = uvSets?.[i] === 1 ? 'vUV1' : 'vUV';
        if (isFragment && varyings.has(varying)) uvLines.push(`vec2 ${name}UV = ${varying};`);
      }

      return { textureGetters: lines.join('\n'), material: uvLines.join('\n  ') };
    },
  };
}
