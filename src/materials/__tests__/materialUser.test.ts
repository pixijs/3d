import { describe, expect, it } from 'vitest';

import type { MaterialUser } from '~/materials/BaseMaterial3D';
import { Material3D } from '~/materials/pbr/Material3D';

function countingUser(): MaterialUser & { shader: number; passes: number } {
  return {
    shader: 0,
    passes: 0,
    onMaterialShaderChanged() {
      this.shader++;
    },
    onMaterialPassesChanged() {
      this.passes++;
    },
  };
}

describe('MaterialUser', () => {
  it('hears shader changes and a pass leaving, until it is removed', () => {
    const material = new Material3D();
    const user = countingUser();
    material.users.add(user);

    material.alphaMode = 'blend';
    expect(user, 'a new alphaMode changes the shader').toMatchObject({ shader: 1, passes: 0 });

    material.enablePass('outline');
    expect(user, 'joining a pass changes the shader').toMatchObject({ shader: 2, passes: 0 });

    material.disablePass('outline');
    expect(user, 'leaving a pass changes the passes').toMatchObject({ shader: 2, passes: 1 });

    material.users.remove(user);
    material.alphaMode = 'opaque';
    material.enablePass('outline');
    material.disablePass('outline');
    expect(user, 'a removed user hears nothing').toMatchObject({ shader: 2, passes: 1 });

    material.destroy();
  });
});
