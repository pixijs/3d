/**
 * The cull's occlusion test and Phase 2 late-cull WGSL, compiled with `cullShader.ts`
 *
 * The sphere's outline on screen is worked out exactly, as Mara and McGuire's "2D Polyhedral Bounds of a Clipped,
 * Perspective-Projected 3D Sphere" gives it, using the camera matrices that drew the bound `DepthPyramid` (`cull.view`,
 * `cull.occViewProj`, `cull.projection`, `cull.detail.zw`). The test reads the pyramid's level at which that outline
 * is at most two texels a side, so nine reads at most see every texel under it, each the farthest depth of the pixels
 * it stands for. The sphere is hidden if its nearest point is farther than all of them.
 *
 * In two-phase occlusion culling, Phase 1 tests against last frame's depth pyramid and writes occluded clusters into
 * `retestOut`. After Phase 1 draws and the engine builds this frame's depth pyramid, `sizeRetest` and `cullLate`
 * re-test `retestDone` against the fresh pyramid and emit any newly-disoccluded clusters for Phase 2 to draw.
 */

/** Reads `cull` and `pyramid`, which `cullShader.ts` declares */
export const OCCLUSION_TEST_WGSL = /* wgsl */ `
fn hidden(centre: vec3<f32>, radius: f32) -> bool {
  if ((cull.flags.z & 4u) == 0u) { return false; }

  // The view looks down -z; the outline's maths wants the distance in front as +z.
  let inView = (cull.view * vec4<f32>(centre, 1.0)).xyz;
  let c = vec3<f32>(inView.x, inView.y, -inView.z);
  var low: vec2<f32>;
  var high: vec2<f32>;
  if (cull.detail.w != 0.0) {
    let middle = (cull.occViewProj * vec4<f32>(centre, 1.0)).xy;
    let reach = radius * abs(cull.projection.xy);
    low = middle - reach;
    high = middle + reach;
  } else {
    if (c.z - radius < cull.detail.z) { return false; }
    let cr = c * radius;
    let czr2 = c.z * c.z - radius * radius;
    let vx = sqrt(c.x * c.x + czr2);
    let vy = sqrt(c.y * c.y + czr2);
    let a = vec2<f32>((vx * c.x - cr.z) / (vx * c.z + cr.x), (vy * c.y - cr.z) / (vy * c.z + cr.y))
      * cull.projection.xy - cull.projection.zw;
    let b = vec2<f32>((vx * c.x + cr.z) / (vx * c.z - cr.x), (vy * c.y + cr.z) / (vy * c.z - cr.y))
      * cull.projection.xy - cull.projection.zw;
    low = min(a, b);
    high = max(a, b);
  }
  if (high.x < -1.0 || low.x > 1.0 || high.y < -1.0 || low.y > 1.0) { return false; }

  // Clip space to the pyramid's 0 to 1, y down.
  let uvMin = clamp(vec2<f32>(low.x, -high.y) * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
  let uvMax = clamp(vec2<f32>(high.x, -low.y) * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
  let texels = (uvMax - uvMin) * vec2<f32>(textureDimensions(pyramid, 0));
  let level = u32(max(ceil(log2(max(texels.x, texels.y))) - 1.0, 0.0));
  if (level >= textureNumLevels(pyramid)) { return false; }
  let size = textureDimensions(pyramid, level);
  let first = min(vec2<u32>(uvMin * vec2<f32>(size)), size - 1u);
  let last = min(vec2<u32>(uvMax * vec2<f32>(size)), size - 1u);
  var farthest = 0.0;
  for (var y = first.y; y <= last.y; y = y + 1u) {
    for (var x = first.x; x <= last.x; x = x + 1u) {
      farthest = max(farthest, textureLoad(pyramid, vec2<u32>(x, y), level).x);
    }
  }

  let back = vec3<f32>(cull.view[0][2], cull.view[1][2], cull.view[2][2]);
  let nearest = cull.occViewProj * vec4<f32>(centre + back * radius, 1.0);
  return nearest.z / nearest.w > farthest;
}
`;

/** Phase 2 entry points compiled in `cullShader.ts` */
export const LATE_CULL_WGSL = /* wgsl */ `
@compute @workgroup_size(1)
fn sizeRetest() {
  let items = min(atomicLoad(&retestOut.count), arrayLength(&retestOut.items));
  let groups = (items + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE;
  retestOut.size = vec3<u32>(min(groups, MAX_WORKGROUPS), (groups + MAX_WORKGROUPS - 1u) / MAX_WORKGROUPS, 1u);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn cullLate(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let index = id.x + id.y * groups.x * WORKGROUP_SIZE;
  if (index >= min(retestDone.count, arrayLength(&retestDone.items))) { return; }

  let item = retestDone.items[index];
  let row = meshes[item.x];
  let cluster = clusters[item.y];
  let scale = row.info.x;
  let centre = (row.world * vec4<f32>(cluster.sphere.xyz, 1.0)).xyz;
  let radius = cluster.sphere.w * scale;
  let counting = (cull.flags.z & 2u) != 0u;
  if (hidden(centre, radius)) {
    if (counting) { atomicAdd(&stats.hidden, 1u); }
    return;
  }

  let draw = select(u32(row.info.y), 0u, cull.flags.y == 1u);
  let slot = drawArgs[draw].firstInstance + atomicAdd(&drawArgs[draw].instanceCount, 1u);
  if (slot >= arrayLength(&visible)) {
    atomicSub(&drawArgs[draw].instanceCount, 1u);
    atomicAdd(&stats.dropped, 1u);
    return;
  }
  visible[slot] = item;
  if (counting) {
    atomicAdd(&stats.triangles, u32(cluster.errors.z));
    atomicAdd(&stats.drawn, 1u);
  }
}
`;
