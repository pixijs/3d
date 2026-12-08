/**
 * The blocks' colour, for both backends: the quad's tint and corner shading, and a small brightness change per block
 *
 * A pipe that reads its vertices from storage has no `aColor` attribute for the engine's vertex colour bit to read,
 * so this bit carries the tint itself: two varyings that the vertex stage's `end` slot writes, and one line in the
 * fragment's `material` slot that multiplies `albedo`. The shadow pass draws without it; see `VoxelPipe`.
 */

import type { ShaderBit } from '@pixi/3d';

/** How far the brightness of one block strays from the next, either way: enough to show blocks in a merged quad */
const GRAIN = 0.05;

export const voxelColorBit: ShaderBit = {
  name: 'voxelColor',
  interStage: { vVoxelTint: 'vec3<f32>', vVoxelBlock: 'vec3<f32>' },
  gpu: {
    header: /* wgsl */ `
fn voxelGrain(blockPosition: vec3<f32>) -> f32 {
  let cell = floor(blockPosition);
  return ${(1 - GRAIN).toFixed(3)} + ${(2 * GRAIN).toFixed(3)} * fract(sin(dot(cell, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
}`,
    vertex: { end: 'output.vVoxelTint = voxelTint;\n  output.vVoxelBlock = voxelBlock;' },
    fragment: { material: 'albedo *= input.vVoxelTint * voxelGrain(input.vVoxelBlock);' },
  },
  gl: {
    vertex: { end: 'vVoxelTint = voxelTint;\n  vVoxelBlock = voxelBlock;' },
    fragment: {
      header: /* glsl */ `
float voxelGrain(vec3 blockPosition) {
  vec3 cell = floor(blockPosition);
  return ${(1 - GRAIN).toFixed(3)} + ${(2 * GRAIN).toFixed(3)} * fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}`,
      material: 'albedo *= vVoxelTint * voxelGrain(vVoxelBlock);',
    },
  },
};
