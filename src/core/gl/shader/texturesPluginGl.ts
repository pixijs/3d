import { collectTextureNames } from '../../../materials/utils/validateMaterialTextureSlots';
import { materialBindingsBit } from '../../shader/bits/materialBindingsBit';
import { capitalize } from '../../shader/codegen/parseBindingType';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';

function textureGetters(funcName: string, index: number, isFragment: boolean): string[] {
  const lines = [`vec4 ${funcName}Direct(vec2 uv) {`, `  return textureLod(uMaterialTexture${index}, uv, 0.0);`, `}`];
  if (isFragment) lines.push(`vec4 ${funcName}(vec2 uv) {`, `  return texture(uMaterialTexture${index}, uv);`, `}`);

  return lines;
}

/**
 * Adds the same `materialBindingsBit` as `createTexturesPluginGpu`, sampler entries included, so both backends give
 * texture `t` the same binding index. The `<name>UV` lines index `getUvs1Bit`'s per-slot sets by texture position,
 * which `validateMaterialTextureSlots` holds to the material's slot order
 * @internal
 */
export function createTexturesPluginGl(): ShaderCompilerPlugin {
  return {
    collectData(context) {
      if (!context.bits.some((b) => b.name.startsWith('materialBindings:'))) {
        context.bits.unshift(materialBindingsBit(context.bits, 'merged'));
      }
    },

    injectCode(context): Record<string, string> {
      const names = collectTextureNames(context.bits);
      const uvSets = context.bits.find((bit) => bit._textureUvSets)?._textureUvSets;
      const lines: string[] = [];
      const uvLines: string[] = [];
      const isFragment = context.stage === 'fragment';

      for (let i = 0; i < names.length; i++) {
        lines.push(...textureGetters(`sample${capitalize(names[i])}`, i, isFragment));
        if (isFragment) uvLines.push(`vec2 ${names[i]}UV = vUV${uvSets?.[i] || ''};`);
      }

      return { textureGetters: lines.join('\n'), material: uvLines.join('\n  ') };
    },
  };
}
