import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { ShaderBit } from '~/core/shader/ShaderBit';
import { Material3D } from '~/materials/pbr/Material3D';
import { toTextureSlot } from '~/materials/utils/validateMaterialTextureSlots';
import { View3D } from '~/scene/View3D';

const makeView = () => new View3D({ width: 64, height: 64 });
const makeTexture = () => new Texture({ source: new TextureSource({ width: 1, height: 1 }) });

function shaderSlots(bits: ShaderBit[]): Record<string, number> {
  const slots: Record<string, number> = {};
  let next = 0;
  for (const bit of bits) {
    for (const declaration of bit.textures ?? []) slots[toTextureSlot(declaration).name] = next++;
  }
  return slots;
}

describe('Material3D construction-locked feature bits (#73)', () => {
  it('keeps the cached descriptor and its texture slots when transmission is set to 0 at runtime', () => {
    const view = makeView();
    const transmissionTexture = makeTexture();
    const clearcoatTexture = makeTexture();
    const material = new Material3D({
      transmission: { factor: 0.5, texture: transmissionTexture },
      clearcoat: { factor: 0.5, texture: clearcoatTexture },
    });

    const before = material.getPrimaryDescriptor(view);
    const { keyGpu, keyGl } = before;

    let slots = shaderSlots(before.bitsGpu);
    expect(material._textures[slots.transmission]).toBe(transmissionTexture);
    expect(material._textures[slots.clearcoat]).toBe(clearcoatTexture);

    material.transmission!.factor = 0;

    const after = material.getPrimaryDescriptor(view);
    expect(after).toBe(before);
    expect(after.keyGpu).toBe(keyGpu);
    expect(after.keyGl).toBe(keyGl);

    slots = shaderSlots(after.bitsGpu);
    expect(material._textures[slots.transmission]).toBe(transmissionTexture);
    expect(material._textures[slots.clearcoat]).toBe(clearcoatTexture);
    expect(shaderSlots(after.bitsGl)).toEqual(slots);
  });
});
