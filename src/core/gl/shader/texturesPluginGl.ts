import { collectTextureNames } from '../../../materials/utils/validateMaterialTextureSlots';
import { materialBindingsBit } from '../../shader/bits/materialBindingsBit';
import type { MaterialShaderForm } from '../../shader/bits/materialBindingsBit';
import { capitalize } from '../../shader/codegen/parseBindingType';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';

function textureGetters(funcName: string, index: number, isFragment: boolean): string[] {
  const lines = [`vec4 ${funcName}Direct(vec2 uv) {`, `  return textureLod(uMaterialTexture${index}, uv, 0.0);`, `}`];
  if (isFragment) lines.push(`vec4 ${funcName}(vec2 uv) {`, `  return texture(uMaterialTexture${index}, uv);`, `}`);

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
      const names = collectTextureNames(context.bits);
      const uvSets = context.inputs.textureUvSets;
      const varyings = new Set(context.bits.flatMap((bit) => Object.keys(bit.interStage ?? {})));
      const lines: string[] = [];
      const uvLines: string[] = [];
      const isFragment = context.stage === 'fragment';

      for (let i = 0; i < names.length; i++) {
        lines.push(...textureGetters(`sample${capitalize(names[i])}`, i, isFragment));
        const varying = uvSets?.[i] === 1 ? 'vUV1' : 'vUV';
        if (isFragment && varyings.has(varying)) uvLines.push(`vec2 ${names[i]}UV = ${varying};`);
      }

      return { textureGetters: lines.join('\n'), material: uvLines.join('\n  ') };
    },
  };
}
