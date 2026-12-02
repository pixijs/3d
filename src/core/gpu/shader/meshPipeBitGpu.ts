import { BindGroup } from 'pixi.js';

import type { View3D } from '../../../scene/View3D';
import { EMPTY_BUFFER_RESOURCE } from '../../buffers/emptyBufferResource';
import {
  BoneMatrixStruct,
  GeometryDataStruct,
  RenderableInstanceStruct,
  RenderableStruct,
} from '../../shader/bits/shaderStructs';
import type { ShaderBit } from '../../shader/ShaderBit';

/**
 * `MaterialSystemGpu.compileShader` lists it first, so these `'vertex'` tags are the ones `compileWgslSource`
 * keeps, which fits WebGPU's default of 8 storage buffers per stage. Every binding needs a resource of its
 * name in `createMeshPipeBindGroupGpu`
 * @internal
 */
export const meshPipeBitGpu: ShaderBit = {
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
 * `uInstanceStorage` is the slot `instanceAccessPlugin` declares, only in shaders that read it
 * @internal
 */
export function createMeshPipeBindGroupGpu(view3d: View3D): BindGroup {
  return new BindGroup({
    uRenderableStorage: EMPTY_BUFFER_RESOURCE,
    uRenderableInstanceStorage: EMPTY_BUFFER_RESOURCE,
    uBonePitStorage: view3d._bonePit.bufferResource,
    uMorphStorage: EMPTY_BUFFER_RESOURCE,
    uGeometryStorage: EMPTY_BUFFER_RESOURCE,
    uInstanceStorage: EMPTY_BUFFER_RESOURCE,
  });
}
