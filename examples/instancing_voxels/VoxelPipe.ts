/**
 * The pipe this example teaches: a `DrawPipe` that draws every `VoxelVolume` in the scene, with no mesh per chunk
 *
 * The view hands it each node whose `renderPipeId` is 'voxels' through `attach`, and takes it back through `detach`.
 * In `update` it writes each volume's matrix, meshes the chunks an edit touched and uploads only the pages that
 * changed. Each camera then culls pages by frustum and face direction and draws every survivor with one draw: on
 * WebGPU a compute pass in `prepare` and an indirect draw, on WebGL a cull on the CPU and an instanced draw.
 */

import { Box, DrawModeBit, RenderPassBit, stateFor3D } from '@pixi/3d';
import type { BaseMaterial3D, Container3D, DrawPipe, PipeDraw, RenderSession, ShaderBit } from '@pixi/3d';
import { Geometry, RendererType, UniformGroup } from 'pixi.js';
import type { Shader, State, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { ChunkMesh, meshChunk } from './meshChunk';
import { voxelColorBit } from './voxelColorBit';
import { VoxelDrawGl } from './VoxelDrawGl';
import { VoxelDrawGpu } from './VoxelDrawGpu';
import { CHUNK_SIZE, MAX_VOLUMES, VOLUME_ROW_VEC4S } from './voxelFaces';
import { VoxelPages } from './VoxelPages';
import { VOXEL_PIPE_ID } from './VoxelVolume';
import type { VoxelVolume } from './VoxelVolume';

/** Pages the store starts with, a multiple of the WebGL textures' rows; it doubles when it runs out */
const FIRST_CAPACITY = 2048;
const ROW_FLOATS = VOLUME_ROW_VEC4S * 4;

export interface VoxelPipeOptions {
  /** What every block draws with; the quads' colours tint it */
  material: BaseMaterial3D;
  /** Each block type's colour as 0xrrggbb, the screen's colour, indexed by type; type 0 is empty */
  palette: readonly number[];
  /** Whether blocks cast shadows; fixed once made, since the view reads a pipe's modes once */
  castShadow?: boolean;
}

/** What a cull needs from one draw's camera, refilled per draw */
export interface VoxelCull {
  /** Six planes, `a, b, c, d` each, a point inside when `ax + by + cz + d >= 0` */
  planes: Float32Array;
  /** A perspective camera's position with w 1, or an orthographic one's direction towards the camera with w 0 */
  readonly eye: Float32Array;
}

/** A volume the pipe draws: its row in the volume table, and the first page of each chunk's list per face */
export interface VolumeRecord {
  readonly volume: VoxelVolume;
  readonly row: number;
  readonly heads: Int32Array;
}

/** What each backend does; `VoxelDrawGpu` and `VoxelDrawGl` */
export interface VoxelBackend {
  /** The vertex stage, which every pass draws with */
  readonly vertexBits: readonly ShaderBit[];
  upload(pages: VoxelPages, rowCount: number): void;
  prepare?(draw: PipeDraw, cull: VoxelCull): void;
  draw(draw: PipeDraw, cull: VoxelCull, shader: Shader, state: State): void;
  /** The pages the main camera's last known cull kept; on WebGPU a few frames old, read back from the GPU */
  readonly drawnPages: number;
  /** Bytes the backend holds on the GPU */
  gpuBytes(): number;
  destroy(): void;
}

export class VoxelPipe implements DrawPipe {
  public readonly id = VOXEL_PIPE_ID;
  public readonly modes: number = 0;
  public readonly material: BaseMaterial3D;
  public readonly castShadow: boolean;
  public readonly pages = new VoxelPages(FIRST_CAPACITY);
  /**
   * Each volume's row: its matrix with the block size in it, so shaders work in blocks, then a chunk's bounding radius,
   * the volume's visibility and half a chunk's side, in world units
   */
  public readonly rows = new Float32Array(MAX_VOLUMES * ROW_FLOATS);

  /** How much corner shading darkens the blocks, 0 to 1 */
  public cornerShading = 1;
  /** Whether each chunk wears a colour of its own, to show where they join */
  public tintChunks = false;
  /** Keeps the main camera's last cull while it moves, so the dropped pages show as holes */
  public freezeCull = false;
  /** The chunks this frame's update remeshed and the milliseconds it took: 0 unless a volume's blocks changed */
  public remeshedChunks = 0;
  public remeshMs = 0;

  private readonly _palette = new Uint32Array(256);
  private readonly _records: VolumeRecord[] = [];
  private readonly _freeRows: number[] = [];
  private readonly _mesh = new ChunkMesh();
  private readonly _uniforms = new UniformGroup({ uVoxelParams: { value: new Float32Array(4), type: 'vec4<f32>' } });
  /** One quad, four corners numbered 0 to 3, drawn once per instance */
  private readonly _geometry = new Geometry({
    attributes: { aCorner: { buffer: new Float32Array([0, 1, 2, 3]), format: 'float32' } },
    indexBuffer: [0, 1, 2, 0, 2, 3],
  });
  private readonly _shadowState: State;
  private readonly _cull: VoxelCull = { planes: new Float32Array(24), eye: new Float32Array(4) };
  private readonly _frozen: VoxelCull = { planes: new Float32Array(24), eye: new Float32Array(4) };
  private _hasFrozen = false;
  private _backend: VoxelBackend | null = null;
  private _shaders: Partial<Record<number, Shader>> = {};
  private _drawCalls = 0;
  private _mergeFaces = true;

  constructor({ material, palette, castShadow = false }: VoxelPipeOptions) {
    this.material = material;
    this.castShadow = castShadow;
    this.modes = castShadow ? DrawModeBit.SHADED | DrawModeBit.DEPTH : DrawModeBit.SHADED;
    palette.forEach((color, type) => (this._palette[type] = color));
    for (let row = MAX_VOLUMES - 1; row >= 0; row--) this._freeRows.push(row);
    // A depth pass brings no state of its own to a pipe. Blocks are closed, so back faces stay culled.
    this._shadowState = stateFor3D();
    this._shadowState.depthMask = true;
  }

  /** Chunks across every volume the pipe draws */
  /** Whether alike faces merge into one quad; changing it meshes every volume again */
  public get mergeFaces(): boolean {
    return this._mergeFaces;
  }
  public set mergeFaces(value: boolean) {
    if (value === this._mergeFaces) return;
    this._mergeFaces = value;
    for (const record of this._records) record.volume.markAllDirty();
  }

  /** The pages the main camera drew, a few frames late on WebGPU */
  public get drawnPages(): number {
    return this._backend?.drawnPages ?? 0;
  }

  public get chunkCount(): number {
    let count = 0;

    for (const record of this._records) count += record.volume.chunkCount;

    return count;
  }

  /** Bytes on the GPU: quads, page headers, volume rows and each camera's visible list */
  public get gpuBytes(): number {
    return this._backend?.gpuBytes() ?? 0;
  }

  /** The view calls it when a volume joins the scene, which can be before `init` */
  public attach(node: Container3D): void {
    const volume = node as VoxelVolume;
    const row = this._freeRows.pop();

    if (row === undefined) throw new Error(`[VoxelPipe] A view draws at most ${MAX_VOLUMES} volumes.`);

    this._records.push({ volume, row, heads: new Int32Array(volume.chunkCount * 6).fill(-1) });
    volume.markAllDirty();
  }

  /** The view calls it when a volume leaves the scene: its pages go back on the free stack */
  public detach(node: Container3D): void {
    const index = this._records.findIndex((record) => record.volume === node);
    const record = this._records[index];

    this.pages.releaseVolume(record.heads);
    this.rows.fill(0, record.row * ROW_FLOATS, (record.row + 1) * ROW_FLOATS);
    this._freeRows.push(record.row);
    this._records.splice(index, 1);
  }

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._backend =
      renderer.type === RendererType.WEBGPU
        ? new VoxelDrawGpu(renderer as WebGPURenderer, this._uniforms, this.rows, this._geometry)
        : new VoxelDrawGl(renderer as WebGLRenderer, this._uniforms, this.rows, this._geometry, this._records);
  }

  /** Once a frame before any pass: write the rows, remesh what an edit touched, upload what changed */
  public update(): void {
    let rowCount = 0;

    for (const record of this._records) {
      this._writeRow(record);
      rowCount = Math.max(rowCount, record.row + 1);
    }

    this._remesh();

    const params = this._uniforms.uniforms.uVoxelParams as Float32Array;

    params[0] = this.cornerShading;
    params[1] = this.tintChunks ? 1 : 0;
    this._uniforms.update();
    this._backend!.upload(this.pages, rowCount);
    this.pages.clearDirty();
    this._drawCalls = 0;
    if (!this.freezeCull) this._hasFrozen = false;
  }

  public hasDraws(passBit: number): boolean {
    return this.pages.used > 0 && this._drawsIn(passBit);
  }

  public prepare(draw: PipeDraw): void {
    if (!this._drawsIn(draw.passBit)) return;

    this._backend!.prepare?.(draw, this._fillCull(draw));
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (!this._drawsIn(draw.passBit)) return;

    const depth = draw.mode === DrawModeBit.DEPTH;
    const material3d = session.renderer.material3d;
    const backend = this._backend!;
    // The engine doesn't drop a pipe's bits by the pass's level, so the shadow pass compiles without the colour bit.
    const shader = (this._shaders[draw.passBit] ??= material3d.compileMaterialShader(
      this.material,
      draw.passBit,
      session,
      depth ? backend.vertexBits : [...backend.vertexBits, voxelColorBit],
    ));

    material3d.bindMaterial(shader, this.material);
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    backend.draw(draw, this._fillCull(draw), shader, depth ? this._shadowState : this.material.state);
    this._drawCalls++;
  }

  public drawCallCount(): number {
    return this._drawCalls;
  }

  public onShaderSettingsChanged(): void {
    this._shaders = {};
  }

  /** One caster per volume, for the shadow fit */
  public renderableCount(passBit: number): number {
    return passBit === RenderPassBit.SHADOW ? this._records.length : 0;
  }

  /** Every volume's box in world space, for the shadow fit */
  public renderableBounds(passBit: number, out: Box): void {
    if (passBit !== RenderPassBit.SHADOW) return;

    for (const { volume } of this._records) {
      if (!volume.worldVisible) continue;
      bounds.min.set(0, 0, 0);
      bounds.max.set(volume.sizeX * volume.blockSize, volume.sizeY * volume.blockSize, volume.sizeZ * volume.blockSize);
      out.union(bounds.applyMatrix4(volume.worldTransform));
    }
  }

  public unload(): void {
    this._shaders = {};
    this._backend?.destroy();
    this._backend = null;
    this._geometry.unload();
    this._uniforms.buffer?.unload();
    // The next init uploads every page into new GPU memory.
    for (const record of this._records) record.volume.markAllDirty();
  }

  /** Frees everything; call it after the view is destroyed, which doesn't own its pipes */
  public destroy(): void {
    this.unload();
    this._geometry.destroy(true);
  }

  /** The opaque pass, and the shadow pass with castShadow; never the transparent one */
  private _drawsIn(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE || (this.castShadow && passBit === RenderPassBit.SHADOW);
  }

  /** Remeshes every chunk an edit queued, and times it */
  private _remesh(): void {
    const start = performance.now();
    let chunks = 0;

    for (const record of this._records) {
      const volume = record.volume;

      for (let i = 0; i < volume.dirtyCount; i++) {
        const chunk = volume.dirtyChunks[i];
        const x = chunk % volume.chunksX;
        const z = Math.floor(chunk / volume.chunksX) % volume.chunksZ;
        const y = Math.floor(chunk / (volume.chunksX * volume.chunksZ));

        meshChunk(volume, x, y, z, this._palette, this._mesh, this._mergeFaces);
        this.pages.writeChunk(record.heads, chunk, x, y, z, record.row, this._mesh);
        chunks++;
      }
      volume.clearDirty();
    }

    this.remeshedChunks = chunks;
    this.remeshMs = performance.now() - start;
  }

  /** The volume's world matrix with its block size in the first three columns, then its chunk radius, visibility and half extent */
  private _writeRow({ volume, row }: VolumeRecord): void {
    const m = volume.worldTransform.elements;
    const out = this.rows;
    const base = row * ROW_FLOATS;
    const size = volume.blockSize;
    let scale = 0;

    for (let i = 0; i < 16; i++) out[base + i] = i < 12 ? m[i] * size : m[i];
    for (let c = 0; c < 3; c++) scale = Math.max(scale, Math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]));
    out[base + 16] = Math.sqrt(3) * (CHUNK_SIZE / 2) * size * scale;
    out[base + 17] = volume.worldVisible ? 1 : 0;
    out[base + 18] = (CHUNK_SIZE / 2) * size * scale;
  }

  /** The camera's planes and eye; with Freeze cull, the forward camera keeps the ones it had */
  private _fillCull(draw: PipeDraw): VoxelCull {
    const forward = draw.mode === DrawModeBit.SHADED;

    if (forward && this.freezeCull && this._hasFrozen) return this._frozen;

    const cull = this._cull;
    const camera = draw.cameraData;
    const view = camera.view.elements;

    cull.planes = draw.cullFrustum.planesData;
    if (camera.projection.elements[11] === 0) {
      cull.eye[0] = view[2];
      cull.eye[1] = view[6];
      cull.eye[2] = view[10];
      cull.eye[3] = 0;
    } else {
      cull.eye[0] = camera.position.x;
      cull.eye[1] = camera.position.y;
      cull.eye[2] = camera.position.z;
      cull.eye[3] = 1;
    }

    if (forward && this.freezeCull) {
      this._frozen.planes.set(cull.planes);
      this._frozen.eye.set(cull.eye);
      this._hasFrozen = true;
    }

    return cull;
  }
}

/** Refilled per volume by `renderableBounds` */
const bounds = new Box();
