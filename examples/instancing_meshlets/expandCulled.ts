/**
 * The index expand that culls triangles, `expandCulled`: WGSL that `indexShader.ts` compiles with its own, since it
 * reads that file's bindings and shares its workgroup memory
 *
 * A workgroup takes one meshlet. Its 64 threads first move the meshlet's 64 vertices to clip space, one each, into
 * memory the workgroup shares, so a vertex six triangles use is moved once. Then each thread takes a triangle and
 * asks `keepTriangle` whether the rasterizer would draw any of it. The survivors keep their order: each finds its
 * place by counting the kept bits below its own, and the meshlet claims its run of the index buffer with one
 * `atomicAdd` on its material's index count.
 */

import { MESHLET_TRIANGLES } from './buildMeshlets';

export const EXPAND_CULLED_WGSL = /* wgsl */ `
/**
 * Whether the rasterizer would draw any of the triangle, from its corners in clip space: not if it faces away, lies
 * past the far plane or off screen, or falls between sample centres. One that crosses the eye's plane is kept
 */
fn keepTriangle(c0: vec4<f32>, c1: vec4<f32>, c2: vec4<f32>) -> bool {
  if (c0.w <= 0.0 && c1.w <= 0.0 && c2.w <= 0.0) { return false; }
  if (dot(cross(c0.xyw, c1.xyw), c2.xyw) * cull.viewport.w <= 0.0) { return false; }
  if (c0.w <= 0.0 || c1.w <= 0.0 || c2.w <= 0.0) { return true; }
  let n0 = c0.xyz / c0.w;
  let n1 = c1.xyz / c1.w;
  let n2 = c2.xyz / c2.w;
  // Orthographic shadow maps clamp z < 0 to 0 in shadowDepthClampBit, so never drop near-clipped casters.
  if (min(n0.z, min(n1.z, n2.z)) > 1.0 || (cull.flags.w != 2u && max(n0.z, max(n1.z, n2.z)) < 0.0)) { return false; }
  let vp = cull.viewport.xy;
  let p0 = vec2<f32>(n0.x * 0.5 + 0.5, 0.5 - n0.y * 0.5) * vp;
  let p1 = vec2<f32>(n1.x * 0.5 + 0.5, 0.5 - n1.y * 0.5) * vp;
  let p2 = vec2<f32>(n2.x * 0.5 + 0.5, 0.5 - n2.y * 0.5) * vp;
  let minXY = min(p0, min(p1, p2));
  let maxXY = max(p0, max(p1, p2));
  if (maxXY.x < 0.0 || minXY.x > vp.x || maxXY.y < 0.0 || minXY.y > vp.y) { return false; }
  // Samples per pixel along each axis: four multisamples sit on the cell centres of a 4 by 4 grid.
  let scale = cull.viewport.z;
  let eps = scale * (1.0 / 128.0);
  return !any(ceil(minXY * scale - 0.5 - eps) > floor(maxXY * scale - 0.5 + eps));
}

@compute @workgroup_size(${MESHLET_TRIANGLES})
fn expandCulled(@builtin(workgroup_id) group: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>,
                @builtin(local_invocation_index) lane: u32) {
  let materials = arrayLength(&drawArgs);
  if (lane == 0u) { claimedTotal = atomicLoad(&splits[materials * SPLIT_WORDS + 1u]); }
  let total = workgroupUniformLoad(&claimedTotal);
  for (var k = group.x; k < total; k = k + groups.x) {
    workgroupBarrier();
    if (lane == 0u) {
      let f = findMeshlet(k, materials);
      meshlet = f;
      sharedMvp = cull.viewProj * meshes[f.z >> MESH_ROW_SHIFT].world;
      atomicStore(&maskLo, 0u);
      atomicStore(&maskHi, 0u);
    }
    let found = workgroupUniformLoad(&meshlet);
    let base = (found.z & MESHLET_MASK) * MESHLET_STRIDE;
    let vIdx = meshletData[base + lane];
    sharedVert[lane] = vIdx;
    sharedClip[lane] = sharedMvp * vec4<f32>(vertices[vIdx].xyz, 1.0);
    workgroupBarrier();

    let tri = meshletData[base + MESHLET_VERTICES + lane];
    let la = tri & 0xffu;
    let lb = (tri >> 8u) & 0xffu;
    let lc = (tri >> 16u) & 0xffu;
    let keep = (tri >> 24u) != 0u && keepTriangle(sharedClip[la], sharedClip[lb], sharedClip[lc]);
    if (keep) {
      if (lane < 32u) { atomicOr(&maskLo, 1u << lane); } else { atomicOr(&maskHi, 1u << (lane - 32u)); }
    }
    workgroupBarrier();
    if (lane == 0u) {
      let lo = atomicLoad(&maskLo);
      let hi = atomicLoad(&maskHi);
      var n = countOneBits(lo) + countOneBits(hi);
      var baseOut = 0u;
      if (n > 0u) {
        let startIdx = found.y * CORNERS;
        let prev = atomicAdd(&splits[found.x * SPLIT_WORDS], n * 3u);
        let maxCap = atomicLoad(&splits[materials * SPLIT_WORDS + 2u]);
        if (startIdx + prev + n * 3u <= maxCap) { baseOut = startIdx + prev; }
        else { atomicMin(&splits[found.x * SPLIT_WORDS], select(0u, maxCap - startIdx, maxCap > startIdx)); n = 0u; }
      }
      keptInfo = vec4<u32>(lo, hi, n, baseOut);
    }
    let info = workgroupUniformLoad(&keptInfo);
    if (info.z == 0u) { continue; }
    let high = (found.z >> MESH_ROW_SHIFT) << MESH_ROW_SHIFT;
    if (keep) {
      let bit = select(lane - 32u, lane, lane < 32u);
      let mask = (1u << bit) - 1u;
      let slot = select(countOneBits(info.x) + countOneBits(info.y & mask), countOneBits(info.x & mask), lane < 32u);
      outIdx[slot * 3u] = high | sharedVert[la];
      outIdx[slot * 3u + 1u] = high | sharedVert[lb];
      outIdx[slot * 3u + 2u] = high | sharedVert[lc];
    }
    workgroupBarrier();
    let totalIdx = info.z * 3u;
    for (var i = lane; i < totalIdx; i = i + 64u) { writeIndex(info.w + i, outIdx[i]); }
  }
}
`;
