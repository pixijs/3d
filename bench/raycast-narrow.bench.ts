/**
 * The nearest-hit triangle test that per-triangle picking runs for each mesh a ray reaches (`intersectRayGeometry`),
 * timed in Node without a scene: a 12-triangle cube, tested triangle by triangle, and a 32 × 16 sphere of about a
 * thousand triangles, tested through its bvh. A sample is a thousand rays, most of which hit, so each also fills a hit.
 */

import { createHitResult3D, CubeGeometry, intersectRayGeometry, Ray, SphereGeometry, Vector3 } from '@pixi/3d';
import type { Geometry3D } from '@pixi/3d';
import { cpu } from 'benchy';

import { mulberry32 } from './data/rng.ts';

const RAYS = 1000;

function nearestHits(geometry: Geometry3D, seed: number) {
  const random = mulberry32(seed);
  const rays = Array.from(
    { length: RAYS },
    () => new Ray(new Vector3(random() - 0.5, random() - 0.5, 5), new Vector3(0, 0, -1)),
  );
  const hit = createHitResult3D();
  let sum = 0;
  return {
    bench: () => {
      let checksum = 0;
      for (let i = 0; i < RAYS; i++) checksum += intersectRayGeometry(rays[i], geometry, hit) + hit.normal.z;
      sum = checksum;
      return checksum;
    },
    snapshot: () => [sum],
  };
}

cpu('nearest hit, 12 triangles one by one', function* () {
  yield nearestHits(new CubeGeometry({ width: 1, height: 1, depth: 1 }), 0x5eed_0012);
});

cpu('nearest hit, a sphere through its bvh', function* () {
  yield nearestHits(new SphereGeometry({ radius: 0.5, widthSegments: 32, heightSegments: 16 }), 0x5eed_0512);
});
