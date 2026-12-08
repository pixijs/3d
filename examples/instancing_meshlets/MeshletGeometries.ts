/**
 * Every geometry the meshlet pipe draws, once, in three shared buffers: the vertices, the corners of every meshlet,
 * and each meshlet's bounds. A geometry shared by a hundred stones is stored once
 */

import { getAttributeData } from '@pixi/3d';
import type { Geometry3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';

import { buildMeshlets, MESHLET_BOUNDS_FLOATS, MESHLET_CORNERS } from './buildMeshlets';
import type { Meshlets } from './buildMeshlets';
import { MESH_ROW_SHIFT } from './meshletBits';

/** The most meshlets an item can name: the low 18 bits of a `u32` */
const MAX_MESHLETS = 1 << MESH_ROW_SHIFT;

const STORAGE = BufferUsage.STORAGE | BufferUsage.COPY_DST;

/** A geometry's meshlets and where they start in the shared buffers */
export interface PlacedGeometry {
  meshlets: Meshlets;
  firstVertex: number;
  firstMeshlet: number;
}

export class MeshletGeometries {
  public vertices: Buffer | null = null;
  public corners: Buffer | null = null;
  public bounds: Buffer | null = null;
  private _cornerVertices: Buffer | null = null;

  private readonly _placed = new Map<Geometry3D, PlacedGeometry>();
  /**
   * Each geometry's meshlets, cut once. Weak, so a mesh that leaves and comes back, as the `drawn by` row does to
   * every stone, costs no second cut, and a geometry nothing holds any more is still collected
   */
  private readonly _cuts = new WeakMap<Geometry3D, Meshlets>();

  /** Where a geometry passed to the last `build` sits */
  public get(geometry: Geometry3D): PlacedGeometry {
    return this._placed.get(geometry)!;
  }

  /** Frees the buffers, then lays out these geometries one after another, each once, and makes them again */
  public build(geometries: Iterable<Geometry3D>): void {
    this.free();

    let vertexCount = 0;
    let meshletCount = 0;

    for (const geometry of geometries) {
      if (this._placed.has(geometry)) continue;

      const meshlets = this._cut(geometry);

      this._placed.set(geometry, { meshlets, firstVertex: vertexCount, firstMeshlet: meshletCount });
      vertexCount += meshlets.vertices.length / 4;
      meshletCount += meshlets.count;
    }
    if (meshletCount > MAX_MESHLETS) throw new Error(`[MeshletGeometries] At most ${MAX_MESHLETS} meshlets`);

    const vertices = new Float32Array(vertexCount * 4);
    const corners = new Uint32Array(meshletCount * MESHLET_CORNERS);
    const bounds = new Float32Array(meshletCount * MESHLET_BOUNDS_FLOATS);

    for (const { meshlets, firstVertex, firstMeshlet } of this._placed.values()) {
      vertices.set(meshlets.vertices, firstVertex * 4);
      bounds.set(meshlets.bounds, firstMeshlet * MESHLET_BOUNDS_FLOATS);
      for (let c = 0; c < meshlets.corners.length; c++) {
        corners[firstMeshlet * MESHLET_CORNERS + c] = meshlets.corners[c] + firstVertex;
      }
    }

    this.vertices = new Buffer({ data: vertices, usage: STORAGE, label: 'meshlet_vertices' });
    this.corners = new Buffer({ data: corners, usage: STORAGE, label: 'meshlet_corners' });
    this.bounds = new Buffer({ data: bounds, usage: STORAGE, label: 'meshlet_bounds' });
  }

  /**
   * Each meshlet's 192 corners' vertices, in corner order, so a corner reads its vertex with no corner list between:
   * 3 KB a meshlet, made on first ask from the vertices and corners
   */
  public get cornerVertices(): Buffer {
    if (this._cornerVertices) return this._cornerVertices;

    const vertices = this.vertices!.data as Float32Array;
    const corners = this.corners!.data as Uint32Array;
    const out = new Float32Array(corners.length * 4);

    for (let c = 0; c < corners.length; c++) out.set(vertices.subarray(corners[c] * 4, corners[c] * 4 + 4), c * 4);
    this._cornerVertices = new Buffer({ data: out, usage: STORAGE, label: 'meshlet_corner_vertices' });

    return this._cornerVertices;
  }

  /** Frees the buffers and forgets the layout; the cut meshlets stay */
  public free(): void {
    this._cornerVertices?.destroy();
    this._cornerVertices = null;
    this.vertices?.destroy();
    this.corners?.destroy();
    this.bounds?.destroy();
    this.vertices = null;
    this.corners = null;
    this.bounds = null;
    this._placed.clear();
  }

  private _cut(geometry: Geometry3D): Meshlets {
    let meshlets = this._cuts.get(geometry);

    if (!meshlets) {
      meshlets = buildMeshlets(
        getAttributeData(geometry, 'aPosition', 3),
        getAttributeData(geometry, 'aNormal', 3),
        geometry.indexBuffer.data as Uint32Array | Uint16Array,
      );
      this._cuts.set(geometry, meshlets);
    }

    return meshlets;
  }
}
