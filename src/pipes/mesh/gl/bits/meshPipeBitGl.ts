import { BindGroup, Texture } from 'pixi.js';

import { getPositionBit } from '../../../../core/shader/bits/positionBit';
import type { ShaderBit } from '../../../../core/shader/ShaderBit';
import type { ShaderCompilerPlugin } from '../../../../core/shader/ShaderCompilerPlugin';
import { UINT_EMPTY } from '../../../../core/textures/DefaultTextures';
import type { Mesh3DData } from '../../batch/Mesh3DData';
import { createPreviousPositionPlugin } from '../../previousPositionPlugin';
import type { Mesh3DBatcherGl } from '../Mesh3DBatcherGl';
import { instanceAccessPluginGl } from './instanceAccessPluginGl';
import { meshPipeVertexBitGl } from './meshPipeVertexBitGl';
import {
  morphTargetBitGl,
  morphTargetNormalBitGl,
  previousMorphTargetBitGl,
  previousMorphTargetNormalBitGl,
} from './morphTargetBitGl';
import { previousModelMatrixPluginGl } from './previousModelMatrixPluginGl';
import { previousSkinningBitGl, skinningBitGl } from './skinningBitGl';

const meshBits: ShaderBit[] = [];

/**
 * Declares every slot a mesh shader always has, in `createMeshPipeBindGroupGl`'s order, so each mesh
 * program's binding map matches the group it draws with; `meshShaderBitsGl` lists it first. `batchTransform` stays
 * out of the once-a-frame global block, since `Mesh3DBatcherGl` sets it per batch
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
 * The shader bits one mesh draws with, which the mesh pipe passes to `material3d.compilePassShader`, listed first: the
 * pipe's stores, its fetch, then the mesh's position, morph and skinning bits, as `meshShaderBitsGpu` says. A mesh or
 * geometry field read here joins `MeshPipe._computeShaderKey`, since meshes with the same key take the shader their
 * material kept
 * @returns A scratch array, which the next call overwrites
 * @internal
 */
export function meshShaderBitsGl(mesh: Mesh3DData): readonly ShaderBit[] {
  const geometry = mesh.geometry;

  meshBits.length = 0;
  meshBits.push(meshPipeBitGl, meshPipeVertexBitGl, getPositionBit(geometry.attributes.aPosition.format!));
  if (mesh._morph) meshBits.push(geometry.hasMorphNormals ? morphTargetNormalBitGl : morphTargetBitGl);
  if (mesh.skeleton) meshBits.push(skinningBitGl);

  return meshBits;
}

/**
 * The plugins the mesh pipe passes to `material3d.compilePassShader`, run before the defaults: the instance reader,
 * which only a `BatchedMesh3D` slot's instance data feeds, and the previous transform's and position's readers. The
 * last needs a twin for every bit `meshShaderBitsGl` adds to `deform`, or velocity misses its motion
 * @internal
 */
export const meshPipePluginsGl: readonly ShaderCompilerPlugin[] = [
  instanceAccessPluginGl,
  previousModelMatrixPluginGl,
  createPreviousPositionPlugin([
    [morphTargetBitGl, previousMorphTargetBitGl],
    [morphTargetNormalBitGl, previousMorphTargetNormalBitGl],
    [skinningBitGl, previousSkinningBitGl],
  ]),
];

/**
 * Every group bound at `PIPE_GROUP` needs these slots in this order, since pixi works out a program's
 * binds from the first groups it draws with; each placeholder is the texture kind its sampler reads.
 * `instanceAccessPluginGl` declares `uInstanceStoreTexture`, and `previousModelMatrixPluginGl`
 * `uPreviousMeshStoreTexture`, only in shaders that read them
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
    uPreviousMeshStoreTexture: UINT_EMPTY.source,
  });
}
