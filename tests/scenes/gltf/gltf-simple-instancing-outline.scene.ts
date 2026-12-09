import type { TestScene } from '@test-utils';

import { ToonMaterial } from '~/extras/materials/toon/ToonMaterial';
import { OutlinePass } from '~/extras/post-processing/passes/OutlinePass';

import { model } from '../../../examples/assets/manifest';
import { renderGltfModel } from './frameModel';

const URL = model('gltf.SimpleInstancing');

export const scene: TestScene = {
  assets: [URL],
  app: { backgroundColor: 0x191919 },
  create: async (app) => {
    const instanced = await renderGltfModel(app, { url: URL });

    instanced.view3d!.passes = [new OutlinePass({ width: 0.08, color: 0xff3366 })];
    instanced.materials = (material) => new ToonMaterial({ baseColor: material.baseColor });
  },
};
