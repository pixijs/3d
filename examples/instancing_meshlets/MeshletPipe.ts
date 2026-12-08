/**
 * The pipe this example teaches: a `DrawPipe` that draws every `Mesh3D` whose `renderPipeId` is `'meshlets'` as
 * meshlets of 64 triangles, pulled from storage buffers with no vertex buffer
 */

import { DrawModeBit, Mesh3D, RenderPassBit } from '@pixi/3d';
import type { BaseMaterial3D, Container3D, DrawPipe, PipeDraw, RenderSession } from '@pixi/3d';
import { BindGroup, Buffer, BufferUsage, Geometry } from 'pixi.js';
import type { GpuEncoderSystem, Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { MESHLET_CORNERS } from './buildMeshlets';
import { meshletBits } from './meshletBits';
import { MeshletStore } from './MeshletStore';

/** Bytes of one `drawIndirect`'s four numbers */
const DRAW_ARGS_BYTES = 16;

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GpuEncoderSystem['drawIndirect']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  indirectBuffer: null!,
  indirectOffset: 0,
};

export class MeshletPipe implements DrawPipe {
  public readonly id = 'meshlets';
  public readonly modes = DrawModeBit.SHADED;

  /** The meshes, their geometries and their materials, as the GPU reads them */
  public readonly store = new MeshletStore();

  /**
   * What the draw passes as its geometry. The vertex stage reads everything from storage, so no attribute is read and
   * there is no index buffer. It still carries one attribute: pixi keys a vertex layout by an id it makes from a
   * string, in one table for every kind of id, so a geometry with no attributes takes the empty string's id, which a
   * shader with no attributes holds too, and the pair can match the cached layout of an unrelated draw
   */
  private readonly _emptyGeometry = new Geometry({
    attributes: { aMeshletUnread: { buffer: new Uint32Array(1), format: 'uint32' } },
  });
  /** Compiled per material on its first draw; materials of one kind share a shader, which `bindMaterial` switches */
  private readonly _shaders = new Map<BaseMaterial3D, Shader>();
  private _renderer: WebGPURenderer | null = null;
  /** The store's buffers the draw data was made for; a new version makes it again */
  private _buffersVersion = -1;
  private _drawArgs: Buffer | null = null;
  private _bindGroup: BindGroup | null = null;
  private _drawCallCount = 0;

  public attach(node: Container3D): void {
    if (node instanceof Mesh3D) this.store.add(node);
  }

  public detach(node: Container3D): void {
    if (node instanceof Mesh3D) this.store.remove(node);
  }

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._renderer = renderer as WebGPURenderer;
  }

  public update(): void {
    this._drawCallCount = 0;
    if (!this._renderer) return;
    if (this.store.isStale()) this._freeDrawData();
    this.store.update();
    if (this.store.buffersVersion !== this._buffersVersion) this._buildDrawData();
  }

  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE && this.store.meshCount > 0;
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.OPAQUE || !this._bindGroup) return;

    const renderer = this._renderer!;
    const material3d = renderer.material3d;
    const materials = this.store.materials;

    drawOptions.geometry = this._emptyGeometry;
    drawOptions.indirectBuffer = renderer.buffer.getGPUBuffer(this._drawArgs!);
    for (let d = 0; d < materials.length; d++) {
      const material = materials[d];
      let shader = this._shaders.get(material);

      if (!shader) {
        shader = material3d.compileMaterialShader(material, draw.passBit, session, meshletBits);
        this._shaders.set(material, shader);
      }
      material3d.bindMaterial(shader, material);
      shader.groups[0] = session.globalBindGroup;
      shader.groups[1] = draw.cameraData.bindGroup;
      shader.groups[2] = this._bindGroup;

      drawOptions.shader = shader;
      drawOptions.state = material.state;
      drawOptions.indirectOffset = d * DRAW_ARGS_BYTES;
      renderer.encoder.drawIndirect(drawOptions);
      this._drawCallCount++;
    }
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;
  }

  public drawCallCount(): number {
    return this._drawCallCount;
  }

  public onShaderSettingsChanged(): void {
    this._shaders.clear();
  }

  public unload(): void {
    this._shaders.clear();
    this._freeDrawData();
    this.store.unload();
    this._renderer = null;
  }

  /** Step 2: every meshlet of every mesh is visible, so the items are the visible list and each draw takes its range */
  private _buildDrawData(): void {
    const store = this.store;

    this._freeDrawData();
    this._buffersVersion = store.buffersVersion;
    if (!store.items) return;

    const args = new Uint32Array(store.materials.length * 4);

    for (let d = 0; d < store.materials.length; d++) {
      args.set([MESHLET_CORNERS, store.drawLength[d], 0, store.drawFirst[d]], d * 4);
    }
    this._drawArgs = new Buffer({
      data: args,
      usage: BufferUsage.STORAGE | BufferUsage.INDIRECT | BufferUsage.COPY_DST,
      label: 'meshlet_draw_args',
    });
    this._bindGroup = new BindGroup({
      uMeshletVisible: store.items,
      uMeshletMeshes: store.meshRows!,
      uMeshletCorners: store.corners!,
      uMeshletVertices: store.vertices!,
    });
  }

  private _freeDrawData(): void {
    this._drawArgs?.destroy();
    this._bindGroup?.destroy();
    this._drawArgs = null;
    this._bindGroup = null;
  }
}
