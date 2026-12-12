/**
 * The pipe's WebGL half for one cloud. WebGL has no compute, so it keeps the splats in an integer texture, sorts on
 * the CPU before each draw, and keeps the order in a second texture
 *
 * The CPU keys each splat exactly as the GPU's sort does, from the same `fillSortParams`, then sorts with one counting
 * pass over every 16-bit key, walking the splats in index order. That is stable in the same way as the GPU's two
 * passes, so both backends draw the same order. WebGL draws at once, so one order texture serves every pass, and
 * the sort runs inside `draw`.
 */

import type { PipeDrawOptions } from '@pixi/3d';
import { BindGroup, BufferImageSource, Texture, UniformGroup } from 'pixi.js';
import type { Geometry, GlEncoderSystem, Shader, State, WebGLRenderer } from 'pixi.js';

import type { GaussianSplats3D } from './GaussianSplats3D';
import { fillSortParams, needsSort } from './sortInputs';
import { SPLAT_TEXTURE_WIDTH } from './splatBits';

const KEYS = 65536;
const CULLED = 0xffff;

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GlEncoderSystem['draw']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  instanceCount: 0,
};

/** Shared by every cloud, since a sort runs start to end inside one call */
const keyCounts = new Uint32Array(KEYS);

/** An integer texture `SPLAT_TEXTURE_WIDTH` wide over `data`, padded to whole rows */
function integerTexture(data: Uint32Array, channels: number, label: string): Texture {
  const rows = Math.ceil(data.length / channels / SPLAT_TEXTURE_WIDTH);
  const padded = new Uint32Array(SPLAT_TEXTURE_WIDTH * rows * channels);

  padded.set(data);

  return new Texture({
    source: new BufferImageSource({
      resource: padded,
      width: SPLAT_TEXTURE_WIDTH,
      height: rows,
      format: channels === 4 ? 'rgba32uint' : 'r32uint',
      scaleMode: 'nearest',
      alphaMode: 'no-premultiply-alpha',
      label,
    }),
  });
}

export class SplatAdaptorGl {
  /** Splats the last sort kept */
  public drawnCount = 0;

  private readonly _renderer: WebGLRenderer;
  /** Two texels a splat */
  private readonly _splatTexture: Texture;
  private readonly _orderTexture: Texture;
  /** The order texture's own data, which the sort writes and `update()` uploads */
  private readonly _order: Uint32Array;
  private readonly _centres: Float32Array;
  private readonly _keys: Uint16Array;
  private readonly _uniforms = new UniformGroup({
    uModel: { value: new Float32Array(16), type: 'mat4x4<f32>' },
    uSplatScale: { value: 1, type: 'f32' },
  });
  private readonly _bindGroup: BindGroup;
  private readonly _lastSort = new Float64Array(34).fill(Number.NaN);

  constructor(renderer: WebGLRenderer, cloud: GaussianSplats3D) {
    const { words, count } = cloud.data;

    this._renderer = renderer;
    this._splatTexture = integerTexture(words, 4, 'splats');
    this._orderTexture = integerTexture(new Uint32Array(count), 1, 'splat_order');
    this._order = this._orderTexture.source.resource as Uint32Array;
    this._centres = new Float32Array(words.buffer);
    this._keys = new Uint16Array(count);
    this._bindGroup = new BindGroup({
      splats: this._uniforms,
      uSplats: this._splatTexture.source,
      uSplatOrder: this._orderTexture.source,
    });
  }

  /** Once a frame: the cloud's place in the world and its splat scale */
  public update(cloud: GaussianSplats3D): void {
    const uniforms = this._uniforms.uniforms;

    (uniforms.uModel as Float32Array).set(cloud.worldTransform.elements);
    uniforms.uSplatScale = cloud.splatScale;
    this._uniforms.update();
  }

  /** Sorts for this pass's camera when it or the cloud moved, then draws what the sort kept */
  public draw(
    options: PipeDrawOptions,
    cloud: GaussianSplats3D,
    shader: Shader,
    geometry: Geometry,
    state: State,
    follow: boolean,
  ): void {
    if (needsSort(this._lastSort, options, cloud, follow)) this._sort(options, cloud);
    if (this.drawnCount === 0) return;

    shader.groups[2] = this._bindGroup;
    drawOptions.geometry = geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.instanceCount = this.drawnCount;
    this._renderer.encoder.draw(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
  }

  public destroy(): void {
    this._bindGroup.destroy();
    this._splatTexture.destroy(true);
    this._orderTexture.destroy(true);
    this._uniforms.buffer?.destroy();
  }

  /** The GPU's `makeKeys` for every splat in the budget, then a counting sort; culled splats are left out */
  private _sort(options: PipeDrawOptions, cloud: GaussianSplats3D): void {
    const params = fillSortParams(options, cloud);
    const budget = Math.min(cloud.budget, cloud.data.count);
    const centres = this._centres;
    const keys = this._keys;
    const order = this._order;
    const margin = -params[32];

    keyCounts.fill(0);
    for (let i = 0; i < budget; i++) {
      const x = centres[i * 8];
      const y = centres[i * 8 + 1];
      const z = centres[i * 8 + 2];
      let key = CULLED;
      let inside = true;

      for (let p = 0; p < 24 && inside; p += 4) {
        inside = params[p] * x + params[p + 1] * y + params[p + 2] * z + params[p + 3] > margin;
      }
      if (inside) {
        const depth = params[24] * x + params[25] * y + params[26] * z + params[27];

        key = Math.min(65534, Math.max(0, Math.floor((params[28] - depth) * params[29])));
      }
      keys[i] = key;
      keyCounts[key]++;
    }

    let slot = 0;

    for (let key = 0; key < CULLED; key++) {
      const counted = keyCounts[key];

      keyCounts[key] = slot;
      slot += counted;
    }
    for (let i = 0; i < budget; i++) {
      const key = keys[i];

      if (key !== CULLED) order[keyCounts[key]++] = i;
    }

    this.drawnCount = slot;
    this._orderTexture.source.update();
  }
}
