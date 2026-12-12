import { BindGroup, BufferImageSource, Texture, UniformGroup } from 'pixi.js';
import type { Geometry, GlEncoderSystem, Shader, State, WebGLRenderer } from 'pixi.js';

import type { PipeDrawOptions } from '../../core/DrawPipe';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import { CHUNK_TEXTURE_WIDTH, GRASS_FADE_END, grassBitsGl } from './grassBits';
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
 * `GrassPipe` on WebGL, which has no compute and no indirect draw: it culls the patches and thins far ones on the CPU
 * before each draw, writes the surviving chunks into one small texture and draws them instanced. WebGL draws at once,
 * so the one texture and the eye uniform, rewritten per draw, serve every camera
 * @internal
 */
export class GrassAdaptorGl {
  public readonly bits: readonly ShaderBit[] = grassBitsGl;

  private readonly _renderer: WebGLRenderer;
  private readonly _field: GrassField;
  private readonly _geometry: Geometry;
  private readonly _bladeTexture: Texture;
  private readonly _chunkTexture: Texture;
  /** The visible chunk list, which `_chunkTexture` uploads whole */
  private readonly _visible: Uint32Array;
  /** The camera thinning is measured from, set before each draw; WebGPU reads it from the camera's cull buffer */
  private readonly _eye: UniformGroup;
  private readonly _bindGroup: BindGroup;

  constructor(
    renderer: WebGLRenderer,
    field: GrassField,
    blades: Float32Array,
    uniforms: UniformGroup,
    geometry: Geometry,
  ) {
    const rows = Math.ceil((field.patchCount * field.chunksPerPatch) / CHUNK_TEXTURE_WIDTH);

    this._renderer = renderer;
    this._field = field;
    this._geometry = geometry;
    this._visible = new Uint32Array(CHUNK_TEXTURE_WIDTH * rows);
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
    this._chunkTexture = new Texture({
      source: new BufferImageSource({
        resource: this._visible,
        width: CHUNK_TEXTURE_WIDTH,
        height: rows,
        format: 'r32uint',
        scaleMode: 'nearest',
        alphaMode: 'no-premultiply-alpha',
        label: 'grass_visible_chunks',
      }),
    });
    this._eye = new UniformGroup({ uGrassEye: { value: new Float32Array(4), type: 'vec4<f32>' } });
    this._bindGroup = new BindGroup({
      pipe: uniforms,
      uGrassBlades: this._bladeTexture.source,
      uGrassVisibleChunks: this._chunkTexture.source,
      grassEye: this._eye,
    });
  }

  /** Culls for this draw's camera and draws the survivors, or nothing when none survive */
  public draw(options: PipeDrawOptions, cull: GrassCullInput, shader: Shader, state: State): void {
    const visibleCount = this._cull(options.cullFrustum.planesData, cull);
    if (visibleCount === 0) return;

    const eye = this._eye.uniforms.uGrassEye as Float32Array;

    eye[0] = cull.eyeX;
    eye[1] = cull.eyeY;
    eye[2] = cull.eyeZ;
    this._eye.update();
    this._chunkTexture.source.update();
    shader.groups[2] = this._bindGroup;

    drawOptions.geometry = this._geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.instanceCount = visibleCount * this._field.bladesPerChunk;
    this._renderer.encoder.draw(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
  }

  public destroy(): void {
    this._bindGroup.destroy();
    this._bladeTexture.destroy(true);
    this._chunkTexture.destroy(true);
  }

  /** The same test and thinning as `GrassAdaptorGpu`'s compute shader, patch for patch; returns the chunks it kept */
  private _cull(planes: Float32Array, cull: GrassCullInput): number {
    const field = this._field;
    const visible = this._visible;
    const side = field.patchesPerSide;
    const { bladesPerPatch, bladesPerChunk, chunksPerPatch } = field;
    const radius = cull.patchRadius;
    const reach = cull.drawDistance + radius;
    const fadeEnd = cull.thinDistance * GRASS_FADE_END;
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

      const toEye = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (toEye > reach) continue;

      const share = Math.min(1, fadeEnd / Math.max(toEye - radius, 1e-4));
      const chunks = Math.min(chunksPerPatch, Math.ceil((bladesPerPatch * share) / bladesPerChunk));

      for (let c = 0; c < chunks; c++) visible[count++] = patch * chunksPerPatch + c;
    }

    return count;
  }
}
