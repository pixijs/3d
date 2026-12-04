import { Loader } from 'pixi.js';
import type { ResolvedAsset } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { loadGlb } from '~/assets/loaders/gltf/loadGlb';
import type { Scene3DSource } from '~/assets/Scene3DSource';
import { Material3D } from '~/materials/pbr/Material3D';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { Model3D } from '~/scene/Model3D';

import { packGlb } from './gltfFixtures';

async function loadInstancedTriangles(): Promise<Scene3DSource> {
  const bin = new Uint8Array(96);

  new Float32Array(bin.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Float32Array(bin.buffer, 36, 9).set([-2, 0, 0, 0, 0, 0, 3, 0, 0]);
  new Int16Array(bin.buffer, 72, 12).set([0, 0, 0, 32767, 0, 0, 23170, 23170, 0, 0, 0, 32767]);

  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['EXT_mesh_gpu_instancing'],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 24 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5122, normalized: true, count: 3, type: 'VEC4' },
    ],
    materials: [{ name: 'Front' }, { name: 'Back' }],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION: 0 }, material: 0 },
          { attributes: { POSITION: 0 }, material: 1 },
        ],
      },
    ],
    nodes: [
      {
        name: 'triangles',
        mesh: 0,
        translation: [0, 1, 0],
        extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1, ROTATION: 2 } } },
      },
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  const url = URL.createObjectURL(packGlb(json, bin));

  try {
    return await loadGlb.load(url, {} as ResolvedAsset, new Loader());
  } finally {
    URL.revokeObjectURL(url);
  }
}

function batchOf(model: Model3D): BatchedMesh3D {
  return model.getChildByLabel('triangles')!.children[0] as BatchedMesh3D;
}

function slotMatrix(batch: BatchedMesh3D, slot: number): Float32Array {
  const { data, stride, offset } = batch.matrices;

  return data.subarray(offset + slot * stride, offset + slot * stride + 16);
}

describe('EXT_mesh_gpu_instancing', () => {
  it('draws each instance of each part as a slot of one BatchedMesh3D under the node', async () => {
    const batch = batchOf(new Model3D(await loadInstancedTriangles()));

    expect(batch).toBeInstanceOf(BatchedMesh3D);
    expect(batch.size, 'three instances of two parts').toBe(6);
    expect(Array.from(slotMatrix(batch, 2).subarray(12, 15)), 'first part, third instance').toEqual([3, 0, 0]);
    expect(Array.from(slotMatrix(batch, 5).subarray(12, 15)), 'second part, third instance').toEqual([3, 0, 0]);

    const [x, y] = slotMatrix(batch, 1);

    expect(x, 'the turn takes the X axis onto Y').toBeCloseTo(0, 4);
    expect(y, 'the turn takes the X axis onto Y').toBeCloseTo(1, 4);
  });

  it("measures the instances in the model's bounds, with the node's transform on top", async () => {
    const bounds = new Model3D(await loadInstancedTriangles()).getLocalBounds();

    expect(bounds.min.x).toBeCloseTo(-2);
    expect(bounds.max.x).toBeCloseTo(4);
    expect(bounds.min.y).toBeCloseTo(1);
    expect(bounds.max.y).toBeCloseTo(2);
  });

  it("switches one model's instances to the materials it's given, leaving other models on the source's", async () => {
    const source = await loadInstancedTriangles();
    const model = new Model3D(source);
    const other = new Model3D(source);

    model.materials = { Front: new Material3D({ label: 'Red' }) };

    const slots = batchOf(model).batch.items;
    const otherSlots = batchOf(other).batch.items;

    expect(slots.map((slot) => slot.material.label)).toEqual(['Red', 'Red', 'Red', 'Back', 'Back', 'Back']);
    expect(otherSlots.map((slot) => slot.material.label)).toEqual(['Front', 'Front', 'Front', 'Back', 'Back', 'Back']);
    expect(otherSlots[0].geometry, 'models share the source geometry').toBe(slots[0].geometry);
  });
});
