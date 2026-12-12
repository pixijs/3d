import { cullResultFor, getApp } from '@test-utils';
import type { BindGroup, WebGPURenderer } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { RenderPassBit } from '~/core/render-passes/RenderPass';
import { CubeGeometry } from '~/geometry/CubeGeometry';
import { Material3D } from '~/materials/pbr/Material3D';
import { Matrix4 } from '~/math/matrix/Matrix4';
import type { Mesh3DBatch } from '~/pipes/mesh/batch/Mesh3DBatch';
import { DrawList } from '~/pipes/mesh/draw/DrawList';
import { CullResults } from '~/pipes/mesh/gpu/CullResults';
import { BatchedMesh3D } from '~/scene/BatchedMesh3D';
import { View3D } from '~/scene/View3D';

const groupA = {} as BindGroup;
const groupB = {} as BindGroup;

function builtList(): DrawList {
  const list = new DrawList({ items: [], label: 'test', bit: 1 });
  list.commandList.clear();
  list.commandList.next();
  list.commandList.next();
  list.drawData.ensureCapacity(2).set([6, 3, 0, 0, 0, 6, 2, 0, 0, 3]);
  return list;
}

const batch = (uid: number) => ({ uid }) as unknown as Mesh3DBatch;

describe('CullResult', () => {
  it('two owners on one draw list share the list and hold independent results', () => {
    const list = builtList();
    const a = new CullResults();
    const b = new CullResults();
    const ra = a.ensure(batch(1));
    const rb = b.ensure(batch(1));

    expect(ra).not.toBe(rb);
    expect(ra.sync(list, false)).toBe(true);
    expect(rb.sync(list, false)).toBe(true);
    expect(ra.sync(list, false)).toBe(false);

    expect(Array.from(rb.indirectDrawData.drawCalls.subarray(0, 10)), "each result carries the list's lanes").toEqual([
      6, 3, 0, 0, 0, 6, 2, 0, 0, 3,
    ]);
    ra.indirectDrawData.drawCalls[1] = 1;
    expect(rb.indirectDrawData.drawCalls[1], "a cull rewriting one result's counts leaves the other").toBe(3);
    expect(list.drawData.drawCalls[1], "and the list's template").toBe(3);

    a.release();
    b.release();
  });

  it('a rebuild, which clears the command list and changes the lanes, re-syncs the result, drops its bundle and forces the visibility walk', () => {
    const list = builtList();
    const results = new CullResults();
    const result = results.ensure(batch(1));
    result.sync(list, false);
    result.bundle = {} as never;
    result.lastVisibilityDirtyId = 7;
    list.gpuData.bundleDirtyId++;
    expect(result.isBundleStale(list, groupA)).toBe(true);
    result.claimBundleRecorded(list, groupA);
    expect(result.isBundleStale(list, groupA)).toBe(false);
    expect(result.isBundleStale(list, groupB)).toBe(true);

    list.commandList.clear();
    list.commandList.next();
    list.drawData.drawCalls.set([9, 5, 0, 0, 0]);

    expect(result.sync(list, false)).toBe(true);
    expect(result.bundle).toBeNull();
    expect(result.lastVisibilityDirtyId).toBe(-1);
    expect(Array.from(result.indirectDrawData.drawCalls.subarray(0, 5))).toEqual([9, 5, 0, 0, 0]);

    results.release();
  });

  it('removes the results of the batches that left the list and keeps the rest', () => {
    const results = new CullResults();
    const kept = batch(1);
    const gone = batch(2);
    const r1 = results.ensure(kept);
    const r2 = results.ensure(gone);

    results.removeDetached([kept, gone]);
    expect(results.get(kept)).toBe(r1);
    expect(results.get(gone)).toBe(r2);

    results.removeDetached([kept]);
    expect(results.get(gone)).toBeUndefined();
    expect(results.get(kept)).toBe(r1);

    results.release();
    expect(results.get(kept)).toBeUndefined();
  });
});

describe('cull results of a view (webgpu)', () => {
  it('a pass frees its result for a batch that left the view, and keeps the results of the batches that stayed', async () => {
    const app = await getApp<WebGPURenderer>({
      id: 'cull-results-detached-batch',
      appOptions: { preference: 'webgpu', width: 64, height: 64 },
    });

    try {
      const view3d = new View3D({ width: 64, height: 64 });
      const geometry = new CubeGeometry();
      const material = new Material3D({ baseColor: 0xc06c4a });
      const [stays, leaves] = [0, 1].map(() => {
        const batched = new BatchedMesh3D({ size: 1 });
        batched.setGeometryAt(0, geometry);
        batched.setMaterialAt(0, material);
        batched.setMatrixAt(0, new Matrix4());
        batched.setPassesAt(0, RenderPassBit.OPAQUE);
        return batched;
      });

      view3d.root.addChild(stays, leaves);
      app.stage.addChild(view3d);
      app.render();

      const pass = view3d.passByBit[RenderPassBit.OPAQUE];
      const staysResult = cullResultFor(view3d, pass, stays.batch);
      expect(staysResult).toBeDefined();
      expect(cullResultFor(view3d, pass, leaves.batch)).toBeDefined();

      view3d.root.removeChild(leaves);
      app.render();

      expect(cullResultFor(view3d, pass, leaves.batch)).toBeUndefined();
      expect(cullResultFor(view3d, pass, stays.batch)).toBe(staysResult);
    } finally {
      app.destroy();
    }
  });
});
