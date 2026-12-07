import { BindGroup, BufferImageSource, Texture } from 'pixi.js';
import type { Geometry, GlEncoderSystem, Shader, State, UniformGroup, WebGLRenderer } from 'pixi.js';

import type { PipeDraw } from '../../core/DrawPipe';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import { grassBitsGl, PATCH_TEXTURE_WIDTH } from './grassBits';
import { BLADE_TEXTURE_WIDTH } from './grassField';
import type { GrassCullInput, GrassField } from './grassField';

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GlEncoderSystem['draw']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  instanceCount: 0,
};

/**
 * `GrassPipe` on WebGL, which has no compute and no indirect draw: it culls the patches on the CPU before each draw,
 * writes the survivors into one small texture and draws them instanced. WebGL draws at once, so the one texture,
 * rewritten per draw, serves every camera
 * @internal
 */
export class GrassDrawGl {
  public readonly bits: readonly ShaderBit[] = grassBitsGl;

  private readonly _renderer: WebGLRenderer;
  private readonly _field: GrassField;
  private readonly _geometry: Geometry;
  private readonly _bladeTexture: Texture;
  private readonly _patchTexture: Texture;
  /** The visible patch list, which `_patchTexture` uploads whole */
  private readonly _visible: Uint32Array;
  private readonly _bindGroup: BindGroup;

  constructor(
    renderer: WebGLRenderer,
    field: GrassField,
    blades: Float32Array,
    uniforms: UniformGroup,
    geometry: Geometry,
  ) {
    const rows = Math.ceil(field.patchCount / PATCH_TEXTURE_WIDTH);

    this._renderer = renderer;
    this._field = field;
    this._geometry = geometry;
    this._visible = new Uint32Array(PATCH_TEXTURE_WIDTH * rows);
    this._bladeTexture = new Texture({
      source: new BufferImageSource({
        resource: blades,
        width: BLADE_TEXTURE_WIDTH,
        height: blades.length / 4 / BLADE_TEXTURE_WIDTH,
        format: 'rgba32float',
        scaleMode: 'nearest',
        alphaMode: 'no-premultiply-alpha',
        label: 'grass_blades',
      }),
    });
    this._patchTexture = new Texture({
      source: new BufferImageSource({
        resource: this._visible,
        width: PATCH_TEXTURE_WIDTH,
        height: rows,
        format: 'r32uint',
        scaleMode: 'nearest',
        alphaMode: 'no-premultiply-alpha',
        label: 'grass_visible_patches',
      }),
    });
    this._bindGroup = new BindGroup({
      pipe: uniforms,
      uGrassBlades: this._bladeTexture.source,
      uGrassVisiblePatches: this._patchTexture.source,
    });
  }

  /** Culls for this draw's camera and draws the survivors, or nothing when none survive */
  public draw(draw: PipeDraw, cull: GrassCullInput, shader: Shader, state: State): void {
    const visibleCount = this._cull(draw.cullFrustum.planesData, cull);
    if (visibleCount === 0) return;

    this._patchTexture.source.update();
    shader.groups[2] = this._bindGroup;

    drawOptions.geometry = this._geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.instanceCount = visibleCount * this._field.bladesPerPatch;
    this._renderer.encoder.draw(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
  }

  public destroy(): void {
    this._bindGroup.destroy();
    this._bladeTexture.destroy(true);
    this._patchTexture.destroy(true);
  }

  /** The same test as `GrassDrawGpu`'s compute shader, patch for patch */
  private _cull(planes: Float32Array, cull: GrassCullInput): number {
    const field = this._field;
    const visible = this._visible;
    const side = field.patchesPerSide;
    const radius = cull.patchRadius;
    const reach = cull.drawDistance + radius;
    const centreY = field.bladeHeight / 2;
    let count = 0;

    for (let patch = 0; patch < field.patchCount; patch++) {
      const x = field.firstPatchX + (patch % side) * field.patchSize;
      const z = field.firstPatchZ + Math.floor(patch / side) * field.patchSize;
      let inside = true;

      for (let p = 0; p < 24 && inside; p += 4) {
        inside = planes[p] * x + planes[p + 1] * centreY + planes[p + 2] * z + planes[p + 3] >= -radius;
      }
      if (!inside) continue;

      const dx = x - cull.eyeX;
      const dy = centreY - cull.eyeY;
      const dz = z - cull.eyeZ;

      if (dx * dx + dy * dy + dz * dz > reach * reach) continue;

      visible[count++] = patch;
    }

    return count;
  }
}
