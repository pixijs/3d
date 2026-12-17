import { describe, expect, it } from 'vitest';

import type { BaseMaterial3D, MaterialUser } from '~/materials/BaseMaterial3D';
import { Material3D } from '~/materials/pbr/Material3D';

function countingUser(): MaterialUser & { shader: number; passes: number; last: BaseMaterial3D | null } {
  return {
    shader: 0,
    passes: 0,
    last: null,
    onMaterialShaderChanged(material) {
      this.shader++;
      this.last = material;
    },
    onMaterialPassesChanged(material) {
      this.passes++;
      this.last = material;
    },
  };
}

describe('MaterialUser', () => {
  it('hears shader changes and a pass leaving, until it is removed', () => {
    const material = new Material3D();
    const user = countingUser();
    material.users.add(user);

    material.alphaMode = 'blend';
    expect(user, 'a new alphaMode changes the shader').toMatchObject({ shader: 1, passes: 0, last: material });

    material.enablePass('outline');
    expect(user, 'joining a pass changes the shader').toMatchObject({ shader: 2, passes: 0 });

    user.last = null;
    material.disablePass('outline');
    expect(user, 'leaving a pass changes the passes').toMatchObject({ shader: 2, passes: 1, last: material });

    material.users.delete(user);
    material.alphaMode = 'opaque';
    material.enablePass('outline');
    material.disablePass('outline');
    expect(user, 'a removed user hears nothing').toMatchObject({ shader: 2, passes: 1 });

    material.destroy();
  });

  it('joins several materials at once, hears which one changed, and leaves one without leaving the others', () => {
    const first = new Material3D();
    const second = new Material3D();
    const stayed = countingUser();
    const user = countingUser();

    first.users.add(stayed);
    first.users.add(user);
    second.users.add(user);

    first.alphaMode = 'blend';
    expect(user.last, 'the first material names itself').toBe(first);

    second.alphaMode = 'blend';
    expect(user.last, 'and the second names itself').toBe(second);

    first.users.delete(user);
    first.alphaMode = 'opaque';
    expect(stayed.shader, 'the user that stayed on the first material still hears it').toBe(2);
    expect(user.shader, 'the user that left the first material hears no more from it').toBe(2);

    second.alphaMode = 'opaque';
    expect(user.shader, 'and it still hears the second').toBe(3);

    first.destroy();
    second.destroy();
  });
});
