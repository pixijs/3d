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
import type { GpuEncoderSystem, Shader, State, WebGPURenderer } from 'pixi.js';

import { OVERFLOW_OFFSET, SPLIT_WORDS } from './indexShader';
import { compileMeshletDepthShader, meshletBits } from './meshletBits';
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
  /** Position-only shaders for single-draw opaque shadow maps: `[instanced, indexed]` */
  private readonly _depthShaders: [Shader | null, Shader | null] = [null, null];
  /** One user per material, since a user hears one material at a time */
  private readonly _users = new Map<BaseMaterial3D, MaterialUser>();

  /** Encodes the pass's draws from its cull, grouping indexed draws before overflow draws to cut pipeline swaps */
  public encode(
    renderer: WebGPURenderer,
    options: PipeDrawOptions,
    session: RenderSession,
    cull: MeshletCullState,
    pass: PassDraws,
  ): void {
    const shadow = options.passBit === RenderPassBit.SHADOW;
    const passState = session.view3d.passByBit[options.passBit].descriptor?.state;
    const count = shadow ? this._shadowDraws : pass.materials.length;
    const splits = cull.splits;
    const colors = pass.colors && !shadow;
    const depthOnly = shadow && count === 1;

    // Two passes over the materials: all indexed draws first, then any overflow/instanced draws.
    for (let stage = 0; stage < 2; stage++) {
      const indexed = stage === 0;

      if (indexed ? !splits : splits && !pass.canOverflow) continue;

      const geometry = indexed ? cull.indexGeometry! : this._emptyGeometry;
      const args = splits ?? cull.drawArgs;
      const indirectBuffer = renderer.buffer.getGPUBuffer(args);
      const stride = splits ? SPLIT_BYTES : DRAW_ARGS_BYTES;
      const base = !indexed && splits ? OVERFLOW_OFFSET : 0;

      for (let d = 0; d < count; d++) {
        const material = pass.materials[d];
        const uvs = pass.uvs[d] && !depthOnly;
        const shader = depthOnly
          ? (this._depthShaders[indexed ? 1 : 0] ??= compileMeshletDepthShader(renderer, indexed))
          : this._shader(material, options.passBit, session, meshletBits(indexed, uvs, colors), uvs).shader;

        if (!depthOnly) renderer.material3d.bindMaterial(shader, material);
        shader.groups[0] = session.globalBindGroup;
        shader.groups[1] = options.cameraData.bindGroup;
        shader.groups[2] = uvs ? cull.uvBindGroup : cull.bindGroup;
        drawOptions.geometry = geometry;
        drawOptions.shader = shader;
        drawOptions.state = passState ?? material.state;
        drawOptions.indirectBuffer = indirectBuffer;
        drawOptions.indirectOffset = d * stride + base;
        renderer.encoder.drawIndirect(drawOptions);
        this.drawCount++;
      }
    }
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;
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
    this._depthShaders[0]?.destroy();
    this._depthShaders[1]?.destroy();
    this._depthShaders[0] = this._depthShaders[1] = null;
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
}

function frontOnly(state: State): boolean {
  return state.culling && !state.clockwiseFrontFace;
}

function leaveMaterial(user: MaterialUser, material: BaseMaterial3D): void {
  material.users.remove(user);
}
