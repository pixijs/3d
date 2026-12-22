import { GlobalResourceRegistry } from 'pixi.js';

import type { Geometry3D } from './Geometry3D';
import { GeometryAtlas } from './GeometryAtlas';
import type { GeometryAllocation } from './GeometryAtlas';

interface GeometryAtlasPoolOptions {
  rebaseIndices: boolean;
}

const sharedPools: Record<string, GeometryAtlasPool> = Object.create(null);

/**
 * Outside tests, reach it through {@link GeometryAtlasPool.from}, which shares one pool per `rebaseIndices` value
 * @internal
 */
export class GeometryAtlasPool {
  private _atlases: Record<string, GeometryAtlas> = Object.create(null);
  private readonly _rebaseIndices: boolean;
  private _bufferVersion = 0;

  constructor(options: GeometryAtlasPoolOptions) {
    this._rebaseIndices = options.rebaseIndices;
  }

  /**
   * Shared by every renderer with the same `rebaseIndices`, since a geometry holds one allocation that two
   * pools would each re-cut. No renderer destroys it; pixi's `GlobalResourceRegistry` clears it on
   * `renderer.destroy(true)`
   * @returns The shared pool
   */
  public static from(options: GeometryAtlasPoolOptions): GeometryAtlasPool {
    const key = options.rebaseIndices ? 'rebased' : 'geometryLocal';
    let pool = sharedPools[key];

    if (!pool) {
      pool = new GeometryAtlasPool(options);
      sharedPools[key] = pool;
      GlobalResourceRegistry.register(pool);
    }

    return pool;
  }

  /** Bumped when an `allocate` grows or compacts an atlas; a removal never bumps it */
  get bufferVersion(): number {
    return this._bufferVersion;
  }

  /**
   * Reuses the geometry's allocation only when it's in this pool's atlas; one left in a destroyed or another
   * pool's atlas is copied in afresh
   * @param geometry - The geometry to pack into its layout's atlas
   * @param staged - Its vertices already in the atlas layout, see {@link GeometryAtlasPool#allocateSteps}
   */
  public allocate(geometry: Geometry3D, staged?: Uint8Array | null): GeometryAllocation {
    const atlas = this._atlasOf(geometry);
    const existing = geometry._geometryAtlasAllocation;
    if (existing && existing.atlas === atlas) return existing;

    const atlasVersion = atlas._bufferVersion;
    const allocation = atlas.add(geometry, staged ?? undefined);
    if (atlas._bufferVersion !== atlasVersion) this._bufferVersion++;

    return allocation;
  }

  /**
   * {@link GeometryAtlasPool#allocate} spread over steps, for a geometry too large to copy in one frame: the steps
   * lay the vertices out `bandBytes` at a time, then make room, then copy them in one block. The geometry has no
   * allocation until the last step, and a generator dropped part way leaves the atlas as it was
   * @param geometry - The geometry to pack into its layout's atlas
   * @param bandBytes - The most vertex bytes one step lays out
   * @yields The bytes the step laid out or moved
   * @returns The allocation, once every step ran
   */
  public *allocateSteps(geometry: Geometry3D, bandBytes: number): Generator<number, GeometryAllocation, void> {
    const atlas = this._atlasOf(geometry);
    const existing = geometry._geometryAtlasAllocation;
    if (existing && existing.atlas === atlas) return existing;

    const staged = yield* atlas.stage(geometry, bandBytes);

    const target = this._atlasOf(geometry);
    const atlasVersion = target._bufferVersion;
    const moved = target.reserve(geometry);
    if (target._bufferVersion !== atlasVersion) this._bufferVersion++;
    if (moved > 0) yield moved;

    return this.allocate(geometry, staged);
  }

  /** The atlas of a geometry's attribute layout, made on first use */
  private _atlasOf(geometry: Geometry3D): GeometryAtlas {
    const key = geometry.attributeKey;
    let atlas = this._atlases[key];

    if (!atlas) {
      atlas = new GeometryAtlas({ referenceGeometry: geometry, rebaseIndices: this._rebaseIndices });
      this._atlases[key] = atlas;
    }

    return atlas;
  }

  /** Uploads what this frame's `allocate` calls wrote, so call it after them and before drawing */
  public update(): void {
    for (const key in this._atlases) this._atlases[key].update();
  }

  /** Destroys every atlas, leaving the pool usable; named for pixi's `Cleanable`, which the registry calls */
  public clear(): void {
    for (const key in this._atlases) this._atlases[key].destroy();
    this._atlases = Object.create(null);
  }
}
