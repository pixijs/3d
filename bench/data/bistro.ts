/**
 * Amazon Lumberyard Bistro, the street corner in Paris that renderers are benchmarked on: 2,909 meshes of 551
 * geometries and 254 materials, 4.2 million triangles as placed, with BC7 textures.
 *
 * The scene is not in this repository and nothing here downloads it. To run a bench that loads it, fetch
 * https://github.com/zeux/niagara_bistro at commit 2bdb6a41 into a folder git ignores, and serve that folder on port
 * 5399 with CORS on:
 *
 *   npx http-server <folder> -a 127.0.0.1 -p 5399 --cors -c 86400
 *
 * Credit: "Amazon Lumberyard Bistro" by Amazon Lumberyard, 2017, from NVIDIA's Open Research Content Archive (ORCA),
 * https://developer.nvidia.com/orca/amazon-lumberyard-bistro, licensed CC BY 4.0,
 * https://creativecommons.org/licenses/by/4.0/. The glTF is https://github.com/zeux/niagara_bistro, a lightly edited
 * copy of NVIDIAGameWorks/rtxdi-assets, MIT License, Copyright (c) 2023 NVIDIA GameWorks.
 *
 * Changes made to it here, in memory, since the engine's loader doesn't take the file as it ships:
 * - Its materials are `KHR_materials_pbrSpecularGlossiness`, which the loader ignores. Each becomes a metal-rough
 *   one: the diffuse colour and map as the base colour, no metal, and a roughness from the glossiness factor. The
 *   specular and glossiness maps are not read.
 * - Its textures are DDS files named by `MSFT_texture_dds`, which the loader doesn't read. The file loads with one
 *   white texel in every slot, and the base colour, normal and emissive maps are read here and assigned after, with
 *   their mips above `MAX_TEXTURE_SIZE` left out.
 * - Its emissive factors go up to 100, where glTF stops at 1. Each one above 1 is split into a colour and a
 *   `KHR_materials_emissive_strength`, which the loader reads.
 * - Its sun, its camera and its eight animations are dropped: a bench lights the scene itself and holds it still.
 *   Its 96 point lights come back as `Bistro.lights` for a scene that wants them, and no bench does.
 */

import { Material3D, Matrix4, Mesh3D, Model3D, PointLight, Quaternion, Vector3 } from '@pixi/3d';
import type { BaseMaterial3D, Container3D, Geometry3D, Scene3DSource } from '@pixi/3d';
import { Assets, CompressedSource, Texture } from 'pixi.js';

/** Where the folder is served */
const ROOT = 'http://127.0.0.1:5399/';
/** The widest mip of a texture that is uploaded: the 52 maps of 4,096 texels a side lose their first */
const MAX_TEXTURE_SIZE = 2048;
/** Textures fetched at once */
const FETCHES = 8;
/** The roughness of a material whose glossiness came from a map this doesn't read */
const MAPPED_ROUGHNESS = 0.7;
/** One white texel, which every texture slot holds while the file loads */
const WHITE_TEXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
/** Bytes before a DX10 DDS file's first mip: the magic number, the header and the DX10 header */
const DDS_HEADER_BYTES = 148;
/** The DXGI formats of BC7, linear and sRGB */
const DXGI_BC7 = [98, 99];

export const BISTRO_CREDIT =
  'Amazon Lumberyard Bistro by Amazon Lumberyard (2017), Open Research Content Archive (ORCA), CC BY 4.0. ' +
  'glTF from zeux/niagara_bistro, MIT, Copyright (c) 2023 NVIDIA GameWorks. ' +
  'Changed: specular-glossiness materials read as metal-rough, textures capped at 2,048, lighting changed.';

/** The way the file's sun shines, and where its camera stands and looks, in metres */
export const BISTRO_SUN = { x: 0.2362, y: -0.9302, z: -0.2809 };
export const BISTRO_CAMERA = {
  position: { x: -26.43, y: 3.16, z: 11.17 },
  direction: { x: 0.958, y: -0.032, z: 0.286 },
};
/** A box round every mesh */
export const BISTRO_BOUNDS = { min: { x: -53, y: -5, z: -47 }, max: { x: 59, y: 28, z: 73 } };

/** One mesh of the scene, where the file puts it */
export interface BistroPart {
  geometry: Geometry3D;
  material: BaseMaterial3D;
  position: Vector3;
  quaternion: Quaternion;
  scale: Vector3;
  /** False for glass and blended decals, which only the mesh pipe's transparent and transmission passes draw */
  solid: boolean;
  triangles: number;
}

/** One of the file's point lights, where the file puts it */
export interface BistroLight {
  position: Vector3;
  color: number;
  /** Candela, as the file has it: a street lamp is 300 where the file's sun is 6,830 lux */
  intensity: number;
  /** Metres the light reaches */
  range: number;
}

export interface Bistro {
  parts: BistroPart[];
  lights: BistroLight[];
  /** Triangles as placed, and of those the ones in solid parts */
  triangles: number;
  solidTriangles: number;
  /** Milliseconds each step took: the file, its buffers and the textures together, the textures alone, the walk */
  timings: { file: number; textures: number; parts: number };
}

interface TextureInfo {
  index: number;
}

/** The parts of the glTF this reads or rewrites */
interface BistroJson {
  extensionsUsed?: string[];
  animations?: object[];
  cameras?: object[];
  nodes: { camera?: number }[];
  buffers: { uri: string }[];
  images: { uri: string }[];
  textures: { source?: number; extensions?: { MSFT_texture_dds: { source: number } } }[];
  materials: {
    normalTexture?: TextureInfo;
    emissiveTexture?: TextureInfo;
    emissiveFactor?: number[];
    pbrMetallicRoughness?: object;
    extensions?: {
      KHR_materials_emissive_strength?: { emissiveStrength: number };
      KHR_materials_pbrSpecularGlossiness?: {
        diffuseFactor?: number[];
        diffuseTexture?: TextureInfo;
        glossinessFactor?: number;
        specularGlossinessTexture?: TextureInfo;
      };
    };
  }[];
}

let loading: Promise<Bistro> | null = null;

/** Loads the scene once a page; every later call gets the same geometries, materials and textures */
export function loadBistro(): Promise<Bistro> {
  return (loading ??= load());
}

async function load(): Promise<Bistro> {
  const started = performance.now();
  const response = await fetch(`${ROOT}bistro.gltf`).catch(() => null);

  if (!response?.ok) throw new Error(`Bistro isn't served at ${ROOT}: see bench/data/bistro.ts for how to get it`);

  const json = (await response.json()) as BistroJson;
  const maps = rewrite(json);
  const url = URL.createObjectURL(new Blob([JSON.stringify(json)], { type: 'model/gltf+json' }));
  const textureTime = { ms: 0 };
  const [source, textures] = await Promise.all([
    Assets.load<Scene3DSource>({ src: url, parser: 'gltf' }).finally(() => URL.revokeObjectURL(url)),
    loadTextures(
      new Set(maps.flatMap((map) => [map.baseColor, map.normal, map.emissive]).filter((uri) => uri !== undefined)),
      textureTime,
    ),
  ]);
  const loaded = performance.now();

  maps.forEach((map, index) => {
    const material = source.materials[index];

    if (!(material instanceof Material3D)) return;
    if (map.baseColor) material.textures.baseColor = textures.get(map.baseColor)!;
    if (map.normal) material.textures.normal = textures.get(map.normal)!;
    if (map.emissive) material.emissive!.texture = textures.get(map.emissive)!;
  });

  const { parts, lights } = walk(source);
  const done = performance.now();
  let triangles = 0;
  let solidTriangles = 0;

  for (const part of parts) {
    triangles += part.triangles;
    if (part.solid) solidTriangles += part.triangles;
  }

  return {
    parts,
    lights,
    triangles,
    solidTriangles,
    timings: { file: loaded - started, textures: textureTime.ms, parts: done - loaded },
  };
}

/** Rewrites the file as the header says, and returns each material's maps as DDS addresses */
function rewrite(json: BistroJson): { baseColor?: string; normal?: string; emissive?: string }[] {
  const dds = (info: TextureInfo | undefined) =>
    info ? ROOT + json.images[json.textures[info.index].extensions!.MSFT_texture_dds.source].uri : undefined;
  const maps = json.materials.map((material) => {
    const gloss = material.extensions?.KHR_materials_pbrSpecularGlossiness;

    if (gloss) {
      material.pbrMetallicRoughness = {
        baseColorFactor: gloss.diffuseFactor,
        baseColorTexture: gloss.diffuseTexture,
        metallicFactor: 0,
        roughnessFactor: gloss.specularGlossinessTexture ? MAPPED_ROUGHNESS : 1 - (gloss.glossinessFactor ?? 1),
      };
      delete material.extensions!.KHR_materials_pbrSpecularGlossiness;
    }

    const strength = Math.max(...(material.emissiveFactor ?? [0]));

    if (strength > 1) {
      material.emissiveFactor = material.emissiveFactor!.map((channel) => channel / strength);
      (material.extensions ??= {}).KHR_materials_emissive_strength = { emissiveStrength: strength };
    }

    return {
      baseColor: dds(gloss?.diffuseTexture),
      normal: dds(material.normalTexture),
      emissive: dds(material.emissiveTexture),
    };
  });

  json.images = [{ uri: WHITE_TEXEL }];
  json.textures = json.textures.map(() => ({ source: 0 }));
  json.buffers.forEach((buffer) => (buffer.uri = ROOT + buffer.uri));
  json.extensionsUsed = ['KHR_materials_transmission', 'KHR_materials_emissive_strength', 'KHR_lights_punctual'];
  delete json.animations;
  delete json.cameras;
  for (const node of json.nodes) delete node.camera;

  return maps;
}

/** Reads each BC7 texture, a few at a time, and keeps the mips no wider than `MAX_TEXTURE_SIZE` */
async function loadTextures(uris: Set<string>, time: { ms: number }): Promise<Map<string, Texture>> {
  const started = performance.now();
  const textures = new Map<string, Texture>();
  const queue = [...uris];
  const next = async (): Promise<void> => {
    for (let uri = queue.pop(); uri; uri = queue.pop()) {
      textures.set(uri, readDds(await (await fetch(uri)).arrayBuffer(), uri));
    }
  };

  await Promise.all(Array.from({ length: FETCHES }, next));
  time.ms = performance.now() - started;

  return textures;
}

/**
 * A texture from a BC7 DDS file with a DX10 header, its mips as the file holds them, largest first. An sRGB file
 * is uploaded as a linear format with the same bytes, since the engine's materials decode a colour map themselves
 */
function readDds(file: ArrayBuffer, uri: string): Texture {
  const header = new Uint32Array(file, 0, DDS_HEADER_BYTES / 4);

  if (header[0] !== 0x20534444 || header[21] !== 0x30315844 || !DXGI_BC7.includes(header[32])) {
    throw new Error(`${uri}: expected a BC7 DDS file with a DX10 header`);
  }

  const levels: Uint8Array[] = [];
  let width = header[4];
  let height = header[3];
  let offset = DDS_HEADER_BYTES;
  let first = -1;

  for (let level = 0; level < Math.max(header[7], 1); level++) {
    const bytes = Math.ceil(width / 4) * Math.ceil(height / 4) * 16;

    if (Math.max(width, height) <= MAX_TEXTURE_SIZE) {
      if (first < 0) first = level;
      levels.push(new Uint8Array(file, offset, bytes));
    }
    offset += bytes;
    if (level + 1 < header[7]) {
      width = Math.max(width >> 1, 1);
      height = Math.max(height >> 1, 1);
    }
  }

  const source = new CompressedSource({
    format: 'bc7-rgba-unorm',
    width: Math.max(header[4] >> first, 1),
    height: Math.max(header[3] >> first, 1),
    resource: levels,
    alphaMode: 'no-premultiply-alpha',
    addressMode: 'repeat',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    label: uri.slice(ROOT.length),
  });

  return new Texture({ source });
}

/** Every mesh and point light of a model made from the file, with where the model's nodes put it */
function walk(source: Scene3DSource): { parts: BistroPart[]; lights: BistroLight[] } {
  const model = new Model3D({ source, autoUpdate: false });
  const parts: BistroPart[] = [];
  const lights: BistroLight[] = [];
  const world = new Matrix4();
  const visit = (node: Container3D): void => {
    if (node instanceof PointLight) {
      const position = new Vector3();

      node.getGlobalTransform(world).decompose(position, new Quaternion(), new Vector3());
      lights.push({ position, color: node.color.toNumber(), intensity: node.intensity, range: node.range });
    }
    if (node instanceof Mesh3D) {
      const part = {
        geometry: node.geometry,
        material: node.material,
        position: new Vector3(),
        quaternion: new Quaternion(),
        scale: new Vector3(),
        solid:
          node.material.alphaMode !== 'blend' && !(node.material instanceof Material3D && node.material.transmission),
        triangles: node.geometry.indexBuffer.data.length / 3,
      };

      node.getGlobalTransform(world).decompose(part.position, part.quaternion, part.scale);
      parts.push(part);
    }
    for (const child of node.children) visit(child);
  };

  visit(model);
  model.destroy();

  return { parts, lights };
}
