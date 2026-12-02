import type { BindGroup, UniformData } from 'pixi.js';

import type { GlobalUniformGroup } from '../core/GlobalUniformGroup';
import type { GlobalTextureBindings } from '../core/render-graph/TextureBinding';

/**
 * A view's global uniforms and bind groups for one renderer, at `view._gpuData[renderer.uid]`;
 * pixi destroys it when the view unloads or the renderer is destroyed
 * @internal
 */
export class View3DGlobalData<TExtra extends Record<string, UniformData> = Record<never, UniformData>> {
  public readonly globalUniformGroup: GlobalUniformGroup<TExtra>;

  public readonly globalBindGroup: BindGroup;

  /** The mesh draw path's stores, bound at `PIPE_GROUP`; `bindBatchStorage` points three of its slots at each batch */
  public readonly pipeBindGroup: BindGroup;

  public readonly globalTextureBindings: GlobalTextureBindings;

  /** Last-seen `bufferVersion` of each shared store; `-1` makes the first render rebuild the draw caches */
  public lastMaterialStoreBufferVersion = -1;
  /** Separate from `View3D._lastAtlasBufferVersion` on purpose; that field says why */
  public lastAtlasBufferVersion = -1;
  public lastMorphStoreBufferVersion = -1;
  public lastGeometryStoreBufferVersion = -1;

  private _destroyed = false;

  constructor(
    globalUniformGroup: GlobalUniformGroup<TExtra>,
    globalBindGroup: BindGroup,
    pipeBindGroup: BindGroup,
    globalTextureBindings: GlobalTextureBindings,
  ) {
    this.globalUniformGroup = globalUniformGroup;
    this.globalBindGroup = globalBindGroup;
    this.pipeBindGroup = pipeBindGroup;
    this.globalTextureBindings = globalTextureBindings;
  }

  /** Destroys the bind groups before the buffer the global one binds */
  public destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    this.globalBindGroup.destroy();
    this.pipeBindGroup.destroy();
    this.globalUniformGroup.buffer?.destroy();
  }
}
