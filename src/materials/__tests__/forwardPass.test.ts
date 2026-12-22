import { getApp } from '@test-utils';
import type { Renderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { passBitRegistry } from '~/core/render-passes/passBitRegistry';
import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { FlatMaterial } from '~/materials/flat/FlatMaterial';
import { Material3D } from '~/materials/pbr/Material3D';
import { MeshPass } from '~/post-processing/passes/MeshPass';
import { Mesh3D } from '~/scene/Mesh3D';
import { View3D } from '~/scene/View3D';

const NAME = 'forward-pass-test';

describe('material forwardPass', () => {
  it('takes the material out of its core pass and into the named one, and gives the core pass back', () => {
    const bit = passBitRegistry.getOrAllocate(NAME);
    const material = new FlatMaterial({ alphaMode: 'blend' });
    const before = material._descriptorDirtyId;

    material.forwardPass = NAME;

    expect(material.forwardPass).toBe(NAME);
    expect(material._passBit).toBe(bit);
    expect(material._ownPassBit).toBe(bit);
    expect(material._corePassBit).toBe(RenderPassBit.TRANSPARENT);
    expect(material._descriptorDirtyId).toBeGreaterThan(before);

    material.alphaMode = 'opaque';
    expect(material._passBit, 'an alpha mode set meanwhile stays out of the core passes').toBe(bit);

    material.forwardPass = null;
    expect(material.forwardPass).toBeNull();
    expect(material._passBit, 'the core pass the alpha mode picked meanwhile').toBe(RenderPassBit.OPAQUE);
  });

  it('keeps a custom pass joined by name, and a transmissive material its transmission', () => {
    const material = new Material3D({ transmission: { factor: 1 } });
    const outline = passBitRegistry.getOrAllocate('forward-pass-test-outline');
    material.enablePass('forward-pass-test-outline');

    material.forwardPass = NAME;
    expect(material._passBit & outline).toBe(outline);
    expect(material._passBit & RenderPassBit.MATERIAL_PASS_MASK).toBe(0);

    material.forwardPass = null;
    expect(material._passBit).toBe(RenderPassBit.TRANSMISSION | outline);
  });

  it('is kept by a clone, and keeps the core pass it set aside', () => {
    const material = new FlatMaterial({ alphaMode: 'blend' });
    material.forwardPass = NAME;
    const copy = material.clone();

    expect(copy.forwardPass).toBe(NAME);
    expect(copy._passBit).toBe(material._passBit);
    expect(copy._corePassBit).toBe(RenderPassBit.TRANSPARENT);
  });

  it('refuses a built-in pass', () => {
    expect(() => {
      new FlatMaterial().forwardPass = 'transparent';
    }).toThrow(/is a built-in pass/);
  });

  it('casts no shadow while blended in a forward pass', () => {
    const material = new FlatMaterial({ alphaMode: 'blend' });
    material.forwardPass = NAME;
    const mesh = new Mesh3D({ geometry: new PlaneGeometry(), material, castShadow: true });

    expect(mesh.renderPassMask & RenderPassBit.SHADOW).toBe(0);
  });
});

for (const preference of ['webgl', 'webgpu'] as const) {
  describe(`material forwardPass draws (${preference})`, () => {
    it('draws with its own shader in the pass of that name, and nowhere in a view without one', async () => {
      const app = await getApp<Renderer>({
        id: `forward-pass-${preference}`,
        appOptions: { preference, width: 32, height: 32, resolution: 1 },
      });
      try {
        const view3d = new View3D({ width: 32, height: 32 });
        app.stage.addChild(view3d);
        const material = new FlatMaterial({ baseColor: 0xff0000 });
        material.forwardPass = NAME;
        view3d.root.addChild(new Mesh3D({ geometry: new PlaneGeometry({ width: 4, height: 4 }), material }));
        view3d.camera.position.set(0, 0, 4);

        const centre = (): number[] => {
          app.render();
          const { pixels, width } = app.renderer.extract.pixels(view3d);
          const at = (16 * width + 16) * 4;
          return [...pixels.subarray(at, at + 3)];
        };

        expect(centre()[0], 'no pass of that name: drawn nowhere').toBeLessThan(50);

        view3d.passes = [new MeshPass({ name: NAME })];
        const [r, g, b] = centre();
        expect(r).toBeGreaterThan(200);
        expect(g).toBeLessThan(50);
        expect(b).toBeLessThan(50);

        view3d.destroy({ children: true });
      } finally {
        app.destroy();
      }
    });
  });
}
