/**
 * Every geometry the meshlet pipe draws, once, in three shared buffers: the vertices, each meshlet's local vertex
 * table and packed triangles, and each meshlet's bounds. A geometry shared by a hundred stones is stored once
 */

import { getAttributeData } from '@pixi/3d';
import type { Geometry3D } from '@pixi/3d';
import { Buffer, BufferUsage } from 'pixi.js';

import {
  buildMeshlets,
  MESHLET_BOUNDS_FLOATS,
  MESHLET_CORNERS,
  MESHLET_STRIDE,
  MESHLET_TRIANGLES,
  MESHLET_VERTICES,
} from './buildMeshlets';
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
  /** Per meshlet: 64 global vertex indices followed by 64 packed local triangles */
  public meshletData: Buffer | null = null;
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
    const meshletData = new Uint32Array(meshletCount * MESHLET_STRIDE);
    const bounds = new Float32Array(meshletCount * MESHLET_BOUNDS_FLOATS);

    for (const { meshlets, firstVertex, firstMeshlet } of this._placed.values()) {
      vertices.set(meshlets.vertices, firstVertex * 4);
      bounds.set(meshlets.bounds, firstMeshlet * MESHLET_BOUNDS_FLOATS);
      for (let m = 0; m < meshlets.count; m++) {
        const src = m * MESHLET_STRIDE;
        const dst = (firstMeshlet + m) * MESHLET_STRIDE;

        for (let v = 0; v < MESHLET_VERTICES; v++) meshletData[dst + v] = meshlets.data[src + v] + firstVertex;
        meshletData.set(meshlets.data.subarray(src + MESHLET_VERTICES, src + MESHLET_STRIDE), dst + MESHLET_VERTICES);
      }
    }

    this.vertices = new Buffer({ data: vertices, usage: STORAGE, label: 'meshlet_vertices' });
    this.meshletData = new Buffer({ data: meshletData, usage: STORAGE, label: 'meshlet_data' });
    this.bounds = new Buffer({ data: bounds, usage: STORAGE, label: 'meshlet_bounds' });
  }

  /**
   * Each meshlet's 192 corners' vertices, in corner order, so a corner reads its vertex with no table between:
   * 3 KB a meshlet, made on first ask from the vertices and meshlet data
   */
  public get cornerVertices(): Buffer {
    if (this._cornerVertices) return this._cornerVertices;

    const vertices = this.vertices!.data as Float32Array;
    const data = this.meshletData!.data as Uint32Array;
    const meshletCount = data.length / MESHLET_STRIDE;
    const out = new Float32Array(meshletCount * MESHLET_CORNERS * 4);

    for (let m = 0; m < meshletCount; m++) {
      const base = m * MESHLET_STRIDE;
      const cBase = m * MESHLET_CORNERS;

      for (let t = 0; t < MESHLET_TRIANGLES; t++) {
        const tri = data[base + MESHLET_VERTICES + t];

        for (let c = 0; c < 3; c++) {
          const v = data[base + ((tri >>> (c * 8)) & 0xff)] * 4;

          out.set(vertices.subarray(v, v + 4), (cBase + t * 3 + c) * 4);
        }
      }
    }
    this._cornerVertices = new Buffer({ data: out, usage: STORAGE, label: 'meshlet_corner_vertices' });

    return this._cornerVertices;
  }

  /** Frees the buffers and forgets the layout; the cut meshlets stay */
  public free(): void {
    this._cornerVertices?.destroy();
    this._cornerVertices = null;
    this.vertices?.destroy();
    this.meshletData?.destroy();
    this.bounds?.destroy();
    this.vertices = null;
    this.meshletData = null;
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
