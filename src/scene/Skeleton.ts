import { definedProps } from 'pixi.js';

import { Matrix4 } from '../math/matrix/Matrix4';
import { BONE_MATRIX_FLOATS } from '../pipes/mesh/stores/BonePit';
import type { Container3D } from './Container3D';

const _bindShape = new Matrix4();

let nextWorldId = 0;

/**
 * Constructor options for {@link Skeleton}
 *
 * A {@link Model3D} builds its skeletons from the file's skins, so you only need these to rig a
 * mesh in code. Nodes are numbered from 0.
 * @example
 * ```ts
 * const inverseBindMatrices = new Float32Array(32);
 *
 * inverseBindMatrices.set(new Matrix4().elements, 0);
 * inverseBindMatrices.set(new Matrix4().makeTranslation(0, -1, 0).elements, 16);
 *
 * const options: SkeletonOptions = {
 *   parent: new Int16Array([-1, 0]),
 *   joints: new Int16Array([0, 1]),
 *   inverseBindMatrices,
 *   labels: ['base', 'tip'],
 * };
 * ```
 * @category scene
 * @standard
 */
export interface SkeletonOptions {
  /**
   * Parent of each node, as a node index, or `-1` for a root; its length is the node count
   *
   * A parent must come before its children.
   * @example
   * ```ts
   * const chain = new Skeleton({ parent: new Int16Array([-1, 0, 1]), joints, inverseBindMatrices });
   * ```
   */
  parent: Int16Array;
  /**
   * The nodes that are joints, as node indices; its length is the joint count
   *
   * A skinned geometry's `joints` attribute indexes this list, not the nodes, as glTF's `JOINTS_0`
   * does. Nodes left out only carry the joints below them.
   * @example
   * ```ts
   * const arm = new Skeleton({
   *   parent: new Int16Array([-1, 0, 1]),
   *   joints: new Int16Array([1, 2]),
   *   inverseBindMatrices,
   * });
   * ```
   */
  joints: Int16Array;
  /**
   * One column-major 4x4 matrix per joint, in `joints` order, taking a vertex from the bind pose
   * into the joint's space
   * @example
   * ```ts
   * const inverseBindMatrices = new Float32Array(32);
   *
   * inverseBindMatrices.set(new Matrix4().elements, 0);
   * inverseBindMatrices.set(new Matrix4().makeTranslation(0, -1, 0).elements, 16);
   * ```
   */
  inverseBindMatrices: Float32Array;
  /**
   * A label for each node, in node order, so {@link Skeleton#indexOf | indexOf} can find it
   * @example
   * ```ts
   * const tail = new Skeleton({ parent, joints, inverseBindMatrices, labels: ['base', 'tip'] });
   * const tip = tail.indexOf('tip');
   * ```
   */
  labels?: string[];
  /**
   * The transform the skinned mesh was bound at, as a column-major 4x4 matrix; the identity when
   * left out
   *
   * Give the mesh the same transform: its bounds then measure the bind pose, and the bone matrices
   * cancel it, so the skin still draws where the joints put it. It must be a position, rotation and
   * scale with no shear. A {@link Model3D} works it out from the file.
   * @example
   * ```ts
   * mesh.scale.set(100, 100, 100);
   * mesh.updateLocalTransform();
   *
   * const skeleton = new Skeleton({
   *   parent,
   *   joints,
   *   inverseBindMatrices,
   *   bindShapeMatrix: mesh.localTransform.toArray(),
   * });
   * ```
   * @advanced
   */
  bindShapeMatrix?: Float32Array;
}

/**
 * The bones of a skinned {@link Mesh3D}, and their pose
 *
 * A {@link Model3D} builds one per skin in its file and gives it to every mesh that skin deforms,
 * so you rarely build one yourself. The bones are numbered nodes: the joints that deform the mesh,
 * plus the nodes above them. Each node's local position, rotation and scale sit in the flat arrays
 * {@link Skeleton#localPosition | localPosition}, {@link Skeleton#localRotation | localRotation}
 * and {@link Skeleton#localScale | localScale}.
 *
 * To pose a bone, write into those arrays and set {@link Skeleton#dirty | dirty}, or call
 * {@link Skeleton#setLocalTRS | setLocalTRS}, which does both. In a {@link Model3D}, a bone with a
 * mesh under it, such as a hand holding a sword, is also one of the model's nodes and follows that
 * node, so move the node instead. The view recomputes a dirty
 * skeleton's matrices before it draws. A playing animation rewrites the bones it drives on every
 * update, so a change you make to one of those lasts only until then.
 *
 * A skeleton from a {@link Model3D} shares its `parent`, `joints` and `inverseBindMatrices` with
 * every model built from the same source, so don't write into them. A skeleton holds no GPU memory.
 * @example
 * ```ts
 * const skeleton = robot.skeletons[0];
 * const head = skeleton.indexOf('Head');
 * const half = Math.PI / 12;
 *
 * // Set the head's local rotation to 30 degrees around Y.
 * skeleton.localRotation.set([0, Math.sin(half), 0, Math.cos(half)], head * 4);
 * skeleton.dirty = true;
 * ```
 * @see {@link SkeletonOptions} For constructor options.
 * @category scene
 * @standard
 */
export class Skeleton {
  /**
   * Defaults for every new `Skeleton`, empty to start; an option passed as `undefined` keeps its
   * default
   * @advanced
   */
  public static defaultOptions: Partial<SkeletonOptions> = {};

  /** Number of nodes: the joints plus the nodes above them */
  // oxlint-disable-next-line pixijs-3d/require-standard-example -- read-only state
  public readonly nodeCount: number = 0;
  /** Number of joints, the nodes that deform the mesh */
  // oxlint-disable-next-line pixijs-3d/require-standard-example -- read-only state
  public readonly jointCount: number = 0;

  /**
   * Parent of each node, as a node index, or `-1` for a root
   * @example
   * ```ts
   * const shoulder = skeleton.parent[skeleton.indexOf('UpperArm')];
   * ```
   */
  public readonly parent: Int16Array;
  /**
   * The node index of each joint
   * @example
   * ```ts
   * const handJoint = skeleton.joints.indexOf(skeleton.indexOf('Hand'));
   * ```
   */
  public readonly joints: Int16Array;

  /**
   * One column-major 4x4 matrix per joint, taking a vertex from the bind pose into the joint's space
   * @advanced
   */
  public readonly inverseBindMatrices: Float32Array;

  /**
   * Local position of each node, three floats per node: `x, y, z`
   * @example
   * ```ts
   * const hips = skeleton.indexOf('Hips') * 3;
   *
   * skeleton.localPosition[hips + 1] -= 0.2;
   * skeleton.dirty = true;
   * ```
   */
  public readonly localPosition: Float32Array;
  /**
   * Local rotation of each node, a four-float quaternion per node: `x, y, z, w`
   * @example
   * ```ts
   * const jaw = skeleton.indexOf('Jaw') * 4;
   *
   * skeleton.localRotation.set([Math.sin(open / 2), 0, 0, Math.cos(open / 2)], jaw);
   * skeleton.dirty = true;
   * ```
   */
  public readonly localRotation: Float32Array;
  /**
   * Local scale of each node, three floats per node: `x, y, z`
   *
   * A scale that differs between axes skews the lighting of the skin it moves, since the skin's
   * normals aren't corrected for it.
   * @example
   * ```ts
   * const head = skeleton.indexOf('Head') * 3;
   *
   * skeleton.localScale.fill(1.5, head, head + 3);
   * skeleton.dirty = true;
   * ```
   */
  public readonly localScale: Float32Array;

  /**
   * The skinning matrix of each joint, in joint order: its posed matrix times its inverse bind
   *
   * Each is three rows of four floats, row-major, without the bottom row, which is always
   * `0, 0, 0, 1`. {@link Skeleton#updateWorld | updateWorld} fills it, and the view uploads it only
   * after a fill, so pose the local arrays rather than writing this.
   * @advanced
   */
  public readonly worldMatrix: Float32Array;

  /**
   * Whether the local pose changed since the last {@link Skeleton#updateWorld | updateWorld}
   *
   * Set it after writing into the local arrays; {@link Skeleton#setLocalTRS | setLocalTRS} and
   * animations set it for you. While it's `false`, the view skips recomputing the matrices.
   * @example
   * ```ts
   * skeleton.localScale.fill(1.5, head * 3, head * 3 + 3);
   * skeleton.dirty = true;
   * ```
   */
  public dirty = true;

  /**
   * Base of this skeleton's matrices in the drawing view's bone pit; `-1` until first drawn
   * @internal
   */
  public _bonePitIndex = -1;
  /**
   * Base of the matrices from the view's previous render, which is `_bonePitIndex` while the pit keeps none
   * @internal
   */
  public _previousBonePitIndex = -1;
  /**
   * The bone pit tick of its last `BonePit.add`, so a skeleton several meshes share is copied once a frame
   * @internal
   */
  public _bonePitTick = -1;
  /**
   * Renewed from one counter shared by every skeleton whenever `worldMatrix` changes, so `BonePit`
   * can match a slot's matrices without holding the skeleton
   * @internal
   */
  public _worldId = ++nextWorldId;

  private _destroyed = false;

  private readonly _labelToIndex!: Record<string, number>;

  /** One matrix in `_nodeWorldMatrix`'s layout */
  private readonly _bindShapeInverse?: Float32Array;
  /**
   * Twelve floats per node, a 4x4 without its bottom row, in column order, unlike `worldMatrix`'s row
   * order. `updateWorld` multiplies them inline rather than through `Matrix4`'s helpers, a shape kept for speed
   */
  private readonly _nodeWorldMatrix: Float32Array;

  /**
   * `updateWorld` checks it's non-empty before calling `_syncContainerBones`, which V8 won't inline
   * @internal
   */
  private readonly _containerBones: { boneIndex: number; src: Container3D }[] = [];

  /**
   * Creates a skeleton with every node at the identity pose: no translation or rotation, and a
   * scale of 1
   * @param options - Construction options; see {@link SkeletonOptions}.
   */
  constructor(options: SkeletonOptions) {
    options = { ...Skeleton.defaultOptions, ...definedProps(options) };

    const { parent, joints, inverseBindMatrices, labels, bindShapeMatrix } = options;

    this.nodeCount = parent.length;
    this.jointCount = joints.length;

    this.parent = parent;
    this.joints = joints;
    this.inverseBindMatrices = inverseBindMatrices;

    this.localPosition = new Float32Array(this.nodeCount * 3);
    this.localRotation = new Float32Array(this.nodeCount * 4);
    this.localScale = new Float32Array(this.nodeCount * 3);

    this._nodeWorldMatrix = new Float32Array(this.nodeCount * 12);
    this.worldMatrix = new Float32Array(this.jointCount * BONE_MATRIX_FLOATS);

    for (let i = 0; i < this.nodeCount; i++) {
      this.localRotation[i * 4 + 3] = 1;
      this.localScale[i * 3 + 0] = 1;
      this.localScale[i * 3 + 1] = 1;
      this.localScale[i * 3 + 2] = 1;
    }

    if (labels) {
      this._labelToIndex = Object.create(null);
      for (let i = 0; i < labels.length; i++) this._labelToIndex[labels[i]] = i;
    }

    if (bindShapeMatrix) {
      _bindShape.fromArray(bindShapeMatrix).getInverse(_bindShape, true);
      const e = _bindShape.elements;
      this._bindShapeInverse = new Float32Array([
        e[0],
        e[1],
        e[2],
        e[4],
        e[5],
        e[6],
        e[8],
        e[9],
        e[10],
        e[12],
        e[13],
        e[14],
      ]);
    }
  }

  /**
   * Returns the index of the node with a label
   *
   * A {@link Model3D} labels each node with its name in the file, or `node_<n>` for an unnamed
   * one, where `n` is the node's index in the file.
   * @example
   * ```ts
   * const head = skeleton.indexOf('Head');
   * ```
   * @param label - Node label to look up
   * @returns The node index for `label`
   * @throws {Error} When no node has `label`, or the skeleton was built without `labels`.
   */
  public indexOf(label: string): number {
    const idx = this._labelToIndex[label];
    if (idx === undefined) throw new Error(`Unknown bone label: ${label}`);
    return idx;
  }

  /**
   * Sets a node's local position, rotation and scale, and marks the skeleton dirty
   *
   * Scale defaults to 1 on each axis, so leaving it out resets any scale the node had. The
   * rotation is used as given, without normalizing, so pass a unit quaternion.
   * @example
   * ```ts
   * const tip = tail.indexOf('tip');
   *
   * tail.setLocalTRS(tip, 0, 1, 0, 0, 0, Math.sin(bend / 2), Math.cos(bend / 2));
   * ```
   * @param i - Node index; {@link Skeleton#indexOf | indexOf} finds it from a label
   * @param tx - Translation X
   * @param ty - Translation Y
   * @param tz - Translation Z
   * @param qx - Rotation quaternion X
   * @param qy - Rotation quaternion Y
   * @param qz - Rotation quaternion Z
   * @param qw - Rotation quaternion W
   * @param sx - Scale X
   * @param sy - Scale Y
   * @param sz - Scale Z
   */
  public setLocalTRS(
    i: number,
    tx: number,
    ty: number,
    tz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    sx = 1,
    sy = 1,
    sz = 1,
  ): void {
    const p = i * 3;
    this.localPosition[p + 0] = tx;
    this.localPosition[p + 1] = ty;
    this.localPosition[p + 2] = tz;

    const r = i * 4;
    this.localRotation[r + 0] = qx;
    this.localRotation[r + 1] = qy;
    this.localRotation[r + 2] = qz;
    this.localRotation[r + 3] = qw;

    const s = i * 3;
    this.localScale[s + 0] = sx;
    this.localScale[s + 1] = sy;
    this.localScale[s + 2] = sz;

    this.dirty = true;
  }

  /**
   * Recomputes {@link Skeleton#worldMatrix | worldMatrix} from the local pose, if the skeleton is
   * dirty
   *
   * The view calls it every frame for each skeleton it draws, so call it yourself only to read
   * `worldMatrix` before the next render. Bones bound with
   * {@link Skeleton#bindContainerBone | bindContainerBone} copy their containers' transforms
   * first, which can make the skeleton dirty.
   * @advanced
   */
  public updateWorld(): void {
    if (this._containerBones.length !== 0) this._syncContainerBones();

    if (!this.dirty) return;

    const nodeCount = this.nodeCount;
    const parent = this.parent;
    const lp = this.localPosition;
    const lr = this.localRotation;
    const ls = this.localScale;
    const nodeWorld = this._nodeWorldMatrix;
    const bindShapeInv = this._bindShapeInverse;

    for (let i = 0, p = 0, r = 0, m = 0; i < nodeCount; i++, p += 3, r += 4, m += 12) {
      const tx = lp[p];
      const ty = lp[p + 1];
      const tz = lp[p + 2];

      const qx = lr[r];
      const qy = lr[r + 1];
      const qz = lr[r + 2];
      const qw = lr[r + 3];

      const sx = ls[p];
      const sy = ls[p + 1];
      const sz = ls[p + 2];

      const x2 = qx + qx;
      const y2 = qy + qy;
      const z2 = qz + qz;

      const xx = qx * x2;
      const xy = qx * y2;
      const xz = qx * z2;
      const yy = qy * y2;
      const yz = qy * z2;
      const zz = qz * z2;
      const wx = qw * x2;
      const wy = qw * y2;
      const wz = qw * z2;

      const b00 = (1 - (yy + zz)) * sx;
      const b01 = (xy + wz) * sx;
      const b02 = (xz - wy) * sx;

      const b10 = (xy - wz) * sy;
      const b11 = (1 - (xx + zz)) * sy;
      const b12 = (yz + wx) * sy;

      const b20 = (xz + wy) * sz;
      const b21 = (yz - wx) * sz;
      const b22 = (1 - (xx + yy)) * sz;

      const parentIndex = parent[i];

      if (parentIndex >= 0) {
        const pm = parentIndex * 12;
        const a00 = nodeWorld[pm];
        const a01 = nodeWorld[pm + 1];
        const a02 = nodeWorld[pm + 2];
        const a10 = nodeWorld[pm + 3];
        const a11 = nodeWorld[pm + 4];
        const a12 = nodeWorld[pm + 5];
        const a20 = nodeWorld[pm + 6];
        const a21 = nodeWorld[pm + 7];
        const a22 = nodeWorld[pm + 8];
        const a30 = nodeWorld[pm + 9];
        const a31 = nodeWorld[pm + 10];
        const a32 = nodeWorld[pm + 11];

        nodeWorld[m] = a00 * b00 + a10 * b01 + a20 * b02;
        nodeWorld[m + 1] = a01 * b00 + a11 * b01 + a21 * b02;
        nodeWorld[m + 2] = a02 * b00 + a12 * b01 + a22 * b02;

        nodeWorld[m + 3] = a00 * b10 + a10 * b11 + a20 * b12;
        nodeWorld[m + 4] = a01 * b10 + a11 * b11 + a21 * b12;
        nodeWorld[m + 5] = a02 * b10 + a12 * b11 + a22 * b12;

        nodeWorld[m + 6] = a00 * b20 + a10 * b21 + a20 * b22;
        nodeWorld[m + 7] = a01 * b20 + a11 * b21 + a21 * b22;
        nodeWorld[m + 8] = a02 * b20 + a12 * b21 + a22 * b22;

        nodeWorld[m + 9] = a00 * tx + a10 * ty + a20 * tz + a30;
        nodeWorld[m + 10] = a01 * tx + a11 * ty + a21 * tz + a31;
        nodeWorld[m + 11] = a02 * tx + a12 * ty + a22 * tz + a32;
      } else if (bindShapeInv !== undefined) {
        const a00 = bindShapeInv[0];
        const a01 = bindShapeInv[1];
        const a02 = bindShapeInv[2];
        const a10 = bindShapeInv[3];
        const a11 = bindShapeInv[4];
        const a12 = bindShapeInv[5];
        const a20 = bindShapeInv[6];
        const a21 = bindShapeInv[7];
        const a22 = bindShapeInv[8];
        const a30 = bindShapeInv[9];
        const a31 = bindShapeInv[10];
        const a32 = bindShapeInv[11];

        nodeWorld[m] = a00 * b00 + a10 * b01 + a20 * b02;
        nodeWorld[m + 1] = a01 * b00 + a11 * b01 + a21 * b02;
        nodeWorld[m + 2] = a02 * b00 + a12 * b01 + a22 * b02;

        nodeWorld[m + 3] = a00 * b10 + a10 * b11 + a20 * b12;
        nodeWorld[m + 4] = a01 * b10 + a11 * b11 + a21 * b12;
        nodeWorld[m + 5] = a02 * b10 + a12 * b11 + a22 * b12;

        nodeWorld[m + 6] = a00 * b20 + a10 * b21 + a20 * b22;
        nodeWorld[m + 7] = a01 * b20 + a11 * b21 + a21 * b22;
        nodeWorld[m + 8] = a02 * b20 + a12 * b21 + a22 * b22;

        nodeWorld[m + 9] = a00 * tx + a10 * ty + a20 * tz + a30;
        nodeWorld[m + 10] = a01 * tx + a11 * ty + a21 * tz + a31;
        nodeWorld[m + 11] = a02 * tx + a12 * ty + a22 * tz + a32;
      } else {
        nodeWorld[m] = b00;
        nodeWorld[m + 1] = b01;
        nodeWorld[m + 2] = b02;

        nodeWorld[m + 3] = b10;
        nodeWorld[m + 4] = b11;
        nodeWorld[m + 5] = b12;

        nodeWorld[m + 6] = b20;
        nodeWorld[m + 7] = b21;
        nodeWorld[m + 8] = b22;

        nodeWorld[m + 9] = tx;
        nodeWorld[m + 10] = ty;
        nodeWorld[m + 11] = tz;
      }
    }

    const jointCount = this.jointCount;
    const joints = this.joints;
    const world = this.worldMatrix;
    const ibm = this.inverseBindMatrices;

    for (let j = 0, w = 0, b = 0; j < jointCount; j++, w += BONE_MATRIX_FLOATS, b += 16) {
      const a = joints[j] * 12;
      const a00 = nodeWorld[a];
      const a01 = nodeWorld[a + 1];
      const a02 = nodeWorld[a + 2];
      const a10 = nodeWorld[a + 3];
      const a11 = nodeWorld[a + 4];
      const a12 = nodeWorld[a + 5];
      const a20 = nodeWorld[a + 6];
      const a21 = nodeWorld[a + 7];
      const a22 = nodeWorld[a + 8];
      const a30 = nodeWorld[a + 9];
      const a31 = nodeWorld[a + 10];
      const a32 = nodeWorld[a + 11];

      const b00 = ibm[b];
      const b01 = ibm[b + 1];
      const b02 = ibm[b + 2];
      const b10 = ibm[b + 4];
      const b11 = ibm[b + 5];
      const b12 = ibm[b + 6];
      const b20 = ibm[b + 8];
      const b21 = ibm[b + 9];
      const b22 = ibm[b + 10];
      const b30 = ibm[b + 12];
      const b31 = ibm[b + 13];
      const b32 = ibm[b + 14];

      world[w] = a00 * b00 + a10 * b01 + a20 * b02;
      world[w + 1] = a00 * b10 + a10 * b11 + a20 * b12;
      world[w + 2] = a00 * b20 + a10 * b21 + a20 * b22;
      world[w + 3] = a00 * b30 + a10 * b31 + a20 * b32 + a30;

      world[w + 4] = a01 * b00 + a11 * b01 + a21 * b02;
      world[w + 5] = a01 * b10 + a11 * b11 + a21 * b12;
      world[w + 6] = a01 * b20 + a11 * b21 + a21 * b22;
      world[w + 7] = a01 * b30 + a11 * b31 + a21 * b32 + a31;

      world[w + 8] = a02 * b00 + a12 * b01 + a22 * b02;
      world[w + 9] = a02 * b10 + a12 * b11 + a22 * b12;
      world[w + 10] = a02 * b20 + a12 * b21 + a22 * b22;
      world[w + 11] = a02 * b30 + a12 * b31 + a22 * b32 + a32;
    }

    this._worldId = ++nextWorldId;
    this.dirty = false;
  }

  /**
   * Makes a node follow a scene-graph container's local position, rotation and scale
   *
   * A {@link Model3D} does this for a node above the joints that also holds meshes, so moving or
   * animating that container moves the skin. The node follows until the skeleton is destroyed.
   * @example
   * ```ts
   * skeleton.bindContainerBone(skeleton.indexOf('Armature'), armature);
   * ```
   * @param boneIndex - Index of the node that follows `src`
   * @param src - The container to follow
   * @advanced
   */
  public bindContainerBone(boneIndex: number, src: Container3D): void {
    this._containerBones.push({ boneIndex, src });
  }

  /**
   * Reads translation from the local matrix, rebuilt if stale since the transform pass skips hidden nodes, so an
   * `origin` reaches the skin; compares through `Math.fround`, as a float64 such as 0.1 never equals its float32 copy
   */
  private _syncContainerBones(): void {
    const bones = this._containerBones;

    for (let k = 0; k < bones.length; k++) {
      const { boneIndex, src } = bones[k];

      if (src._localTransformDirty) {
        src.updateLocalTransform();
        src._localTransformDirty = false;
      }

      const t = src.localTransform.elements;
      const q = src.quaternion;
      const s = src.scale;
      const pi = boneIndex * 3;
      const ri = boneIndex * 4;
      const lp = this.localPosition;
      const lr = this.localRotation;
      const ls = this.localScale;

      if (
        lp[pi] !== t[12] ||
        lp[pi + 1] !== t[13] ||
        lp[pi + 2] !== t[14] ||
        lr[ri] !== Math.fround(q.x) ||
        lr[ri + 1] !== Math.fround(q.y) ||
        lr[ri + 2] !== Math.fround(q.z) ||
        lr[ri + 3] !== Math.fround(q.w) ||
        ls[pi] !== Math.fround(s.x) ||
        ls[pi + 1] !== Math.fround(s.y) ||
        ls[pi + 2] !== Math.fround(s.z)
      ) {
        lp[pi] = t[12];
        lp[pi + 1] = t[13];
        lp[pi + 2] = t[14];
        lr[ri] = q.x;
        lr[ri + 1] = q.y;
        lr[ri + 2] = q.z;
        lr[ri + 3] = q.w;
        ls[pi] = s.x;
        ls[pi + 1] = s.y;
        ls[pi + 2] = s.z;
        this.dirty = true;
      }
    }
  }

  /**
   * Stops the nodes following their containers, without destroying the containers
   *
   * A {@link Model3D} destroys its own skeletons. Calling it again does nothing.
   * @example
   * ```ts
   * tailMesh.destroy();
   * tail.destroy();
   * ```
   */
  public destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    // oxlint-disable-next-line pixijs-3d/destroy-release -- skinned meshes kept from a destroyed Model3D still draw, and updateWorld reads this list every frame
    this._containerBones.length = 0;

    this._bonePitIndex = -1;
    this._previousBonePitIndex = -1;
    this._bonePitTick = -1;
  }
}
