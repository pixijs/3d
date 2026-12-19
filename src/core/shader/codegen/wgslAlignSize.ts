import type { UNIFORM_TYPES_SINGLE } from 'pixi.js';

/**
 * Pixi's `WGSL_ALIGN_SIZE_DATA` is in its WebGPU renderer code, so importing it makes Vite load that renderer upfront
 * @internal
 */
export const WGSL_ALIGN_SIZE: Partial<Record<string, { align: number; size: number }>> = {
  f32: { align: 4, size: 4 },
  i32: { align: 4, size: 4 },
  u32: { align: 4, size: 4 },
  'vec2<f32>': { align: 8, size: 8 },
  'vec2<i32>': { align: 8, size: 8 },
  'vec2<u32>': { align: 8, size: 8 },
  'vec3<f32>': { align: 16, size: 12 },
  'vec3<i32>': { align: 16, size: 12 },
  'vec3<u32>': { align: 16, size: 12 },
  'vec4<f32>': { align: 16, size: 16 },
  'vec4<i32>': { align: 16, size: 16 },
  'vec4<u32>': { align: 16, size: 16 },
  'mat2x2<f32>': { align: 8, size: 16 },
  'mat3x2<f32>': { align: 8, size: 24 },
  'mat4x2<f32>': { align: 8, size: 32 },
  'mat2x3<f32>': { align: 16, size: 32 },
  'mat3x3<f32>': { align: 16, size: 48 },
  'mat4x3<f32>': { align: 16, size: 64 },
  'mat2x4<f32>': { align: 16, size: 32 },
  'mat3x4<f32>': { align: 16, size: 48 },
  'mat4x4<f32>': { align: 16, size: 64 },
} satisfies Record<UNIFORM_TYPES_SINGLE, { align: number; size: number }>;
