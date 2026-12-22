import { DEG_TO_RAD } from 'pixi.js';
import { describe, expect, it } from 'vitest';

import { Matrix4 } from '~/math/matrix/Matrix4';
import { Vector3 } from '~/math/vector/Vector3';
import { Camera3D } from '~/scene/cameras/Camera3D';
import { Container3D } from '~/scene/Container3D';

import { computeCascadeMatrix, computeCascadeSplits, prepareLightSpaceTransform } from '../csmUtils';

const MAP_SIZE = 2048;
const ASPECT = 16 / 9;
const TAN_Y = Math.tan(30 * DEG_TO_RAD);
const TAN_X = TAN_Y * ASPECT;

const OFFSETS: [number, number][] = [
  [0, 0],
  [0.15, 0],
  [-0.3, 0],
  [0.2, 0.25],
  [0.4, -0.3],
];

function cameraSlidBy(ox: number, oy: number): Camera3D {
  const camera = new Camera3D();
  camera.usePerspective(60, 0.5, 200);
  camera.viewOffset.set(ox, oy);
  camera.position.set(2, 6, 14);
  camera.lookAt({ x: 0, y: 0, z: 0 });
  camera.updateLocalTransform();
  camera.worldTransform.copyFrom(camera.localTransform);
  camera.view.getInverse(camera.worldTransform);
  camera.computeProjection(ASPECT, camera.projection);
  camera.viewProjection.multiplyMatrices(camera.projection, camera.view);
  return camera;
}

function inverseLights(): Matrix4[] {
  const out: Matrix4[] = [];
  for (const elevation of [20, 45, 70]) {
    for (let azimuth = 0; azimuth < 360; azimuth += 30) {
      const up = elevation * DEG_TO_RAD;
      const around = azimuth * DEG_TO_RAD;
      const light = new Container3D();
      light.position.set(50 * Math.cos(up) * Math.sin(around), 50 * Math.sin(up), 50 * Math.cos(up) * Math.cos(around));
      light.lookAt({ x: 0, y: 0, z: 0 });
      light.updateLocalTransform();
      out.push(new Matrix4().getInverse(light.localTransform));
    }
  }
  return out;
}

function farthestCornerInWindow(ox: number, oy: number): number {
  const camera = cameraSlidBy(ox, oy);
  const splits = computeCascadeSplits(0.5, 100, 4, 0.5, []);
  const projection = new Matrix4();
  const windowFromWorld = new Matrix4();
  const corner = new Vector3();
  let worst = 0;

  for (const inverseLight of inverseLights()) {
    prepareLightSpaceTransform(camera, inverseLight);

    for (let c = 0; c < splits.length; c++) {
      const splitNear = c === 0 ? 0.5 : splits[c - 1];
      computeCascadeMatrix(camera, splitNear, splits[c], projection, MAP_SIZE, false);
      windowFromWorld.multiplyMatrices(projection, inverseLight);

      for (const d of [splitNear, splits[c]]) {
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            corner.set(d * (sx - 2 * ox) * TAN_X, d * (sy + 2 * oy) * TAN_Y, -d);
            corner.applyAffineMatrix4(camera.worldTransform).applyAffineMatrix4(windowFromWorld);
            worst = Math.max(worst, Math.abs(corner.x), Math.abs(corner.y));
          }
        }
      }
    }
  }
  return worst;
}

describe('cascaded shadow windows', () => {
  it.each(OFFSETS)('keeps every slice corner inside its cascade with the view slid by (%s, %s)', (ox, oy) => {
    const worst = farthestCornerInWindow(ox, oy);

    expect(worst, `the farthest corner lands at ${worst}; past 1 it reads as lit`).toBeLessThanOrEqual(
      1 + 2 / MAP_SIZE,
    );
  });
});
