import { getApp, renderFrame } from '@test-utils';
import type { Renderer, TypedArray } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import type { GltfFormat } from '~/assets/loaders/gltf/GltfFormat';
import { parseGltf } from '~/assets/loaders/gltf/parseGltf';
import type { Scene3DSource } from '~/assets/Scene3DSource';
import { DirectionalLight } from '~/scene/lights/DirectionalLight';
import { Model3D } from '~/scene/Model3D';
import { View3D } from '~/scene/View3D';

const FLOAT = 5126;
const SHORT = 5122;
const BYTE = 5120;
const SIZE = 64;

interface Deltas {
  data: TypedArray;
  componentType: number;
  normalized?: boolean;
}

function loadTriangleMorphedAtItsTop(positions: Deltas, normals: Deltas, weight = 1): Promise<Scene3DSource> {
  const chunks = [
    new Float32Array([-1, -1, 0, 1, -1, 0, 0, 0, 0]),
    new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    positions.data,
    normals.data,
  ];
  const bin = new Uint8Array(256);
  const bufferViews = chunks.map((chunk, i) => {
    bin.set(new Uint8Array(chunk.buffer), i * 64);
    return { buffer: 0, byteOffset: i * 64, byteLength: chunk.byteLength, byteStride: chunk.byteLength / 3 };
  });
  const accessor = (bufferView: number, { componentType, normalized }: Omit<Deltas, 'data'>): GltfFormat.Accessor => ({
    bufferView,
    componentType,
    normalized,
    count: 3,
    type: 'VEC3',
  });

  const json: GltfFormat = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_mesh_quantization'],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews,
    accessors: [
      { ...accessor(0, { componentType: FLOAT }), min: [-1, -1, 0], max: [1, 0, 0] },
      accessor(1, { componentType: FLOAT }),
      accessor(2, positions),
      accessor(3, normals),
    ],
    materials: [{ pbrMetallicRoughness: { metallicFactor: 0 } }],
    meshes: [
      {
        weights: [weight],
        primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, material: 0, targets: [{ POSITION: 2, NORMAL: 3 }] }],
      },
    ],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };

  return parseGltf(json, [bin.buffer]);
}

const FLOAT_POSITIONS: Deltas = { data: new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, 0]), componentType: FLOAT };
const FLOAT_NORMALS: Deltas = { data: new Float32Array([0, 0, 0, 0, 0, 0, 1, 0, -1]), componentType: FLOAT };
const SHORT_NORMALS: Deltas = {
  data: new Int16Array([0, 0, 0, 0, 0, 0, 0, 0, 32767, 0, -32767, 0]),
  componentType: SHORT,
  normalized: true,
};
const BYTE_NORMALS: Deltas = {
  data: new Int8Array([0, 0, 0, 0, 0, 0, 0, 0, 127, 0, -127, 0]),
  componentType: BYTE,
  normalized: true,
};

const INTEGER_DELTAS: [string, Deltas, Deltas][] = [
  [
    'normalized shorts',
    { data: new Int16Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 32767, 0, 0]), componentType: SHORT, normalized: true },
    SHORT_NORMALS,
  ],
  [
    'normalized bytes',
    { data: new Int8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 127, 0, 0]), componentType: BYTE, normalized: true },
    BYTE_NORMALS,
  ],
  [
    'shorts that hold whole units',
    { data: new Int16Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]), componentType: SHORT },
    SHORT_NORMALS,
  ],
  [
    'bytes that hold whole units',
    { data: new Int8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]), componentType: BYTE },
    BYTE_NORMALS,
  ],
];

describe('KHR_mesh_quantization morph targets', () => {
  for (const preference of ['webgpu', 'webgl'] as const) {
    it(`draw the same shape and shading from integer deltas as from floats (${preference})`, async () => {
      const app = await getApp<Renderer>({
        id: `morph-quantization-${preference}`,
        appOptions: { preference, width: SIZE, height: SIZE },
      });

      try {
        expect(app.renderer.name).toBe(preference);

        const view3d = new View3D({ width: SIZE, height: SIZE });
        view3d.camera.position.set(0, 0, 3);
        view3d.root.addChild(new DirectionalLight({ intensity: 3 }));
        app.stage.addChild(view3d);

        const draw = async (source: Scene3DSource): Promise<Uint8ClampedArray> => {
          const model = view3d.root.addChild(new Model3D(source));
          const pixels = await renderFrame(app);
          model.destroy();
          return pixels;
        };

        const base = await draw(await loadTriangleMorphedAtItsTop(FLOAT_POSITIONS, FLOAT_NORMALS, 0));
        const morphed = await draw(await loadTriangleMorphedAtItsTop(FLOAT_POSITIONS, FLOAT_NORMALS));
        const flatShaded = await draw(
          await loadTriangleMorphedAtItsTop(FLOAT_POSITIONS, { data: new Float32Array(9), componentType: FLOAT }),
        );

        expect(morphed, 'the position deltas show').not.toEqual(base);
        expect(morphed, 'the normal deltas show').not.toEqual(flatShaded);

        for (const [name, positions, normals] of INTEGER_DELTAS) {
          expect(await draw(await loadTriangleMorphedAtItsTop(positions, normals)), name).toEqual(morphed);
        }
      } finally {
        app.destroy();
      }
    });
  }
});
