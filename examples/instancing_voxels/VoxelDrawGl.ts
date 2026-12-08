/**
 * The voxel pipe on WebGL, which has no storage buffers, no compute and no indirect draw: data textures in place of
 * the buffers, a cull on the CPU before each draw, and an instanced draw
 *
 * WebGL draws at once, so one visible list texture, rewritten before each draw, serves every camera.
 */

import { DrawModeBit } from '@pixi/3d';
import type { PipeDraw } from '@pixi/3d';
import { BindGroup, BufferImageSource } from 'pixi.js';
import type { Geometry, GlEncoderSystem, Shader, State, UniformGroup, WebGLRenderer } from 'pixi.js';

import type { VolumeRecord, VolumeTable } from './VolumeTable';
import { GL_TEXTURE_WIDTH, voxelBitGl } from './voxelBitGl';
import { CHUNK_SIZE, MAX_VOLUMES, PAGE_QUADS, VOLUME_ROW_VEC4S, VOXEL_FACES } from './voxelFaces';
import type { VoxelPages } from './VoxelPages';
import type { VoxelBackend, VoxelCull } from './VoxelPipe';

const ROW_FLOATS = VOLUME_ROW_VEC4S * 4;

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GlEncoderSystem['draw']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  instanceCount: 0,
};

/** Each face's normal in world space for the volume being culled, x, y and z per face */
const worldNormals = new Float32Array(18);

/** A flat list as a texture, `width` texels a row; its `update` takes a texel range */
function dataTexture(
  resource: Uint32Array | Float32Array,
  width: number,
  format: 'rg32uint' | 'r32uint' | 'rgba32float',
): BufferImageSource {
  const perTexel = format === 'rg32uint' ? 2 : format === 'r32uint' ? 1 : 4;

  return new BufferImageSource({
    resource,
    width,
    height: resource.length / perTexel / width,
    format,
    scaleMode: 'nearest',
    alphaMode: 'no-premultiply-alpha',
  });
}

export class VoxelDrawGl implements VoxelBackend {
  public readonly vertexBits = [voxelBitGl];

  private readonly _renderer: WebGLRenderer;
  private readonly _uniforms: UniformGroup;
  private readonly _geometry: Geometry;
  private readonly _rows: Float32Array;
  private readonly _records: readonly VolumeRecord[];
  private readonly _volumes: BufferImageSource;
  private _pages: VoxelPages | null = null;
  private _quads: BufferImageSource | null = null;
  private _headers: BufferImageSource | null = null;
  public drawnPages = 0;

  private _visible: BufferImageSource | null = null;
  private _visibleData = new Uint32Array(0);
  private _bindGroup: BindGroup | null = null;
  private _version = -1;

  constructor(renderer: WebGLRenderer, uniforms: UniformGroup, table: VolumeTable, geometry: Geometry) {
    this._renderer = renderer;
    this._uniforms = uniforms;
    this._geometry = geometry;
    this._rows = table.rows;
    this._records = table.records;
    this._volumes = dataTexture(table.rows, MAX_VOLUMES * VOLUME_ROW_VEC4S, 'rgba32float');
  }

  /** Uploads the dirty page ranges, or makes every texture again when the store grew */
  public upload(pages: VoxelPages, rowCount: number): void {
    this._pages = pages;
    if (pages.version !== this._version) this._rebuild(pages);
    else {
      for (let i = 0; i < pages.rangeCount; i++) {
        const start = pages.rangeStarts[i];
        const end = pages.rangeEnds[i];

        this._quads!.update(start * PAGE_QUADS, end * PAGE_QUADS);
        this._headers!.update(start, end);
      }
    }

    if (rowCount > 0) this._volumes.update(0, rowCount * VOLUME_ROW_VEC4S);
  }

  /** Culls for this draw's camera, uploads the survivors and draws them */
  public draw(draw: PipeDraw, cull: VoxelCull, shader: Shader, state: State): void {
    const count = this._cull(cull);

    if (draw.mode === DrawModeBit.SHADED) this.drawnPages = count;

    if (count === 0) return;
    this._visible!.update(0, count);
    shader.groups[2] = this._bindGroup!;
    drawOptions.geometry = this._geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.instanceCount = count * PAGE_QUADS;
    this._renderer.encoder.draw(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
  }

  public gpuBytes(): number {
    const pages = this._pages;

    return pages
      ? pages.quads.byteLength + pages.headers.byteLength + this._rows.byteLength + this._visibleData.byteLength
      : 0;
  }

  public destroy(): void {
    this._bindGroup?.destroy();
    this._quads?.destroy();
    this._headers?.destroy();
    this._visible?.destroy();
    this._volumes.destroy();
  }

  /**
   * The same test as the WebGPU compute pass, a chunk at a time: the chunk's sphere against the frustum, then each face
   * direction against the eye, then every page in that chunk's list for that face
   */
  private _cull({ planes, eye }: VoxelCull): number {
    const rows = this._rows;
    const next = this._pages!.next;
    const visible = this._visibleData;
    let count = 0;

    for (const { volume, row, heads } of this._records) {
      const m = row * ROW_FLOATS;

      if (rows[m + 17] === 0) continue;

      const radius = rows[m + 16];
      const halfExtent = rows[m + 18];

      for (let f = 0; f < 6; f++) {
        const { axis, sign } = VOXEL_FACES[f];
        const x = rows[m + axis * 4] * sign;
        const y = rows[m + axis * 4 + 1] * sign;
        const z = rows[m + axis * 4 + 2] * sign;
        const length = Math.hypot(x, y, z);

        worldNormals[f * 3] = x / length;
        worldNormals[f * 3 + 1] = y / length;
        worldNormals[f * 3 + 2] = z / length;
      }

      for (let chunk = 0; chunk < volume.chunkCount; chunk++) {
        const bx = ((chunk % volume.chunksX) + 0.5) * CHUNK_SIZE;
        const bz = ((Math.floor(chunk / volume.chunksX) % volume.chunksZ) + 0.5) * CHUNK_SIZE;
        const by = (Math.floor(chunk / (volume.chunksX * volume.chunksZ)) + 0.5) * CHUNK_SIZE;
        const cx = rows[m] * bx + rows[m + 4] * by + rows[m + 8] * bz + rows[m + 12];
        const cy = rows[m + 1] * bx + rows[m + 5] * by + rows[m + 9] * bz + rows[m + 13];
        const cz = rows[m + 2] * bx + rows[m + 6] * by + rows[m + 10] * bz + rows[m + 14];
        let inside = true;

        for (let p = 0; p < 24 && inside; p += 4) {
          inside = planes[p] * cx + planes[p + 1] * cy + planes[p + 2] * cz + planes[p + 3] >= -radius;
        }
        if (!inside) continue;

        const toEyeX = eye[0] - cx * eye[3];
        const toEyeY = eye[1] - cy * eye[3];
        const toEyeZ = eye[2] - cz * eye[3];

        for (let f = 0; f < 6; f++) {
          const facing =
            worldNormals[f * 3] * toEyeX + worldNormals[f * 3 + 1] * toEyeY + worldNormals[f * 3 + 2] * toEyeZ;

          if (facing < -halfExtent * eye[3]) continue;
          for (let page = heads[chunk * 6 + f]; page !== -1; page = next[page]) visible[count++] = page;
        }
      }
    }

    return count;
  }

  private _rebuild(pages: VoxelPages): void {
    this._bindGroup?.destroy();
    this._quads?.destroy();
    this._headers?.destroy();
    this._visible?.destroy();

    this._quads = dataTexture(pages.quads, GL_TEXTURE_WIDTH, 'rg32uint');
    this._headers = dataTexture(pages.headers, GL_TEXTURE_WIDTH, 'rg32uint');
    this._visibleData = new Uint32Array(pages.capacity);
    this._visible = dataTexture(this._visibleData, GL_TEXTURE_WIDTH, 'r32uint');
    this._bindGroup = new BindGroup({
      pipe: this._uniforms,
      uVoxelQuads: this._quads,
      uVoxelHeaders: this._headers,
      uVoxelVolumes: this._volumes,
      uVoxelVisible: this._visible,
    });
    this._version = pages.version;
  }
}
