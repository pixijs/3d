import type { VertexFormat } from 'pixi.js';

import type { ShaderBit } from '../ShaderBit';

const cache: Record<string, ShaderBit> = Object.create(null);

/**
 * Brings the first UV set into the template's `uv`, which the vertex bits and `uvTransformBit` can move before the
 * template writes `vUV`. The `vec2<f32>(…)` converts a raw integer format, which `KHR_mesh_quantization` allows
 * @param format - The geometry's `aUV` format
 * @internal
 */
export function getUvsBit(format: VertexFormat): ShaderBit {
  const name = `uvs:${format}`;

  return (cache[name] ??= {
    name,
    level: 'shape',
    attributes: { aUV: format },
    gpu: { vertex: { input: 'uv = vec2<f32>(input.aUV);' } },
    gl: { vertex: { input: 'uv = vec2(aUV);' } },
  });
}

/**
 * Brings the second UV set to the fragment stage as `vUV1`, untransformed, and carries the material's per-slot UV
 * sets for the textures plugins, which index them by texture position. The name holds the same sets, as it keys the
 * shader cache
 * @param format - The geometry's `aUV1` format
 * @param uvSets - The material's `_textureUvSets`, copied
 * @internal
 */
export function getUvs1Bit(format: VertexFormat, uvSets: readonly number[]): ShaderBit {
  const name = `uvs1:${format}:${uvSets.join('')}`;

  return (cache[name] ??= {
    name,
    level: 'shape',
    attributes: { aUV1: format },
    interStage: { vUV1: 'vec2<f32>' },
    gpu: { vertex: { end: 'output.vUV1 = vec2<f32>(input.aUV1);' } },
    gl: { vertex: { end: 'vUV1 = vec2(aUV1);' } },
    _textureUvSets: [...uvSets],
  });
}
