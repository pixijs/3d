import { getApp, renderFrame } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { GltfFormat } from '~/assets/loaders/gltf/GltfFormat';
import { parseGltf } from '~/assets/loaders/gltf/parseGltf';
import { Scene3DSource } from '~/assets/Scene3DSource';
import { OutlinePass } from '~/extras/post-processing/passes/OutlinePass';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import type { BaseMaterial3D } from '~/materials/BaseMaterial3D';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Material3D } from '~/materials/pbr/Material3D';
import { Matrix4 } from '~/math/matrix/Matrix4';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { Container3D } from '~/scene/Container3D';
import { Model3D } from '~/scene/Model3D';
import { View3D } from '~/scene/View3D';

function loadInstancedTriangles(
  attributes: Record<string, number> = { TRANSLATION: 1, ROTATION: 2 },
): Promise<Scene3DSource> {
  const bin = new Uint8Array(96);

  new Float32Array(bin.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Float32Array(bin.buffer, 36, 9).set([-2, 0, 0, 0, 0, 0, 3, 0, 0]);
  new Int16Array(bin.buffer, 72, 12).set([0, 0, 0, 32767, 0, 0, 23170, 23170, 0, 0, 0, 32767]);

  const json: GltfFormat = {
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
        extensions: { EXT_mesh_gpu_instancing: { attributes } },
      },
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };

  return parseGltf(json, [bin.buffer]);
}

function instancedSpheres(material: BaseMaterial3D): Scene3DSource {
  const instances = new Float32Array(32);

  instances.set(new Matrix4().makeTranslation(-1.2, 0, 0).elements, 0);
  instances.set(new Matrix4().makeTranslation(1.2, 0, 0).elements, 16);

  const source = new Scene3DSource({
    scenes: [{ children: [0] }],
    nodes: [{ label: 'spheres', children: [], geometry: 0, materials: [0], instances }],
  });

  source.geometries[0] = [new SphereGeometry({ radius: 0.6 })];
  source.materials[0] = material;

  return source;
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

  it('draws the mesh once, in place, when the file gives the copies no transforms', async () => {
    const model = new Model3D(await loadInstancedTriangles({ _ID: 1 }));
    const bounds = model.getLocalBounds();

    expect(model.getChildrenByLabel(/./, true).some((node) => node instanceof BatchedMesh3D)).toBe(false);
    expect([bounds.min.x, bounds.max.x, bounds.min.y, bounds.max.y]).toEqual([0, 1, 1, 2]);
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

  for (const preference of ['webgpu', 'webgl'] as const) {
    it(`outlines the copies when their material joins the outline pass (${preference})`, async () => {
      const app = await getApp<Renderer>({
        id: `instancing-outline-${preference}`,
        appOptions: { preference, width: 128, height: 128, backgroundColor: 0xffffff },
      });

      try {
        expect(app.renderer.name).toBe(preference);

        const view3d = new View3D({
          width: 128,
          height: 128,
          passes: [new OutlinePass({ width: 0.15, color: 0xff00ff })],
        });

        view3d.camera.position.set(0, 0, 6);
        app.stage.addChild(view3d);
        view3d.root.addChild(
          new Model3D(instancedSpheres(new FlatMaterial({ baseColor: 0x3366ff, passes: { outline: true } }))),
        );

        const pixels = await renderFrame(app);
        let outline = 0;

        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] > 200 && pixels[i + 1] < 60 && pixels[i + 2] > 200) outline++;
        }

        expect(outline, 'magenta outline pixels around the two copies').toBeGreaterThan(0);
      } finally {
        app.destroy();
      }
    });
  }

  it('destroys the batch of an instanced node, without `children`', async () => {
    const model = new Model3D(await loadInstancedTriangles());
    const batch = batchOf(model);

    model.destroy();

    expect(batch.destroyed).toBe(true);
  });

  it('keeps the batch of an instanced node moved out of the model first', async () => {
    const model = new Model3D(await loadInstancedTriangles());
    const node = model.getChildByLabel('triangles')!;

    new Container3D().addChild(node);
    model.destroy();

    expect(node.children[0].destroyed).toBe(false);
  });

  it('destroys the materials the copies draw with, given `children` and `material`', async () => {
    const source = await loadInstancedTriangles();

    new Model3D(source).destroy({ children: true, material: true });

    expect(source.materials.map((material) => material.destroyed)).toEqual([true, true]);
  });
});
