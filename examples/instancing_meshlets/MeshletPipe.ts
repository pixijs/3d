/**
 * The pipe this example teaches: a `DrawPipe` that draws every `Mesh3D` whose `renderPipeId` is `'meshlets'` as
 * meshlets of 64 triangles, pulled from storage buffers with no vertex buffer
 */

import { DrawModeBit, getAttributeData, Mesh3D, RenderPassBit } from '@pixi/3d';
import type { BaseMaterial3D, Container3D, DrawPipe, PipeDraw, RenderSession } from '@pixi/3d';
import { BindGroup, Buffer, BufferUsage, Geometry } from 'pixi.js';
import type { GpuEncoderSystem, Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { buildMeshlets, MESHLET_CORNERS } from './buildMeshlets';
import { MESH_ROW_SHIFT, meshletBits } from './meshletBits';

/** Floats a mesh's row takes: its world matrix, then its largest scale, its draw, whether it shows, and a spare */
const MESH_ROW_FLOATS = 20;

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

  private readonly _meshes: Mesh3D[] = [];
  /**
   * What the draw passes as its geometry. The vertex stage reads everything from storage, so no attribute is read and
   * there is no index buffer. It still carries one attribute: pixi keys a vertex layout by an id it makes from a
   * string, in one table for every kind of id, so a geometry with no attributes takes the empty string's id, which a
   * shader with no attributes holds too, and the pair can match the cached layout of an unrelated draw
   */
  private readonly _emptyGeometry = new Geometry({
    attributes: { aMeshletUnread: { buffer: new Uint32Array(1), format: 'uint32' } },
  });
  private readonly _shaders = new Map<BaseMaterial3D, Shader>();
  private _renderer: WebGPURenderer | null = null;
  private _built = false;
  private _meshRows: Buffer | null = null;
  private _drawArgs: Buffer | null = null;
  private _buffers: Buffer[] = [];
  private _bindGroup: BindGroup | null = null;
  private _drawCallCount = 0;

  public attach(node: Container3D): void {
    if (!(node instanceof Mesh3D)) return;
    this._meshes.push(node);
    this._built = false;
  }

  public detach(node: Container3D): void {
    const index = this._meshes.indexOf(node as Mesh3D);

    if (index < 0) return;
    this._meshes.splice(index, 1);
    this._built = false;
  }

  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    this._renderer = renderer as WebGPURenderer;
  }

  public update(): void {
    this._drawCallCount = 0;
    if (!this._renderer || this._meshes.length === 0) return;
    if (!this._built) this._build();

    const rows = this._meshRows!.data as Float32Array;

    for (let m = 0; m < this._meshes.length; m++) {
      rows.set(this._meshes[m].worldTransform.elements, m * MESH_ROW_FLOATS);
      rows[m * MESH_ROW_FLOATS + 18] = this._meshes[m].worldVisible ? 1 : 0;
    }
    this._meshRows!.update();
  }

  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE && this._meshes.length > 0;
  }

  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.OPAQUE || !this._bindGroup) return;

    const renderer = this._renderer!;
    const material3d = renderer.material3d;
    const material = this._meshes[0].material;
    let shader = this._shaders.get(material);

    if (!shader) {
      shader = material3d.compileMaterialShader(material, draw.passBit, session, meshletBits);
      this._shaders.set(material, shader);
    }
    material3d.bindMaterial(shader, material);
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    shader.groups[2] = this._bindGroup;

    drawOptions.geometry = this._emptyGeometry;
    drawOptions.shader = shader;
    drawOptions.state = material.state;
    drawOptions.indirectBuffer = renderer.buffer.getGPUBuffer(this._drawArgs!);
    drawOptions.indirectOffset = 0;
    renderer.encoder.drawIndirect(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;
    this._drawCallCount++;
  }

  public drawCallCount(): number {
    return this._drawCallCount;
  }

  public onShaderSettingsChanged(): void {
    this._shaders.clear();
  }

  public unload(): void {
    this._shaders.clear();
    this._freeBuffers();
    this._renderer = null;
    this._built = false;
  }

  /** Step 1: one geometry, every meshlet of every mesh visible, written once on the CPU */
  private _build(): void {
    this._freeBuffers();

    const geometry = this._meshes[0].geometry;
    const meshlets = buildMeshlets(
      getAttributeData(geometry, 'aPosition', 3),
      getAttributeData(geometry, 'aNormal', 3),
      geometry.indexBuffer.data as Uint32Array,
    );
    const items = new Uint32Array(this._meshes.length * meshlets.count);

    for (let m = 0; m < this._meshes.length; m++) {
      for (let i = 0; i < meshlets.count; i++) items[m * meshlets.count + i] = (m << MESH_ROW_SHIFT) | i;
    }

    const storage = BufferUsage.STORAGE | BufferUsage.COPY_DST;
    const vertices = new Buffer({ data: meshlets.vertices, usage: storage, label: 'meshlet_vertices' });
    const corners = new Buffer({ data: meshlets.corners, usage: storage, label: 'meshlet_corners' });
    const visible = new Buffer({ data: items, usage: storage, label: 'meshlet_visible' });

    this._meshRows = new Buffer({
      data: new Float32Array(this._meshes.length * MESH_ROW_FLOATS),
      usage: storage,
      label: 'meshlet_meshes',
    });
    this._drawArgs = new Buffer({
      data: new Uint32Array([MESHLET_CORNERS, items.length, 0, 0]),
      usage: BufferUsage.STORAGE | BufferUsage.INDIRECT | BufferUsage.COPY_DST,
      label: 'meshlet_draw_args',
    });
    this._buffers = [vertices, corners, visible, this._meshRows, this._drawArgs];
    this._bindGroup = new BindGroup({
      uMeshletVisible: visible,
      uMeshletMeshes: this._meshRows,
      uMeshletCorners: corners,
      uMeshletVertices: vertices,
    });
    this._built = true;
  }

  private _freeBuffers(): void {
    for (const buffer of this._buffers) buffer.destroy();
    this._buffers = [];
    this._bindGroup?.destroy();
    this._bindGroup = null;
    this._meshRows = null;
    this._drawArgs = null;
  }
}
