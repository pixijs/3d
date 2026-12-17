import type { ShaderBit } from '../../../../core/shader/ShaderBit';

/**
 * The mesh pipe's fetch; the skinning, morph and store access code read its `inst` and `renderable`, and the
 * `vMaterialIndex` it sets
 * @internal
 */
export const meshPipeVertexBitGpu: ShaderBit = {
  name: 'meshPipeVertex',
  gpu: {
    vertex: {
      fetch: /*wgsl*/ `let inst = uRenderableInstanceStorage[instanceIndex];
  let renderable = uRenderableStorage[inst.id];
  vMaterialIndex = renderable.materialIndex;
  modelMatrix = uRenderableStorage[0].transform * renderable.transform;`,
    },
  },
};
