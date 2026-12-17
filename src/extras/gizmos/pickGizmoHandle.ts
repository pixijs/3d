import type { Ray } from '../../math/shapes/Ray';
import { Vector3 } from '../../math/vector/Vector3';
import type { GizmoHandle } from './GizmoHandles';

/**
 * Where a gizmo handle can be grabbed, in the gizmo's own space, where 1 unit is an arrow's length, `size`
 * @internal
 */
export type GizmoHandleShape =
  | GizmoArcShape
  | {
      readonly kind: 'segment';
      readonly start: Vector3;
      readonly end: Vector3;
    }
  | GizmoSquareShape
  | {
      readonly kind: 'sphere';
      readonly center: Vector3;
      readonly radius: number;
    };

/**
 * Part of a circle round the gizmo's centre, from the unit vector `u` toward `v` for `arc` radians
 * @internal
 */
export interface GizmoArcShape {
  readonly kind: 'arc';
  readonly u: Vector3;
  readonly v: Vector3;
  readonly radius: number;
  readonly arc: number;
}

/**
 * A square around `center` reaching `halfSize` along the unit vectors `u` and `v`
 * @internal
 */
export interface GizmoSquareShape {
  readonly kind: 'square';
  readonly center: Vector3;
  readonly u: Vector3;
  readonly v: Vector3;
  readonly halfSize: number;
}

/** Segments a whole circle is tested as; a picked point lies within 0.2% of the radius of the true circle */
const CIRCLE_SEGMENTS = 48;
const TIE = 1e-6;

const _point = new Vector3();
const _arcStart = new Vector3();
const _arcEnd = new Vector3();
const _onRay = new Vector3();
const _onArcSegment = new Vector3();
const _normal = new Vector3();
const _offset = new Vector3();

/** Distance along the ray of the last shape tested, written beside each distance so the test returns one number */
let _rayT = 0;

/**
 * The ray, with a unit direction, and `tolerance` are in the gizmo's space. The handles draw with no depth test, so
 * the one nearest the ray wins; the first along it only breaks a tie
 * @internal
 */
export function pickGizmoHandle(
  ray: Ray,
  handles: readonly GizmoHandle[],
  tolerance: number,
  outPoint: Vector3,
): GizmoHandle | null {
  return pickNearest(ray, handles, tolerance, outPoint, false) ?? pickNearest(ray, handles, tolerance, outPoint, true);
}

function pickNearest(
  ray: Ray,
  handles: readonly GizmoHandle[],
  tolerance: number,
  outPoint: Vector3,
  backs: boolean,
): GizmoHandle | null {
  let picked: GizmoHandle | null = null;
  let pickedDistance = tolerance;
  let pickedT = Infinity;

  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    const shape = backs ? handle.back?.shape : handle.shape;
    if (!shape || !handle.node.visible) continue;

    const distance = distanceToShape(ray, shape, _point);
    const nearer = distance < pickedDistance - TIE || (distance <= pickedDistance + TIE && _rayT < pickedT);
    if (!nearer) continue;

    picked = handle;
    pickedDistance = distance;
    pickedT = _rayT;
    outPoint.copyFrom(_point);
  }

  return picked;
}

function distanceToShape(ray: Ray, shape: GizmoHandleShape, outPoint: Vector3): number {
  switch (shape.kind) {
    case 'segment':
      return distanceToSegment(ray, shape.start, shape.end, outPoint);
    case 'square':
      return distanceToSquare(ray, shape.center, shape.u, shape.v, shape.halfSize, outPoint);
    case 'sphere':
      return distanceToSphere(ray, shape.center, shape.radius, outPoint);
    case 'arc':
      return distanceToArc(ray, shape.u, shape.v, shape.radius, shape.arc, outPoint);
  }
}

/** The closest approach of the ray to the segment, with `outPoint` on the segment */
function distanceToSegment(ray: Ray, start: Vector3, end: Vector3, outPoint: Vector3): number {
  const origin = ray.origin;
  const direction = ray.direction;
  const ex = end.x - start.x;
  const ey = end.y - start.y;
  const ez = end.z - start.z;
  const wx = origin.x - start.x;
  const wy = origin.y - start.y;
  const wz = origin.z - start.z;
  const along = direction.x * ex + direction.y * ey + direction.z * ez;
  const lengthSq = ex * ex + ey * ey + ez * ez;
  const rayFromStart = direction.x * wx + direction.y * wy + direction.z * wz;
  const segmentFromStart = ex * wx + ey * wy + ez * wz;
  const denominator = lengthSq - along * along;

  let s = denominator > TIE ? (segmentFromStart - along * rayFromStart) / denominator : 0;
  s = Math.min(Math.max(s, 0), 1);
  const t = Math.max(0, s * along - rayFromStart);
  s = Math.min(Math.max((segmentFromStart + t * along) / lengthSq, 0), 1);

  outPoint.set(start.x + s * ex, start.y + s * ey, start.z + s * ez);
  _rayT = t;

  return ray.at(t, _onRay).distanceTo(outPoint);
}

/** How far the ray meets the square's plane outside the square, `0` inside it, with `outPoint` where it meets */
function distanceToSquare(
  ray: Ray,
  center: Vector3,
  u: Vector3,
  v: Vector3,
  halfSize: number,
  outPoint: Vector3,
): number {
  const normal = u.cross(v, _normal);
  const facing = normal.dot(ray.direction);
  if (Math.abs(facing) < TIE) return Infinity;

  const t = _offset.copyFrom(center).subtract(ray.origin).dot(normal) / facing;
  if (t < 0) return Infinity;

  ray.at(t, outPoint);
  _offset.copyFrom(outPoint).subtract(center);
  const outsideU = Math.max(0, Math.abs(_offset.dot(u)) - halfSize);
  const outsideV = Math.max(0, Math.abs(_offset.dot(v)) - halfSize);
  _rayT = t;

  return Math.hypot(outsideU, outsideV);
}

/** How far the ray passes outside the sphere, `0` through it, with `outPoint` the ray's nearest point to its centre */
function distanceToSphere(ray: Ray, center: Vector3, radius: number, outPoint: Vector3): number {
  const t = Math.max(0, _offset.copyFrom(center).subtract(ray.origin).dot(ray.direction));

  ray.at(t, outPoint);
  _rayT = t;

  return Math.max(0, outPoint.distanceTo(center) - radius);
}

/** The closest approach of the ray to the arc, tested as straight segments, with `outPoint` on the arc */
function distanceToArc(ray: Ray, u: Vector3, v: Vector3, radius: number, arc: number, outPoint: Vector3): number {
  const segments = Math.max(1, Math.ceil((CIRCLE_SEGMENTS * arc) / (Math.PI * 2)));
  let nearest = Infinity;
  let nearestT = 0;

  arcPoint(u, v, radius, 0, _arcStart);
  for (let i = 1; i <= segments; i++) {
    arcPoint(u, v, radius, (arc * i) / segments, _arcEnd);

    const distance = distanceToSegment(ray, _arcStart, _arcEnd, _onArcSegment);
    if (distance < nearest) {
      nearest = distance;
      nearestT = _rayT;
      outPoint.copyFrom(_onArcSegment);
    }
    _arcStart.copyFrom(_arcEnd);
  }

  _rayT = nearestT;

  return nearest;
}

function arcPoint(u: Vector3, v: Vector3, radius: number, angle: number, out: Vector3): Vector3 {
  const cos = Math.cos(angle) * radius;
  const sin = Math.sin(angle) * radius;

  return out.set(u.x * cos + v.x * sin, u.y * cos + v.y * sin, u.z * cos + v.z * sin);
}
