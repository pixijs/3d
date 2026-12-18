import type { ColorSource } from 'pixi.js';

import { ConeGeometry } from '../../geometry/ConeGeometry';
import { CubeGeometry } from '../../geometry/CubeGeometry';
import { CylinderGeometry } from '../../geometry/CylinderGeometry';
import type { Geometry3D } from '../../geometry/Geometry3D';
import { PlaneGeometry } from '../../geometry/PlaneGeometry';
import { SphereGeometry } from '../../geometry/SphereGeometry';
import { TorusGeometry } from '../../geometry/TorusGeometry';
import { FlatMaterial } from '../../materials/flat/FlatMaterial';
import { Matrix4 } from '../../math/matrix/Matrix4';
import { Quaternion } from '../../math/rotation/Quaternion';
import { Vector3 } from '../../math/vector/Vector3';
import { Container3D } from '../../scene/Container3D';
import { Mesh3D } from '../../scene/Mesh3D';
import { noExposureBit } from './noExposureBit';
import type { GizmoArcShape, GizmoHandleShape, GizmoSquareShape } from './pickGizmoHandle';
import type { TransformGizmoAxis, TransformGizmoColors, TransformGizmoMode } from './TransformGizmo';

/** @internal */
export interface GizmoHandle {
  readonly axis: TransformGizmoAxis;
  readonly kind: 'axis' | 'plane' | 'center' | 'ring' | 'viewRing';
  /**
   * The gizmo axis, 0 to 2, an `axis` handle runs along, a `ring` turns about or a `plane` faces along;
   * `-1` on the centre and the outer ring, which have none
   */
  readonly index: number;
  /** The gizmo axes, 0 to 2, that a move snaps along and a scale stretches */
  readonly axes: readonly number[];
  readonly node: Container3D;
  readonly material: FlatMaterial;
  readonly restAlpha: number;
  /** Refreshed by `pose`, which also moves the node to match */
  readonly shape: GizmoHandleShape;
  /** A ring's far half, drawn dimmed and picked only when nothing in front is in reach; `null` on other handles */
  readonly back: { readonly node: Mesh3D; readonly shape: GizmoArcShape } | null;
}

/** Lengths in the gizmo's own space, where 1 unit is an arrow's length, `size` */
const AXIS_START = 0.2;
const AXIS_END = 1;
const SHAFT_RADIUS = 0.014;
const HEAD_LENGTH = 0.22;
const HEAD_RADIUS = 0.06;
const SCALE_TIP = 0.11;
const PLANE_OFFSET = 0.33;
const PLANE_SIZE = 0.18;
const CENTER_RADIUS = 0.085;
const SCALE_CENTER = 0.15;
const SCALE_CENTER_RADIUS = SCALE_CENTER * 0.7;
const RING_RADIUS = 1;
const VIEW_RING_RADIUS = 1.22;
const RING_TUBE = 0.014;

/**
 * Cosines between an axis and the view where its handle hides, as three.js's gizmo does: an arrow
 * seen end on, above `AXIS_HIDE_DOT`, and a square seen edge on, below `PLANE_HIDE_DOT`
 */
const AXIS_HIDE_DOT = 0.99;
const PLANE_HIDE_DOT = 0.2;
/** A ring's far half fades in from `RING_BACK_ALPHA` to solid as the ring turns from this cosine to face on, where it has no far side */
const RING_FACE_ON_DOT = 0.8;

/**
 * three.js's colours and opacities for the parts {@link TransformGizmoColors} leaves out, except
 * `RING_BACK_ALPHA`, since three.js draws no far ring half
 */
const CENTER_COLOR = 0xffffff;
const CENTER_ALPHA = 0.25;
const PLANE_ALPHA = 0.5;
const VIEW_RING_ALPHA = 0.25;
const RING_BACK_ALPHA = 0.25;

const AXIS_NAMES = ['x', 'y', 'z'] as const;
const PLANE_NAMES = ['yz', 'xz', 'xy'] as const;
const UNIT_AXES: readonly Vector3[] = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
const UP = UNIT_AXES[1];
const FACING = UNIT_AXES[2];

const _basis = new Matrix4();
const _turn = new Quaternion();
const _front = new Vector3();
const _side = new Vector3();

interface GizmoGeometries {
  shaft: Geometry3D;
  scaleShaft: Geometry3D;
  head: Geometry3D;
  tip: Geometry3D;
  square: Geometry3D;
  sphere: Geometry3D;
  cube: Geometry3D;
  halfRing: Geometry3D;
  viewRing: Geometry3D;
}

/**
 * Each part is its own mesh at its own centre. The handles draw with no depth test, so the
 * transparent pass's back-to-front sort by mesh position is what layers them
 * @internal
 */
export class GizmoHandles {
  private readonly _sets: Record<TransformGizmoMode, { node: Container3D; handles: GizmoHandle[] }>;

  constructor(root: Container3D) {
    const geometries = createGeometries();

    this._sets = {
      translate: createSet(root, [
        ...axisHandles(geometries.shaft, geometries.head, HEAD_LENGTH),
        ...planeHandles(geometries),
        centerHandle(geometries.sphere, CENTER_RADIUS),
      ]),
      rotate: createSet(root, [...ringHandles(geometries), viewRingHandle(geometries)]),
      scale: createSet(root, [
        ...axisHandles(geometries.scaleShaft, geometries.tip, SCALE_TIP),
        ...planeHandles(geometries),
        centerHandle(geometries.cube, SCALE_CENTER_RADIUS),
      ]),
    };
  }

  public handlesFor(mode: TransformGizmoMode): readonly GizmoHandle[] {
    return this._sets[mode].handles;
  }

  /** `toCamera` is a unit direction in the gizmo's own space, not the world's */
  public pose(mode: TransformGizmoMode, toCamera: Vector3): void {
    this._sets.translate.node.visible = mode === 'translate';
    this._sets.rotate.node.visible = mode === 'rotate';
    this._sets.scale.node.visible = mode === 'scale';

    const handles = this._sets[mode].handles;

    for (let i = 0; i < handles.length; i++) {
      const handle = handles[i];
      const facing = handle.index >= 0 ? componentOf(toCamera, handle.index) : 0;

      switch (handle.kind) {
        case 'axis':
          handle.node.visible = Math.abs(facing) < AXIS_HIDE_DOT;
          break;
        case 'plane':
          handle.node.visible = Math.abs(facing) > PLANE_HIDE_DOT;
          posePlane(handle, toCamera);
          break;
        case 'ring':
          poseRing(handle, toCamera, facing);
          break;
        case 'viewRing':
          poseViewRing(handle, toCamera);
          break;
        case 'center':
          break;
      }
    }
  }

  public paint(mode: TransformGizmoMode, active: TransformGizmoAxis | null, colors: TransformGizmoColors): void {
    const handles = this._sets[mode].handles;

    for (let i = 0; i < handles.length; i++) {
      const handle = handles[i];
      const lit =
        active !== null && (handle.axis === active || (handle.axis.length === 1 && active.includes(handle.axis)));

      const color = lit ? colors.active : restColor(handle, colors);

      handle.material.baseColor = color;
      handle.material.alpha = lit ? 1 : handle.restAlpha;
      if (handle.back) handle.back.node.material.baseColor = color;
    }
  }
}

function poseRing(handle: GizmoHandle, toCamera: Vector3, facing: number): void {
  const shape = handle.shape as GizmoArcShape;
  const back = handle.back!;
  const axis = UNIT_AXES[handle.index];

  _front.copyFrom(axis).multiplyScalar(-facing).add(toCamera);
  if (_front.magnitudeSquared() < 1e-12) _front.copyFrom(UNIT_AXES[(handle.index + 1) % 3]);
  _front.normalize();
  axis.cross(_front, _side);

  turnToBasis(handle.node, _side, axis, _front);
  shape.u.copyFrom(_side);
  shape.v.copyFrom(_front);

  _side.negate();
  _front.negate();
  turnToBasis(back.node, _side, axis, _front);
  back.shape.u.copyFrom(_side);
  back.shape.v.copyFrom(_front);

  const faceOn = Math.min(Math.max((Math.abs(facing) - RING_FACE_ON_DOT) / (1 - RING_FACE_ON_DOT), 0), 1);

  back.node.material.alpha = RING_BACK_ALPHA + (1 - RING_BACK_ALPHA) * faceOn;
}

function createGeometries(): GizmoGeometries {
  const shaftLength = AXIS_END - HEAD_LENGTH - AXIS_START;
  const scaleShaftLength = AXIS_END - SCALE_TIP - AXIS_START;
  const ring = { tube: RING_TUBE, radialSegments: 6, tubularSegments: 64 };

  return {
    shaft: new CylinderGeometry({ radiusTop: SHAFT_RADIUS, radiusBottom: SHAFT_RADIUS, height: shaftLength }),
    scaleShaft: new CylinderGeometry({ radiusTop: SHAFT_RADIUS, radiusBottom: SHAFT_RADIUS, height: scaleShaftLength }),
    head: new ConeGeometry({ radius: HEAD_RADIUS, height: HEAD_LENGTH, radialSegments: 24 }),
    tip: new CubeGeometry({ width: SCALE_TIP, height: SCALE_TIP, depth: SCALE_TIP }),
    square: new PlaneGeometry({ width: PLANE_SIZE, height: PLANE_SIZE }),
    sphere: new SphereGeometry({ radius: CENTER_RADIUS, widthSegments: 20, heightSegments: 12 }),
    cube: new CubeGeometry({ width: SCALE_CENTER, height: SCALE_CENTER, depth: SCALE_CENTER }),
    halfRing: new TorusGeometry({ radius: RING_RADIUS, arc: Math.PI, ...ring }),
    viewRing: new TorusGeometry({ radius: VIEW_RING_RADIUS, ...ring, tubularSegments: 128 }),
  };
}

/** Only a flat mesh is `doubleSided`: with no depth test, a closed mesh's back faces would blend in too and raise its opacity */
function handleMaterial(color: number, alpha: number, doubleSided = false): FlatMaterial {
  const material = new FlatMaterial({
    baseColor: color,
    alpha,
    alphaMode: 'blend',
    doubleSided,
    fog: false,
    extraBits: [noExposureBit],
  });

  material._skipsToneCurve = true;
  material.state.depthTest = false;
  material.state.depthMask = false;

  return material;
}

function restColor(handle: GizmoHandle, colors: TransformGizmoColors): ColorSource {
  if (handle.kind === 'center') return CENTER_COLOR;
  if (handle.kind === 'viewRing') return colors.active;

  return colors[AXIS_NAMES[handle.index]];
}

function handleMesh(geometry: Geometry3D, material: FlatMaterial, parent?: Container3D): Mesh3D {
  return new Mesh3D({ geometry, material, castShadow: false, receiveShadow: false, parent });
}

/**
 * The rings' far halves join first: the transparent sort keeps meshes at the same distance in the
 * order they joined, so every far half draws under every near one
 */
function createSet(root: Container3D, handles: GizmoHandle[]): { node: Container3D; handles: GizmoHandle[] } {
  const node = new Container3D({ visible: false, parent: root });

  for (const handle of handles) if (handle.back) node.addChild(handle.back.node);
  for (const handle of handles) node.addChild(handle.node);

  return { node, handles };
}

function axisHandles(shaft: Geometry3D, tip: Geometry3D, tipLength: number): GizmoHandle[] {
  const shaftEnd = AXIS_END - tipLength;

  return UNIT_AXES.map((axis, index): GizmoHandle => {
    const material = handleMaterial(0, 1);
    const node = new Container3D();
    const alongAxis = new Quaternion().setFromUnitVectors(UP, axis);

    handleMesh(shaft, material, node)
      .position.copyFrom(axis)
      .multiplyScalar((AXIS_START + shaftEnd) / 2);
    handleMesh(tip, material, node)
      .position.copyFrom(axis)
      .multiplyScalar(AXIS_END - tipLength / 2);
    for (const mesh of node.children) mesh.quaternion.copyFrom(alongAxis);

    return {
      axis: AXIS_NAMES[index],
      kind: 'axis',
      index,
      axes: [index],
      node,
      material,
      restAlpha: 1,
      shape: {
        kind: 'segment',
        start: axis.clone().multiplyScalar(AXIS_START),
        end: axis.clone().multiplyScalar(AXIS_END),
      },
      back: null,
    };
  });
}

function planeHandles(geometries: GizmoGeometries): GizmoHandle[] {
  return UNIT_AXES.map((normal, index): GizmoHandle => {
    const u = UNIT_AXES[(index + 1) % 3];
    const v = UNIT_AXES[(index + 2) % 3];
    const material = handleMaterial(0, PLANE_ALPHA, true);
    const node = handleMesh(geometries.square, material);

    node.quaternion.setFromUnitVectors(FACING, normal);

    return {
      axis: PLANE_NAMES[index],
      kind: 'plane',
      index,
      axes: [(index + 1) % 3, (index + 2) % 3],
      node,
      material,
      restAlpha: PLANE_ALPHA,
      shape: { kind: 'square', center: new Vector3(), u: u.clone(), v: v.clone(), halfSize: PLANE_SIZE / 2 },
      back: null,
    };
  });
}

function centerHandle(geometry: Geometry3D, radius: number): GizmoHandle {
  const material = handleMaterial(CENTER_COLOR, CENTER_ALPHA);

  return {
    axis: 'xyz',
    kind: 'center',
    index: -1,
    axes: [0, 1, 2],
    node: handleMesh(geometry, material),
    material,
    restAlpha: CENTER_ALPHA,
    shape: { kind: 'sphere', center: new Vector3(), radius },
    back: null,
  };
}

function ringHandles(geometries: GizmoGeometries): GizmoHandle[] {
  return UNIT_AXES.map((_, index): GizmoHandle => {
    const material = handleMaterial(0, 1);
    const half = (): GizmoArcShape => ({
      kind: 'arc',
      u: new Vector3(),
      v: new Vector3(),
      radius: RING_RADIUS,
      arc: Math.PI,
    });

    return {
      axis: AXIS_NAMES[index],
      kind: 'ring',
      index,
      axes: [index],
      node: handleMesh(geometries.halfRing, material),
      material,
      restAlpha: 1,
      shape: half(),
      back: { node: handleMesh(geometries.halfRing, handleMaterial(0, RING_BACK_ALPHA)), shape: half() },
    };
  });
}

function viewRingHandle(geometries: GizmoGeometries): GizmoHandle {
  const material = handleMaterial(0, VIEW_RING_ALPHA);

  return {
    axis: 'view',
    kind: 'viewRing',
    index: -1,
    axes: [],
    node: handleMesh(geometries.viewRing, material),
    material,
    restAlpha: VIEW_RING_ALPHA,
    shape: { kind: 'arc', u: new Vector3(), v: new Vector3(), radius: VIEW_RING_RADIUS, arc: Math.PI * 2 },
    back: null,
  };
}

function posePlane(handle: GizmoHandle, toCamera: Vector3): void {
  const shape = handle.shape as GizmoSquareShape;
  const towardU = componentOf(toCamera, (handle.index + 1) % 3) < 0 ? -PLANE_OFFSET : PLANE_OFFSET;
  const towardV = componentOf(toCamera, (handle.index + 2) % 3) < 0 ? -PLANE_OFFSET : PLANE_OFFSET;

  shape.center.copyFrom(shape.u).multiplyScalar(towardU).addScaledVector(shape.v, towardV);
  handle.node.position.copyFrom(shape.center);
}

function poseViewRing(handle: GizmoHandle, toCamera: Vector3): void {
  const shape = handle.shape as GizmoArcShape;
  const reference = Math.abs(toCamera.y) < 0.9 ? UP : UNIT_AXES[0];

  toCamera.cross(reference, _side).normalize();
  _side.cross(toCamera, _front);
  turnToBasis(handle.node, _side, toCamera, _front);
  shape.u.copyFrom(_side);
  shape.v.copyFrom(_front);
}

/** Turns a node built around +Y so its x, y and z axes lie along the given unit vectors */
function turnToBasis(node: Container3D, x: Vector3, y: Vector3, z: Vector3): void {
  _basis.makeBasis(x, y, z);
  node.quaternion.copyFrom(_turn.setFromRotationMatrix(_basis));
}

function componentOf(vector: Vector3, index: number): number {
  return index === 0 ? vector.x : index === 1 ? vector.y : vector.z;
}
