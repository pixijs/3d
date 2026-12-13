import { definedProps, RendererType, UniformGroup } from 'pixi.js';
import type { Geometry, Shader, State, WebGLRenderer, WebGPURenderer } from 'pixi.js';

import { DrawModeBit } from '../../core/DrawPipe';
import type { DrawPipe, PipeDrawOptions } from '../../core/DrawPipe';
import { RenderPassBit } from '../../core/render-passes/RenderPass';
import type { RenderSession } from '../../core/render-passes/RenderSession';
import { stateFor3D } from '../../materials/BaseMaterial3D';
import type { BaseMaterial3D, MaterialUser } from '../../materials/BaseMaterial3D';
import { Box } from '../../math/shapes/Box';
import { GrassAdaptorGl } from './GrassAdaptorGl';
import { GrassAdaptorGpu } from './GrassAdaptorGpu';
import { GRASS_COVERAGE, GRASS_GUST, GRASS_LEAN, grassInputs } from './grassBits';
import { buildGrassBlades, createGrassBladeGeometry, layOutGrassField } from './grassField';
import type { GrassCullInput, GrassField } from './grassField';

/**
 * The wind a {@link GrassPipe} bends its blades in
 * @category extras:grass
 * @standard
 * @example
 * ```ts
 * const grass = new GrassPipe({ material, wind: { direction: [1, 0, 0.3], strength: 0.4 } });
 * ```
 */
export interface GrassWind {
  /**
   * The way the wind blows, as x, y and z; y is ignored, since blades bend over the ground
   * @example
   * ```ts
   * grass.wind.direction = [0, 0, 1];
   * ```
   */
  direction: [number, number, number];
  /**
   * How far the wind bends a blade's tip on average, in metres per metre of its height; 0 is still air
   * @example
   * ```ts
   * grass.wind.strength = 0.6;
   * ```
   */
  strength: number;
}

/**
 * Options for a {@link GrassPipe}
 * @category extras:grass
 * @standard
 * @example
 * ```ts
 * const grass = new GrassPipe({ material, size: 40, density: 20, castShadow: true });
 * ```
 */
export interface GrassPipeOptions {
  /**
   * The material every blade draws with; `'mask'` cuts a blade's shape from its texture, shadows included
   *
   * Its `alphaMode` can't be `'blend'`. A `doubleSided` material shows both faces of a blade, and
   * the texture's top is the blade's tip.
   * @example
   * ```ts
   * new GrassPipe({
   *   material: new Material3D({ baseColorTexture: bladeTexture, alphaMode: 'mask', doubleSided: true }),
   * });
   * ```
   */
  material: BaseMaterial3D;
  /**
   * The field's side, in metres: a square on the ground, centred on the origin
   * @default 20
   * @example
   * ```ts
   * new GrassPipe({ material, size: 200 });
   * ```
   */
  size?: number;
  /**
   * Blades per square metre
   * @default 30
   * @example
   * ```ts
   * new GrassPipe({ material, density: 12 });
   * ```
   */
  density?: number;
  /**
   * The tallest blade's height, in metres; each blade is 70% to 100% of it
   * @default 0.6
   * @example
   * ```ts
   * new GrassPipe({ material, bladeHeight: 1.2 });
   * ```
   */
  bladeHeight?: number;
  /**
   * A blade's width at its root, in metres; it narrows towards the tip
   * @default 0.06
   * @example
   * ```ts
   * new GrassPipe({ material, bladeWidth: 0.1 });
   * ```
   */
  bladeWidth?: number;
  /**
   * The wind; a breeze along +x with a strength of 0.3 when left out
   * @example
   * ```ts
   * new GrassPipe({ material, wind: { direction: [0, 0, 1], strength: 0.6 } });
   * ```
   */
  wind?: GrassWind;
  /**
   * How far from the camera grass still draws, in metres; see {@link GrassPipe#drawDistance}
   * @default 60
   * @example
   * ```ts
   * new GrassPipe({ material, drawDistance: 30 });
   * ```
   */
  drawDistance?: number;
  /**
   * How far from the camera the field starts to thin, in metres; see {@link GrassPipe#thinDistance}
   * @default 10
   * @example
   * ```ts
   * new GrassPipe({ material, thinDistance: 20 });
   * ```
   */
  thinDistance?: number;
  /**
   * Whether the grass casts shadows; each shadow cascade draws the field again
   *
   * Fixed once the pipe is made: the view reads which passes a pipe draws in only once. Make a new
   * `GrassPipe` to change it.
   * @default false
   * @example
   * ```ts
   * new GrassPipe({ material, castShadow: true });
   * ```
   */
  castShadow?: boolean;
}

/**
 * A field of grass blades, culled and drawn on the GPU, for a {@link View3D}'s `pipes` option
 *
 * Blades fill a square on the ground, centred on the origin at y 0. They draw with any material,
 * so they are lit, shadowed, fogged and tone mapped like a mesh, and sway in {@link GrassPipe#wind}
 * as {@link GrassPipe#time} moves. The field is split into patches about 4 metres across, and each
 * camera draws only the patches in its view and within {@link GrassPipe#drawDistance}, fewer
 * blades the further they are past {@link GrassPipe#thinDistance}: one draw per camera, plus one
 * per shadow cascade with `castShadow`. WebGPU culls the patches on the GPU; WebGL culls them on
 * the CPU.
 *
 * Each blade costs 16 bytes of GPU memory, so 200 metres square at 30 blades a square metre is
 * 1.2 million blades and 19 MB. The view doesn't own the pipe: call {@link GrassPipe#destroy}
 * after you destroy the view.
 * @example
 * ```ts
 * const grass = new GrassPipe({
 *   material: new Material3D({ baseColorTexture: bladeTexture, alphaMode: 'mask', doubleSided: true }),
 *   size: 60,
 *   density: 30,
 *   wind: { direction: [1, 0, 0.3], strength: 0.4 },
 *   castShadow: true,
 * });
 * const view3d = new View3D({ pipes: [grass] });
 *
 * app.ticker.add((ticker) => {
 *   grass.time += ticker.deltaMS / 1000;
 * });
 * ```
 * @category extras:grass
 * @standard
 */
export class GrassPipe implements DrawPipe, MaterialUser {
  /**
   * Defaults for every new `GrassPipe`; an option passed as `undefined` keeps its default
   * @example
   * ```ts
   * GrassPipe.defaultOptions.density = 15;
   * ```
   */
  public static defaultOptions: Omit<Required<GrassPipeOptions>, 'material' | 'wind'> = {
    size: 20,
    density: 30,
    bladeHeight: 0.6,
    bladeWidth: 0.06,
    drawDistance: 60,
    thinDistance: 10,
    castShadow: false,
  };

  /**
   * The material every blade draws with
   * @example
   * ```ts
   * (grass.material as Material3D).baseColor = 0x7fb24a;
   * ```
   */
  public readonly material: BaseMaterial3D;

  /** @internal */
  public _materialUserIndex = -1;

  /**
   * The wind; change its fields at any time
   * @example
   * ```ts
   * grass.wind.strength = 0;
   * ```
   */
  public readonly wind: GrassWind;
  /**
   * How far from the camera grass still draws, in metres; a patch about 4 metres across draws whole or not at all
   * @example
   * ```ts
   * grass.drawDistance = 30;
   * ```
   */
  public drawDistance = 0;
  /**
   * How far from the camera the field starts to thin, in metres; `Infinity` draws every blade out to
   * {@link GrassPipe#drawDistance}
   *
   * Past it, blades fade out one by one until about half as many are left at twice the distance, a
   * third at three times, and so on, and the ones left widen to cover the same ground. Far grass
   * then costs about as much as a ring of near grass. Each blade shrinks away over a stretch of
   * ground rather than disappearing, so nothing pops as the camera moves.
   * @example
   * ```ts
   * grass.thinDistance = 20;
   * ```
   */
  public thinDistance = 0;
  /**
   * Seconds of wind; advance it each frame to sway the blades, which stand still while it stays put
   * @example
   * ```ts
   * app.ticker.add((ticker) => {
   *   grass.time += ticker.deltaMS / 1000;
   * });
   * ```
   */
  public time = 0;
  /**
   * Whether the grass casts shadows, as set when it was made; it can't change after that
   * @example
   * ```ts
   * const casters = grass.castShadow ? 1 : 0;
   * ```
   */
  public readonly castShadow: boolean;
  /** @ignore */
  public readonly modes: number = 0;

  private readonly _field: GrassField;
  private _blades: Float32Array | null;
  private readonly _geometry: Geometry;
  private readonly _indexCount: number = 0;
  private readonly _bladeWidth: number = 0;
  private readonly _uniforms: UniformGroup;
  private readonly _shadowState: State;
  private readonly _bounds: Box;
  /** Refilled before each cull */
  private readonly _cull: GrassCullInput = {
    eyeX: 0,
    eyeY: 0,
    eyeZ: 0,
    drawDistance: 0,
    thinDistance: 0,
    patchRadius: 0,
  };
  /** One per renderer it draws with, made by `init` and freed by `unload` */
  private _gpu: GrassAdaptorGpu | null = null;
  private _gl: GrassAdaptorGl | null = null;
  private _shaders: Partial<Record<number, Shader>> = {};
  private _drawCallCount = 0;

  /**
   * @param options - The field, its blades, its material and its wind.
   */
  constructor(options: GrassPipeOptions) {
    const { material, size, density, bladeHeight, bladeWidth, drawDistance, thinDistance, castShadow } = {
      ...GrassPipe.defaultOptions,
      ...definedProps(options),
    };

    if (material.alphaMode === 'blend') {
      throw new Error(
        "[GrassPipe] The material's alphaMode is 'blend', which grass can't draw: its blades aren't sorted back to " +
          "front. Use 'mask' to cut a blade's shape from its texture.",
      );
    }

    this.material = material;
    this.wind = options.wind ?? { direction: [1, 0, 0], strength: 0.3 };
    this.drawDistance = drawDistance;
    this.thinDistance = thinDistance;
    this.castShadow = castShadow;
    this.modes = castShadow ? DrawModeBit.SHADED | DrawModeBit.DEPTH : DrawModeBit.SHADED;

    this._field = layOutGrassField(size, density, bladeHeight);
    this._blades = buildGrassBlades(this._field);
    this._geometry = createGrassBladeGeometry(bladeWidth);
    this._indexCount = this._geometry.indexBuffer.data.length;
    this._bladeWidth = bladeWidth;
    this._uniforms = new UniformGroup({
      uGrassWind: { value: new Float32Array(4), type: 'vec4<f32>' },
      uGrassLayout: {
        value: new Float32Array([
          this._field.bladesPerPatch,
          this._field.bladesPerChunk,
          this._field.chunksPerPatch,
          0,
        ]),
        type: 'vec4<f32>',
      },
    });
    this._shadowState = stateFor3D();
    this._shadowState.culling = false;
    this._shadowState.depthMask = true;
    this._bounds = new Box().set(
      { x: -size / 2 - bladeHeight, y: 0, z: -size / 2 - bladeHeight },
      { x: size / 2 + bladeHeight, y: bladeHeight, z: size / 2 + bladeHeight },
    );
  }

  /**
   * How many blades the field holds
   * @example
   * ```ts
   * console.log(`${grass.bladeCount} blades`);
   * ```
   */
  public get bladeCount(): number {
    return this._field.bladeCount;
  }

  /** @ignore */
  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    const blades = this._blades!;

    this.material.users.add(this);
    renderer.material3d.materialStoreBuffer.register(this.material);

    if (renderer.type === RendererType.WEBGPU) {
      this._gpu = new GrassAdaptorGpu(
        renderer as WebGPURenderer,
        this._field,
        blades,
        this._uniforms,
        this._geometry,
        this._indexCount,
      );
    } else {
      this._gl = new GrassAdaptorGl(renderer as WebGLRenderer, this._field, blades, this._uniforms, this._geometry);
    }
  }

  /** @ignore */
  public update(): void {
    const direction = this.wind.direction;
    const length = Math.hypot(direction[0], direction[2]) || 1;
    const value = this._uniforms.uniforms.uGrassWind as Float32Array;

    value[0] = direction[0] / length;
    value[1] = direction[2] / length;
    value[2] = this.wind.strength;
    value[3] = this.time;
    (this._uniforms.uniforms.uGrassLayout as Float32Array)[3] = this._clampedThinDistance();
    this._uniforms.update();
    this._drawCallCount = 0;
  }

  /** @ignore */
  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE || (this.castShadow && passBit === RenderPassBit.SHADOW);
  }

  /** @ignore */
  public prepare(options: PipeDrawOptions, session: RenderSession): void {
    if (!this._gpu || !this._drawsIn(options.passBit)) return;

    this._gpu.prepare(options, this._fillCull(options, session), session);
  }

  /** @ignore */
  public draw(options: PipeDrawOptions, session: RenderSession): void {
    if (!this._drawsIn(options.passBit)) return;

    const materialSystem = session.renderer.material3d;
    const view3d = session.view3d;
    const shader = (this._shaders[options.passBit] ??= materialSystem.compilePassShader(
      this.material,
      view3d.passByBit[options.passBit],
      view3d,
      this._gpu ? this._gpu.bits : this._gl!.bits,
      { inputs: grassInputs },
    ).shader);
    const state = options.passBit === RenderPassBit.SHADOW ? this._shadowState : this.material.state;

    materialSystem.bindMaterial(shader, this.material);
    this._drawCallCount++;
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = options.cameraData.bindGroup;

    if (this._gpu) this._gpu.draw(options, shader, state);
    else this._gl!.draw(options, this._fillCull(options, session), shader, state);
  }

  /** @ignore */
  public releasePass(passUid: number): void {
    this._gpu?.releasePass(passUid);
  }

  /** @ignore */
  public drawCallCount(): number {
    return this._drawCallCount;
  }

  /** @ignore */
  public onMaterialShaderChanged(): void {
    this.onShaderSettingsChanged();
  }

  /**
   * Empty: grass picks its passes itself, in `hasDraws`
   * @ignore
   */
  public onMaterialPassesChanged(): void {}

  /** @ignore */
  public onShaderSettingsChanged(): void {
    this._shaders = {};
  }

  /** @ignore */
  public renderableCount(passBit: number): number {
    return passBit === RenderPassBit.SHADOW ? 1 : 0;
  }

  /** @ignore */
  public renderableBounds(passBit: number, out: Box): void {
    if (passBit === RenderPassBit.SHADOW) out.union(this._bounds);
  }

  /**
   * Frees the grass's GPU memory and keeps its blades. Only the view calls it, from its own `unload`, since only the
   * view knows to call `init` again
   * @ignore
   */
  public unload(): void {
    this.material.users.remove(this);
    this._shaders = {};
    this._gpu?.destroy();
    this._gl?.destroy();
    this._gpu = null;
    this._gl = null;
    this._geometry.unload();
    this._uniforms.buffer?.unload();
  }

  /**
   * Frees everything the grass holds but its material; call it once its view is destroyed
   * @example
   * ```ts
   * view3d.destroy();
   * grass.destroy();
   * ```
   */
  public destroy(): void {
    if (!this._blades) return;

    this.unload();
    this._geometry.destroy(true);
    this._uniforms.buffer?.destroy();
    this._blades = null;
  }

  /** Shaded passes other than the opaque one, such as the transparent one, draw no grass */
  private _drawsIn(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE || passBit === RenderPassBit.SHADOW;
  }

  /** A shader can't take `Infinity`, so a field that doesn't thin starts thinning further out than any field reaches */
  private _clampedThinDistance(): number {
    return Math.min(Math.max(this.thinDistance, 1e-3), 1e9);
  }

  /**
   * A shadow map measures the draw and thin distances from the view's camera, so grass that doesn't draw casts no
   * shadow. The radius grows with the wind, which moves a blade's tip up to its strongest gust, and with how much the
   * furthest blades widen
   */
  private _fillCull(options: PipeDrawOptions, session: RenderSession): GrassCullInput {
    const cull = this._cull;
    const field = this._field;

    if (options.mode === DrawModeBit.DEPTH) {
      const cameraWorld = session.view3d.camera.worldTransform.elements;

      cull.eyeX = cameraWorld[12];
      cull.eyeY = cameraWorld[13];
      cull.eyeZ = cameraWorld[14];
    } else {
      const eye = options.cameraData.position;

      cull.eyeX = eye.x;
      cull.eyeY = eye.y;
      cull.eyeZ = eye.z;
    }

    const thinDistance = this._clampedThinDistance();
    const widen = Math.max(1, this.drawDistance / (thinDistance * GRASS_COVERAGE));
    const reach =
      field.bladeHeight * (GRASS_LEAN + this.wind.strength * (1 + GRASS_GUST)) + (this._bladeWidth / 2) * widen;
    const across = field.patchSize / 2 + reach;
    const up = field.bladeHeight / 2;

    cull.drawDistance = this.drawDistance;
    cull.thinDistance = thinDistance;
    cull.patchRadius = Math.sqrt(2 * across * across + up * up);

    return cull;
  }
}
