import { RayTriangleHits } from '../geometry/RayTriangleHits';
import { Matrix4 } from '../math/matrix/Matrix4';
import { Ray } from '../math/shapes/Ray';
import type { Container3D } from '../scene/Container3D';
import type { Mesh3D } from '../scene/Mesh3D';
import type { View3D } from '../scene/View3D';
import type { RaycastHit3D } from './HitResult3D';
import { createHitResult3D, createRaycastHit3D } from './HitResult3D';
import { intersectRayGeometry, intersectRayGeometryAll, writeTriangleHit } from './intersectRayGeometry';

/**
 * What {@link View3D#raycastAll} tests
 * @example
 * ```ts
 * const GIZMO = 1 << 1;
 * const locked = new Set<Container3D>();
 *
 * const count = view3d.raycastAll(ray, hits, {
 *   layers: ~GIZMO,                       // every layer but the gizmo's
 *   filter: (node) => !locked.has(node),  // skip meshes the editor has locked
 *   maxDistance: 50,                      // world units
 * });
 * ```
 * @category events
 * @standard
 */
export interface Raycast3DOptions {
  /**
   * Tests only meshes whose {@link Mesh3D#layers | layers} share a bit with this mask
   * @default every bit
   * @example
   * ```ts
   * const count = view3d.raycastAll(ray, hits, { layers: GIZMO });
   * ```
   */
  layers?: number;
  /**
   * Called for each mesh the ray passes close to, before its triangles are tested; return `false`
   * to skip the mesh
   *
   * It runs once per mesh, not per hit, so it can't see where the ray strikes.
   * @example
   * ```ts
   * const count = view3d.raycastAll(ray, hits, { filter: (node) => node !== selected });
   * ```
   */
  filter?: (node: Container3D) => boolean;
  /**
   * Leaves out hits this far along the ray or farther, in world units
   * @default Infinity
   * @example
   * ```ts
   * const count = view3d.raycastAll(ray, hits, { maxDistance: reach });
   * ```
   */
  maxDistance?: number;
}

/** `layers` matches every mesh unless the caller narrows it */
const ALL_LAYERS = -1;

/** Written after `filter` runs and read before it runs again, so a filter that raycasts can't disturb a walk */
const _localRay = new Ray();
const _localHit = createHitResult3D();
const _triangleHits = new RayTriangleHits();
const _normalMatrix = new Matrix4();

/**
 * Tests `ray` against the triangles of every visible mesh in the view, by world distance; a node's `eventMode`
 * doesn't matter. With `nearestOnly`, writes only the nearest hit, into `out[0]`; otherwise writes every hit into
 * `out`, nearest first, growing it as needed. Entries past the returned count are spare hits for the next call.
 *
 * Billboarded meshes, whose stored triangles aren't where they draw, are skipped, and so is a mesh scaled to nothing
 * along some axis, whose world transform has no inverse. The bounding sphere's radius comes from the transform's
 * largest stretch, which a parent's uneven scale under a turn can take past its longest axis. A mesh with dynamic
 * geometry has an empty bounding sphere, so only its bounding box can reject the ray.
 * @param view3d - The view whose meshes to test, with their transforms and visibility as of the last update.
 * @param ray - The world ray, with a unit-length direction.
 * @param out - Hits to fill.
 * @param options - What to test.
 * @param nearestOnly - Whether to keep only the nearest hit.
 * @returns How many hits `out` now starts with.
 * @internal
 */
export function raycastMeshes(
  view3d: View3D,
  ray: Ray,
  out: RaycastHit3D[],
  options: Raycast3DOptions | undefined,
  nearestOnly: boolean,
): number {
  const layers = options?.layers ?? ALL_LAYERS;
  const filter = options?.filter;
  let maxDistance = options?.maxDistance ?? Infinity;

  const ox = ray.origin.x;
  const oy = ray.origin.y;
  const oz = ray.origin.z;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;

  const meshes = view3d.meshes.items;
  let count = 0;

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    if (mesh._worldVisible === 0 || (mesh.layers & layers) === 0 || mesh.billboardMode !== 'none') continue;

    const geometry = mesh.geometry;
    const sphere = mesh.boundingSphere;
    if (sphere.radius >= 0) {
      const radius = geometry.boundsSphere.radius * Math.sqrt(mesh._getWorldScaleSq());
      const cx = sphere.center.x - ox;
      const cy = sphere.center.y - oy;
      const cz = sphere.center.z - oz;
      const along = cx * dx + cy * dy + cz * dz;
      if (along + radius < 0 || along - radius >= maxDistance) continue;
      if (cx * cx + cy * cy + cz * cz - along * along > radius * radius) continue;
    }

    const determinant = mesh.worldTransform.determinant();
    if (determinant === 0) continue;

    if (filter !== undefined && !filter(mesh)) continue;

    const localPerWorld = toLocalRay(ray, mesh._getInverseWorldTransform());

    if (nearestOnly) {
      const t = intersectRayGeometry(_localRay, geometry, _localHit, maxDistance * localPerWorld);
      if (t < 0) continue;
      maxDistance = t / localPerWorld;
      writeHit((out[0] ??= createRaycastHit3D()), mesh, ray, maxDistance, normalMatrixOf(mesh, determinant));
      count = 1;
      continue;
    }

    const found = intersectRayGeometryAll(_localRay, geometry, _triangleHits, maxDistance * localPerWorld);
    if (found === 0) continue;

    const normalMatrix = normalMatrixOf(mesh, determinant);
    for (let k = 0; k < found; k++) {
      writeTriangleHit(_localRay, geometry, _triangleHits, k, _localHit);
      writeHit((out[count] ??= createRaycastHit3D()), mesh, ray, _localHit.distance / localPerWorld, normalMatrix);
      count++;
    }
  }

  if (!nearestOnly) sortByDistance(out, count);
  return count;
}

/**
 * As `Ray#applyMatrix4` into `_localRay`, returning the local length of one world unit along the ray, so a local
 * `t` divided by it is the world distance
 */
function toLocalRay(ray: Ray, inverse: Matrix4): number {
  ray.origin.applyAffineMatrix4(inverse, _localRay.origin);
  const d = ray.direction;
  const e = inverse.elements;
  const x = e[0] * d.x + e[4] * d.y + e[8] * d.z;
  const y = e[1] * d.x + e[5] * d.y + e[9] * d.z;
  const z = e[2] * d.x + e[6] * d.y + e[10] * d.z;
  const length = Math.sqrt(x * x + y * y + z * z) || 1;
  _localRay.direction.set(x / length, y / length, z / length);
  return length;
}

/**
 * The matrix that turns a triangle's local normal into its world normal: the inverse transpose of the node's world
 * transform, negated when that mirrors, since a mirror reverses each triangle's winding and the normal follows the
 * winding the triangle has in the world. Every call returns the same matrix, so use it before the next call.
 * @param node - The node whose triangle was hit.
 * @param determinant - The determinant of the node's world transform, not 0.
 * @internal
 */
export function normalMatrixOf(node: Container3D, determinant: number): Matrix4 {
  const normalMatrix = node._getInverseWorldTransform().transpose(_normalMatrix);
  return determinant < 0 ? normalMatrix.multiplyScalar(-1) : normalMatrix;
}

/** Fills `hit` from `_localHit`, whose point, normal and uv are in the mesh's space */
function writeHit(hit: RaycastHit3D, mesh: Mesh3D, ray: Ray, distance: number, normalMatrix: Matrix4): void {
  hit.target = mesh;
  hit.node = mesh;
  hit.distance = distance;
  ray.at(distance, hit.point);
  hit.localPoint.copyFrom(_localHit.point);
  _localHit.normal.transformDirection(normalMatrix, hit.normal);
  hit.uv.copyFrom(_localHit.uv);
  hit.triangleIndex = _localHit.triangleIndex;
}

/** An insertion sort, stable and allocation-free; a ray rarely crosses more than a few dozen triangles */
function sortByDistance(hits: RaycastHit3D[], count: number): void {
  for (let i = 1; i < count; i++) {
    const hit = hits[i];
    let j = i - 1;
    while (j >= 0 && hits[j].distance > hit.distance) {
      hits[j + 1] = hits[j];
      j--;
    }
    hits[j + 1] = hit;
  }
}
