import { BindGroup, Texture } from 'pixi.js';

import type { Mesh3DData } from '../../batcher/Mesh3DData';
import { getPositionBit } from '../../shader/bits/positionBit';
import type { ShaderBit } from '../../shader/ShaderBit';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';
import { UINT_EMPTY } from '../../textures/DefaultTextures';
import { meshPipeVertexBitGl } from '../bits/meshPipeVertexBitGl';
import { morphTargetBitGl, morphTargetNormalBitGl } from '../bits/morphTargetBitGl';
import { skinningBitGl } from '../bits/skinningBitGl';
import { instanceAccessPluginGl } from '../codegen/instanceAccessPluginGl';
import type { Mesh3DBatcherGl } from '../Mesh3DBatcherGl';

const trailingBits: ShaderBit[] = [];

/**
 * Declares every slot a mesh shader always has, in `createMeshPipeBindGroupGl`'s order, so each mesh
 * program's binding map matches the group it draws with; `meshPipeBitsGl` lists it first
 * @internal
 */
const meshPipeBitGl: ShaderBit = {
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
 * What the mesh pipe gives `MaterialSystemGl.compileShader` to list first: its stores, then its vertex stage
 * @internal
 */
export const meshPipeBitsGl: readonly ShaderBit[] = [meshPipeBitGl, meshPipeVertexBitGl];

/**
 * What the mesh pipe gives `MaterialSystemGl.compileShader` to run before the default plugins: the instance reader,
 * which only a `BatchedMesh3D` slot's instance data feeds
 * @internal
 */
export const meshPipePluginsGl: readonly ShaderCompilerPlugin[] = [instanceAccessPluginGl];

/**
 * What the mesh pipe gives `MaterialSystemGl.compileShader` to list last, for one mesh: its position, morph and
 * skinning bits, in the order they deform the vertex, after the material's bits
 * @returns A scratch array, which the next call overwrites
 * @internal
 */
export function meshPipeTrailingBitsGl(mesh: Mesh3DData): readonly ShaderBit[] {
  const geometry = mesh.geometry;

  trailingBits.length = 0;
  trailingBits.push(getPositionBit(geometry.attributes.aPosition.format!));
  if (mesh._morph) trailingBits.push(geometry.hasMorphNormals ? morphTargetNormalBitGl : morphTargetBitGl);
  if (mesh.skeleton) trailingBits.push(skinningBitGl);

  return trailingBits;
}

/**
 * Every group bound at `PIPE_GROUP` needs these slots in this order, since pixi works out a program's
 * binds from the first groups it draws with; each placeholder is the texture kind its sampler reads.
 * `uInstanceStoreTexture` is the slot `instanceAccessPluginGl` declares, only in shaders that read it
 * @internal
 */
export function createMeshPipeBindGroupGl(batcher: Mesh3DBatcherGl): BindGroup {
  return new BindGroup({
    uMeshStoreTexture: UINT_EMPTY.source,
    uRenderInstanceTexture: UINT_EMPTY.source,
    uBonePitTexture: Texture.EMPTY.source,
    uMorphTexture: Texture.EMPTY.source,
    uGeometryTexture: UINT_EMPTY.source,
    batchTransform: batcher.batchTransform,
    uInstanceStoreTexture: UINT_EMPTY.source,
  });
}
