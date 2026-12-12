import type { TestScene } from '@test-utils';
import { Matrix, Texture } from 'pixi.js';

import { Geometry3D } from '~/geometry/Geometry3D';
import { Material3D } from '~/materials/pbr/Material3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const POSITIONS = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
const NORMALS = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
const INDICES = new Uint16Array([0, 1, 2, 0, 2, 3]);
const UVS = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
const UVS_TURNED = new Float32Array([1, 1, 1, 0, 0, 0, 0, 1]);

function checker(): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#e8e4f4';
  context.fillRect(0, 0, 2, 2);
  context.fillStyle = '#8c7cc8';
  context.fillRect(1, 0, 1, 1);
  context.fillRect(0, 1, 1, 1);

  const texture = Texture.from({ resource: canvas, addressMode: 'repeat' });
  texture.source.scaleMode = 'nearest';
  return texture;
}

function bakedLight(): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d')!;
  const glow = context.createLinearGradient(0, 0, 64, 0);
  glow.addColorStop(0, '#ffffff');
  glow.addColorStop(1, '#202020');
  context.fillStyle = glow;
  context.fillRect(0, 0, 64, 64);

  return Texture.from(canvas);
}

export const scene: TestScene = {
  app: { backgroundColor: 0x202020 },
  create: async (app) => {
    const view3d = new View3D({ width: app.screen.width, height: app.screen.height, toneMapping: 'none' });
    app.stage.addChild(view3d);
    view3d.camera.position.set(0, 0, 3.4);

    const floor = new Mesh3D({
      geometry: new Geometry3D({
        positions: POSITIONS,
        normals: NORMALS,
        uvs: UVS,
        uvs1: UVS_TURNED,
        indices: INDICES,
      }),
      material: new Material3D({
        baseColorTexture: checker(),
        uvTransform: new Matrix().scale(4, 4),
        lightMap: { texture: { texture: bakedLight(), uvSet: 1 }, intensity: Math.PI },
      }),
    });

    view3d.root.addChild(floor);
  },
};
