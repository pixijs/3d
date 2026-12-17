import { materialStructSnapshot, mergeMaterialStruct } from '../../core/shader/codegen/materialStruct';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import type { BaseMaterial3D } from '../BaseMaterial3D';

interface MaterialLayout {
  structSnapshot: string;
  textureNames: string[];
}

/**
 * Builds the {@link MaterialLayout} a bit list declares
 * @internal
 */
export function getMaterialLayout(bits: readonly ShaderBit[]): MaterialLayout {
  return {
    structSnapshot: materialStructSnapshot(mergeMaterialStruct(bits)),
    textureNames: collectTextureNames(bits),
  };
}

/**
 * Throws unless the compiled struct matches the one `material.data` was laid out in at construction
 * @internal
 */
export function validateMaterialStruct(layout: MaterialLayout, material: BaseMaterial3D): void {
  const compiled = layout.structSnapshot;

  if (compiled !== material._materialStructSnapshot) {
    throw new Error(
      `[validateMaterialStruct] Compiled Material struct does not match the material's construction-time ` +
        `layout.\n  compiled:     ${compiled}\n  construction: ${material._materialStructSnapshot}\n` +
        `Material-group struct fields may only come from construction-pinned bits — a per-mesh/per-view ` +
        `bit is declaring \`bindings.material\` fields, or a custom getPrimaryDescriptor diverges from ` +
        `its constructor.`,
    );
  }
}

type TextureDeclaration = NonNullable<ShaderBit['textures']>[number];

/** @internal */
export type MaterialTextureSlot = Exclude<TextureDeclaration, string>;

/** @internal */
export function toTextureSlot(declaration: TextureDeclaration): MaterialTextureSlot {
  return typeof declaration === 'string' ? { name: declaration, type: 'texture_2d<f32>' } : declaration;
}

/**
 * Texture slots across `bits`, each name once at its first place, in the order the textures plugins number the
 * shader's samplers
 * @internal
 */
export function collectTextures(bits: readonly ShaderBit[]): MaterialTextureSlot[] {
  const slots: MaterialTextureSlot[] = [];

  for (const bit of bits) {
    if (!bit.textures) continue;
    for (const declaration of bit.textures) {
      const slot = toTextureSlot(declaration);
      if (!slots.some((s) => s.name === slot.name)) slots.push(slot);
    }
  }

  return slots;
}

/** @internal */
export function collectTextureNames(bits: readonly ShaderBit[]): string[] {
  return collectTextures(bits).map((slot) => slot.name);
}

/**
 * Throws unless the shader's texture order matches the material's slots. The material's bind groups bind by slot
 * position, and the textures plugins index `textureUvSets` by it
 * @internal
 */
export function validateMaterialTextureSlots(layout: MaterialLayout, material: BaseMaterial3D): void {
  const names = layout.textureNames;

  for (let i = 0; i < names.length; i++) {
    if (material._slotByName[names[i]] !== i) {
      throw new Error(
        `[validateMaterialTextureSlots] Shader texture slots do not match the material's derived layout. ` +
          `Shader order: [${names.join(', ')}]; material slots: ${JSON.stringify(material._slotByName)}. ` +
          `Every texture-bearing bit must be part of the material's texture derivation.`,
      );
    }
  }

  if (names.length !== material._textures.length) {
    throw new Error(
      `[validateMaterialTextureSlots] Material allocates ${material._textures.length} texture slot(s) but the ` +
        `shader declares ${names.length} ([${names.join(', ')}]). Slots and bit declarations must derive together.`,
    );
  }
}
