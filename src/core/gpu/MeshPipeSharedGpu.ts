import { GeometryAtlasPool } from '../../geometry/GeometryAtlasPool';
import { Mesh3DBatcher } from '../batcher/Mesh3DBatcher';
import { GeometryDataStoreBuffer } from '../buffers/GeometryDataStoreBuffer';
import { MorphStoreBuffer } from '../buffers/MorphStoreBuffer';
import type { MeshPipeShared } from '../MeshPipe';

/**
 * What every view's mesh pipe on one WebGPU renderer shares. `View3DPipeGpu.createMeshPipe` makes it for the first
 * mesh pipe, and the view pipe destroys it after its views unload, without reading inside it
 * @internal
 */
export class MeshPipeSharedGpu implements MeshPipeShared {
  public readonly _morphStoreBuffer = new MorphStoreBuffer();

  public readonly geometryDataStoreBuffer = new GeometryDataStoreBuffer();

  /** Shared by every renderer, so it outlives this one, as `GeometryAtlasPool.from` says */
  public readonly atlasPool = GeometryAtlasPool.from({ rebaseIndices: false });

  /** Turns each pass's sorted meshes into draw commands */
  public readonly batcher = new Mesh3DBatcher();

  public destroy(): void {
    this._morphStoreBuffer.destroy();
    this.geometryDataStoreBuffer.destroy();
  }
}
