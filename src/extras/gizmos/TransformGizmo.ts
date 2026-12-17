import type { ColorSource, FederatedPointerEvent, PointData } from 'pixi.js';
import { definedProps, EventEmitter, Point, Ticker, UPDATE_PRIORITY } from 'pixi.js';

import { Matrix4 } from '../../math/matrix/Matrix4';
import { Quaternion } from '../../math/rotation/Quaternion';
import { Plane } from '../../math/shapes/Plane';
import { Ray } from '../../math/shapes/Ray';
import { Vector3 } from '../../math/vector/Vector3';
import { Container3D } from '../../scene/Container3D';
import type { View3D } from '../../scene/View3D';
import { GizmoHandles } from './GizmoHandles';
import type { GizmoHandle } from './GizmoHandles';
import { pickGizmoHandle } from './pickGizmoHandle';

/**
 * What a {@link TransformGizmo}'s handles change: `'translate'` moves the target, `'rotate'` turns
 * it and `'scale'` resizes it
 * @example
 * ```ts
 * const modes: Record<string, TransformGizmoMode> = { w: 'translate', e: 'rotate', r: 'scale' };
 *
 * window.addEventListener('keydown', (event) => {
 *   if (modes[event.key]) gizmo.mode = modes[event.key];
 * });
 * ```
 * @category extras:gizmo
 * @standard
 */
export type TransformGizmoMode = 'translate' | 'rotate' | 'scale';

/**
 * Which axes a {@link TransformGizmo}'s handles follow: the scene's (`'world'`) or the target's
 * own, as it's turned (`'local'`)
 * @example
 * ```ts
 * const space: TransformGizmoSpace = localToggle.checked ? 'local' : 'world';
 * ```
 * @category extras:gizmo
 * @standard
 */
export type TransformGizmoSpace = 'world' | 'local';

/**
 * A {@link TransformGizmo} handle, named for the axes it works along
 *
 * - `'x'`, `'y'`, `'z'`: an arrow, a scale handle or a ring, along or about one axis.
 * - `'xy'`, `'yz'`, `'xz'`: a square that moves or scales along two axes.
 * - `'xyz'`: the centre, which moves the target across the screen or scales it evenly.
 * - `'view'`: the outer ring in `'rotate'` mode, which turns the target about the line of sight.
 * @example
 * ```ts
 * gizmo.on('end', () => {
 *   const axis: TransformGizmoAxis | null = gizmo.axis;
 *   console.log(`dragged ${axis}`);
 * });
 * ```
 * @category extras:gizmo
 * @standard
 */
export type TransformGizmoAxis = 'x' | 'y' | 'z' | 'xy' | 'yz' | 'xz' | 'xyz' | 'view';

/**
 * The colours of a {@link TransformGizmo}'s handles, as in three.js's `TransformControls.setColors`
 *
 * The view's lights, shadows, fog, exposure and tone curve leave them alone, so they draw as set.
 * Post effects run over them with the rest of the frame. While a `'beforeToneMapping'` effect such
 * as bloom is on, the tone curve runs over them too. The centre is white at rest, and a ring's far
 * half draws in its colour, dimmed.
 * @example
 * ```ts
 * const colors: Partial<TransformGizmoColors> = { x: 0xe5484d, y: 0x46a758, z: 0x3e63dd };
 * const gizmo = new TransformGizmo({ view: view3d, colors });
 * ```
 * @category extras:gizmo
 * @standard
 */
export interface TransformGizmoColors {
  /**
   * The x arrow, scale handle and ring, and the square that faces along x
   * @default 0xff0000
   * @example
   * ```ts
   * gizmo.colors = { x: 'tomato' };
   * ```
   */
  x: ColorSource;
  /**
   * The y arrow, scale handle and ring, and the square that faces along y
   * @default 0x00ff00
   * @example
   * ```ts
   * gizmo.colors = { y: 'limegreen' };
   * ```
   */
  y: ColorSource;
  /**
   * The z arrow, scale handle and ring, and the square that faces along z
   * @default 0x0000ff
   * @example
   * ```ts
   * gizmo.colors = { z: 'dodgerblue' };
   * ```
   */
  z: ColorSource;
  /**
   * The handle under the pointer or held, drawn solid, and the outer ring in `'rotate'` mode at a
   * quarter opacity
   * @default 0xffff00
   * @example
   * ```ts
   * gizmo.colors = { active: 0xffffff };
   * ```
   */
  active: ColorSource;
}

/**
 * Constructor options for {@link TransformGizmo}
 *
 * Every field but `view` has a default, and every option is also a property on the instance.
 * @example
 * ```ts
 * const options: TransformGizmoOptions = { view: view3d, mode: 'rotate', rotationSnap: Math.PI / 12 };
 * const gizmo = new TransformGizmo(options);
 * ```
 * @category extras:gizmo
 * @standard
 */
export interface TransformGizmoOptions {
  /**
   * The view whose camera the gizmo faces and whose pointer events it reads; its handles join
   * `view.root`
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d });
   * ```
   */
  view: View3D;
  /**
   * The node the gizmo sits on and changes, or `null` to hide it
   * @default null
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, target: crate });
   * ```
   */
  target?: Container3D | null;
  /**
   * What the handles change
   * @default 'translate'
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, mode: 'rotate' });
   * ```
   */
  mode?: TransformGizmoMode;
  /**
   * Which axes the handles follow; {@link TransformGizmo#space} has the details
   * @default 'world'
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, space: 'local' });
   * ```
   */
  space?: TransformGizmoSpace;
  /**
   * Length of an arrow: in pixels of pixi's global coordinates, or in world units with
   * `fixedSize` off
   * @default 100
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, size: 140 });
   * ```
   */
  size?: number;
  /**
   * Whether the gizmo keeps one size on screen at any distance; {@link TransformGizmo#fixedSize}
   * has the details
   * @default true
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, fixedSize: false, size: 1.5 });
   * ```
   */
  fixedSize?: boolean;
  /**
   * Grid step a move snaps to, in world units, or `null` for none; {@link TransformGizmo#translationSnap}
   * has the details
   * @default null
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, translationSnap: 0.5 });
   * ```
   */
  translationSnap?: number | null;
  /**
   * Step a turn snaps to, in radians, or `null` for none; {@link TransformGizmo#rotationSnap} has the
   * details
   * @default null
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, rotationSnap: Math.PI / 12 });
   * ```
   */
  rotationSnap?: number | null;
  /**
   * Step each scaled axis snaps to, or `null` for none; {@link TransformGizmo#scaleSnap} has the details
   * @default null
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, scaleSnap: 0.25 });
   * ```
   */
  scaleSnap?: number | null;
  /**
   * Whether the handles respond to the pointer
   * @default true
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, enabled: false });
   * ```
   */
  enabled?: boolean;
  /**
   * Whether {@link TransformGizmo#update | update()} runs from `Ticker.shared` every frame;
   * {@link TransformGizmo#autoUpdate} has the details
   * @default true
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, autoUpdate: false });
   *
   * app.ticker.add(() => gizmo.update());
   * ```
   */
  autoUpdate?: boolean;
  /**
   * The handles' colours; those left out keep three.js's
   * @default { x: 0xff0000, y: 0x00ff00, z: 0x0000ff, active: 0xffff00 }
   * @example
   * ```ts
   * const gizmo = new TransformGizmo({ view: view3d, colors: { active: 0xffffff } });
   * ```
   */
  colors?: Partial<TransformGizmoColors>;
}

/** How far from a handle, in pixels, a press still grabs it */
const GRAB_RADIUS = 8;
/** A ring seen closer to edge on than this, as the cosine between its axis and the view, turns by dragging along it */
const RING_EDGE_ON_DOT = 0.2;
/** A drag on the scale centre doubles the target's size for each arrow length on screen it moves right or up */
const UNIFORM_SCALE_BASE = 2;
const COMPONENTS = ['x', 'y', 'z'] as const;
const PRESS_ALIASES = ['mousedowncapture', 'touchstartcapture'] as const;
const RELEASE_ALIASES = [
  'mouseupcapture',
  'touchendcapture',
  'pointertapcapture',
  'clickcapture',
  'tapcapture',
] as const;

const _ray = new Ray();
const _cameraWorld = new Matrix4();
const _matrix = new Matrix4();
const _inverseRotation = new Quaternion();
const _turn = new Quaternion();
const _toCameraLocal = new Vector3();
const _vector = new Vector3();
const _point = new Vector3();
const _arm = new Vector3();
const _next = new Vector3();
const _scaleVector = new Vector3();
const _screenA = new Point();
const _screenB = new Point();

/**
 * Move, rotate and scale handles that edit a node's transform with the pointer, as in an editor
 *
 * Set a {@link TransformGizmo#target | target} and drag an arrow, a square, a ring or the centre.
 * The handles keep the same size on screen at any distance, with a perspective or orthographic
 * camera, unless {@link TransformGizmo#fixedSize | fixedSize} is off. In `'world'`
 * {@link TransformGizmo#space | space} they follow the scene's axes; in `'local'` they turn with
 * the target.
 *
 * A turn writes the target's `quaternion`, which then becomes its rotation in use; its `rotation`
 * and `angle` keep the values they had.
 *
 * A press on a handle belongs to the gizmo: the scene's nodes, the view's plain listeners and an
 * {@link OrbitCamera} never see it, its release or its tap. A press anywhere else passes through,
 * so a click still selects and a drag still orbits. A mouse grabs with its left button only.
 *
 * The handles draw over the scene, except a transparent mesh nearer the camera and anything a pass
 * draws at the `'afterTransparent'` stage. They pick with their own ray tests, not the scene's.
 * @example
 * ```ts
 * import { OrbitCamera, TransformGizmo } from '@pixi/3d/extras';
 * import { Point } from 'pixi.js';
 *
 * new OrbitCamera({ view: view3d });
 * const gizmo = new TransformGizmo({ view: view3d, target: crate, translationSnap: 0.5 });
 * const pressedAt = new Point();
 *
 * // An orbit drag also ends in a tap, so select only when the pointer moved less than 6 pixels
 * view3d.on('pointerdowncapture', (e) => pressedAt.copyFrom(e.global));
 * view3d.on('pointertap', (e) => {
 *   if (Math.hypot(e.global.x - pressedAt.x, e.global.y - pressedAt.y) < 6) gizmo.target = e.target3D;
 * });
 * ```
 * @category extras:gizmo
 * @standard
 */
export class TransformGizmo extends EventEmitter<{
  /**
   * A handle was grabbed, before the drag changes the target
   * @example
   * ```ts
   * gizmo.on('start', () => {
   *   const node = gizmo.target!;
   *
   *   undoStack.push({
   *     node,
   *     position: new Vector3().copyFrom(node.position),
   *     quaternion: new Quaternion().copyFrom(node.quaternion),
   *     scale: new Vector3().copyFrom(node.scale),
   *   });
   * });
   * ```
   */
  start: [];
  /**
   * A drag or {@link TransformGizmo#cancel | cancel()} changed the target's `position`, `quaternion` or `scale`
   * @example
   * ```ts
   * gizmo.on('change', () => inspector.refresh());
   * ```
   */
  change: [];
  /**
   * The handle was let go, or {@link TransformGizmo#cancel | cancel()} ended the drag
   * @example
   * ```ts
   * gizmo.on('end', () => save());
   * ```
   */
  end: [];
}> {
  /**
   * Defaults for every new `TransformGizmo`; an option passed as `undefined` keeps its default
   * @example
   * ```ts
   * TransformGizmo.defaultOptions.size = 120;
   * ```
   */
  public static defaultOptions: Partial<Omit<TransformGizmoOptions, 'view'>> = {
    target: null,
    mode: 'translate',
    space: 'world',
    size: 100,
    fixedSize: true,
    translationSnap: null,
    rotationSnap: null,
    scaleSnap: null,
    enabled: true,
    autoUpdate: true,
    colors: { x: 0xff0000, y: 0x00ff00, z: 0x0000ff, active: 0xffff00 },
  };

  /**
   * The {@link View3D} the gizmo listens on and faces
   * @example
   * ```ts
   * gizmo.view.cursor = gizmo.axis ? 'pointer' : 'default';
   * ```
   */
  public readonly view: View3D;

  /**
   * The node holding the handle meshes, added to `view.root`
   *
   * It takes no pointer events and is hidden while there's no target. Its meshes are ordinary scene
   * nodes that `view3d.root.traverse` reaches, so leave `gizmo.root` out of an outliner or a save.
   * @example
   * ```ts
   * for (const child of view3d.root.children) {
   *   if (child !== gizmo.root) child.traverse(addToOutliner);
   * }
   * ```
   */
  public readonly root: Container3D;

  /**
   * The node the gizmo sits on and changes, or `null` to hide it
   *
   * The handles sit on the point the node turns and scales about, its `position` plus its
   * {@link Container3D#origin | origin}. Clear it when you remove or destroy the node.
   * @example
   * ```ts
   * deleteButton.on('pointertap', () => {
   *   const node = gizmo.target;
   *
   *   gizmo.target = null;
   *   node?.destroy();
   * });
   * ```
   */
  public target: Container3D | null;

  /**
   * What the handles change; takes effect from the next update
   * @example
   * ```ts
   * gizmo.mode = 'scale';
   * ```
   */
  public mode: TransformGizmoMode;

  /**
   * Which axes the handles follow; `'scale'` mode always follows the target's own
   * @example
   * ```ts
   * gizmo.space = gizmo.space === 'world' ? 'local' : 'world';
   * ```
   */
  public space: TransformGizmoSpace;

  /**
   * Length of an arrow: in pixels of pixi's global coordinates, or in world units with
   * {@link TransformGizmo#fixedSize | fixedSize} off
   * @example
   * ```ts
   * gizmo.size = window.matchMedia('(pointer: coarse)').matches ? 140 : 100;
   * ```
   */
  public size = 0;

  /**
   * Whether the gizmo keeps one size on screen at any distance; when it's off, `size` is in world units
   *
   * Turning it off leaves `size` as it is, so set a world length with it.
   * @example
   * ```ts
   * gizmo.fixedSize = false;
   * gizmo.size = 1.5;
   * ```
   */
  public fixedSize: boolean;

  /**
   * Grid step a move snaps to, in world units, or `null` for none
   *
   * In `'world'` space the target's world position, or its origin's when it has one, lands on the
   * grid along each axis it moves on; in `'local'` space the grid runs along the target's own axes.
   * @example
   * ```ts
   * window.addEventListener('keydown', (e) => e.key === 'Control' && (gizmo.translationSnap = 1));
   * window.addEventListener('keyup', (e) => e.key === 'Control' && (gizmo.translationSnap = null));
   * ```
   */
  public translationSnap: number | null;

  /**
   * Step a turn snaps to, in radians, or `null` for none
   *
   * The steps count from the rotation the drag started at.
   * @example
   * ```ts
   * gizmo.rotationSnap = Math.PI / 12;
   * ```
   */
  public rotationSnap: number | null;

  /**
   * Step each scaled axis snaps to, or `null` for none; a scale that would snap to 0 takes one step instead
   * @example
   * ```ts
   * gizmo.scaleSnap = 0.25;
   * ```
   */
  public scaleSnap: number | null;

  /**
   * Whether the handles respond to the pointer; the gizmo still shows while it's off
   * @example
   * ```ts
   * gizmo.enabled = tool === 'select';
   * ```
   */
  public enabled: boolean;

  private _autoUpdate = false;
  private _axis: TransformGizmoAxis | null = null;
  private _paintedMode: TransformGizmoMode | null = null;
  private readonly _colors: TransformGizmoColors = { x: 0, y: 0, z: 0, active: 0 };
  private readonly _handles: GizmoHandles;

  private readonly _center = new Vector3();
  /** The gizmo's axes in the world: the target's rotation in `'local'` space or `'scale'` mode, identity otherwise */
  private readonly _rotation = new Quaternion();
  /** World units per unit of the gizmo's own space, where 1 unit is an arrow's length */
  private _scale = 0;
  /** Pixels per unit of the gizmo's own space at its centre */
  private _unitPixels = 0;
  /** Unit direction from the gizmo's centre toward the camera, in the world */
  private readonly _toCamera = new Vector3();
  private readonly _world = new Matrix4();
  private readonly _worldInverse = new Matrix4();
  /** The point on the picked handle nearest the pointer's ray, in the gizmo's space */
  private readonly _grabPoint = new Vector3();

  /** The pointer whose release the gizmo takes, or `-1`; a cancelled drag keeps it until that release */
  private _dragPointerId = -1;
  private _dragPointerType = '';
  private _dragHandle: GizmoHandle | null = null;
  private _dragMode: TransformGizmoMode = 'translate';
  /** The native event of the last press or release the gizmo took, whose aliases and tap it stops too */
  private _claimedEvent: unknown = null;
  private readonly _pressGlobal = new Point();
  private readonly _dragPlane = new Plane();
  /** Where the press met the drag plane, in the world */
  private readonly _dragStart = new Vector3();
  /** The gizmo's x, y and z axes in the world when the drag started */
  private readonly _dragAxes = [new Vector3(), new Vector3(), new Vector3()] as const;
  /** The axis a ring turns about, in the world */
  private readonly _turnAxis = new Vector3();
  /** The same axis in the target's parent's space, where its quaternion lives; negated when that space is mirrored */
  private readonly _parentTurnAxis = new Vector3();
  private readonly _startCenter = new Vector3();
  private readonly _startPosition = new Vector3();
  private readonly _startQuaternion = new Quaternion();
  private readonly _startScale = new Vector3();
  /** Radians turned so far, summed move by move so a drag can go round more than once */
  private _angle = 0;
  /** From the centre to the pointer's last point on a ring's plane */
  private readonly _lastArm = new Vector3();
  private _turnAlongTangent = false;
  /** Unit screen direction along an edge-on ring where it was grabbed, and the ring's radius in pixels that way */
  private readonly _tangent = new Point();
  private _tangentRadius = 0;

  /**
   * Adds the handles to `options.view.root` and starts listening for the pointer right away
   * @param options - Options for the gizmo
   */
  constructor(options: TransformGizmoOptions) {
    super();

    const opts = { ...TransformGizmo.defaultOptions, ...definedProps(options) };

    this.view = options.view;
    this.target = opts.target!;
    this.mode = opts.mode!;
    this.space = opts.space!;
    this.size = opts.size!;
    this.fixedSize = opts.fixedSize!;
    this.translationSnap = opts.translationSnap!;
    this.rotationSnap = opts.rotationSnap!;
    this.scaleSnap = opts.scaleSnap!;
    this.enabled = opts.enabled!;

    this.root = new Container3D({ label: 'TransformGizmo', visible: false, eventMode: 'none', parent: this.view.root });
    this._handles = new GizmoHandles(this.root);
    this.colors = { ...TransformGizmo.defaultOptions.colors, ...options.colors };

    const view = this.view;

    view.on('pointerdowncapture', this._onPointerDown);
    view.on('globalpointermove', this._onPointerMove);
    view.on('pointerupcapture', this._onPointerUp);
    view.on('pointerupoutside', this._onPointerUp);
    for (const type of PRESS_ALIASES) view.on(type, this._onClaimedEvent);
    for (const type of RELEASE_ALIASES) view.on(type, this._onClaimedEvent);

    this.autoUpdate = opts.autoUpdate!;
    this.update();
  }

  /**
   * The handle under the pointer or held, or `null`
   *
   * A touch has no hover, so on a touch screen it's set only from `start` to `end`.
   * @example
   * ```ts
   * gizmo.view.cursor = gizmo.axis ? 'pointer' : 'default';
   * ```
   */
  public get axis(): TransformGizmoAxis | null {
    return this._axis;
  }

  /**
   * The handles' colours
   *
   * Setting it changes the colours given and keeps the rest.
   * @example
   * ```ts
   * gizmo.colors = { active: 0xffffff };
   * ```
   */
  public get colors(): Readonly<TransformGizmoColors> {
    return this._colors;
  }

  /**
   * Sets some or all of the handles' colours
   * @param value - The colours to change; those left out stay as they are.
   */
  public set colors(value: Partial<TransformGizmoColors>) {
    Object.assign(this._colors, definedProps(value));
    this._paint();
  }

  /**
   * Whether a drag is under way, from `start` until `end`
   * @example
   * ```ts
   * app.ticker.add(() => (statusBar.text = gizmo.dragging ? `dragging ${gizmo.axis}` : ''));
   * ```
   */
  public get dragging(): boolean {
    return this._dragHandle !== null;
  }

  /**
   * Whether {@link TransformGizmo#update | update()} runs from `Ticker.shared` every frame
   *
   * A default pixi `Application` renders from `app.ticker`, not `Ticker.shared`, so a camera or
   * target that moves in `app.ticker` can leave the gizmo a frame behind. Turn this off and update
   * from `app.ticker`, after whatever moves them, to keep it in step.
   * @example
   * ```ts
   * gizmo.autoUpdate = false;
   * app.ticker.add(() => {
   *   orbit.update();
   *   gizmo.update();
   * });
   * ```
   */
  public get autoUpdate(): boolean {
    return this._autoUpdate;
  }

  /**
   * Sets whether `update()` runs from `Ticker.shared`
   * @param value - `true` to update every frame
   */
  public set autoUpdate(value: boolean) {
    if (value === this._autoUpdate) return;

    this._autoUpdate = value;

    if (value) {
      Ticker.shared.add(this._onTick, undefined, UPDATE_PRIORITY.NORMAL);
    } else {
      Ticker.shared.remove(this._onTick);
    }
  }

  /**
   * Places the handles on the target, and sizes and turns them for the camera
   *
   * Runs every frame while {@link TransformGizmo#autoUpdate | autoUpdate} is on, and before each
   * press and hover, so the handles the pointer picks are where they draw.
   * @example
   * ```ts
   * app.ticker.add(() => gizmo.update());
   * ```
   */
  public update(): void {
    const target = this.target;

    this.root.visible = target !== null && this._place(target);
  }

  /**
   * Ends the drag and puts the target back where it was when the drag started
   *
   * Emits `change` if the target had moved, then `end`. The gizmo still takes the held pointer's
   * release, so it doesn't reach the scene as a tap. Does nothing while no handle is held.
   * @example
   * ```ts
   * window.addEventListener('keydown', (e) => {
   *   if (e.key !== 'Escape') return;
   *   if (gizmo.dragging) gizmo.cancel();
   *   else gizmo.target = null;
   * });
   * ```
   */
  public cancel(): void {
    if (!this._dragHandle) return;

    const target = this.target;
    const position = this._startPosition;
    const quaternion = this._startQuaternion;
    const scale = this._startScale;

    if (
      target &&
      !(target.position.equals(position) && target.quaternion.equals(quaternion) && target.scale.equals(scale))
    ) {
      target.position.copyFrom(position);
      target.quaternion.copyFrom(quaternion);
      target.scale.copyFrom(scale);
      this.emit('change');
    }

    this._stopDrag();
  }

  /**
   * Stops listening for the pointer and auto-updating, removes every `start`, `change` and `end`
   * listener, and destroys the handles with their geometries and materials
   *
   * The target is left as it is. Calling it again does nothing.
   * @example
   * ```ts
   * gizmo.destroy();
   * ```
   */
  public destroy(): void {
    this.autoUpdate = false;

    const view = this.view;

    view.off('pointerdowncapture', this._onPointerDown);
    view.off('globalpointermove', this._onPointerMove);
    view.off('pointerupcapture', this._onPointerUp);
    view.off('pointerupoutside', this._onPointerUp);
    for (const type of PRESS_ALIASES) view.off(type, this._onClaimedEvent);
    for (const type of RELEASE_ALIASES) view.off(type, this._onClaimedEvent);

    this.root.destroy({ children: true, geometry: true, material: true });
    (this._handles as GizmoHandles | null) = null;
    this.target = null;
    this._axis = null;
    this._dragHandle = null;
    this._claimedEvent = null;
    this._dragPointerId = -1;

    this.removeAllListeners();
  }

  /** @returns `false` when the target's centre is behind the camera or the view has no area */
  private _place(target: Container3D): boolean {
    const view = this.view;
    const center = this._center.copyFrom(target.position);

    if (target._origin !== null) center.add(target._origin);
    if (target.parent) target.parent.toGlobal(center, center);

    view.camera.getGlobalTransform(_cameraWorld);

    const atCenter = view.worldToScreen(center, _screenA);
    if (!atCenter) return false;

    _vector.setFromMatrixColumn(_cameraWorld, 0).normalize().add(center);
    const atRight = view.worldToScreen(_vector, _screenB)!;
    const pixelsPerUnit = Math.hypot(atRight.x - atCenter.x, atRight.y - atCenter.y);
    if (!(pixelsPerUnit > 0)) return false;

    const mode = this.mode;

    this._scale = this.fixedSize ? this.size / pixelsPerUnit : this.size;
    this._unitPixels = this._scale * pixelsPerUnit;

    if (view.camera.mode === 'perspective') {
      const e = _cameraWorld.elements;

      this._toCamera.set(e[12] - center.x, e[13] - center.y, e[14] - center.z).normalize();
    } else {
      this._toCamera.setFromMatrixColumn(_cameraWorld, 2).normalize();
    }

    if (this.space === 'local' || mode === 'scale') {
      target.getGlobalTransform(_matrix).decompose(_vector, this._rotation, _scaleVector);
    } else {
      this._rotation.identity();
    }

    this._world.compose(center, this._rotation, _scaleVector.set(this._scale));
    this._worldInverse.getInverse(this._world);
    this._placeRoot();

    this._toCamera.applyQuaternion(_inverseRotation.copyFrom(this._rotation).inverse(), _toCameraLocal);
    this._handles.pose(mode, _toCameraLocal);
    if (mode !== this._paintedMode) this._paint();

    return true;
  }

  /** Gives the root the gizmo's world transform under whatever parent it has */
  private _placeRoot(): void {
    const root = this.root;
    const parent = root.parent;

    if (parent) {
      parent.getGlobalTransform(_matrix).getInverse(_matrix).multiply(this._world);
    } else {
      _matrix.copyFrom(this._world);
    }

    _matrix.decompose(_vector, _turn, _scaleVector);
    root.position.copyFrom(_vector);
    root.quaternion.copyFrom(_turn);
    root.scale.copyFrom(_scaleVector);
  }

  private _pick(global: PointData): GizmoHandle | null {
    this.update();
    if (!this.root.visible) return null;

    const ray = this.view.screenToRay(global, _ray).applyMatrix4(this._worldInverse);

    return pickGizmoHandle(ray, this._handles.handlesFor(this.mode), GRAB_RADIUS / this._unitPixels, this._grabPoint);
  }

  private _setAxis(axis: TransformGizmoAxis | null): void {
    if (axis === this._axis) return;

    this._axis = axis;
    this._paint();
  }

  private _paint(): void {
    this._paintedMode = this.mode;
    this._handles.paint(this.mode, this._axis, this._colors);
  }

  private _claim(event: FederatedPointerEvent): void {
    this._claimedEvent = event.nativeEvent;
    event.stopPropagation();
  }

  private readonly _onTick = (): void => {
    this.update();
  };

  /** A primary press of the held drag's pointer type means its release never came, since pixi sends no `pointercancel` */
  private readonly _onPointerDown = (event: FederatedPointerEvent): void => {
    if (this._dragPointerId !== -1) {
      if (!event.isPrimary || event.pointerType !== this._dragPointerType) return;
      this._endDrag();
    }
    if (!this.enabled || event.button !== 0) return;

    const handle = this._pick(event.global);

    if (handle && this._startDrag(handle, event)) this._claim(event);
  };

  private readonly _onClaimedEvent = (event: FederatedPointerEvent): void => {
    if (event.nativeEvent === this._claimedEvent) event.stopPropagation();
  };

  private readonly _onPointerMove = (event: FederatedPointerEvent): void => {
    if (event.pointerId === this._dragPointerId) {
      if (this._dragHandle) this._drag(event.global);

      return;
    }
    if (this._dragPointerId !== -1 || event.pointerType === 'touch') return;

    const hovers = this.enabled && event.buttons === 0 && event.target === this.view;

    this._setAxis(hovers ? (this._pick(event.global)?.axis ?? null) : null);
  };

  private readonly _onPointerUp = (event: FederatedPointerEvent): void => {
    if (event.pointerId !== this._dragPointerId) return;

    this._claim(event);
    this._endDrag();
  };

  private _endDrag(): void {
    this._dragPointerId = -1;
    this._stopDrag();
  }

  /** Leaves the pointer held, so its release is still taken */
  private _stopDrag(): void {
    if (!this._dragHandle) return;

    this._dragHandle = null;
    this.emit('end');
    if (this._dragPointerType === 'touch') this._setAxis(null);
  }

  /** @returns `false` when the press can't start a drag, such as on a drag plane seen edge on */
  private _startDrag(handle: GizmoHandle, event: FederatedPointerEvent): boolean {
    const target = this.target!;
    const center = this._center;
    const toCamera = this._toCamera;
    const axes = this._dragAxes;

    _matrix.makeRotationFromQuaternion(this._rotation);
    for (let i = 0; i < 3; i++) axes[i].setFromMatrixColumn(_matrix, i);

    this._turnAlongTangent = false;

    switch (handle.kind) {
      case 'axis': {
        const axis = axes[handle.index];

        _vector.copyFrom(axis).multiplyScalar(-toCamera.dot(axis)).add(toCamera).normalize();
        break;
      }
      case 'plane':
        _vector.copyFrom(axes[handle.index]);
        break;
      case 'center':
        _vector.copyFrom(toCamera);
        break;
      case 'ring':
        this._turnAxis.copyFrom(axes[handle.index]);
        _vector.copyFrom(this._turnAxis);
        this._turnAlongTangent = Math.abs(this._turnAxis.dot(toCamera)) < RING_EDGE_ON_DOT;
        break;
      case 'viewRing':
        this._turnAxis.copyFrom(toCamera);
        _vector.copyFrom(toCamera);
        break;
    }

    if (this._turnAlongTangent) {
      if (!this._measureTangent()) return false;
    } else {
      this._dragPlane.setFromNormalAndCoplanarPoint(_vector, center);
      if (!this.view.screenToWorld(event.global, this._dragPlane, this._dragStart)) return false;
      this._lastArm.copyFrom(this._dragStart).subtract(center);
    }

    target.updateLocalTransform();
    this._startCenter.copyFrom(center);
    this._startPosition.copyFrom(target.position);
    this._startQuaternion.copyFrom(target.quaternion);
    this._startScale.copyFrom(target.scale);

    this._parentTurnAxis.copyFrom(this._turnAxis);
    if (target.parent) {
      const parentWorld = target.parent.getGlobalTransform(_matrix);

      if (parentWorld.determinant() < 0) this._parentTurnAxis.negate();
      this._parentTurnAxis.transformDirection(parentWorld.getInverse(parentWorld));
    }

    this._pressGlobal.copyFrom(event.global);
    this._angle = 0;
    this._dragPointerId = event.pointerId;
    this._dragPointerType = event.pointerType;
    this._dragHandle = handle;
    this._dragMode = this.mode;
    this._setAxis(handle.axis);
    this.emit('start');

    return true;
  }

  /** Measures which way, and how many pixels round, an edge-on ring runs on screen where it was grabbed */
  private _measureTangent(): boolean {
    const center = this._center;
    const grab = _point.copyFrom(this._grabPoint).applyAffineMatrix4(this._world);
    const tangent = this._turnAxis.cross(_arm.copyFrom(grab).subtract(center), _next).normalize();

    const from = this.view.worldToScreen(grab, _screenA);
    const to = this.view.worldToScreen(grab.addScaledVector(tangent, this._scale), _screenB);
    if (!from || !to) return false;

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (!(length > 0)) return false;

    this._tangent.set(dx / length, dy / length);
    this._tangentRadius = length;

    return true;
  }

  private _drag(global: PointData): void {
    const target = this.target;
    if (!target) return;

    switch (this._dragMode) {
      case 'translate':
        this._translate(target, global);
        break;
      case 'rotate':
        this._rotate(target, global);
        break;
      case 'scale':
        this._resize(target, global);
        break;
    }
  }

  private _translate(target: Container3D, global: PointData): void {
    if (!this.view.screenToWorld(global, this._dragPlane, _point)) return;

    const handle = this._dragHandle!;
    const offset = _point.subtract(this._dragStart);

    if (handle.kind === 'axis') {
      const axis = this._dragAxes[handle.index];
      const along = offset.dot(axis);

      offset.copyFrom(axis).multiplyScalar(along);
    }

    const next = _next.copyFrom(this._startCenter).add(offset);
    const snap = this.translationSnap;

    if (snap) {
      for (const index of handle.axes) {
        const axis = this._dragAxes[index];
        const along = next.dot(axis);

        next.addScaledVector(axis, Math.round(along / snap) * snap - along);
      }
    }

    if (target.parent) target.parent.toLocal(next, undefined, next);
    if (target._origin !== null) next.subtract(target._origin);
    if (target.position.equals(next)) return;

    target.position.copyFrom(next);
    this.emit('change');
  }

  private _rotate(target: Container3D, global: PointData): void {
    let angle: number;

    if (this._turnAlongTangent) {
      const dx = global.x - this._pressGlobal.x;
      const dy = global.y - this._pressGlobal.y;

      angle = (dx * this._tangent.x + dy * this._tangent.y) / this._tangentRadius;
    } else {
      if (!this.view.screenToWorld(global, this._dragPlane, _point)) return;

      const arm = _point.subtract(this._startCenter);
      const last = this._lastArm;

      this._angle += Math.atan2(_arm.copyFrom(last).cross(arm).dot(this._turnAxis), last.dot(arm));
      last.copyFrom(arm);
      angle = this._angle;
    }

    const snap = this.rotationSnap;
    if (snap) angle = Math.round(angle / snap) * snap;

    _turn.setFromAxisAngle(this._parentTurnAxis, angle).multiply(this._startQuaternion);
    if (target.quaternion.equals(_turn)) return;

    target.quaternion = _turn;
    this.emit('change');
  }

  private _resize(target: Container3D, global: PointData): void {
    const handle = this._dragHandle!;
    let ratio: number;

    if (handle.kind === 'center') {
      const rise = global.x - this._pressGlobal.x - (global.y - this._pressGlobal.y);

      ratio = UNIFORM_SCALE_BASE ** (rise / this._unitPixels);
    } else {
      if (!this.view.screenToWorld(global, this._dragPlane, _point)) return;

      const arm = _point.subtract(this._startCenter);
      const startArm = _arm.copyFrom(this._dragStart).subtract(this._startCenter);

      if (handle.kind === 'axis') {
        const axis = this._dragAxes[handle.index];

        ratio = arm.dot(axis) / startArm.dot(axis);
      } else {
        ratio = (Math.sign(arm.dot(startArm)) * arm.magnitude()) / startArm.magnitude();
      }
      if (!Number.isFinite(ratio)) return;
    }

    const next = _next.copyFrom(this._startScale);
    const snap = this.scaleSnap;

    for (const index of handle.axes) {
      const component = COMPONENTS[index];
      const scaled = next[component] * ratio;

      next[component] = snap ? Math.round(scaled / snap) * snap || snap : scaled;
    }

    if (target.scale.equals(next)) return;

    target.scale.copyFrom(next);
    this.emit('change');
  }
}
