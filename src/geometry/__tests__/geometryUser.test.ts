import { describe, expect, it } from 'vitest';

import { CubeGeometry } from '~/geometry/CubeGeometry';
import type { Geometry3D, GeometryUser } from '~/geometry/Geometry3D';

function countingUser(): GeometryUser & { changes: number; last: Geometry3D | null } {
  return {
    changes: 0,
    last: null,
    onGeometryChanged(geometry) {
      this.changes++;
      this.last = geometry;
    },
  };
}

describe('GeometryUser', () => {
  it('hears a dynamic geometry unload, and which geometry, on each one it joined, until it leaves', () => {
    const first = new CubeGeometry({ dynamic: true });
    const second = new CubeGeometry({ dynamic: true });
    const user = countingUser();

    first.users.add(user);
    second.users.add(user);

    first.unload();
    expect(user.last, 'the first geometry names itself').toBe(first);

    second.unload();
    expect(user.last, 'and the second names itself').toBe(second);
    expect(user.changes, 'one call from each geometry').toBe(2);

    first.users.delete(user);
    first.unload();
    expect(user.changes, 'the geometry it left tells it nothing').toBe(2);

    second.unload();
    expect(user.changes, 'and it still hears the other').toBe(3);

    first.destroy();
    second.destroy();
  });
});
