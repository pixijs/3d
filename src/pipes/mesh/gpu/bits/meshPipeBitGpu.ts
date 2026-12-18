import { BindGroup } from 'pixi.js';

import { getPositionBit } from '../../../../core/shader/bits/positionBit';
import {
  BoneMatrixStruct,
  GeometryDataStruct,
  RenderableInstanceStruct,
  RenderableStruct,
} from '../../../../core/shader/bits/shaderStructs';
import type { ShaderBit } from '../../../../core/shader/ShaderBit';
import type { ShaderCompilerPlugin } from '../../../../core/shader/ShaderCompilerPlugin';
import type { Mesh3DData } from '../../batch/Mesh3DData';
import type { MeshPipe } from '../../MeshPipe';
import { createPreviousPositionPlugin } from '../../previousPositionPlugin';
import { EMPTY_BUFFER_RESOURCE } from '../emptyBufferResource';
import { instanceAccessPlugin } from './instanceAccessPlugin';
import { meshPipeVertexBitGpu } from './meshPipeVertexBitGpu';
import {
  morphTargetBitGpu,
  morphTargetNormalBitGpu,
  previousMorphTargetBitGpu,
  previousMorphTargetNormalBitGpu,
} from './morphTargetBitGpu';
import { previousModelMatrixPlugin } from './previousModelMatrixPlugin';
import { previousSkinningBitGpu, skinningBitGpu } from './skinningBitGpu';

const meshBits: ShaderBit[] = [];

/**
 * `meshShaderBitsGpu` lists this bit first, and `compileWgslSource` gives a binding the stage of the first bit that
 * declares it, so these stores count only against the vertex stage's limit, 8 storage buffers by default in WebGPU.
 * Every binding needs a resource of its name in `createMeshPipeBindGroupGpu`
 * @internal
 */
const meshPipeBitGpu: ShaderBit = {
  name: 'meshPipe',
  structs: {
    Renderable: RenderableStruct,
    RenderableInstance: RenderableInstanceStruct,
    BoneMatrix: BoneMatrixStruct,
    GeometryData: GeometryDataStruct,
  },
  bindings: {
    pipe: {
      uRenderableStorage: { type: `storage<Renderable>`, visibility: 'vertex' },
      uRenderableInstanceStorage: { type: `storage<RenderableInstance>`, visibility: 'vertex' },
      uBonePitStorage: { type: `storage<BoneMatrix>`, visibility: 'vertex' },
      uMorphStorage: { type: `storage<f32>`, visibility: 'vertex' },
      uGeometryStorage: { type: `storage<GeometryData>`, visibility: 'vertex' },
    },
  },
};

/**
 * The shader bits one mesh draws with, which the mesh pipe passes to `material3d.compilePassShader`, listed first: the
 * pipe's stores, its fetch, then the mesh's position, morph and skinning bits. Morph and skinning fill the template's
 * `deform` slot, which runs after every bit's `input` and before `beforeTransform`, so a material's vertex code sees
 * the morphed, skinned vertex. A mesh or geometry field read here joins `MeshPipe._computeShaderKey`, since meshes with
 * the same key take the shader their material kept
 * @returns A scratch array, which the next call overwrites
 * @internal
 */
export function meshShaderBitsGpu(mesh: Mesh3DData): readonly ShaderBit[] {
  const geometry = mesh.geometry;

  meshBits.length = 0;
  meshBits.push(meshPipeBitGpu, meshPipeVertexBitGpu, getPositionBit(geometry.attributes.aPosition.format!));
  if (mesh._morph) meshBits.push(geometry.hasMorphNormals ? morphTargetNormalBitGpu : morphTargetBitGpu);
  if (mesh.skeleton) meshBits.push(skinningBitGpu);

  return meshBits;
}

/**
 * The plugins the mesh pipe passes to `material3d.compilePassShader`, run before the defaults: the instance reader,
 * which only a `BatchedMesh3D` slot's instance data feeds, and the previous transform's and position's readers. The
 * last needs a twin for every bit `meshShaderBitsGpu` adds to `deform`, or velocity misses its motion
 * @internal
 */
export const meshPipePluginsGpu: readonly ShaderCompilerPlugin[] = [
  instanceAccessPlugin,
  previousModelMatrixPlugin,
  createPreviousPositionPlugin([
    [morphTargetBitGpu, previousMorphTargetBitGpu],
    [morphTargetNormalBitGpu, previousMorphTargetNormalBitGpu],
    [skinningBitGpu, previousSkinningBitGpu],
  ]),
];

/**
 * `instanceAccessPlugin` declares `uInstanceStorage`, and `previousModelMatrixPlugin` `uPreviousRenderableStorage`,
 * only in shaders that read them
 * @internal
 */
export function createMeshPipeBindGroupGpu(meshPipe: MeshPipe): BindGroup {
  return new BindGroup({
    uRenderableStorage: EMPTY_BUFFER_RESOURCE,
    uRenderableInstanceStorage: EMPTY_BUFFER_RESOURCE,
    uBonePitStorage: meshPipe.bonePit.bufferResource,
    uMorphStorage: EMPTY_BUFFER_RESOURCE,
    uGeometryStorage: EMPTY_BUFFER_RESOURCE,
    uInstanceStorage: EMPTY_BUFFER_RESOURCE,
    uPreviousRenderableStorage: EMPTY_BUFFER_RESOURCE,
  });
}
