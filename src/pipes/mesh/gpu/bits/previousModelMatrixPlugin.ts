import { previousModelMatrixBit } from '../../../../core/shader/bits/previousModelMatrixBit';
import type { ShaderBit } from '../../../../core/shader/ShaderBit';
import type { ShaderCompilerPlugin } from '../../../../core/shader/ShaderCompilerPlugin';

/** Batch matrix included, as in the `modelMatrix` of `meshPipeVertexBitGpu`, which declares the `inst` it reads */
const meshPreviousModelMatrixBitGpu: ShaderBit = {
  name: 'meshPreviousModelMatrix',
  bindings: {
    pipe: {
      uPreviousRenderableStorage: { type: 'storage<Renderable>', visibility: 'vertex' },
    },
  },
  gpu: {
    vertex: {
      input: /* wgsl */ `
  let previousModelMatrix = uPreviousRenderableStorage[0].transform * uPreviousRenderableStorage[inst.id].transform;`,
    },
  },
};

/**
 * Gives a mesh shader that lists `previousModelMatrixBit` the mesh's own previous transform. WebGPU twin of
 * `previousModelMatrixPluginGl`; must run before the plugins that collect bindings, as `compileWgslSource` orders them
 * @internal
 */
export const previousModelMatrixPlugin: ShaderCompilerPlugin = {
  collectData(context): void {
    context.bits = context.bits.map((bit) =>
      bit.name === previousModelMatrixBit.name ? meshPreviousModelMatrixBitGpu : bit,
    );
  },
};
