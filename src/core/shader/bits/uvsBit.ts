import type { VertexFormat } from 'pixi.js';

import type { ShaderBit } from '../ShaderBit';

const uvsBits: Partial<Record<VertexFormat, ShaderBit>> = Object.create(null);
const uvs1Bits: Partial<Record<VertexFormat, ShaderBit>> = Object.create(null);

/**
 * The `vec2<f32>(…)` converts a raw integer format, which `KHR_mesh_quantization` allows
 * @internal
 */
export function getUvsBit(format: VertexFormat): ShaderBit {
  return (uvsBits[format] ??= {
    name: `uvs:${format}`,
    level: 'shape',
    attributes: { aUV: format },
    gpu: { vertex: { input: 'uv = vec2<f32>(input.aUV);' } },
    gl: { vertex: { input: 'uv = vec2(aUV);' } },
  });
}

/**
 * Skips the template's `uv`, so `uvTransformBit` can't move it
 * @internal
 */
export function getUvs1Bit(format: VertexFormat): ShaderBit {
  return (uvs1Bits[format] ??= {
    name: `uvs1:${format}`,
    level: 'shape',
    attributes: { aUV1: format },
    interStage: { vUV1: 'vec2<f32>' },
    gpu: { vertex: { end: 'output.vUV1 = vec2<f32>(input.aUV1);' } },
    gl: { vertex: { end: 'vUV1 = vec2(aUV1);' } },
  });
}
