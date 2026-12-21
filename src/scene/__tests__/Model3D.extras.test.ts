import { describe, expect, it } from 'vitest';

import type { GltfFormat } from '~/assets/loaders/gltf/GltfFormat';
import { parseGltf } from '~/assets/loaders/gltf/parseGltf';
import { Container3D } from '~/scene/Container3D';
import { Model3D } from '~/scene/Model3D';

const car: GltfFormat = {
  asset: { version: '2.0' },
  scenes: [{ nodes: [0] }],
  nodes: [
    { name: 'Car', children: [1, 2, 3], extras: { paint: '#cc0000' } },
    { name: 'Wheel', extras: { spinSpeed: 3, mount: 'chassis' } },
    { name: 'Seat' },
    { name: 'Tag', extras: 'not an object' },
  ],
};

describe('Model3D.getExtras', () => {
  it('returns the extras the file gives each node', async () => {
    const model = new Model3D(await parseGltf(car));

    expect(model.getExtras(model.getChildByLabel('Car', true)!)).toEqual({ paint: '#cc0000' });
    expect(model.getExtras(model.getChildByLabel('Wheel', true)!)).toEqual({ spinSpeed: 3, mount: 'chassis' });
  });

  it('returns undefined for a node without an extras object and for a node the model did not build', async () => {
    const model = new Model3D(await parseGltf(car));

    expect(model.getExtras(model.getChildByLabel('Seat', true)!)).toBeUndefined();
    expect(model.getExtras(model.getChildByLabel('Tag', true)!)).toBeUndefined();
    expect(model.getExtras(model)).toBeUndefined();
    expect(model.getExtras(new Container3D())).toBeUndefined();
  });

  it('still returns the extras of a node moved out of the model', async () => {
    const model = new Model3D(await parseGltf(car));
    const wheel = model.getChildByLabel('Wheel', true)!;

    new Container3D().addChild(wheel);

    expect(model.getExtras(wheel)).toEqual({ spinSpeed: 3, mount: 'chassis' });
  });
});
