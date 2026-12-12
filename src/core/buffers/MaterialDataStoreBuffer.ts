import { BufferUsage, RendererType, Texture } from 'pixi.js';
import type { BufferImageSource, BufferResource } from 'pixi.js';

import type { BaseMaterial3D, MaterialUploadQueue } from '../../materials/BaseMaterial3D';
import { Buffer3D } from './Buffer3D';
import {
  alignToDataTextureRows,
  createDataTextureSource,
  uploadFloatRange,
  WORDS_PER_TEXEL,
} from './dataTextureLayout';
import { BUFFER_CALL_BYTES, BUFFER_SPAN_FLOOR_BYTES, TEXTURE_CALL_BYTES } from './DirtySlots';
import { MaterialRowResource } from './MaterialRowResource';

const INITIAL_TEXELS = 1024;
const BYTES_PER_TEXEL = WORDS_PER_TEXEL * 4;

function leastCommonMultiple(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y) [x, y] = [y, x % y];

  return (a / x) * b;
}

/**
 * How a {@link MaterialDataStoreBuffer} lays out its rows
 * @category rendering
 * @advanced
 */
export interface MaterialDataStoreBufferOptions {
  /** The renderer's `limits.minUniformBufferOffsetAlignment`, which each row starts on */
  alignment: number;
  /** The renderer's `type`; WebGL uploads each update as one span */
  rendererType: RendererType;
}

/**
 * Every material's `data` as rows of one array, which a draw of many materials reads as a texture and a draw of one
 * binds as a uniform range
 *
 * The renderer keeps one as `renderer.material3d.materialStoreBuffer`, and each view uploads it and binds its texture
 * as `uMaterialStorage` in the global group before it draws. A pipe that draws many materials at once registers each
 * one in its `update`, before that upload, and gives its shader each material's
 * {@link BaseMaterial3D#materialIndex | materialIndex}. Rows start on the device's uniform offset alignment rather
 * than the next texel, so a draw of one material can bind its row as a uniform range.
 * @category rendering
 * @advanced
 */
export class MaterialDataStoreBuffer implements MaterialUploadQueue {
  /** The rows, four floats a texel; growth replaces it */
  public data: Float32Array;
  private readonly _retiredTextures: Texture[] = [];

  /** The rows as a texture, four floats a texel; growth replaces it, so read it each frame rather than hold it */
  public texture: Texture<BufferImageSource>;

  /** The uniform view, `null` until a {@link uniformResource} call and again after growth retires it */
  private _buffer: Buffer3D | null = null;

  private readonly _retiredBuffers: Buffer3D[] = [];
  private readonly _alignment: number = 0;
  private readonly _texelsPerUnit: number = 0;
  private _end = 0;
  private readonly _freePlaces = new Map<number, number[]>();

  /** Live in the first `_dirtyCount` entries; the drain nulls each, so a queued material can be collected */
  private readonly _dirtyQueue: (BaseMaterial3D | null)[] = [];
  private _dirtyCount = 0;
  private _ranges = new Uint32Array(64);

  /** Bumped when growth replaces the GPU views, so whatever bound the old ones must bind again */
  public bufferVersion = 0;

  /** Per-call fee for uniform writes; `Infinity` makes WebGL upload one span */
  private readonly _bufferCallBytes: number = 0;

  /** @param options - The alignment and renderer type, from the renderer that draws the rows. */
  constructor(options: MaterialDataStoreBufferOptions) {
    const { alignment, rendererType } = options;
    if (!(alignment > 0)) {
      throw new Error(
        `MaterialDataStoreBuffer: renderer.limits.minUniformBufferOffsetAlignment is ${alignment}; ` +
          'the limits system fills it in after the renderer has a context',
      );
    }

    this._alignment = leastCommonMultiple(alignment, BYTES_PER_TEXEL);
    this._texelsPerUnit = this._alignment / BYTES_PER_TEXEL;
    this._bufferCallBytes = rendererType === RendererType.WEBGPU ? BUFFER_CALL_BYTES : Infinity;
    this.data = new Float32Array(alignToDataTextureRows(INITIAL_TEXELS * WORDS_PER_TEXEL));
    this.texture = new Texture({ source: createDataTextureSource(this.data) });
  }

  /**
   * Queues the material's row for the next `update`; `material.update()` calls it. Does nothing once the store is
   * destroyed, so a late `material.update()` can't leave the material flagged as queued on a store that never drains
   * @param material - A material this store holds.
   */
  public enqueueDirty(material: BaseMaterial3D): void {
    if (!this.data || material._storeQueued) return;
    material._storeQueued = true;
    this._dirtyQueue[this._dirtyCount++] = material;
  }

  /**
   * Gives the material a row, which it keeps as {@link BaseMaterial3D#materialIndex | materialIndex}, and queues its
   * data for the next `update`; does nothing for a material that has one here. Places it at once, since callers write
   * its row into mesh rows in the same walk; another store's place is handed back, as in `GeometryDataStoreBuffer.set`
   * @param material - The material to hold.
   */
  public register(material: BaseMaterial3D): void {
    const old = material._uploadQueue;
    if (old === this && material.materialIndex !== -1) return;

    if (old && old !== this) old.remove(material);
    material._uploadQueue = this;
    material._storeQueued = false;
    this._allocate(material);
    this.enqueueDirty(material);
  }

  /**
   * Frees the material's row and takes the material out of this store, so `update` skips one that waits in its queue;
   * reads the material's data for the row's length, so call it before the data is dropped, and once the store is
   * destroyed it only resets the row
   * @param material - The material to let go.
   */
  public remove(material: BaseMaterial3D): void {
    const index = material.materialIndex;
    if (index < 0) return;

    material.materialIndex = -1;
    material._uploadQueue = null;
    material._storeQueued = false;

    if (!this.data) return;

    const units = this._units(material);
    let free = this._freePlaces.get(units);
    if (!free) this._freePlaces.set(units, (free = []));
    free.push(index);
  }

  /**
   * The material's row as a uniform range, which a draw of that one material binds. Cached on the material, and
   * replaced once growth or a re-registration moves its row
   * @param material - A material this store holds.
   * @returns The row's range of the store's uniform buffer.
   */
  public uniformResource(material: BaseMaterial3D): BufferResource {
    const buffer = (this._buffer ??= new Buffer3D({
      data: this.data,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
      label: 'MaterialStore',
    }));
    const offset = material.materialIndex * BYTES_PER_TEXEL;

    let resource = material._uniformResource;
    if (resource && resource.buffer === buffer && resource.offset === offset) return resource;

    resource?.destroy(false);
    resource = material._uniformResource = new MaterialRowResource({
      buffer,
      offset,
      size: this._units(material) * this._alignment,
    });

    return resource;
  }

  /**
   * Copies the queued rows into `data` and uploads them; each view calls it before it draws. Resets the count before
   * the drain, so a throw can't leave it counting nulled entries; skips a material whose `_uploadQueue` is no longer
   * this store
   */
  public update(): void {
    const queue = this._dirtyQueue;
    const count = this._dirtyCount;
    if (count === 0) return;

    this._dirtyCount = 0;

    const data = this.data;
    let rangeCount = 0;
    let floats = 0;
    let min = Infinity;
    let max = -Infinity;

    for (let i = 0; i < count; i++) {
      const material = queue[i]!;
      queue[i] = null;
      if (material._uploadQueue !== this) continue;
      material._storeQueued = false;

      const f32 = material.data._f32;
      const start = material.materialIndex * WORDS_PER_TEXEL;
      const end = start + f32.length;
      data.set(f32, start);

      if (rangeCount * 2 + 2 > this._ranges.length) {
        const ranges = new Uint32Array(this._ranges.length * 2);
        ranges.set(this._ranges);
        this._ranges = ranges;
      }
      this._ranges[rangeCount * 2] = start;
      this._ranges[rangeCount * 2 + 1] = end;
      rangeCount++;
      floats += end - start;
      if (start < min) min = start;
      if (end > max) max = end;
    }

    if (rangeCount === 0) return;

    const ranges = this._ranges;
    const spanBytes = (max - min) * 4;
    const rangeBytes = floats * 4;

    const source = this.texture.source;
    if (rangeCount * TEXTURE_CALL_BYTES + rangeBytes < spanBytes) {
      for (let r = 0; r < rangeCount; r++) {
        uploadFloatRange(source, ranges[r * 2], ranges[r * 2 + 1]);
      }
    } else {
      uploadFloatRange(source, min, max);
    }

    const buffer = this._buffer;
    if (!buffer) return;

    if (spanBytes >= BUFFER_SPAN_FLOOR_BYTES && rangeCount * this._bufferCallBytes + rangeBytes < spanBytes) {
      for (let r = 0; r < rangeCount; r++) {
        const start = ranges[r * 2];
        buffer.update((ranges[r * 2 + 1] - start) * 4, start * 4);
      }
    } else {
      buffer.update(spanBytes, min * 4);
    }
  }

  /** Frees the texture and the buffer, and the ones growth retired */
  public destroy(): void {
    if (!this.data) return;

    this._buffer?.destroy();
    for (let i = 0; i < this._retiredBuffers.length; i++) this._retiredBuffers[i].destroy();

    for (let i = 0; i < this._retiredTextures.length; i++) this._retiredTextures[i].destroy(true);

    this.texture.destroy(true);

    (this.data as Float32Array | null) = null;
    this._buffer = null;
    (this._retiredBuffers as Buffer3D[] | null) = null;
    (this._retiredTextures as Texture[] | null) = null;
    (this.texture as Texture<BufferImageSource> | null) = null;

    (this._freePlaces as Map<number, number[]> | null) = null;
    (this._dirtyQueue as (BaseMaterial3D | null)[] | null) = null;
    this._dirtyCount = 0;
    (this._ranges as Uint32Array | null) = null;
  }

  private _units(material: BaseMaterial3D): number {
    return Math.ceil(material.data._f32.byteLength / this._alignment);
  }

  private _allocate(material: BaseMaterial3D): void {
    if (material.materialIndex >= 0) return;

    const units = this._units(material);
    let index = this._freePlaces.get(units)?.pop();

    if (index === undefined) {
      const endBytes = (this._end + units) * this._alignment;
      if (endBytes > this.data.byteLength) this._expand(endBytes / 4);

      index = this._end * this._texelsPerUnit;
      this._end += units;
    }

    material.materialIndex = index;
  }

  /**
   * Retires the GPU views rather than destroying them, since a view that drew earlier this frame
   * still binds them; `destroy` frees them
   */
  private _expand(minSize: number): void {
    let newSize = this.data.length * 2;
    if (newSize < minSize) newSize = minSize;

    newSize = alignToDataTextureRows(newSize);

    const newData = new Float32Array(newSize);
    newData.set(this.data);
    this.data = newData;

    this._retiredTextures.push(this.texture);
    this.texture = new Texture({ source: createDataTextureSource(this.data) });

    if (this._buffer) {
      this._retiredBuffers.push(this._buffer);
      this._buffer = null;
    }

    this.bufferVersion++;
  }
}
