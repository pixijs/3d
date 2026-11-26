import { describe, expect, it } from 'vitest';

import type { GltfFormat } from '~/assets/loaders/gltf/GltfFormat';
import { processMeshes } from '~/assets/loaders/gltf/process/processMeshes';
import { Scene3DSource } from '~/assets/Scene3DSource';
import { getAttributeData } from '~/geometry/utils/getAttributeData';

const POSITIONS = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const GL_FLOAT = 5126;
const GL_UNSIGNED_SHORT = 5123;

async function loadTriangleWithUv1(uv1: Float32Array | Uint16Array, normalized?: boolean) {
  const bin = new Uint8Array(POSITIONS.byteLength + uv1.byteLength);
  bin.set(new Uint8Array(POSITIONS.buffer));
  bin.set(new Uint8Array(uv1.buffer), POSITIONS.byteLength);

  const gltfRaw: GltfFormat = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: POSITIONS.byteLength },
      { buffer: 0, byteOffset: POSITIONS.byteLength, byteLength: uv1.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: GL_FLOAT, type: 'VEC3', count: 3, min: [0, 0, 0], max: [1, 1, 0] },
      {
        bufferView: 1,
        componentType: uv1 instanceof Float32Array ? GL_FLOAT : GL_UNSIGNED_SHORT,
        normalized,
        type: 'VEC2',
        count: 3,
      },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_1: 1 } }] }],
  };

  const source = new Scene3DSource({});
  await processMeshes(gltfRaw, [bin.buffer], source);

  return source.geometries[0][0];
}

describe('glTF TEXCOORD_1', () => {
  it('loads as the geometry second UV set, aUV1', async () => {
    const geometry = await loadTriangleWithUv1(new Float32Array([0.25, 0.5, 0.75, 0.5, 0.25, 1]));

    expect(geometry.attributes.aUV1.format).toBe('float32x2');
    expect(Array.from(getAttributeData(geometry, 'aUV1', 2))).toEqual([0.25, 0.5, 0.75, 0.5, 0.25, 1]);
  });

  it('loads normalized 16-bit coordinates, as KHR_mesh_quantization allows, as unorm16x2 read from 0 to 1', async () => {
    const geometry = await loadTriangleWithUv1(new Uint16Array([0, 65535, 65535, 0, 0, 0]), true);

    expect(geometry.attributes.aUV1.format).toBe('unorm16x2');
    expect(Array.from(getAttributeData(geometry, 'aUV1', 2))).toEqual([0, 1, 1, 0, 0, 0]);
  });
});
