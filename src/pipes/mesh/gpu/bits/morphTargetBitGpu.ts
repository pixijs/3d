import { GeometryDataStruct } from '../../../../core/shader/bits/shaderStructs';
import type { ShaderBit } from '../../../../core/shader/ShaderBit';
import { meshPipeVertexBitGpu } from './meshPipeVertexBitGpu';

/**
 * WebGPU twin of `morphTargetBitGl`, reading `uMorphStorage` as `MorphStoreBuffer` lays it out. `renderable`
 * comes from `meshPipeVertexBitGpu`. The `weight != 0` branch is uniform per instance, so it stays.
 * The `previous` form morphs `previousPosition` alone, with the stride its geometry's normals set, and
 * `createPreviousPositionPlugin` adds it after its twin, whose bindings it reads.
 */
function createMorphTargetBitGpu(hasNormals: boolean, previous = false): ShaderBit {
  const stride = hasNormals ? 8 : 4;
  const target = previous ? 'previousPosition' : 'position';
  const weightIndex = previous ? 'renderable.previousMorphWeightIndex' : 'renderable.morphWeightIndex';
  const deformNormals = hasNormals && !previous;

  const deform = `
        if (${weightIndex} != 0u) {
          let geometryData = uGeometryStorage[renderable.geometryDataIndex];
          let vidLocal = vertexIndex - geometryData.baseVertex;
          let morphDeltaBase = geometryData.morphDeltaBase + vidLocal * geometryData.morphTargetCount * ${stride}u;
          var morphedPosition = ${target}.xyz;${deformNormals ? '\n          var morphedNormal = normal;' : ''}
          for (var morphIndex = 0u; morphIndex < geometryData.morphTargetCount; morphIndex = morphIndex + 1u) {
            let weight = uMorphStorage[${weightIndex} + morphIndex];
            if (weight != 0.0) {
              let deltaOffset = morphDeltaBase + morphIndex * ${stride}u;
              morphedPosition += vec3<f32>(
                uMorphStorage[deltaOffset],
                uMorphStorage[deltaOffset + 1u],
                uMorphStorage[deltaOffset + 2u],
              ) * weight;${
                deformNormals
                  ? `
              morphedNormal += vec3<f32>(
                uMorphStorage[deltaOffset + 4u],
                uMorphStorage[deltaOffset + 5u],
                uMorphStorage[deltaOffset + 6u],
              ) * weight;`
                  : ''
              }
            }
          }
          ${target} = vec4<f32>(morphedPosition, ${target}.w);${
            deformNormals ? '\n          normal = normalize(morphedNormal);' : ''
          }
        }
      `;

  if (previous) {
    return {
      name: hasNormals ? 'previousMorphTargetNormal' : 'previousMorphTarget',
      gpu: { vertex: { deform } },
    };
  }

  return {
    name: hasNormals ? 'morphTargetNormal' : 'morphTarget',
    requires: [meshPipeVertexBitGpu],
    structs: {
      GeometryData: GeometryDataStruct,
    },
    bindings: {
      pipe: {
        uMorphStorage: 'storage<f32>',
        uGeometryStorage: 'storage<GeometryData>',
      },
    },
    gpu: { vertex: { deform } },
  };
}

/** @internal */
export const morphTargetBitGpu: ShaderBit = createMorphTargetBitGpu(false);

/** @internal */
export const morphTargetNormalBitGpu: ShaderBit = createMorphTargetBitGpu(true);

/** @internal */
export const previousMorphTargetBitGpu: ShaderBit = createMorphTargetBitGpu(false, true);

/** @internal */
export const previousMorphTargetNormalBitGpu: ShaderBit = createMorphTargetBitGpu(true, true);
