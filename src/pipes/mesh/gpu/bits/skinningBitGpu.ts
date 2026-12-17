import { BoneMatrixStruct } from '../../../../core/shader/bits/shaderStructs';
import type { ShaderBit } from '../../../../core/shader/ShaderBit';
import { meshPipeVertexBitGpu } from './meshPipeVertexBitGpu';

/**
 * WebGPU twin of `skinningBitGl`; `renderable` comes from `meshPipeVertexBitGpu`. Normals take the bone rows, not their
 * inverse transpose, so they skew under a bone with non-uniform scale
 * @internal
 */
export const skinningBitGpu: ShaderBit = {
  name: 'skinning',
  requires: [meshPipeVertexBitGpu],
  attributes: {
    aJoints: 'uint8x4',
    aWeights: 'float32x4',
  },
  structs: {
    BoneMatrix: BoneMatrixStruct,
  },
  bindings: {
    pipe: {
      uBonePitStorage: 'storage<BoneMatrix>',
    },
  },
  gpu: {
    vertex: {
      header: `
        fn getBoneRows(idx: u32, bonePitIndex: u32) -> mat3x4<f32> {
            return uBonePitStorage[(bonePitIndex) + idx].rows;
        }
      `,
      deform: `
        var skinRows =
            getBoneRows(input.aJoints.x, renderable.bonePitIndex) * input.aWeights.x +
            getBoneRows(input.aJoints.y, renderable.bonePitIndex) * input.aWeights.y +
            getBoneRows(input.aJoints.z, renderable.bonePitIndex) * input.aWeights.z +
            getBoneRows(input.aJoints.w, renderable.bonePitIndex) * input.aWeights.w;

        position = vec4<f32>(dot(skinRows[0], position), dot(skinRows[1], position), dot(skinRows[2], position), position.w);
        normal = vec3<f32>(dot(skinRows[0].xyz, normal), dot(skinRows[1].xyz, normal), dot(skinRows[2].xyz, normal));
        tangent = vec3<f32>(dot(skinRows[0].xyz, tangent), dot(skinRows[1].xyz, tangent), dot(skinRows[2].xyz, tangent));
      `,
    },
  },
};
