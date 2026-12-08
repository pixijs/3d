/**
 * The meshlet pipe's draws for one pass and camera: one indirect draw per material, or one for every material in a
 * shadow map whose shader doesn't read it. With an index buffer, a material's meshlets that fit draw indexed and the
 * rest draw an instance each; without one, all draw an instance each. Each shader is compiled on first use, per pass,
 * set of bits and material; materials of one kind share a shader, which `bindMaterial` switches
 */

import { RenderPassBit, stateFor3D } from '@pixi/3d';
import type { BaseMaterial3D, PipeDraw, RenderSession, ShaderBit } from '@pixi/3d';
import { Geometry } from 'pixi.js';
import type { BindGroup, Buffer, GpuEncoderSystem, Shader, State, WebGPURenderer } from 'pixi.js';

import { OVERFLOW_OFFSET, SPLIT_WORDS } from './indexShader';
import { meshletBits, meshletIndexedBits } from './meshletBits';
import type { MeshletCullState } from './MeshletCullState';

/** Bytes of one `drawIndirect`'s four numbers */
const DRAW_ARGS_BYTES = 16;
/** Bytes of one material's split args */
const SPLIT_BYTES = SPLIT_WORDS * 4;
/** The material's bind group; the engine's `MATERIAL_GROUP` is internal (ENGINE-LOG.md, entry 7) */
const MATERIAL_GROUP = 3;

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GpuEncoderSystem['drawIndirect']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  indirectBuffer: null!,
  indirectOffset: 0,
};

/** What a pass draws with, besides the camera's cull */
export interface PassDraws {
  materials: readonly BaseMaterial3D[];
  /** Draws a shadow map takes: 1 or one per material */
  shadowDraws: number;
  /** What the forward pass's instance draw compiles with */
  bits: readonly ShaderBit[];
  /** What the shadow map's instance draw compiles with */
  shadowBits: readonly ShaderBit[];
  /** Whether the forward pass draws an instance per meshlet, even with an index buffer */
  pullAll: boolean;
  /** Whether a camera can see more meshlets than its index buffer holds */
  canOverflow: boolean;
}

export class MeshletDraws {
  /** Front faces only, as the engine's shadow pass draws a mesh; it keeps that state to itself (ENGINE-LOG.md, entry 26) */
  public readonly shadowState = stateFor3D();
  /** Draws encoded since `drawCount` was last zeroed */
  public drawCount = 0;

  /**
   * What the instance draw passes as its geometry: the vertex stage reads everything from storage. It carries one
   * unread attribute, as pixi keys a geometry with none like a shader with none (ENGINE-LOG.md, entry 8)
   */
  private readonly _emptyGeometry = new Geometry({
    attributes: { aMeshletUnread: { buffer: new Uint32Array(1), format: 'uint32' } },
  });
  private readonly _shaders: Record<number, Map<readonly ShaderBit[], Map<BaseMaterial3D, Shader>>> = {
    [RenderPassBit.OPAQUE]: new Map(),
    [RenderPassBit.SHADOW]: new Map(),
  };

  /** Encodes the pass's draws from the camera's cull */
  public encode(
    renderer: WebGPURenderer,
    draw: PipeDraw,
    session: RenderSession,
    cull: MeshletCullState,
    pass: PassDraws,
  ): void {
    const shadow = draw.passBit === RenderPassBit.SHADOW;
    const count = shadow ? pass.shadowDraws : pass.materials.length;
    const bits = shadow ? pass.shadowBits : pass.bits;
    const splits = cull.splits;
    const indexed = splits !== null && (shadow || !pass.pullAll);
    const instanced = !indexed || pass.canOverflow;

    for (let d = 0; d < count; d++) {
      const material = pass.materials[d];
      const state = shadow ? this.shadowState : material.state;

      if (indexed) {
        const shader = this._shader(renderer, material, draw.passBit, session, meshletIndexedBits);

        this._encode(renderer, draw, session, material, shader, cull.indexGeometry!, cull.indexBindGroup!, state);
        this._drawIndirect(renderer, splits, d * SPLIT_BYTES);
      }
      if (instanced) {
        const shader = this._shader(renderer, material, draw.passBit, session, bits);

        this._encode(renderer, draw, session, material, shader, this._emptyGeometry, cull.bindGroup, state);
        if (splits) this._drawIndirect(renderer, splits, d * SPLIT_BYTES + OVERFLOW_OFFSET);
        else this._drawIndirect(renderer, cull.drawArgs, d * DRAW_ARGS_BYTES);
      }
    }
  }

  /** 1 if no material's shadow shader binds the material group, so depth alone tells them apart, else one each */
  public shadowDrawCount(
    renderer: WebGPURenderer,
    session: RenderSession,
    materials: readonly BaseMaterial3D[],
  ): number {
    for (const material of materials) {
      if (this._shader(renderer, material, RenderPassBit.SHADOW, session, meshletBits).groups[MATERIAL_GROUP]) {
        return materials.length;
      }
    }

    return 1;
  }

  /** Whether every draw of the pass shows counter-clockwise front faces only, so the expand may drop the rest first */
  public frontOnly(shadow: boolean, materials: readonly BaseMaterial3D[]): boolean {
    if (shadow) return frontOnly(this.shadowState);
    for (let m = 0; m < materials.length; m++) if (!frontOnly(materials[m].state)) return false;

    return true;
  }

  /** Forgets every shader, so the next draw compiles them again */
  public clearShaders(): void {
    this._shaders[RenderPassBit.OPAQUE].clear();
    this._shaders[RenderPassBit.SHADOW].clear();
  }

  private _shader(
    renderer: WebGPURenderer,
    material: BaseMaterial3D,
    passBit: number,
    session: RenderSession,
    bits: readonly ShaderBit[],
  ): Shader {
    const byBits = this._shaders[passBit];
    let shaders = byBits.get(bits);

    if (!shaders) byBits.set(bits, (shaders = new Map()));

    let shader = shaders.get(material);

    if (!shader) {
      shader = renderer.material3d.compileMaterialShader(material, passBit, session, bits);
      shaders.set(material, shader);
    }

    return shader;
  }

  /** Binds the material and fills the draw's options but for its args */
  private _encode(
    renderer: WebGPURenderer,
    draw: PipeDraw,
    session: RenderSession,
    material: BaseMaterial3D,
    shader: Shader,
    geometry: Geometry,
    group: BindGroup,
    state: State,
  ): void {
    renderer.material3d.bindMaterial(shader, material);
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    shader.groups[2] = group;
    drawOptions.geometry = geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
  }

  /** Draws with the options `_encode` filled and the args at `offset` in `args`, then empties the options */
  private _drawIndirect(renderer: WebGPURenderer, args: Buffer, offset: number): void {
    drawOptions.indirectBuffer = renderer.buffer.getGPUBuffer(args);
    drawOptions.indirectOffset = offset;
    renderer.encoder.drawIndirect(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;
    this.drawCount++;
  }
}

function frontOnly(state: State): boolean {
  return state.culling && !state.clockwiseFrontFace;
}
