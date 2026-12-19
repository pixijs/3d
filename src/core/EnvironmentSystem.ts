import { CubeTexture, ExtensionType } from 'pixi.js';
import type { Texture, TextureSource, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import type { View3D } from '../scene/View3D';
import { generateBrdfLut } from './ibl/generateBrdfLut';
import { generateIblSpecialCubemap } from './ibl/generateIblSpecialCubemap';
import { CUBETEXTURE_EMPTY } from './textures/DefaultTextures';

/**
 * The environment textures every 3D view on one renderer shares, as `renderer.environment3d`: the BRDF lookup
 * texture and each environment cube's prefiltered copy, each made the first time a view draws with it
 * @internal
 */
export class EnvironmentSystem {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGLSystem, ExtensionType.WebGPUSystem],
    name: 'environment3d',
  } as const;

  private readonly _renderer: WebGLRenderer | WebGPURenderer;
  private _brdfLutTexture?: Texture;
  private readonly _prefilteredEnvironments = new Map<TextureSource, CubeTexture>();

  /**
   * Unloads rather than destroys the cube, since a view's bind group may hold it until its next frame,
   * and pixi warns when a resource dies under a bind group
   */
  private readonly _onEnvironmentDestroy = (source: TextureSource): void => {
    this._prefilteredEnvironments.get(source)?.source.unload();
    this._prefilteredEnvironments.delete(source);
  };

  constructor(renderer: WebGLRenderer | WebGPURenderer) {
    this._renderer = renderer;
  }

  /**
   * Forgets every texture, so each view's next frame makes them again: they are drawn on the GPU, and the new
   * context pixi makes after a loss gives them back empty. Pixi has already dropped their GPU copies
   */
  public contextChange(): void {
    this._brdfLutTexture = undefined;
    for (const source of this._prefilteredEnvironments.keys()) source.off('destroy', this._onEnvironmentDestroy);
    this._prefilteredEnvironments.clear();
  }

  /** The BRDF lookup texture, made the first time a view draws with an environment */
  public getBrdfLut(): Texture {
    return (this._brdfLutTexture ||= generateBrdfLut({ renderer: this._renderer }));
  }

  /** The prefiltered copy of a cube environment, made on its first use and kept until the cube is destroyed */
  public getPrefilteredEnvironment(env: View3D['environment']): TextureSource {
    if (!(env instanceof CubeTexture) || env.source.destroyed) return CUBETEXTURE_EMPTY.source;

    let cube = this._prefilteredEnvironments.get(env.source);
    if (!cube) {
      cube = generateIblSpecialCubemap({ renderer: this._renderer, sourceTexture: env });
      this._prefilteredEnvironments.set(env.source, cube);
      env.source.once('destroy', this._onEnvironmentDestroy);
    }
    return cube.source;
  }

  /** Pixi destroys the view pipes first, so their views unload before the cubes they bind go */
  public destroy(): void {
    this._brdfLutTexture?.destroy(true);
    this._brdfLutTexture = undefined;

    for (const [source, cube] of this._prefilteredEnvironments) {
      source.off('destroy', this._onEnvironmentDestroy);
      cube.destroy(true);
    }
    (this._prefilteredEnvironments as Map<TextureSource, CubeTexture> | null) = null;
  }
}

declare global {
  namespace PixiMixins {
    interface WebGLSystems {
      /** The BRDF lookup texture and prefiltered environment cubes every 3D view on the renderer shares */
      environment3d: EnvironmentSystem;
    }
    interface WebGPUSystems {
      /** The BRDF lookup texture and prefiltered environment cubes every 3D view on the renderer shares */
      environment3d: EnvironmentSystem;
    }
  }
}
