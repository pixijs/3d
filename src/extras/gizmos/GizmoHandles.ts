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
import type { GizmoHandleShape } from './pickGizmoHandle';
import type { TransformGizmoAxis, TransformGizmoColors, TransformGizmoMode } from './TransformGizmo';

/**
 * One grabbable part of a {@link TransformGizmo}
 * @internal
 */
export interface GizmoHandle {
  readonly axis: TransformGizmoAxis;
  readonly kind: 'axis' | 'plane' | 'center' | 'ring' | 'viewRing';
  /** The gizmo axis, 0 to 2, an `axis` handle runs along, a `ring` turns about, or a `plane` faces along */
  readonly index: number;
  /** The gizmo axes a drag moves or scales along, for snapping */
  readonly axes: readonly number[];
  readonly node: Container3D;
  readonly material: FlatMaterial;
  /** Opacity while not lit by the pointer */
  readonly alpha: number;
  /** Refreshed by `pose`, which also moves the node to match */
  readonly shape: GizmoHandleShape;
}

/** Lengths in the gizmo's own space, where 1 unit is the gizmo's `size` on screen */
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
const RING_RADIUS = 1;
const VIEW_RING_RADIUS = 1.22;
const RING_TUBE = 0.014;

/** Cosines between an axis and the view past which its handle hides, edge on to the screen, as three.js's gizmo does */
const AXIS_HIDE_DOT = 0.99;
const PLANE_HIDE_DOT = 0.2;
/** Past this a ring is seen nearly face on, and shows whole rather than only its half toward the camera */
const RING_WHOLE_DOT = 0.95;

/** three.js's colours and opacities for the parts {@link TransformGizmoColors} leaves out */
const CENTER_COLOR = 0xffffff;
const CENTER_ALPHA = 0.25;
const OUTLINE_COLOR = 0x787878;
const PLANE_ALPHA = 0.5;
const VIEW_RING_ALPHA = 0.25;

const AXIS_NAMES = ['x', 'y', 'z'] as const;
const PLANE_NAMES = ['yz', 'xz', 'xy'] as const;
const UNIT_AXES: readonly Vector3[] = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
const UP = UNIT_AXES[1];
const FACING = UNIT_AXES[2];

const _basis = new Matrix4();
const _turn = new Quaternion();
const _front = new Vector3();
const _side = new Vector3();

/** The geometries every handle draws with, built once per gizmo */
interface GizmoGeometries {
  shaft: Geometry3D;
  scaleShaft: Geometry3D;
  head: Geometry3D;
  tip: Geometry3D;
  square: Geometry3D;
  sphere: Geometry3D;
  cube: Geometry3D;
  halfRing: Geometry3D;
  wholeRing: Geometry3D;
  viewRing: Geometry3D;
}

/**
 * The meshes of a {@link TransformGizmo}'s three modes, built once, and the per-frame layout that
 * turns them toward the camera
 *
 * Each part is its own mesh at its own centre, since the gizmo draws in the transparent pass with
 * no depth test and the pass's back-to-front sort by mesh position is what layers the parts.
 * @internal
 */
export class GizmoHandles {
  private readonly _sets: Record<TransformGizmoMode, { node: Container3D; handles: GizmoHandle[] }>;
  private readonly _geometries: GizmoGeometries;
  /**
   * The circle in `'rotate'` mode that faces the camera at the rings' radius, as three.js's grey
   * one does, joining the ends of the rings' halves; it takes no press
   */
  private readonly _outline: Mesh3D;

  constructor(root: Container3D) {
    const geometries = createGeometries();

    this._geometries = geometries;
    this._outline = handleMesh(geometries.wholeRing, handleMaterial(OUTLINE_COLOR, 1));
    this._sets = {
      translate: createSet(root, [
        ...axisHandles(geometries.shaft, AXIS_END - HEAD_LENGTH, geometries.head, HEAD_LENGTH),
        ...planeHandles(geometries),
        centerHandle(geometries.sphere, CENTER_RADIUS),
      ]),
      rotate: createSet(root, [...ringHandles(geometries), viewRingHandle(geometries)], this._outline),
      scale: createSet(root, [
        ...axisHandles(geometries.scaleShaft, AXIS_END - SCALE_TIP, geometries.tip, SCALE_TIP),
        ...planeHandles(geometries),
        centerHandle(geometries.cube, SCALE_CENTER * 0.7),
      ]),
    };
  }

  /**
   * The handles of one mode
   * @param mode - The mode.
   */
  public handlesFor(mode: TransformGizmoMode): readonly GizmoHandle[] {
    return this._sets[mode].handles;
  }

  /**
   * Shows one mode's handles and lays them out for the view, hiding those seen edge on, putting
   * the plane handles on the camera's side and turning the rings' near halves toward it
   * @param mode - The mode to show.
   * @param toCamera - Unit direction from the gizmo's centre toward the camera, in the gizmo's space.
   */
  public pose(mode: TransformGizmoMode, toCamera: Vector3): void {
    this._sets.translate.node.visible = mode === 'translate';
    this._sets.rotate.node.visible = mode === 'rotate';
    this._sets.scale.node.visible = mode === 'scale';

    const handles = this._sets[mode].handles;

    if (mode === 'rotate') faceCamera(this._outline, toCamera);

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
          this._poseRing(handle, toCamera, facing);
          break;
        case 'viewRing':
          poseViewRing(handle, toCamera);
          break;
        case 'center':
          break;
      }
    }
  }

  /**
   * Colours one mode's handles, lighting the active one solid in `colors.active`; as in three.js, a
   * square or the centre also lights the arrows or rings of the axes in its name
   * @param mode - The mode whose handles to colour.
   * @param active - The handle under the pointer or held, or `null`.
   * @param colors - The gizmo's colours.
   */
  public paint(mode: TransformGizmoMode, active: TransformGizmoAxis | null, colors: TransformGizmoColors): void {
    const handles = this._sets[mode].handles;

    for (let i = 0; i < handles.length; i++) {
      const handle = handles[i];
      const lit =
        active !== null && (handle.axis === active || (handle.axis.length === 1 && active.includes(handle.axis)));

      handle.material.baseColor = lit ? colors.active : restColor(handle, colors);
      handle.material.alpha = lit ? 1 : handle.alpha;
    }
  }

  /** Destroys the geometries, including any ring shape no mesh shows at the time */
  public destroy(): void {
    const geometries = this._geometries;

    for (const name in geometries) geometries[name as keyof GizmoGeometries].destroy();
  }

  /**
   * Shows the half of the ring toward the camera, as Unity's and Blender's gizmos do, so a ring is
   * never grabbed from behind; seen nearly face on, all of it
   */
  private _poseRing(handle: GizmoHandle, toCamera: Vector3, facing: number): void {
    const mesh = handle.node as Mesh3D;
    const shape = handle.shape as Extract<GizmoHandleShape, { kind: 'arc' }>;
    const axis = UNIT_AXES[handle.index];
    const whole = Math.abs(facing) > RING_WHOLE_DOT;
    const geometry = whole ? this._geometries.wholeRing : this._geometries.halfRing;

    if (whole) _front.copyFrom(UNIT_AXES[(handle.index + 1) % 3]);
    else _front.copyFrom(axis).multiplyScalar(-facing).add(toCamera).normalize();

    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    axis.cross(_front, _side);
    turnToBasis(mesh, _side, axis, _front);
    shape.u.copyFrom(_side);
    shape.v.copyFrom(_front);
    shape.arc = whole ? Math.PI * 2 : Math.PI;
  }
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
    wholeRing: new TorusGeometry({ radius: RING_RADIUS, ...ring, tubularSegments: 128 }),
    viewRing: new TorusGeometry({ radius: VIEW_RING_RADIUS, ...ring, tubularSegments: 128 }),
  };
}

/**
 * A flat colour that draws over the whole scene, as three.js's gizmo material does: unlit, with no
 * fog, exposure or tone curve, in the transparent pass with no depth test or write
 */
function handleMaterial(color: number, alpha: number): FlatMaterial {
  const material = new FlatMaterial({
    baseColor: color,
    alpha,
    alphaMode: 'blend',
    doubleSided: true,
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

/** `under` joins first, so where it and a handle meet at the same distance, the handle draws on top */
function createSet(
  root: Container3D,
  handles: GizmoHandle[],
  under?: Container3D,
): { node: Container3D; handles: GizmoHandle[] } {
  const node = new Container3D({ visible: false, parent: root });

  if (under) node.addChild(under);
  for (const handle of handles) node.addChild(handle.node);

  return { node, handles };
}

/** Arrows for translate, or sticks ending in a cube for scale: a shaft from near the centre, then a tip */
function axisHandles(shaft: Geometry3D, shaftEnd: number, tip: Geometry3D, tipLength: number): GizmoHandle[] {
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
      alpha: 1,
      shape: {
        kind: 'segment',
        start: axis.clone().multiplyScalar(AXIS_START),
        end: axis.clone().multiplyScalar(AXIS_END),
      },
    };
  });
}

/** Squares between two axes, coloured like the axis they face along, as three.js's are */
function planeHandles(geometries: GizmoGeometries): GizmoHandle[] {
  return UNIT_AXES.map((normal, index): GizmoHandle => {
    const u = UNIT_AXES[(index + 1) % 3];
    const v = UNIT_AXES[(index + 2) % 3];
    const material = handleMaterial(0, PLANE_ALPHA);
    const node = handleMesh(geometries.square, material);

    node.quaternion.setFromUnitVectors(FACING, normal);

    return {
      axis: PLANE_NAMES[index],
      kind: 'plane',
      index,
      axes: [(index + 1) % 3, (index + 2) % 3],
      node,
      material,
      alpha: PLANE_ALPHA,
      shape: { kind: 'square', center: new Vector3(), u: u.clone(), v: v.clone(), halfSize: PLANE_SIZE / 2 },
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
    alpha: CENTER_ALPHA,
    shape: { kind: 'sphere', center: new Vector3(), radius },
  };
}

function ringHandles(geometries: GizmoGeometries): GizmoHandle[] {
  return UNIT_AXES.map((_, index): GizmoHandle => {
    const material = handleMaterial(0, 1);

    return {
      axis: AXIS_NAMES[index],
      kind: 'ring',
      index,
      axes: [index],
      node: handleMesh(geometries.halfRing, material),
      material,
      alpha: 1,
      shape: { kind: 'arc', u: new Vector3(), v: new Vector3(), radius: RING_RADIUS, arc: Math.PI },
    };
  });
}

/** The outer ring, which always faces the camera and turns the target about the line of sight */
function viewRingHandle(geometries: GizmoGeometries): GizmoHandle {
  const material = handleMaterial(0, VIEW_RING_ALPHA);

  return {
    axis: 'view',
    kind: 'viewRing',
    index: -1,
    axes: [],
    node: handleMesh(geometries.viewRing, material),
    material,
    alpha: VIEW_RING_ALPHA,
    shape: { kind: 'arc', u: new Vector3(), v: new Vector3(), radius: VIEW_RING_RADIUS, arc: Math.PI * 2 },
  };
}

/** Moves a plane handle into the quarter between its two axes that faces the camera */
function posePlane(handle: GizmoHandle, toCamera: Vector3): void {
  const shape = handle.shape as Extract<GizmoHandleShape, { kind: 'square' }>;
  const towardU = componentOf(toCamera, (handle.index + 1) % 3) < 0 ? -PLANE_OFFSET : PLANE_OFFSET;
  const towardV = componentOf(toCamera, (handle.index + 2) % 3) < 0 ? -PLANE_OFFSET : PLANE_OFFSET;

  shape.center.copyFrom(shape.u).multiplyScalar(towardU).addScaledVector(shape.v, towardV);
  handle.node.position.copyFrom(shape.center);
}

function poseViewRing(handle: GizmoHandle, toCamera: Vector3): void {
  const shape = handle.shape as Extract<GizmoHandleShape, { kind: 'arc' }>;

  faceCamera(handle.node, toCamera);
  shape.u.copyFrom(_side);
  shape.v.copyFrom(_front);
}

/** Turns a ring built around +Y to face the camera, leaving its in-plane axes in `_side` and `_front` */
function faceCamera(node: Container3D, toCamera: Vector3): void {
  const reference = Math.abs(toCamera.y) < 0.9 ? UP : UNIT_AXES[0];

  toCamera.cross(reference, _side).normalize();
  _side.cross(toCamera, _front);
  turnToBasis(node, _side, toCamera, _front);
}

/** Turns a node built around +Y so its x, y and z axes lie along the given unit vectors */
function turnToBasis(node: Container3D, x: Vector3, y: Vector3, z: Vector3): void {
  _basis.makeBasis(x, y, z);
  node.quaternion.copyFrom(_turn.setFromRotationMatrix(_basis));
}

function componentOf(vector: Vector3, index: number): number {
  return index === 0 ? vector.x : index === 1 ? vector.y : vector.z;
}
