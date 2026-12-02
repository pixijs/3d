import { BindGroup, Texture } from 'pixi.js';
import type { WebGLRenderer } from 'pixi.js';

import type { ShaderBit } from '../../shader/ShaderBit';
import { UINT_EMPTY } from '../../textures/DefaultTextures';

/**
 * Declares every slot a mesh shader always has, in `createMeshPipeBindGroupGl`'s order, so each mesh
 * program's binding map matches the group it draws with; `MaterialSystemGl.compileShader` lists it first
 * @internal
 */
export const meshPipeBitGl: ShaderBit = {
  name: 'meshPipeGl',
  bindings: {
    pipe: {
      uMeshStoreTexture: 'texture_2d<u32>',
      uRenderInstanceTexture: 'texture_2d<u32>',
      uBonePitTexture: 'texture_2d<f32>',
      uMorphTexture: 'texture_2d<f32>',
      uGeometryTexture: 'texture_2d<u32>',
      batchTransform: {
        uBatchWorldMatrix: 'mat4x4<f32>',
      },
    },
  },
};

/**
 * Every group bound at `PIPE_GROUP` needs these slots in this order, since pixi works out a program's
 * binds from the first groups it draws with; each placeholder is the texture kind its sampler reads.
 * `uInstanceStoreTexture` is the slot `instanceAccessPluginGl` declares, only in shaders that read it
 * @internal
 */
export function createMeshPipeBindGroupGl(renderer: WebGLRenderer): BindGroup {
  return new BindGroup({
    uMeshStoreTexture: UINT_EMPTY.source,
    uRenderInstanceTexture: UINT_EMPTY.source,
    uBonePitTexture: Texture.EMPTY.source,
    uMorphTexture: Texture.EMPTY.source,
    uGeometryTexture: UINT_EMPTY.source,
    batchTransform: renderer.material3d.batcher.batchTransform,
    uInstanceStoreTexture: UINT_EMPTY.source,
  });
}
