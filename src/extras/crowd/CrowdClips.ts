import type { Texture } from 'pixi.js';

import type { Scene3DSource } from '../../assets/Scene3DSource';
import type { Geometry3D } from '../../geometry/Geometry3D';
import type { BaseMaterial3D } from '../../materials/BaseMaterial3D';

/**
 * One skinned mesh of a kind, which takes one slot of each character
 * @internal
 */
export interface CrowdKindMesh {
  /** Shares the source geometry's buffers, with bounds that hold every baked pose */
  readonly geometry: Geometry3D;
  /** The source's material, which each crowd copies with the crowd bit */
  readonly material: BaseMaterial3D;
  /** Index of the mesh's skeleton among the kind's, which picks its block of each clip */
  readonly rig: number;
  /** The `RenderPassBit` flags a `Model3D` gives the mesh */
  readonly passMask: number;
}

/** @internal */
export interface CrowdClip {
  readonly duration: number;
  readonly lastFrame: number;
  /** First column and row in the texture for each rig */
  readonly blocks: { x: number; y: number }[];
}

/** @internal */
export interface CrowdKind {
  readonly meshes: readonly CrowdKindMesh[];
  readonly clips: ReadonlyMap<string, CrowdClip>;
}

/**
 * Animation clips baked for a {@link CrowdMesh3D} by {@link bakeCrowd}, for one or more character kinds
 *
 * It holds every pose of every clip in one texture, which the crowds made from it sample on the GPU,
 * and a copy of each skinned mesh's geometry, with bounds that hold every pose for culling. Several
 * crowds can share one bake. It holds GPU memory until you destroy it.
 * @example
 * ```ts
 * const clips = bakeCrowd([{ source: fox }]);
 * const crowd = new CrowdMesh3D({ clips, size: 1000, parent: view3d.root });
 *
 * // later, once every crowd made from it is destroyed
 * crowd.destroy();
 * clips.destroy();
 * ```
 * @category extras:crowd
 * @standard
 */
export class CrowdClips {
  /**
   * Every pose of every clip, `rgba16float`: three texels per joint per frame, the rows of the joint's model-space
   * skinning matrix, with a clip's frames side by side so the linear filter blends neighbours
   * @internal
   */
  public readonly texture: Texture;

  /**
   * Each kind, by the source it was baked from
   * @internal
   */
  public readonly kinds: ReadonlyMap<Scene3DSource, CrowdKind>;

  /** @internal */
  constructor(texture: Texture, kinds: ReadonlyMap<Scene3DSource, CrowdKind>) {
    this.texture = texture;
    this.kinds = kinds;
  }

  /**
   * The kind baked from `source`
   * @throws {Error} When the bake holds no kind from `source`.
   * @internal
   */
  public getKind(source: Scene3DSource): CrowdKind {
    const kind = this.kinds.get(source);
    if (!kind) throw new Error('CrowdClips: nothing was baked from this source. Add it to bakeCrowd.');

    return kind;
  }

  /**
   * Frees the texture and the geometry copies
   *
   * Destroy every {@link CrowdMesh3D} made from it first: they draw with both.
   * @example
   * ```ts
   * crowd.destroy();
   * clips.destroy();
   * ```
   */
  public destroy(): void {
    if (!this.texture) return;

    this.texture.destroy(true);
    for (const kind of this.kinds.values()) {
      for (const mesh of kind.meshes) mesh.geometry.destroy();
    }

    (this.texture as Texture | null) = null;
    (this.kinds as ReadonlyMap<Scene3DSource, CrowdKind> | null) = null;
  }
}
