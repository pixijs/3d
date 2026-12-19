import { ExtensionType } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { GeometryAtlasPool } from '../../../geometry/GeometryAtlasPool';
import type { MeshPipe } from '../MeshPipe';
import { GeometryDataStoreBuffer } from '../stores/GeometryDataStoreBuffer';
import { MorphStoreBuffer } from '../stores/MorphStoreBuffer';
import { Mesh3DBatcherGpu } from './Mesh3DBatcherGpu';
import { MeshAdaptorGpu } from './MeshAdaptorGpu';

/**
 * The mesh data every view on one WebGPU renderer draws from, as `renderer.mesh3d`. Each piece is made the first time
 * a view's mesh pipe reads it, so a renderer that draws no meshes makes none
 * @internal
 */
export class MeshSystemGpu {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGPUSystem],
    name: 'mesh3d',
  } as const;

  private _morphStoreBuffer: MorphStoreBuffer | null = null;
  private _geometryDataStoreBuffer: GeometryDataStoreBuffer | null = null;
  private _atlasPool: GeometryAtlasPool | null = null;
  private _batcher: Mesh3DBatcherGpu | null = null;
  private readonly _renderer: WebGPURenderer;

  constructor(renderer: WebGPURenderer) {
    this._renderer = renderer;
  }

  /** Makes the adaptor of a view's mesh pipe, the first time that pipe has a mesh or a batch */
  public createMeshAdaptor(meshPipe: MeshPipe): MeshAdaptorGpu {
    return new MeshAdaptorGpu(meshPipe, this._renderer);
  }

  public get morphStoreBuffer(): MorphStoreBuffer {
    return (this._morphStoreBuffer ??= new MorphStoreBuffer());
  }

  public get geometryDataStoreBuffer(): GeometryDataStoreBuffer {
    return (this._geometryDataStoreBuffer ??= new GeometryDataStoreBuffer());
  }

  /** Shared by every renderer, so it outlives this one, as `GeometryAtlasPool.from` says */
  public get atlasPool(): GeometryAtlasPool {
    return (this._atlasPool ??= GeometryAtlasPool.from({ rebaseIndices: false }));
  }

  /** Turns each pass's sorted meshes into draw commands */
  public get batcher(): Mesh3DBatcherGpu {
    return (this._batcher ??= new Mesh3DBatcherGpu(this._renderer.material3d));
  }

  /** The atlas pool outlives a device restore, which leaves this renderer's copies of its buffers empty */
  public contextChange(): void {
    this._atlasPool?.invalidateUploads(this._renderer.uid);
  }

  public destroy(): void {
    this._morphStoreBuffer?.destroy();
    this._morphStoreBuffer = null;
    this._geometryDataStoreBuffer?.destroy();
    this._geometryDataStoreBuffer = null;
    this._atlasPool?.invalidateUploads(this._renderer.uid);
    this._atlasPool = null;
    this._batcher = null;
  }
}

declare global {
  namespace PixiMixins {
    interface WebGPUSystems {
      /** The mesh stores and batcher every 3D view on the renderer draws from */
      mesh3d: MeshSystemGpu;
    }
  }
}
