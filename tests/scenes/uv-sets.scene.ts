import type { TestScene } from '@test-utils';
import { Texture } from 'pixi.js';

import { Geometry3D } from '~/geometry/Geometry3D';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Material3D } from '~/materials/pbr/Material3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const POSITIONS = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);
const INDICES = new Uint16Array([0, 1, 2, 0, 2, 3]);
const UVS = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
const UVS_TURNED = new Float32Array([1, 1, 1, 0, 0, 0, 0, 1]);

function quadrantTexture(): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2;
  const context = canvas.getContext('2d')!;
  const colours = ['#e23', '#2b4', '#26e', '#fd2'];
  colours.forEach((colour, i) => {
    context.fillStyle = colour;
    context.fillRect(i % 2, Math.floor(i / 2), 1, 1);
  });

  const texture = Texture.from(canvas);
  texture.source.scaleMode = 'nearest';
  return texture;
}

export const scene: TestScene = {
  app: { backgroundColor: 0x202020 },
  create: async (app) => {
    const view3d = new View3D({ width: app.screen.width, height: app.screen.height });
    app.stage.addChild(view3d);
    view3d.camera.position.set(0, 0, 4.5);

    const texture = quadrantTexture();
    const plain = new Geometry3D({ positions: POSITIONS, uvs: UVS, indices: INDICES });
    const twoSets = new Geometry3D({ positions: POSITIONS, uvs: UVS, uvs1: UVS_TURNED, indices: INDICES });
    const onSet1 = new FlatMaterial({ baseColorTexture: { texture, uvSet: 1 } });

    const quads = [
      new Mesh3D({ geometry: plain, material: onSet1 }),
      new Mesh3D({ geometry: twoSets, material: onSet1 }),
      new Mesh3D({ geometry: twoSets, material: new FlatMaterial({ baseColorTexture: texture }) }),
      new Mesh3D({
        geometry: twoSets,
        material: new Material3D({
          baseColor: 0x000000,
          emissive: { color: 0xffffff, texture: { texture, uvSet: 1 } },
        }),
      }),
    ];

    quads.forEach((quad, i) => {
      quad.position.x = (i - 1.5) * 1.15;
      view3d.root.addChild(quad);
    });
  },
};
