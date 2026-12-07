import { BindGroup } from 'pixi.js';

import type { Mesh3DData } from '../../batcher/Mesh3DData';
import { EMPTY_BUFFER_RESOURCE } from '../../buffers/emptyBufferResource';
import type { MeshPipe } from '../../MeshPipe';
import { getPositionBit } from '../../shader/bits/positionBit';
import {
  BoneMatrixStruct,
  GeometryDataStruct,
  RenderableInstanceStruct,
  RenderableStruct,
} from '../../shader/bits/shaderStructs';
import type { ShaderBit } from '../../shader/ShaderBit';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';
import { meshPipeVertexBitGpu } from '../bits/meshPipeVertexBitGpu';
import { morphTargetBitGpu, morphTargetNormalBitGpu } from '../bits/morphTargetBitGpu';
import { skinningBitGpu } from '../bits/skinningBitGpu';
import { instanceAccessPlugin } from '../codegen/instanceAccessPlugin';

const trailingBits: ShaderBit[] = [];

/**
 * `meshPipeBitsGpu` lists it first, so these `'vertex'` tags are the ones `compileWgslSource` keeps, which fits
 * WebGPU's default of 8 storage buffers per stage. Every binding needs a resource of its name in
 * `createMeshPipeBindGroupGpu`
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
 * What the mesh pipe gives `MaterialSystemGpu.compileShader` to list first: its stores, then its vertex stage
 * @internal
 */
export const meshPipeBitsGpu: readonly ShaderBit[] = [meshPipeBitGpu, meshPipeVertexBitGpu];

/**
 * What the mesh pipe gives `MaterialSystemGpu.compileShader` to run before the default plugins: the instance reader,
 * which only a `BatchedMesh3D` slot's instance data feeds
 * @internal
 */
export const meshPipePluginsGpu: readonly ShaderCompilerPlugin[] = [instanceAccessPlugin];

/**
 * What the mesh pipe gives `MaterialSystemGpu.compileShader` to list last, for one mesh: its position, morph and
 * skinning bits. They go after the material's bits, so skinning moves a vertex the material and the morph have
 * already moved
 * @returns A scratch array, which the next call overwrites
 * @internal
 */
export function meshPipeTrailingBitsGpu(mesh: Mesh3DData): readonly ShaderBit[] {
  const geometry = mesh.geometry;

  trailingBits.length = 0;
  trailingBits.push(getPositionBit(geometry.attributes.aPosition.format!));
  if (mesh._morph) trailingBits.push(geometry.hasMorphNormals ? morphTargetNormalBitGpu : morphTargetBitGpu);
  if (mesh.skeleton) trailingBits.push(skinningBitGpu);

  return trailingBits;
}

/**
 * `uInstanceStorage` is the slot `instanceAccessPlugin` declares, only in shaders that read it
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
  });
}
