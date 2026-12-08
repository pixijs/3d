import { Matrix, warn } from 'pixi.js';

import { linearToSrgb } from '../../../../materials/BaseMaterial3D';
import type { BaseMaterial3D, BaseMaterial3DOptions, TextureInput } from '../../../../materials/BaseMaterial3D';
import { FlatMaterial } from '../../../../materials/flat/FlatMaterial';
import { Material3D } from '../../../../materials/pbr/Material3D';
import type {
  AnisotropyOptions,
  ClearcoatOptions,
  IridescenceOptions,
  Material3DOptions,
  SheenOptions,
  SpecularOptions,
  TransmissionOptions,
} from '../../../../materials/pbr/Material3D';
import type { EmissiveOptions } from '../../../../materials/utils/emissiveProps';
import { warnOnce } from '../../../../utils/warnOnce';
import type { Scene3DSource } from '../../../Scene3DSource';
import type { GltfFormat } from '../GltfFormat';

/**
 * A material has one UV transform, for the textures on UV0, so this takes the first on a UV0 texture that
 * `processPbrMaterial` sets; keep this list in step with it
 */
function extractUvTransform(rawMaterial: GltfFormat.Material): GltfFormat.KHRTextureTransform | undefined {
  const pbr = rawMaterial.pbrMetallicRoughness;
  const ext = rawMaterial.extensions;
  const candidates = [
    pbr?.baseColorTexture,
    pbr?.metallicRoughnessTexture,
    rawMaterial.normalTexture,
    rawMaterial.occlusionTexture,
    rawMaterial.emissiveTexture,
    ext?.KHR_materials_transmission?.transmissionTexture,
    ext?.KHR_materials_volume?.thicknessTexture,
    ext?.KHR_materials_clearcoat?.clearcoatTexture,
    ext?.KHR_materials_clearcoat?.clearcoatRoughnessTexture,
    ext?.KHR_materials_clearcoat?.clearcoatNormalTexture,
    ext?.KHR_materials_sheen?.sheenColorTexture,
    ext?.KHR_materials_sheen?.sheenRoughnessTexture,
    ext?.KHR_materials_specular?.specularTexture,
    ext?.KHR_materials_specular?.specularColorTexture,
    ext?.KHR_materials_iridescence?.iridescenceTexture,
    ext?.KHR_materials_iridescence?.iridescenceThicknessTexture,
    ext?.KHR_materials_anisotropy?.anisotropyTexture,
  ];
  for (const info of candidates) {
    const ktt = info?.extensions?.KHR_texture_transform;
    if (ktt && (info.texCoord ?? 0) === 0) return ktt;
  }
  return undefined;
}

function warnUnsupportedTexCoord(slot: string, info: GltfFormat.TextureInfo, materialName: string): void {
  const bindingTexCoord = info.texCoord ?? 0;
  if (bindingTexCoord > 1) {
    warnOnce(
      `pixijs-3d-texcoord:${slot}:${bindingTexCoord}`,
      `[@pixi/3d] The ${slot} texture on material "${materialName}" uses texCoord=${bindingTexCoord}; ` +
        `materials sample UV sets 0 and 1 only, so it samples UV0 (may apply to other materials in this asset).`,
    );
  }

  const ktt = info.extensions?.KHR_texture_transform;
  if (bindingTexCoord === 1 && (ktt?.offset || ktt?.rotation || ktt?.scale)) {
    warnOnce(
      `pixijs-3d-uv1-transform:${slot}`,
      `[@pixi/3d] KHR_texture_transform on the ${slot} texture (material "${materialName}") is ignored, as ` +
        `that texture samples UV1 and a material's uvTransform moves UV0 only. If gltfpack packed the file, ` +
        `pack the original again with -vtf, which keeps texture coordinates as floats.`,
    );
  }

  const transformTexCoord = ktt?.texCoord;
  if (transformTexCoord !== undefined && transformTexCoord !== bindingTexCoord) {
    warnOnce(
      `pixijs-3d-transform-texcoord:${slot}:${transformTexCoord}`,
      `[@pixi/3d] KHR_texture_transform on the ${slot} texture (material "${materialName}") overrides ` +
        `texCoord (binding=${bindingTexCoord}, transform=${transformTexCoord}); per-binding ` +
        `texCoord overrides are not supported and the binding's texCoord will be used instead.`,
    );
  }
}

/** `Material3D` fills a packed slot from `used` when the group has both, so `ignored`'s UV set is lost */
function warnPackedUvSets(
  slot: string,
  used: GltfFormat.TextureInfo | undefined,
  ignored: GltfFormat.TextureInfo | undefined,
  materialName: string,
): void {
  const usedSet = used?.texCoord ?? 0;
  const ignoredSet = ignored?.texCoord ?? 0;
  if (!used || !ignored || usedSet === ignoredSet) return;

  warnOnce(
    `pixijs-3d-packed-uv-set:${slot}`,
    `[@pixi/3d] The two ${slot} textures on material "${materialName}" sample different UV sets ` +
      `(texCoord ${usedSet} and ${ignoredSet}); they share one slot, so both sample texCoord ${usedSet} ` +
      `(may apply to other materials in this asset).`,
  );
}

function textureInput(
  source: Scene3DSource,
  info: GltfFormat.TextureInfo,
  slot: string,
  materialName: string,
): TextureInput {
  warnUnsupportedTexCoord(slot, info, materialName);

  const texture = source.textures[info.index];
  return info.texCoord === 1 ? { texture, uvSet: 1 } : texture;
}

/**
 * The `KHR_texture_transform` matrix in the form `BaseMaterial3D.uvTransform` documents. It rotates as
 * the Khronos sample renderer does, the opposite of the GLSL in the extension's README
 */
function buildUvTransformMatrix(ktt: GltfFormat.KHRTextureTransform): Matrix {
  const [ox, oy] = ktt.offset ?? [0, 0];
  const [sx, sy] = ktt.scale ?? [1, 1];
  const rot = ktt.rotation ?? 0;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  return new Matrix(sx * cos, sx * sin, -sy * sin, sy * cos, ox, oy);
}

function gltfAlphaMode(rawMaterial: GltfFormat.Material): BaseMaterial3DOptions['alphaMode'] {
  return rawMaterial.alphaMode === 'BLEND' ? 'blend' : rawMaterial.alphaMode === 'MASK' ? 'mask' : 'opaque';
}

/**
 * Encodes glTF's linear colours to the sRGB that material and light colours decode, as floats, so
 * nothing rounds to 8 bits
 * @internal
 */
export function linearRgbToSrgb(rgb: number[]): [number, number, number] {
  return [linearToSrgb(rgb[0]), linearToSrgb(rgb[1]), linearToSrgb(rgb[2])];
}

function processUnlitMaterial(rawMaterial: GltfFormat.Material, source: Scene3DSource): FlatMaterial {
  const options: BaseMaterial3DOptions = {
    alphaMode: gltfAlphaMode(rawMaterial),
    alphaCutoff: rawMaterial.alphaCutoff,
    doubleSided: rawMaterial.doubleSided ?? false,
    vertexColors: true,
  };

  const pbr = rawMaterial.pbrMetallicRoughness;
  if (pbr?.baseColorFactor !== undefined) {
    options.baseColor = linearRgbToSrgb(pbr.baseColorFactor);
    options.alpha = pbr.baseColorFactor[3];
  }
  if (pbr?.baseColorTexture !== undefined) {
    options.baseColorTexture = textureInput(source, pbr.baseColorTexture, 'baseColor', rawMaterial.name ?? '<unnamed>');
  }

  const ktt = pbr?.baseColorTexture?.extensions?.KHR_texture_transform;
  if (ktt && (pbr?.baseColorTexture?.texCoord ?? 0) === 0) options.uvTransform = buildUvTransformMatrix(ktt);

  return new FlatMaterial(options);
}

/**
 * Passes every glTF default explicitly, as `Material3D`'s differ: metallic 0, and an extension group
 * switching on at factor 1
 */
function processPbrMaterial(rawMaterial: GltfFormat.Material, source: Scene3DSource): Material3D {
  const name = rawMaterial.name ?? '<unnamed>';
  const options: Partial<Material3DOptions> = {
    alphaMode: gltfAlphaMode(rawMaterial),
    alphaCutoff: rawMaterial.alphaCutoff,
    doubleSided: rawMaterial.doubleSided ?? false,
    metallic: 1,
    roughness: 1,
    vertexColors: true,
  };

  if (rawMaterial.normalTexture !== undefined) {
    options.normalTexture = textureInput(source, rawMaterial.normalTexture, 'normal', name);
    if (rawMaterial.normalTexture.scale !== undefined) {
      options.normalScale = rawMaterial.normalTexture.scale;
    }
  }

  if (rawMaterial.emissiveFactor || rawMaterial.emissiveTexture) {
    const emissive: EmissiveOptions = {
      color: linearRgbToSrgb(rawMaterial.emissiveFactor ?? [0, 0, 0]),
      strength: rawMaterial.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1,
    };
    if (rawMaterial.emissiveTexture) {
      emissive.texture = textureInput(source, rawMaterial.emissiveTexture, 'emissive', name);
    }
    options.emissive = emissive;
  }

  if (rawMaterial.occlusionTexture) {
    options.occlusionTexture = textureInput(source, rawMaterial.occlusionTexture, 'occlusion', name);
    if (rawMaterial.occlusionTexture.strength !== undefined) {
      options.occlusionStrength = rawMaterial.occlusionTexture.strength;
    }
  }

  if (rawMaterial.pbrMetallicRoughness) {
    const pbr = rawMaterial.pbrMetallicRoughness;

    if (pbr.baseColorFactor !== undefined) {
      options.baseColor = linearRgbToSrgb(pbr.baseColorFactor);
      options.alpha = pbr.baseColorFactor[3];
    }
    if (pbr.metallicFactor !== undefined) options.metallic = pbr.metallicFactor;
    if (pbr.roughnessFactor !== undefined) options.roughness = pbr.roughnessFactor;

    if (pbr.baseColorTexture !== undefined) {
      options.baseColorTexture = textureInput(source, pbr.baseColorTexture, 'baseColor', name);
    }

    if (pbr.metallicRoughnessTexture !== undefined)
      options.metallicRoughnessTexture = textureInput(source, pbr.metallicRoughnessTexture, 'metallicRoughness', name);
  }

  const ktt = extractUvTransform(rawMaterial);
  if (ktt) options.uvTransform = buildUvTransformMatrix(ktt);

  const transmissionExt = rawMaterial.extensions?.KHR_materials_transmission;
  if (transmissionExt) {
    const transmission: TransmissionOptions = { factor: transmissionExt.transmissionFactor ?? 0 };
    if (transmissionExt.transmissionTexture) {
      transmission.texture = textureInput(source, transmissionExt.transmissionTexture, 'transmission', name);
    }

    const volume = rawMaterial.extensions?.KHR_materials_volume;
    if (volume) {
      transmission.thickness = volume.thicknessFactor ?? 0;
      transmission.attenuationDistance = volume.attenuationDistance ?? Infinity;
      transmission.attenuationColor = linearRgbToSrgb(volume.attenuationColor ?? [1, 1, 1]);
      if (volume.thicknessTexture) {
        transmission.thicknessTexture = textureInput(source, volume.thicknessTexture, 'thickness', name);
      }
    }

    options.transmission = transmission;

    const hasTransmission = (transmission.factor ?? 0) > 0 || transmission.texture !== undefined;
    if (hasTransmission && options.alphaMode !== 'opaque') {
      warn(
        `[@pixi/3d] Material "${name}" combines KHR_materials_transmission ` +
          `with alphaMode="${rawMaterial.alphaMode ?? 'OPAQUE'}"; the glTF spec leaves this undefined. ` +
          `Coercing alphaMode to OPAQUE so the transmission pass handles transparency.`,
      );
      options.alphaMode = 'opaque';
    }
  }

  const iorExt = rawMaterial.extensions?.KHR_materials_ior;
  if (iorExt) {
    options.ior = iorExt.ior ?? 1.5;
  }

  const iridescence = rawMaterial.extensions?.KHR_materials_iridescence;
  if (iridescence) {
    const irid: IridescenceOptions = {
      factor: iridescence.iridescenceFactor ?? 0,
      ior: iridescence.iridescenceIor ?? 1.3,
      thicknessMinimum: iridescence.iridescenceThicknessMinimum ?? 100,
      thicknessMaximum: iridescence.iridescenceThicknessMaximum ?? 400,
    };
    const factorIdx = iridescence.iridescenceTexture?.index;
    const thickIdx = iridescence.iridescenceThicknessTexture?.index;
    warnPackedUvSets('iridescence', iridescence.iridescenceTexture, iridescence.iridescenceThicknessTexture, name);
    if (iridescence.iridescenceTexture) {
      irid.texture = textureInput(source, iridescence.iridescenceTexture, 'iridescence', name);
    }
    if (iridescence.iridescenceThicknessTexture) {
      irid.thicknessTexture = textureInput(source, iridescence.iridescenceThicknessTexture, 'iridescence', name);
    }
    options.iridescence = irid;
    if (factorIdx !== undefined && thickIdx !== undefined && factorIdx !== thickIdx) {
      warn(
        `[@pixi/3d] KHR_materials_iridescence on material "${name}" references ` +
          `two different textures for iridescenceTexture (R=factor) and iridescenceThicknessTexture ` +
          `(G=thickness); PixiJS 3D packs both into one slot (R+G). The factor texture will be used and ` +
          `iridescence thickness will be sampled from its G channel. Repack into a single image with ` +
          `factor in R and thickness in G for the intended look.`,
      );
    }
  }

  const clearcoat = rawMaterial.extensions?.KHR_materials_clearcoat;
  if (clearcoat) {
    const cc: ClearcoatOptions = {
      factor: clearcoat.clearcoatFactor ?? 0,
      roughness: clearcoat.clearcoatRoughnessFactor ?? 0,
    };
    if (clearcoat.clearcoatTexture) {
      cc.texture = textureInput(source, clearcoat.clearcoatTexture, 'clearcoat', name);
    }
    if (clearcoat.clearcoatRoughnessTexture) {
      cc.roughnessTexture = textureInput(source, clearcoat.clearcoatRoughnessTexture, 'clearcoatRoughness', name);
    }
    if (clearcoat.clearcoatNormalTexture) {
      cc.normalTexture = textureInput(source, clearcoat.clearcoatNormalTexture, 'clearcoatNormal', name);
      if (clearcoat.clearcoatNormalTexture.scale !== undefined) {
        cc.normalScale = clearcoat.clearcoatNormalTexture.scale;
      }
    }
    options.clearcoat = cc;
  }

  const sheen = rawMaterial.extensions?.KHR_materials_sheen;
  if (sheen) {
    const sh: SheenOptions = {
      color: linearRgbToSrgb(sheen.sheenColorFactor ?? [0, 0, 0]),
      roughness: sheen.sheenRoughnessFactor ?? 0,
    };
    const colorIdx = sheen.sheenColorTexture?.index;
    const roughIdx = sheen.sheenRoughnessTexture?.index;
    warnPackedUvSets('sheen', sheen.sheenColorTexture, sheen.sheenRoughnessTexture, name);
    if (sheen.sheenColorTexture) sh.texture = textureInput(source, sheen.sheenColorTexture, 'sheen', name);
    if (sheen.sheenRoughnessTexture) {
      sh.roughnessTexture = textureInput(source, sheen.sheenRoughnessTexture, 'sheen', name);
    }
    options.sheen = sh;
    if (colorIdx !== undefined && roughIdx !== undefined && colorIdx !== roughIdx) {
      warn(
        `[@pixi/3d] KHR_materials_sheen on material "${name}" references two ` +
          `different textures for sheenColor and sheenRoughness; PixiJS 3D packs both into one slot (RGB+A). ` +
          `The colour texture will be used and sheen roughness will be sampled from its alpha channel ` +
          `(usually 1.0 on an sRGB colour texture, effectively giving factor-only roughness). Repack into ` +
          `a single RGBA image with roughness in alpha for the intended look.`,
      );
    }
  }

  const specular = rawMaterial.extensions?.KHR_materials_specular;
  if (specular) {
    const spec: SpecularOptions = {
      factor: specular.specularFactor ?? 1,
      color: linearRgbToSrgb(specular.specularColorFactor ?? [1, 1, 1]),
    };
    const colorIdx = specular.specularColorTexture?.index;
    const factorIdx = specular.specularTexture?.index;
    warnPackedUvSets('specular', specular.specularColorTexture, specular.specularTexture, name);
    if (specular.specularColorTexture) {
      spec.colorTexture = textureInput(source, specular.specularColorTexture, 'specular', name);
    }
    if (specular.specularTexture) spec.texture = textureInput(source, specular.specularTexture, 'specular', name);
    options.specular = spec;
    if (colorIdx !== undefined && factorIdx !== undefined && colorIdx !== factorIdx) {
      warn(
        `[@pixi/3d] KHR_materials_specular on material "${name}" references two ` +
          `different textures for specularColor (RGB) and specular (A); PixiJS 3D packs both into one slot ` +
          `(RGB+A). The colour texture will be used and specular factor will be sampled from its alpha ` +
          `channel (usually 1.0 on an sRGB colour texture, effectively giving factor-only strength). ` +
          `Repack into a single RGBA image with factor in alpha for the intended look.`,
      );
    }
  }

  const anisotropy = rawMaterial.extensions?.KHR_materials_anisotropy;
  if (anisotropy) {
    const aniso: AnisotropyOptions = {
      strength: anisotropy.anisotropyStrength ?? 0,
      rotation: anisotropy.anisotropyRotation ?? 0,
    };
    if (anisotropy.anisotropyTexture) {
      aniso.texture = textureInput(source, anisotropy.anisotropyTexture, 'anisotropy', name);
    }
    options.anisotropy = aniso;
  }

  return new Material3D(options);
}

/** @internal */
export function processMaterial(rawMaterial: GltfFormat.Material, source: Scene3DSource): BaseMaterial3D {
  if (rawMaterial.extensions?.KHR_materials_unlit) {
    return processUnlitMaterial(rawMaterial, source);
  }
  return processPbrMaterial(rawMaterial, source);
}

/**
 * Adds the glTF default material after the file's own, at the index `processNodes` gives a
 * primitive with none
 * @internal
 */
export function processMaterials(gltfRaw: GltfFormat, source: Scene3DSource): void {
  const rawMaterials = gltfRaw.materials ?? [];

  rawMaterials.forEach((rawMaterial, index) => {
    const material = processMaterial(rawMaterial, source);

    material.label = rawMaterial.name;
    source.materials[index] = material;

    if (rawMaterial.name) {
      source.material[rawMaterial.name] = material;
    }
  });

  if (gltfRaw.meshes?.some((mesh) => mesh.primitives.some((p) => p.material === undefined))) {
    source.materials[rawMaterials.length] = new Material3D({ metallic: 1, roughness: 1 });
  }
}
