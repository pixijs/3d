/**
 * The meshlet pipe's draws for one pass and camera: one indirect draw per material, or one for every material in a
 * shadow map whose shader doesn't read it. With an index buffer, a material's clusters that fit draw indexed and the
 * rest draw an instance each; without one, all draw an instance each. Each shader is compiled on first use, per pass,
 * set of bits and material; materials of one kind share a shader, which `bindMaterial` switches. Each material hears
 * of the draws through a `MaterialUser` of its own, which drops the shaders when the material's shader changes
 */

import { RenderPassBit } from '@pixi/3d';
import type {
  BaseMaterial3D,
  MaterialShaderInputs,
  MaterialUser,
  PipeDrawOptions,
  RenderSession,
  ShaderBit,
} from '@pixi/3d';
import { Geometry } from 'pixi.js';
import type { BindGroup, Buffer, GpuEncoderSystem, State, WebGPURenderer } from 'pixi.js';

import { OVERFLOW_OFFSET, SPLIT_WORDS } from './indexShader';
import { meshletBits } from './meshletBits';
import type { MeshletCullState } from './MeshletCullState';

/** Bytes of one `drawIndirect`'s four numbers */
const DRAW_ARGS_BYTES = 16;
/** Bytes of one material's split args */
const SPLIT_BYTES = SPLIT_WORDS * 4;

/** What a draw whose fetch reads UVs tells the material: the fetch sets `uv`, so a normal map can be read */
const UV_INPUTS: MaterialShaderInputs = { pipeUv: true };

/** A shader `compilePassShader` made, and whether it reads the material */
type PassShader = ReturnType<WebGPURenderer['material3d']['compilePassShader']>;

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GpuEncoderSystem['drawIndirect']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  indirectBuffer: null!,
  indirectOffset: 0,
};

/** What a pass draws with, besides its cull */
export interface PassDraws {
  materials: readonly BaseMaterial3D[];
  /** Whether each material's meshes carry UVs for its shader to read */
  uvs: readonly boolean[];
  /** Whether the forward pass shows each cluster in its own colour */
  colors: boolean;
  /** Whether a camera can see more clusters than its index buffer holds */
  canOverflow: boolean;
}

export class MeshletDraws {
  /** Draws encoded since `drawCount` was last zeroed */
  public drawCount = 0;

  /**
   * What the instance draw passes as its geometry: the vertex stage reads everything from storage. It carries one
   * unread attribute, as pixi keys a geometry with none like a shader with none (ENGINE-LOG.md, entry 8)
   */
  private readonly _emptyGeometry = new Geometry({
    attributes: { aMeshletUnread: { buffer: new Uint32Array(1), format: 'uint32' } },
  });
  private readonly _shaders: Record<number, Map<readonly ShaderBit[], Map<BaseMaterial3D, PassShader>>> = {
    [RenderPassBit.OPAQUE]: new Map(),
    [RenderPassBit.SHADOW]: new Map(),
  };
  /** Draws a shadow map takes, 1 or one per material; 0 until `shadowDrawCount` counts them */
  private _shadowDraws = 0;
  /** One user per material, since a user hears one material at a time */
  private readonly _users = new Map<BaseMaterial3D, MaterialUser>();

  /** Encodes the pass's draws from its cull */
  public encode(
    renderer: WebGPURenderer,
    options: PipeDrawOptions,
    session: RenderSession,
    cull: MeshletCullState,
    pass: PassDraws,
  ): void {
    const shadow = options.passBit === RenderPassBit.SHADOW;
    // A shadow map draws with its pass's state, which keeps the faces the light sees; a colour pass keeps none.
    const passState = session.view3d.passByBit[options.passBit].descriptor?.state;
    const count = shadow ? this._shadowDraws : pass.materials.length;
    const splits = cull.splits;
    const colors = pass.colors && !shadow;

    for (let d = 0; d < count; d++) {
      const material = pass.materials[d];
      const state = passState ?? material.state;
      // A shadow map that draws every material at once reads none of them, so it reads no UVs either.
      const uvs = pass.uvs[d] && !(shadow && count === 1);
      const group = uvs ? cull.uvBindGroup : cull.bindGroup;

      if (splits) {
        const shader = this._shader(material, options.passBit, session, meshletBits(true, uvs, colors), uvs).shader;

        this._encode(renderer, options, session, material, shader, cull.indexGeometry!, group, state);
        this._drawIndirect(renderer, splits, d * SPLIT_BYTES);
      }
      if (!splits || pass.canOverflow) {
        const shader = this._shader(material, options.passBit, session, meshletBits(false, uvs, colors), uvs).shader;

        this._encode(renderer, options, session, material, shader, this._emptyGeometry, group, state);
        if (splits) this._drawIndirect(renderer, splits, d * SPLIT_BYTES + OVERFLOW_OFFSET);
        else this._drawIndirect(renderer, cull.drawArgs, d * DRAW_ARGS_BYTES);
      }
    }
  }

  /**
   * 1 if no material's shadow shader reads its material, so depth alone tells them apart, else one each; counted once
   * after the shaders or the materials change
   */
  public shadowDrawCount(session: RenderSession, materials: readonly BaseMaterial3D[]): number {
    if (this._shadowDraws > 0) return this._shadowDraws;
    this._shadowDraws = 1;
    for (const material of materials) {
      if (
        this._shader(material, RenderPassBit.SHADOW, session, meshletBits(false, false, false), false).bindsMaterial
      ) {
        this._shadowDraws = materials.length;
      }
    }

    return this._shadowDraws;
  }

  /** Whether every draw of the pass shows counter-clockwise front faces only, so the expand may drop the rest first */
  public frontOnly(passBit: number, session: RenderSession, materials: readonly BaseMaterial3D[]): boolean {
    const passState = session.view3d.passByBit[passBit].descriptor?.state;

    if (passState) return frontOnly(passState);
    for (let m = 0; m < materials.length; m++) if (!frontOnly(materials[m].state)) return false;

    return true;
  }

  /** Forgets every shader, so the next draw compiles them again */
  public clearShaders(): void {
    this._shaders[RenderPassBit.OPAQUE].clear();
    this._shaders[RenderPassBit.SHADOW].clear();
    this._shadowDraws = 0;
  }

  /**
   * Joins the `users` of each material the pipe draws and leaves the ones it no longer does, and gives each new one
   * its row in the material store before the frame uploads it
   */
  public followMaterials(renderer: WebGPURenderer, materials: readonly BaseMaterial3D[]): void {
    const users = this._users;

    this._shadowDraws = 0;
    users.forEach((user, material) => {
      if (materials.includes(material)) return;
      material.users.remove(user);
      users.delete(material);
    });
    for (const material of materials) {
      if (users.has(material)) continue;

      const user: MaterialUser = {
        onMaterialShaderChanged: () => this.clearShaders(),
        // The pipe picks its passes itself, so a material's `disablePass` doesn't move its stones.
        onMaterialPassesChanged: () => {},
      };

      material.users.add(user);
      users.set(material, user);
      renderer.material3d.materialStoreBuffer.register(material);
    }
  }

  /** Leaves every material's `users`, as the pipe unloads */
  public leaveMaterials(): void {
    this._users.forEach(leaveMaterial);
    this._users.clear();
  }

  private _shader(
    material: BaseMaterial3D,
    passBit: number,
    session: RenderSession,
    bits: readonly ShaderBit[],
    uvs: boolean,
  ): PassShader {
    const byBits = this._shaders[passBit];
    let shaders = byBits.get(bits);

    if (!shaders) byBits.set(bits, (shaders = new Map()));

    let shader = shaders.get(material);

    if (!shader) {
      const view3d = session.view3d;

      shader = session.renderer.material3d.compilePassShader(material, view3d.passByBit[passBit], view3d, bits, {
        inputs: uvs ? UV_INPUTS : undefined,
      });
      shaders.set(material, shader);
    }

    return shader;
  }

  /** Binds the material and fills the draw's options but for its args */
  private _encode(
    renderer: WebGPURenderer,
    options: PipeDrawOptions,
    session: RenderSession,
    material: BaseMaterial3D,
    shader: PassShader['shader'],
    geometry: Geometry,
    group: BindGroup,
    state: State,
  ): void {
    renderer.material3d.bindMaterial(shader, material);
    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = options.cameraData.bindGroup;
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

function leaveMaterial(user: MaterialUser, material: BaseMaterial3D): void {
  material.users.remove(user);
}
