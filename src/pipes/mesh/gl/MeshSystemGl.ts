import { ExtensionType } from 'pixi.js';
import type { WebGLRenderer } from 'pixi.js';

import { GeometryAtlasPool } from '../../../geometry/GeometryAtlasPool';
import type { MeshPipe } from '../MeshPipe';
import { GeometryDataStoreBuffer } from '../stores/GeometryDataStoreBuffer';
import { MorphStoreBuffer } from '../stores/MorphStoreBuffer';
import { Mesh3DBatcherGl } from './Mesh3DBatcherGl';
import { MeshAdaptorGl } from './MeshAdaptorGl';

/**
 * The mesh data every view on one WebGL renderer draws from, as `renderer.mesh3d`. Each piece is made the first time
 * a view's mesh pipe reads it, so a renderer that draws no meshes makes none
 * @internal
 */
export class MeshSystemGl {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGLSystem],
    name: 'mesh3d',
  } as const;

  private _morphStoreBuffer: MorphStoreBuffer | null = null;
  private _geometryDataStoreBuffer: GeometryDataStoreBuffer | null = null;
  private _atlasPool: GeometryAtlasPool | null = null;
  private _batcher: Mesh3DBatcherGl | null = null;
  private readonly _renderer: WebGLRenderer;

  constructor(renderer: WebGLRenderer) {
    this._renderer = renderer;
  }

  /** Makes the adaptor of a view's mesh pipe, the first time that pipe has a mesh or a batch */
  public createMeshAdaptor(meshPipe: MeshPipe): MeshAdaptorGl {
    return new MeshAdaptorGl(meshPipe, this._renderer);
  }

  public get morphStoreBuffer(): MorphStoreBuffer {
    return (this._morphStoreBuffer ??= new MorphStoreBuffer());
  }

  public get geometryDataStoreBuffer(): GeometryDataStoreBuffer {
    return (this._geometryDataStoreBuffer ??= new GeometryDataStoreBuffer());
  }

  /** Shared by every renderer, so it outlives this one, as `GeometryAtlasPool.from` says */
  public get atlasPool(): GeometryAtlasPool {
    return (this._atlasPool ??= GeometryAtlasPool.from({ rebaseIndices: true }));
  }

  /** Turns each pass's sorted meshes into draw commands */
  public get batcher(): Mesh3DBatcherGl {
    return (this._batcher ??= new Mesh3DBatcherGl(this._renderer.material3d));
  }

  /** The atlas pool outlives a context restore, which leaves this renderer's copies of its buffers empty */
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
    interface WebGLSystems {
      /** The mesh stores and batcher every 3D view on the renderer draws from */
      mesh3d: MeshSystemGl;
    }
  }
}
