/**
 * The cull's occlusion test: whether the depth pyramid `occluderShader.ts` builds hides a whole sphere
 *
 * The sphere's outline on screen is worked out exactly, as Mara and McGuire's "2D Polyhedral Bounds of a Clipped,
 * Perspective-Projected 3D Sphere" gives it. The test reads the pyramid's level at which that outline is at most two
 * texels a side, so nine reads at most see every texel under it, each the farthest depth of the pixels it stands for.
 * The sphere is hidden if its nearest point is farther than all of them. A sphere that crosses the near plane always
 * shows.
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
  if (cull.detail.y != 0.0) {
    let middle = (cull.viewProj * vec4<f32>(centre, 1.0)).xy;
    let reach = radius * abs(cull.projection.xy);
    low = middle - reach;
    high = middle + reach;
  } else {
    if (c.z - radius < cull.detail.x) { return false; }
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

  // Clip space to the pyramid's 0 to 1, y down.
  let uvMin = clamp(vec2<f32>(low.x, -high.y) * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
  let uvMax = clamp(vec2<f32>(high.x, -low.y) * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
  // The level at which the outline is at most two texels a side, so it touches at most three.
  let texels = (uvMax - uvMin) * vec2<f32>(textureDimensions(pyramid, 0));
  let level = u32(max(ceil(log2(max(texels.x, texels.y))) - 1.0, 0.0));
  // An outline too large for the coarsest level is most of the screen, and is taken to show.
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

  // The sphere's point nearest the camera's plane, at the depth the occluders' draw would give it.
  let back = vec3<f32>(cull.view[0][2], cull.view[1][2], cull.view[2][2]);
  let nearest = cull.viewProj * vec4<f32>(centre + back * radius, 1.0);
  return nearest.z / nearest.w > farthest;
}
`;
