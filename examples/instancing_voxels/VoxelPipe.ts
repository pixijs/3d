/**
 * The pipe this example teaches: a `DrawPipe` that draws every `VoxelVolume` in the scene, with no mesh per chunk
 *
 * The view hands it each node whose `renderPipeId` is 'voxels' through `attach`, and takes it back through `detach`.
 * In `update` it writes each volume's matrix, meshes the chunks an edit touched and uploads the page ranges that
 * changed, or past 32 ranges the span that holds them. Each camera then culls pages by frustum and face direction and
 * draws every survivor with one draw: on WebGPU a compute pass in `prepare` and an indirect draw, on WebGL a cull on
 * the CPU and an instanced draw.
 */

import { Box, DrawModeBit, RenderPassBit, stateFor3D } from '@pixi/3d';
import type {
  BaseMaterial3D,
  Camera3D,
  Container3D,
  DrawPipe,
  MaterialShaderInputs,
  PipeDraw,
  RenderSession,
  ShaderBit,
} from '@pixi/3d';
import { Geometry, RendererType, UniformGroup } from 'pixi.js';
import type { Shader, State, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { VolumeTable } from './VolumeTable';
import { voxelColorBit } from './voxelColorBit';
import { VoxelDrawGl } from './VoxelDrawGl';
import { VoxelDrawGpu } from './VoxelDrawGpu';
import type { VoxelPages } from './VoxelPages';
import { VOXEL_PIPE_ID } from './VoxelVolume';
import type { VoxelVolume } from './VoxelVolume';

export interface VoxelPipeOptions {
  /** What every block draws with; the quads' colours tint it */
  material: BaseMaterial3D;
  /** Each block type's colour as 0xrrggbb, the screen's colour, indexed by type; type 0 is empty */
  palette: readonly number[];
  /** Whether blocks cast shadows at first; `castShadow` changes it later */
  castShadow?: boolean;
}

/** What a cull needs from one draw's camera, refilled per draw */
export interface VoxelCull {
  /** Six planes, `a, b, c, d` each, a point inside when `ax + by + cz + d >= 0` */
  planes: Float32Array;
  /** A perspective camera's position with w 1, or an orthographic one's direction towards the camera with w 0 */
  readonly eye: Float32Array;
  /** Whether it is the main camera's, whose survivors the pane counts */
  main: boolean;
}

/** What each backend does; `VoxelDrawGpu` and `VoxelDrawGl` */
export interface VoxelBackend {
  /** The vertex stage, which every pass draws with */
  readonly vertexBits: readonly ShaderBit[];
  upload(pages: VoxelPages, rowCount: number): void;
  prepare?(draw: PipeDraw, cull: VoxelCull): void;
  /** Returns whether it reached the encoder, which a cull that kept nothing doesn't */
  draw(draw: PipeDraw, cull: VoxelCull, shader: Shader, state: State): boolean;
  /**
   * The share of pages in use that the main camera's last known cull kept, both counted at that cull; -1 before the
   * first. On WebGPU it is read back a few frames late.
   */
  readonly drawnShare: number;
  /** Bytes the backend holds on the GPU */
  gpuBytes(): number;
  destroy(): void;
}

export class VoxelPipe implements DrawPipe {
  public readonly id = VOXEL_PIPE_ID;
  /** Depth too, always: the view asks at each pass, and `castShadow` decides whether the pipe takes part */
  public readonly modes = DrawModeBit.SHADED | DrawModeBit.DEPTH;
  public readonly material: BaseMaterial3D;
  /** Whether blocks cast shadows; change it any time */
  public castShadow: boolean;
  /** The volumes, their rows, their pages and the meshing; everything the pipe keeps on the CPU */
  public readonly table: VolumeTable;

  /** How much corner shading darkens the blocks, 0 to 1 */
  public cornerShading = 1;
  /** Whether each chunk wears a colour of its own, to show where they join */
  public tintChunks = false;
  /** Keeps the main camera's last cull while it moves, so the dropped pages show as holes */
  public freezeCull = false;
  /**
   * The camera Freeze cull holds and the pane's drawn share counts, found by its `cullFrustum`. With none, nothing
   * freezes and WebGPU reads nothing back.
   */
  public mainCamera: Camera3D | null = null;

  private readonly _uniforms = new UniformGroup({ uVoxelParams: { value: new Float32Array(4), type: 'vec4<f32>' } });
  /** One quad, four corners numbered 0 to 3, drawn once per instance */
  private readonly _geometry = new Geometry({
    attributes: { aCorner: { buffer: new Float32Array([0, 1, 2, 3]), format: 'float32' } },
    indexBuffer: [0, 1, 2, 0, 2, 3],
  });
  private readonly _shadowState: State;
  private readonly _cull: VoxelCull = { planes: new Float32Array(24), eye: new Float32Array(4), main: false };
  private readonly _frozen: VoxelCull = { planes: new Float32Array(24), eye: new Float32Array(4), main: true };
  private _hasFrozen = false;
  private _backend: VoxelBackend | null = null;
  private _shaders: Partial<Record<number, Shader>> = {};
  private _drawCalls = 0;

  constructor({ material, palette, castShadow = false }: VoxelPipeOptions) {
    this.material = material;
    this.castShadow = castShadow;
    this.table = new VolumeTable(palette);
    // A depth pass brings no state of its own to a pipe. Blocks are closed, so back faces stay culled.
    this._shadowState = stateFor3D();
    this._shadowState.depthMask = true;
  }

  /** The share of pages the main camera drew, 0 to 1, a few frames late on WebGPU; -1 until it's known */
  public get drawnShare(): number {
    return this._backend?.drawnShare ?? -1;
  }

  /** Bytes on the GPU: quads, page headers, volume rows and each camera's visible list */
  public get gpuBytes(): number {
    return this._backend?.gpuBytes() ?? 0;
  }

  /** The view calls it when a volume joins the scene, which can be before `init` */
  public attach(node: Container3D): void {
    this.table.add(node as VoxelVolume);
  }

  /** The view calls it when a volume leaves the scene: its pages go back on the free stack */
  public detach(node: Container3D): void {
    this.table.remove(node as VoxelVolume);
  }

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    // WebGL flips y when it draws into a texture, which turns the winding round, so the shadow map's front faces are
    // clockwise there. The engine's own WebGL shadow pass says the same.
    this._shadowState.clockwiseFrontFace = renderer.type !== RendererType.WEBGPU;
    this._backend =
      renderer.type === RendererType.WEBGPU
        ? new VoxelDrawGpu(renderer as WebGPURenderer, this._uniforms, this.table.rows, this._geometry)
        : new VoxelDrawGl(renderer as WebGLRenderer, this._uniforms, this.table, this._geometry);
  }

  /** Once a frame before any pass: write the rows, remesh what an edit touched, upload what changed */
  public update(): void {
    this._drawCalls = 0;
    if (!this.freezeCull) this._hasFrozen = false;
    // With no volumes there is nothing to draw, and a pipe that never had one makes no GPU memory. It has no pages in use
    // then, so `prepare` and `draw` return at once.
    if (this.table.records.length === 0) return;

    const rowCount = this.table.writeRows();

    this.table.remesh();

    const params = this._uniforms.uniforms.uVoxelParams as Float32Array;

    params[0] = this.cornerShading;
    params[1] = this.tintChunks ? 1 : 0;
    this._uniforms.update();
    this._backend!.upload(this.table.pages, rowCount);
    this.table.pages.clearDirty();
  }

  public hasDraws(passBit: number): boolean {
    return this.table.pages.used > 0 && this._drawsIn(passBit);
  }

  /** The view calls it for every pass whether or not `hasDraws` said yes, so it asks too */
  public prepare(draw: PipeDraw): void {
    if (!this.hasDraws(draw.passBit)) return;

    this._backend!.prepare?.(draw, this._fillCull(draw));
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (!this.hasDraws(draw.passBit)) return;

    const depth = draw.mode === DrawModeBit.DEPTH;
    const material3d = session.renderer.material3d;
    const backend = this._backend!;
    // The colour bit is a shape bit, which a pass with a level filters like the material's own: it has no level, so it
    // counts as colour, and the shadow pass, which stops at cutout, leaves it out.
    const shader = (this._shaders[draw.passBit] ??= material3d.compileMaterialShader(
      this.material,
      draw.passBit,
      session,
      backend.vertexBits,
      shapeInputs,
    ));

    material3d.bindMaterial(shader, this.material);
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    if (backend.draw(draw, this._fillCull(draw), shader, depth ? this._shadowState : this.material.state)) {
      this._drawCalls++;
    }
  }

  public drawCallCount(): number {
    return this._drawCalls;
  }

  public onShaderSettingsChanged(): void {
    this._shaders = {};
  }

  /** One caster per volume, for the shadow fit, while blocks cast shadows */
  public renderableCount(passBit: number): number {
    return passBit === RenderPassBit.SHADOW && this.castShadow ? this.table.records.length : 0;
  }

  /** Every volume's box in world space, for the shadow fit, while blocks cast shadows */
  public renderableBounds(passBit: number, out: Box): void {
    if (passBit !== RenderPassBit.SHADOW || !this.castShadow) return;

    for (const { volume } of this.table.records) {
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
    // The pages stay on the CPU: the next init's backend uploads them whole, and nothing is meshed again.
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

  /** The camera's planes and eye; with Freeze cull, the main camera keeps the ones it had */
  private _fillCull(draw: PipeDraw): VoxelCull {
    // Each camera, and each cascade, culls against its own frustum, so the main camera's is the one it holds.
    const main = draw.cullFrustum === this.mainCamera?.cullFrustum;

    if (main && this.freezeCull && this._hasFrozen) return this._frozen;

    const cull = this._cull;
    const camera = draw.cameraData;
    const view = camera.view.elements;

    cull.planes = draw.cullFrustum.planesData;
    cull.main = main;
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

    if (main && this.freezeCull) {
      this._frozen.planes.set(cull.planes);
      this._frozen.eye.set(cull.eye);
      this._hasFrozen = true;
    }

    return cull;
  }
}

/** Refilled per volume by `renderableBounds` */
const bounds = new Box();
const shapeInputs: MaterialShaderInputs = { shapeBits: [voxelColorBit] };
