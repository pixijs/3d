import { Rectangle } from 'pixi.js';
import { describe, expect, test, vi } from 'vitest';

import { updateCameraProjectionForView } from '~/core/prepareCamera';
import type { RaycastHit3D } from '~/events/HitResult3D';
import { raycastMeshes } from '~/events/raycastMeshes';
import { Geometry3D } from '~/geometry/Geometry3D';
import { PlaneGeometry } from '~/geometry/PlaneGeometry';
import { SphereGeometry } from '~/geometry/SphereGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { Box } from '~/math/shapes/Box';
import { Ray } from '~/math/shapes/Ray';
import { Vector3 } from '~/math/vector/Vector3';
import { Container3D } from '~/scene/Container3D';
import { Mesh3D } from '~/scene/Mesh3D';
import { ParticleContainer3D } from '~/scene/particles/ParticleContainer3D';
import { updateView3DTransforms } from '~/scene/utils/updateView3DTransforms';
import { View3D } from '~/scene/View3D';

const SIZE = { width: 100, height: 100 };
const SCREEN = new Rectangle(0, 0, SIZE.width, SIZE.height);

const OFF_DIAGONAL = { x: 0.3, y: -0.2 };

function makeCube(): Mesh3D {
  const positions = new Float32Array([
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
  ]);
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 2, 6, 7, 2, 7, 3, 1, 5, 6, 1, 6, 2, 0, 3, 7, 0, 7, 4,
  ]);
  const geometry = new Geometry3D({
    positions,
    indices,
    bounds3D: new Box(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)),
  });
  return new Mesh3D({ geometry, material: new Material3D({}) });
}

function makeView(...meshes: Container3D[]): View3D {
  const view3d = new View3D({ ...SIZE });
  view3d.camera.position.set(0, 0, 10);
  for (const mesh of meshes) view3d.root.addChild(mesh);
  update(view3d);
  return view3d;
}

function update(view3d: View3D): void {
  view3d.camera.localTransform.compose(view3d.camera.position, view3d.camera.quaternion, view3d.camera.scale);
  view3d.camera.worldTransform.copyFrom(view3d.camera.localTransform);
  updateCameraProjectionForView(view3d, view3d.camera, SCREEN, { x: 0, y: 0 });
  updateView3DTransforms(view3d);
}

function forwardRay(): Ray {
  return new Ray(new Vector3(OFF_DIAGONAL.x, OFF_DIAGONAL.y, 10), new Vector3(0, 0, -1));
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

describe('View3D.raycastAll', () => {
  test('hits meshes whatever their eventMode, where raycast(point) sees nothing', () => {
    const passive = makeCube();
    const blocked = makeCube();
    blocked.eventMode = 'none';
    blocked.z = -5;
    const view3d = makeView(passive, blocked);

    expect(view3d.raycast({ x: 50, y: 50 })).toBeNull();
    const hits: RaycastHit3D[] = [];
    expect(view3d.raycastAll(forwardRay(), hits)).toBe(4);
    expect(hits.map((hit) => hit.node)).toEqual([passive, passive, blocked, blocked]);
  });

  test('returns every triangle crossed, nearest first, with world distances, points and the triangle index', () => {
    const far = makeCube();
    far.z = -5;
    const near = makeCube();
    const view3d = makeView(far, near);

    const hits: RaycastHit3D[] = [];
    const count = view3d.raycastAll(forwardRay(), hits);

    expect(count).toBe(4);
    expect(hits.map((hit) => hit.distance)).toEqual([9, 11, 14, 16].map((d) => expect.closeTo(d, 5)));
    expect(hits.map((hit) => hit.node)).toEqual([near, near, far, far]);
    expect(hits.map((hit) => hit.target)).toEqual([near, near, far, far]);
    expect(
      hits.map((hit) => hit.triangleIndex),
      'below each face diagonal: triangle 2 of face z = +1, triangle 0 of face z = -1',
    ).toEqual([2, 0, 2, 0]);
    expect(hits[2].point.x).toBeCloseTo(OFF_DIAGONAL.x, 5);
    expect(hits[2].point.z).toBeCloseTo(-4, 5);
    expect(hits[2].localPoint.z).toBeCloseTo(1, 5);
  });

  test('takes any ray, not only one from the camera', () => {
    const cube = makeCube();
    const view3d = makeView(cube);

    const hits: RaycastHit3D[] = [];
    const up = new Ray(new Vector3(0.3, -10, 0.2), new Vector3(0, 1, 0));

    expect(view3d.raycastAll(up, hits)).toBe(2);
    expect(hits[0].point.y).toBeCloseTo(-1, 5);
    expect(hits[1].point.y).toBeCloseTo(1, 5);
  });

  test('a ray starting inside a mesh hits only where it leaves, and meshes behind it never hit', () => {
    const behind = makeCube();
    behind.z = 20;
    const around = makeCube();
    const view3d = makeView(behind, around);

    const hits: RaycastHit3D[] = [];
    const fromInside = new Ray(new Vector3(OFF_DIAGONAL.x, OFF_DIAGONAL.y, 0), new Vector3(0, 0, -1));

    expect(view3d.raycastAll(fromInside, hits)).toBe(1);
    expect(hits[0].node).toBe(around);
    expect(hits[0].distance).toBeCloseTo(1, 5);
  });

  test("on a scaled mesh, distance and maxDistance are in world units, and localPoint in the mesh's own units", () => {
    const cube = makeCube();
    cube.scale.set(2);
    const view3d = makeView(cube);

    const hits: RaycastHit3D[] = [];
    view3d.raycastAll(forwardRay(), hits);

    expect(hits[0].distance).toBeCloseTo(8, 5);
    expect(hits[1].distance).toBeCloseTo(12, 5);
    expect(hits[0].localPoint.z).toBeCloseTo(1, 5);
    expect(view3d.raycastAll(forwardRay(), hits, { maxDistance: 10 }), 'the exit, 12 away, is past the limit').toBe(1);
  });

  test('the normal stays perpendicular to the surface on a mesh its parent stretches unevenly', () => {
    const stretched = new Container3D();
    stretched.scale.set(3, 1, 1);
    const cube = makeCube();
    cube.angle.y = 45;
    stretched.addChild(cube);
    const view3d = makeView(stretched);

    const hits: RaycastHit3D[] = [];
    expect(view3d.raycastAll(forwardRay(), hits)).toBe(2);
    for (const hit of hits) {
      expect(hit.normal.distanceTo(worldWindingNormal(hit)), `hit at ${hit.distance}`).toBeCloseTo(0, 5);
    }
  });

  test("the normal follows the hit triangle's winding in world space, on a mirrored mesh too", () => {
    const plain = makeCube();
    const mirrored = makeCube();
    mirrored.z = -5;
    mirrored.scale.set(-1, 1, 1);
    mirrored.angle.y = 30;
    const view3d = makeView(plain, mirrored);

    const hits: RaycastHit3D[] = [];
    expect(view3d.raycastAll(forwardRay(), hits)).toBe(4);
    for (const hit of hits) {
      expect(hit.normal.distanceTo(worldWindingNormal(hit)), `hit at ${hit.distance}`).toBeCloseTo(0, 5);
    }
  });

  test('a mesh sheared by a stretched parent and its own turn is found wherever its triangles reach', () => {
    const stretched = new Container3D();
    stretched.scale.set(3, 1, 1);
    const cube = makeCube();
    cube.angle.z = 45;
    stretched.addChild(cube);
    const view3d = makeView(stretched);

    const nearTip = new Ray(new Vector3(4, 0, 10), new Vector3(0, 0, -1));
    expect(
      view3d.raycastAll(nearTip, []),
      'the stretched diamond reaches x = 4.24, past the 3.87 its longest column gives the bounding sphere',
    ).toBe(2);
  });

  test('skips a mesh flattened to no thickness, whose transform has no inverse, rather than testing it unmoved', () => {
    const flat = makeCube();
    flat.z = -5;
    flat.scale.set(1, 1, 0);
    const view3d = makeView(flat);

    expect(view3d.raycastAll(forwardRay(), []), 'an untransformed cube would hit at z = 1 and z = -1').toBe(0);
  });

  test('layers, filter and maxDistance each leave meshes or hits out', () => {
    const GIZMO = 1 << 1;
    const handle = makeCube();
    handle.layers = GIZMO;
    const wall = makeCube();
    wall.z = -5;
    const view3d = makeView(handle, wall);
    const hits: RaycastHit3D[] = [];

    expect(view3d.raycastAll(forwardRay(), hits, { layers: GIZMO })).toBe(2);
    expect(hits[0].node).toBe(handle);
    expect(view3d.raycastAll(forwardRay(), hits, { layers: ~GIZMO })).toBe(2);
    expect(hits[0].node).toBe(wall);

    const seen: Container3D[] = [];
    const count = view3d.raycastAll(forwardRay(), hits, {
      filter: (node) => {
        seen.push(node);
        return node !== handle;
      },
    });
    expect(count).toBe(2);
    expect(hits[0].node).toBe(wall);
    expect(seen).toHaveLength(2);

    expect(view3d.raycastAll(forwardRay(), hits, { maxDistance: 12 })).toBe(2);
    expect(view3d.raycastAll(forwardRay(), hits, { maxDistance: 10 })).toBe(1);
    expect(view3d.raycastAll(forwardRay(), hits, { maxDistance: 5 })).toBe(0);
  });

  test('hidden meshes, and meshes under a hidden parent, never hit', () => {
    const hidden = makeCube();
    hidden.visible = false;
    const group = new Container3D();
    const inGroup = makeCube();
    inGroup.z = -3;
    group.addChild(inGroup);
    group.visible = false;
    const back = makeCube();
    back.z = -6;
    const view3d = makeView(hidden, group, back);

    const hits: RaycastHit3D[] = [];
    expect(view3d.raycastAll(forwardRay(), hits)).toBe(2);
    expect(hits[0].node).toBe(back);
  });

  test('skips billboarded meshes and particles, whose stored triangles are not where they draw', () => {
    const card = makeCube();
    card.billboardMode = 'spherical';
    const particles = new ParticleContainer3D({ capacity: 8 });
    for (let i = 0; i < 8; i++) particles.setParticleAt(i, OFF_DIAGONAL.x, OFF_DIAGONAL.y, i - 4, 1, 1, 0xffffff, 1);
    const view3d = makeView(card, particles);

    expect(view3d.raycastAll(forwardRay(), [])).toBe(0);
  });

  test('tests a large geometry through its bvh, hitting a closed sphere on the way in and out', () => {
    const geometry = new SphereGeometry({ radius: 1, widthSegments: 16, heightSegments: 12 });
    const ball = new Mesh3D({ geometry, material: new Material3D({}) });
    const view3d = makeView(ball);
    const bvhRead = vi.spyOn(geometry, 'bvh', 'get');

    const hits: RaycastHit3D[] = [];
    const count = view3d.raycastAll(forwardRay(), hits);

    expect(bvhRead).toHaveBeenCalled();
    expect(count).toBe(2);
    expect(hits[0].distance).toBeLessThan(hits[1].distance);
    expect(hits[0].distance).toBeCloseTo(10 - Math.sqrt(1 - 0.13), 1);
    expect(hits[0].triangleIndex).not.toBe(hits[1].triangleIndex);
  });

  test('reports the uv and triangle index at the hit on a mesh tested through its bvh', () => {
    const geometry = new PlaneGeometry({ width: 2, height: 2, widthSegments: 8, heightSegments: 6 });
    const view3d = makeView(new Mesh3D({ geometry, material: new Material3D({}) }));

    const hits: RaycastHit3D[] = [];
    expect(view3d.raycastAll(forwardRay(), hits)).toBe(1);
    expect(hits[0].uv.x, "the plane's uv runs 0 to 1 across its width and height").toBeCloseTo(0.65, 5);
    expect(hits[0].uv.y).toBeCloseTo(0.4, 5);
    expect(hits[0].triangleIndex, 'the lower triangle of the cell in column 5, row 2').toBe(42);
  });

  test('reuses the hits in out, and leaves entries past the count alone', () => {
    const near = makeCube();
    const far = makeCube();
    far.z = -5;
    const view3d = makeView(near, far);

    const hits: RaycastHit3D[] = [];
    view3d.raycastAll(forwardRay(), hits);
    const first = [...hits];

    expect(view3d.raycastAll(forwardRay(), hits, { maxDistance: 12 })).toBe(2);
    expect(hits).toHaveLength(4);
    expect(new Set([...hits, ...first]).size, 'the same four objects').toBe(4);
  });

  test('the nearest-only walk returns the first of all the hits', () => {
    const far = makeCube();
    far.z = -5;
    const near = makeCube();
    near.scale.set(1.5);
    near.angle.y = 30;
    const view3d = makeView(far, near);

    const all: RaycastHit3D[] = [];
    const nearest: RaycastHit3D[] = [];
    view3d.raycastAll(forwardRay(), all);

    expect(raycastMeshes(view3d, forwardRay(), nearest, undefined, true)).toBe(1);
    expect(nearest[0].node).toBe(all[0].node);
    expect(nearest[0].distance).toBeCloseTo(all[0].distance, 6);
    expect(nearest[0].triangleIndex).toBe(all[0].triangleIndex);
    expect(nearest[0].normal.distanceTo(all[0].normal)).toBeCloseTo(0, 6);

    expect(raycastMeshes(view3d, forwardRay(), nearest, { layers: 0 }, true)).toBe(0);
  });
});

describe('RaycastHit3D.node', () => {
  test('names the mesh struck when the event goes to its interactive parent', () => {
    const cube = makeCube();
    const group = new Container3D({ eventMode: 'static' });
    group.addChild(cube);
    const view3d = makeView(group);

    const hit = view3d.raycast({ x: 50, y: 50 });

    expect(hit?.target).toBe(group);
    expect(hit?.node).toBe(cube);
  });
});
