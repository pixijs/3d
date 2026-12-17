import { Texture } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import type { GltfFormat } from '~/assets/loaders/gltf/GltfFormat';
import { processMaterial, processMaterials } from '~/assets/loaders/gltf/process/processMaterials';
import { Scene3DSource } from '~/assets/Scene3DSource';
import type { BaseMaterial3D } from '~/materials/BaseMaterial3D';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import type { Material3D } from '~/materials/pbr/Material3D';

function uvSetsBySlot(material: BaseMaterial3D): Record<string, number> {
  const sets: Record<string, number> = {};
  for (const [name, slot] of Object.entries(material._slotByName)) {
    if (material._textureUvSets[slot]) sets[name] = material._textureUvSets[slot];
  }

  return sets;
}

function makeSource(textures: Texture[] = [Texture.WHITE]): Scene3DSource {
  const source = new Scene3DSource({});
  for (let i = 0; i < textures.length; i++) source.textures[i] = textures[i];
  return source;
}

describe('processMaterial — KHR_materials_unlit', () => {
  it('returns a FlatMaterial when the extension is present, honouring spec fields', () => {
    const source = makeSource();
    const baseColorTexture = Texture.WHITE;
    const raw: GltfFormat.Material = {
      name: 'Unlit',
      extensions: { KHR_materials_unlit: {} },
      pbrMetallicRoughness: {
        baseColorFactor: [1, 0, 0, 1],
        baseColorTexture: { index: 0 },
      },
      doubleSided: true,
      alphaMode: 'MASK',
      alphaCutoff: 0.3,
    };

    const material = processMaterial(raw, source);

    expect(material).toBeInstanceOf(FlatMaterial);
    const flat = material as FlatMaterial;
    expect(flat.baseColor).toBe(0xff0000);
    expect(flat.alpha).toBe(1);
    expect(flat.textures.baseColor).toBe(baseColorTexture);
    expect(flat.doubleSided).toBe(true);
    expect(flat.alphaMode).toBe('mask');
    expect(flat.alphaCutoff).toBe(0.3);
  });
});

describe('processMaterial — KHR_materials_specular', () => {
  it('keeps the specularColorTexture when specularTexture names a different texture', () => {
    const tex0 = Texture.WHITE;
    const tex1 = Texture.EMPTY;
    const source = makeSource([tex0, tex1]);
    const raw: GltfFormat.Material = {
      name: 'SpecTextures',
      extensions: {
        KHR_materials_specular: {
          specularTexture: { index: 0 },
          specularColorTexture: { index: 1 },
        },
      },
    };

    const material = processMaterial(raw, source) as Material3D;

    expect(material.specular!.texture).toBe(tex1);
  });

  it('defaults specularFactor to 1 per spec when the extension omits it', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = {
      name: 'SpecDefault',
      extensions: { KHR_materials_specular: { specularColorFactor: [1, 1, 1] } },
    };

    const material = processMaterial(raw, source);
    expect((material as Material3D).specular!.factor).toBe(1);
  });

  it('leaves specular disabled when the extension is absent', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = { name: 'NoSpec' };

    const material = processMaterial(raw, source) as Material3D;
    expect(material.data.specularParams).toBeUndefined();
    expect(material.specular).toBeUndefined();
  });
});

describe('processMaterial — KHR_materials_anisotropy', () => {
  it('resolves anisotropyTexture index against the source textures', () => {
    const tex0 = Texture.WHITE;
    const tex1 = Texture.EMPTY;
    const source = makeSource([tex0, tex1]);
    const raw: GltfFormat.Material = {
      name: 'AnisoTex',
      extensions: {
        KHR_materials_anisotropy: { anisotropyStrength: 1, anisotropyTexture: { index: 1 } },
      },
    };

    const material = processMaterial(raw, source) as Material3D;
    expect(material.anisotropy!.texture).toBe(tex1);
  });

  it('defaults strength and rotation to 0 per spec when the extension omits them', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = {
      name: 'AnisoDefault',
      extensions: { KHR_materials_anisotropy: {} },
    };

    const material = processMaterial(raw, source) as Material3D;
    expect(material.anisotropy!.strength).toBe(0);
    expect(material.anisotropy!.rotation).toBe(0);
  });

  it('leaves anisotropy disabled when the extension is absent', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = { name: 'NoAniso' };

    const material = processMaterial(raw, source) as Material3D;
    expect(material.data.anisotropyParams).toBeUndefined();
    expect(material.anisotropy).toBeUndefined();
  });
});

describe('processMaterial — KHR_materials_emissive_strength', () => {
  it('defaults emissiveStrength to 1 per spec when the extension omits emissiveStrength', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = {
      name: 'EmissiveDefault',
      emissiveFactor: [1, 1, 1],
      extensions: { KHR_materials_emissive_strength: {} },
    };

    const material = processMaterial(raw, source);
    expect((material as Material3D).emissive!.strength).toBe(1);
  });
});

describe('processMaterial — alphaMode coercion under transmission', () => {
  it('coerces alphaMode from BLEND to opaque when transmission is present', () => {
    const source = makeSource();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw: GltfFormat.Material = {
      name: 'BlendTransmission',
      alphaMode: 'BLEND',
      extensions: { KHR_materials_transmission: { transmissionFactor: 0.5 } },
    };

    const material = processMaterial(raw, source) as Material3D;

    expect(material.alphaMode).toBe('opaque');
    expect(material.transmission!.factor).toBeCloseTo(0.5);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('leaves OPAQUE alphaMode untouched and emits no warning', () => {
    const source = makeSource();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw: GltfFormat.Material = {
      name: 'OpaqueTransmission',
      alphaMode: 'OPAQUE',
      extensions: { KHR_materials_transmission: { transmissionFactor: 0.4 } },
    };

    const material = processMaterial(raw, source) as Material3D;

    expect(material.alphaMode).toBe('opaque');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not coerce BLEND when transmissionFactor is 0 and no transmission texture is set', () => {
    const source = makeSource();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw: GltfFormat.Material = {
      name: 'BlendNoTransmission',
      alphaMode: 'BLEND',
      extensions: { KHR_materials_transmission: { transmissionFactor: 0 } },
    };

    const material = processMaterial(raw, source) as Material3D;

    expect(material.alphaMode).toBe('blend');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('coerces BLEND when only a transmissionTexture is supplied (no factor)', () => {
    const source = makeSource();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw: GltfFormat.Material = {
      name: 'BlendTransmissionTex',
      alphaMode: 'BLEND',
      extensions: { KHR_materials_transmission: { transmissionTexture: { index: 0 } } },
    };

    const material = processMaterial(raw, source) as Material3D;

    expect(material.alphaMode).toBe('opaque');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('processMaterial — KHR_texture_transform extraction', () => {
  const ktt = (offset: [number, number]): { KHR_texture_transform: GltfFormat.KHRTextureTransform } => ({
    KHR_texture_transform: { offset, scale: [1, 1], rotation: 0 },
  });

  function expectOffset(material: Material3D, x: number, y: number): void {
    expect(material.uvTransform).toBeDefined();
    expect(material.uvTransform!.tx).toBeCloseTo(x);
    expect(material.uvTransform!.ty).toBeCloseTo(y);
  }

  it('picks up the transform from a clearcoat slot when no core slot declares one', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = {
      name: 'ClearcoatKtt',
      extensions: {
        KHR_materials_clearcoat: {
          clearcoatFactor: 1,
          clearcoatTexture: { index: 0, extensions: ktt([0.3, 0.4]) },
        },
      },
    };
    const material = processMaterial(raw, source) as Material3D;
    expectOffset(material, 0.3, 0.4);
  });

  it('picks up the transform from clearcoatRoughnessTexture when it is the only declarer', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = {
      name: 'ClearcoatRoughKtt',
      extensions: {
        KHR_materials_clearcoat: {
          clearcoatFactor: 1,
          clearcoatRoughnessTexture: { index: 0, extensions: ktt([0.5, 0.6]) },
        },
      },
    };
    const material = processMaterial(raw, source) as Material3D;
    expectOffset(material, 0.5, 0.6);
  });

  it('picks up the transform from clearcoatNormalTexture when it is the only declarer', () => {
    const source = makeSource();
    const raw: GltfFormat.Material = {
      name: 'ClearcoatNormalKtt',
      extensions: {
        KHR_materials_clearcoat: {
          clearcoatFactor: 1,
          clearcoatNormalTexture: { index: 0, extensions: ktt([0.7, 0.8]) },
        },
      },
    };
    const material = processMaterial(raw, source) as Material3D;
    expectOffset(material, 0.7, 0.8);
  });

  it('picks up the transform from transmission/volume/sheen/specular/iridescence slots', () => {
    const cases: { raw: GltfFormat.Material; expected: [number, number] }[] = [
      {
        raw: {
          name: 't',
          extensions: {
            KHR_materials_transmission: {
              transmissionFactor: 0.5,
              transmissionTexture: { index: 0, extensions: ktt([0.11, 0]) },
            },
          },
        },
        expected: [0.11, 0],
      },
      {
        raw: {
          name: 'v',
          extensions: {
            KHR_materials_volume: { thicknessTexture: { index: 0, extensions: ktt([0.22, 0]) } },
          },
        },
        expected: [0.22, 0],
      },
      {
        raw: {
          name: 's',
          extensions: {
            KHR_materials_sheen: {
              sheenColorFactor: [1, 1, 1],
              sheenColorTexture: { index: 0, extensions: ktt([0.33, 0]) },
            },
          },
        },
        expected: [0.33, 0],
      },
      {
        raw: {
          name: 'sp',
          extensions: {
            KHR_materials_specular: {
              specularColorTexture: { index: 0, extensions: ktt([0.44, 0]) },
            },
          },
        },
        expected: [0.44, 0],
      },
      {
        raw: {
          name: 'i',
          extensions: {
            KHR_materials_iridescence: {
              iridescenceFactor: 1,
              iridescenceTexture: { index: 0, extensions: ktt([0.55, 0]) },
            },
          },
        },
        expected: [0.55, 0],
      },
    ];

    for (const { raw, expected } of cases) {
      const material = processMaterial(raw, makeSource()) as Material3D;
      expectOffset(material, expected[0], expected[1]);
    }
  });
});

describe('processMaterial — glTF linear factor colours', () => {
  it('round-trips baseColorFactor rgb; alpha passes through untouched', () => {
    const raw: GltfFormat.Material = {
      name: 'Base',
      pbrMetallicRoughness: { baseColorFactor: [0.1, 0.5, 0.9, 0.25] },
    };
    const material = processMaterial(raw, makeSource()) as Material3D;

    const baseColor = material.data.baseColor;
    expect(baseColor[0]).toBeCloseTo(0.1, 5);
    expect(baseColor[1]).toBeCloseTo(0.5, 5);
    expect(baseColor[2]).toBeCloseTo(0.9, 5);
    expect(baseColor[3]).toBe(0.25);
  });

  it('round-trips attenuationColor, sheenColorFactor and specularColorFactor', () => {
    const raw: GltfFormat.Material = {
      name: 'Tints',
      extensions: {
        KHR_materials_transmission: { transmissionFactor: 1 },
        KHR_materials_volume: { attenuationColor: [0.2, 0.6, 0.8] },
        KHR_materials_sheen: { sheenColorFactor: [0.25, 0.5, 0.75] },
        KHR_materials_specular: { specularColorFactor: [0.3, 0.6, 0.9] },
      },
    };
    const material = processMaterial(raw, makeSource()) as Material3D;

    const attenuationColorIrid = material.data.attenuationColorIrid;
    const sheenParams = material.data.sheenParams!;
    const specularParams = material.data.specularParams!;
    expect(attenuationColorIrid[0]).toBeCloseTo(0.2, 5);
    expect(attenuationColorIrid[1]).toBeCloseTo(0.6, 5);
    expect(attenuationColorIrid[2]).toBeCloseTo(0.8, 5);
    expect(sheenParams[0]).toBeCloseTo(0.25, 5);
    expect(sheenParams[1]).toBeCloseTo(0.5, 5);
    expect(sheenParams[2]).toBeCloseTo(0.75, 5);
    expect(specularParams[0]).toBeCloseTo(0.3, 5);
    expect(specularParams[1]).toBeCloseTo(0.6, 5);
    expect(specularParams[2]).toBeCloseTo(0.9, 5);
  });
});

describe('processMaterials', () => {
  it('labels each material with its name in the file', () => {
    const source = makeSource();
    const gltf = { asset: { version: '2.0' }, materials: [{ name: 'Paint' }, {}] } as GltfFormat;

    processMaterials(gltf, source);

    expect(source.materials.map((material) => material.label)).toEqual(['Paint', undefined]);
  });
});

describe('processMaterial — texCoord', () => {
  it('puts each texture on the UV set its binding names, and a packed slot on the set of the binding that fills it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw: GltfFormat.Material = {
      name: 'SplitSheen',
      occlusionTexture: { index: 0, texCoord: 1 },
      emissiveTexture: { index: 0, texCoord: 1 },
      pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
      extensions: {
        KHR_materials_sheen: { sheenColorTexture: { index: 0 }, sheenRoughnessTexture: { index: 0, texCoord: 1 } },
      },
    };

    expect(uvSetsBySlot(processMaterial(raw, makeSource()))).toEqual({ emissive: 1, occlusion: 1 });
    expect(warn.mock.calls.flat().join(' ')).toMatch(/two sheen textures on material "SplitSheen" sample different/);

    warn.mockRestore();
  });

  it('samples a texture on texCoord 2 or more from UV0, with a warning naming the slot', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw: GltfFormat.Material = { name: 'ThirdSet', normalTexture: { index: 0, texCoord: 2 } };

    expect(uvSetsBySlot(processMaterial(raw, makeSource()))).toEqual({});
    expect(warn.mock.calls.flat().join(' ')).toMatch(/normal texture on material "ThirdSet" uses texCoord=2/);

    warn.mockRestore();
  });
});

describe('processMaterial — KHR_texture_transform on UV1', () => {
  it('takes uvTransform from a UV0 texture, leaving a UV1 texture untransformed, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw: GltfFormat.Material = {
      name: 'BakedOnUV1',
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0, texCoord: 1, extensions: { KHR_texture_transform: { scale: [2, 2] } } },
      },
      normalTexture: { index: 0, extensions: { KHR_texture_transform: { scale: [4, 4] } } },
    };

    const material = processMaterial(raw, makeSource());

    expect(material.uvTransform?.a).toBe(4);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/baseColor texture .*"BakedOnUV1"\) is ignored/);

    warn.mockRestore();
  });
});
