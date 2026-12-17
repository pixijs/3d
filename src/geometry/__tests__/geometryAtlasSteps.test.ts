import { describe, expect, it } from 'vitest';

import { Geometry3D } from '~/geometry/Geometry3D';
import { GeometryAtlas } from '~/geometry/GeometryAtlas';
import type { GeometryAllocation } from '~/geometry/GeometryAtlas';
import { GeometryAtlasPool } from '~/geometry/GeometryAtlasPool';

/** Positions, normals and uvs in separate buffers, so the atlas copies attribute by attribute */
function makeSeparate(vertexCount: number, seed: number): Geometry3D {
  return new Geometry3D({
    positions: new Float32Array(vertexCount * 3).map((_, i) => seed + i * 0.37 - 2),
    normals: new Float32Array(vertexCount * 3).map((_, i) => Math.sin(seed + i)),
    uvs: new Float32Array(vertexCount * 2).map((_, i) => (seed + i) / 17),
  });
}

/** A copy of the bytes an allocation occupies in the atlas vertex buffer */
function allocationBytes(alloc: GeometryAllocation): Uint8Array {
  const { atlas } = alloc;
  const data = atlas.geometry.attributes.aPosition.buffer.data;
  const start = data.byteOffset + alloc.baseVertex * atlas.vertexStride;

  return new Uint8Array(data.buffer, start, alloc.vertexCount * atlas.vertexStride).slice();
}

/**
 * Runs a generator to its end
 * @param steps - The generator
 * @returns The bytes each step yielded, and what it returned
 */
function drain<T>(steps: Generator<number, T, void>): { yields: number[]; result: T } {
  const yields: number[] = [];
  for (;;) {
    const next = steps.next();
    if (next.done) return { yields, result: next.value };
    yields.push(next.value);
  }
}

describe('GeometryAtlas.stage', () => {
  it('lays out the bytes a direct add writes, a band of whole vertices per step', () => {
    const atlas = new GeometryAtlas({ referenceGeometry: makeSeparate(3, 0) });
    const stride = atlas.vertexStride;
    const geometry = makeSeparate(10, 4);

    const { yields, result: staged } = drain(atlas.stage(geometry, stride * 3 + 1));

    expect(yields).toEqual([3, 3, 3, 1].map((count) => count * stride));
    expect(staged).toEqual(allocationBytes(atlas.add(makeSeparate(10, 4))));
  });

  it('stages nothing for a geometry that already has the atlas layout', () => {
    const geometry = new Geometry3D({ positions: new Float32Array(9) });
    const atlas = new GeometryAtlas({ referenceGeometry: geometry });

    expect(drain(atlas.stage(geometry, 4)).result).toBe(null);
  });

  it('rejects staged bytes of the wrong size', () => {
    const atlas = new GeometryAtlas({ referenceGeometry: makeSeparate(3, 0) });

    expect(() => atlas.add(makeSeparate(3, 0), new Uint8Array(atlas.vertexStride))).toThrow(/staged bytes/);
  });
});

describe('GeometryAtlasPool.allocateSteps', () => {
  it('gives the geometry no allocation until its last step, then the bytes a direct allocate writes', () => {
    const pool = new GeometryAtlasPool({ rebaseIndices: true });
    const geometry = makeSeparate(12, 1);
    const steps = pool.allocateSteps(geometry, 64);

    for (let next = steps.next(); !next.done; next = steps.next()) {
      expect(geometry._geometryAtlasAllocation).toBe(null);
    }

    const alloc = geometry._geometryAtlasAllocation!;
    expect(alloc.vertexCount).toBe(12);
    expect(allocationBytes(alloc)).toEqual(allocationBytes(pool.allocate(makeSeparate(12, 1))));
  });

  it('takes the growth of a full atlas as a step of its own, before the block copy', () => {
    const pool = new GeometryAtlasPool({ rebaseIndices: true });
    const first = makeSeparate(4, 0);
    const atlas = pool.allocate(first).atlas;
    const capacity = atlas.geometry.attributes.aPosition.buffer.data.byteLength / atlas.vertexStride;
    const big = makeSeparate(capacity, 2);

    const { yields, result } = drain(pool.allocateSteps(big, Infinity));

    expect(yields).toEqual([capacity * atlas.vertexStride, 4 * atlas.vertexStride]);
    expect(result.baseVertex).toBe(4);
    expect(allocationBytes(first._geometryAtlasAllocation!)).toEqual(
      allocationBytes(pool.allocate(makeSeparate(4, 0))),
    );
  });

  it('leaves the atlas untouched when dropped part way', () => {
    const pool = new GeometryAtlasPool({ rebaseIndices: true });
    const atlas = pool.allocate(makeSeparate(2, 0)).atlas;
    const before = atlas.geometry.attributes.aPosition.buffer.data.slice();
    const geometry = makeSeparate(8, 3);

    const steps = pool.allocateSteps(geometry, atlas.vertexStride * 2);
    steps.next();
    steps.next();
    steps.return(undefined as never);

    expect(geometry._geometryAtlasAllocation).toBe(null);
    expect(atlas.geometry.attributes.aPosition.buffer.data).toEqual(before);
  });

  it('hands back an allocation made by another path in the meantime', () => {
    const pool = new GeometryAtlasPool({ rebaseIndices: true });
    const geometry = makeSeparate(6, 0);
    const steps = pool.allocateSteps(geometry, 8);
    steps.next();

    const direct = pool.allocate(geometry);

    expect(drain(steps).result).toBe(direct);
  });

  it('finishes in a fresh atlas when the pool is cleared between steps', () => {
    const pool = new GeometryAtlasPool({ rebaseIndices: true });
    pool.allocate(makeSeparate(2, 0));
    const geometry = makeSeparate(8, 3);
    const steps = pool.allocateSteps(geometry, 8);
    steps.next();
    pool.clear();

    const alloc = drain(steps).result;

    const direct = pool.allocate(makeSeparate(8, 3));
    expect(alloc.atlas).toBe(direct.atlas);
    expect(alloc.baseVertex).toBe(0);
    expect(allocationBytes(alloc)).toEqual(allocationBytes(direct));
  });
});
