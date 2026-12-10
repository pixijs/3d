import { Rectangle } from 'pixi.js';
import { describe, expect, test } from 'vitest';

import { updateCameraProjectionForView } from '~/core/prepareCamera';
import type { RaycastHit3D } from '~/events/HitResult3D';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { Vector3 } from '~/math/vector/Vector3';
import { Mesh3D } from '~/scene/Mesh3D';
import { updateView3DTransforms } from '~/scene/utils/updateView3DTransforms';
import { View3D } from '~/scene/View3D';

const SIZE = { width: 100, height: 100 };
const SCREEN = new Rectangle(0, 0, SIZE.width, SIZE.height);
const CENTRE = { x: 50, y: 50 };

function viewWith(mesh: Mesh3D): View3D {
  const view3d = new View3D({ ...SIZE });
  view3d.camera.position.set(0, 0, 10);
  view3d.camera.usePerspective(45, 0.1, 1000);
  view3d.root.addChild(mesh);
  const cam = view3d.camera;
  cam.localTransform.compose(cam.position, cam.quaternion, cam.scale);
  cam.worldTransform.copyFrom(cam.localTransform);
  updateCameraProjectionForView(view3d, view3d.camera, SCREEN, { x: 0, y: 0 });
  updateView3DTransforms(view3d);
  return view3d;
}

function interactiveCube(): Mesh3D {
  const mesh = new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D({}) });
  mesh.interactive = true;
  return mesh;
}

function worldWindingNormal(hit: RaycastHit3D): Vector3 {
  const mesh = hit.node as Mesh3D;
  const positions = mesh.geometry.attributes.aPosition.buffer.data as Float32Array;
  const indices = mesh.geometry.indexBuffer.data as Uint16Array;
  const [a, b, c] = [0, 1, 2].map((corner) =>
    new Vector3()
      .fromArray(positions, indices[hit.triangleIndex * 3 + corner] * 3)
      .applyAffineMatrix4(mesh.worldTransform),
  );
  return b.subtract(a).cross(c.subtract(a)).normalize();
}

describe('pointer picking through a mirrored or flattened transform', () => {
  test("a mirrored mesh's triangle hit has the normal of the triangle's winding in the world", () => {
    const mesh = interactiveCube();
    mesh.hitVolume = 'geometry';
    mesh.scale.set(-1, 1, 1);
    mesh.angle.y = 30;
    const view3d = viewWith(mesh);

    const hit = view3d.raycast({ x: 52, y: 47 });

    expect(hit?.node).toBe(mesh);
    expect(hit!.normal.distanceTo(worldWindingNormal(hit!))).toBeCloseTo(0, 5);
  });

  test('a mirrored box hit volume still hits its box, and like any box hit has no normal', () => {
    const mesh = interactiveCube();
    mesh.hitVolume = 'box';
    mesh.scale.set(-1, 1, 1);
    mesh.z = -5;
    const view3d = viewWith(mesh);

    const hit = view3d.raycast(CENTRE);

    expect(hit?.node).toBe(mesh);
    expect(hit!.point.z).toBeCloseTo(-4.5, 5);
    expect([hit!.normal.x, hit!.normal.y, hit!.normal.z]).toEqual([0, 0, 0]);
  });

  test('a mesh scaled to 0 along an axis has no inverse transform, so it is skipped, not picked unmoved', () => {
    const flat = interactiveCube();
    flat.z = -5;
    flat.scale.set(1, 1, 0);
    const view3d = viewWith(flat);

    for (const volume of ['box', 'geometry'] as const) {
      flat.hitVolume = volume;
      expect(view3d.raycast(CENTRE), `${volume}: an unmoved cube would hit at z = 0.5`).toBeNull();
    }
  });
});
