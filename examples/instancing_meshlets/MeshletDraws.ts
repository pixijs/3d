/**
 * The meshlet pipe's draws for one pass and camera: one indirect draw per material, or one for every material in a
 * shadow map whose shader doesn't read it. With an index buffer, a material's clusters that fit draw indexed and the
 * rest draw an instance each; without one, all draw an instance each. Each shader is compiled on first use, per pass,
 * set of bits and material; materials of one kind share a shader, which `bindMaterial` switches. Each material hears
 * of the draws through a `MaterialUser` of its own, which drops the shaders when the material's shader changes
 *
 * A pass's draws are the same from frame to frame: the counts they draw are in buffers the cull fills. So in a pass
 * that says it is `cacheable` they are recorded once, as a pixi render bundle, and replayed with one call until
 * something they bind changes. A scene of 230 materials then costs a frame one call a pass, not 230 draws.
 */

import { MATERIAL_GROUP, RenderPassBit } from '@pixi/3d';
import type {
  BaseMaterial3D,
  MaterialShaderInputs,
  MaterialUser,
  PipeDrawOptions,
  RenderSession,
  ShaderBit,
} from '@pixi/3d';
import { Geometry } from 'pixi.js';
import type { BindGroup, GpuEncoderSystem, RenderBundle, Shader, WebGPURenderer } from 'pixi.js';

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

/** A pass's draws as pixi recorded them, with what they were recorded from: when any of it changes they are recorded again */
export interface RecordedDraws {
  bundle: RenderBundle;
  /** `MeshletDraws`'s count of changes to the shaders, the materials and what they bind, when it was recorded */
  epoch: number;
  global: BindGroup;
  camera: BindGroup;
  /** Which draws it holds: bit 0 for the clusters' colours, bit 1 for the overflow draws, then how many a stage */
  kinds: number;
  draws: number;
  /** Pixi's GC clock when it was recorded */
  at: number;
}

/** A material as the forward pass last drew it: what `watch` compares it with */
interface WatchedMaterial {
  shader: Shader;
  /** The group it bound, or null if its shader reads no material */
  group: GPUBindGroup | null;
  state: number;
  blendMode: string;
}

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
  /** Steps when a recorded pass no longer holds the draws the pipe would encode now */
  private _epoch = 0;
  /** One per material, in draw order, once the forward pass has drawn it */
  private readonly _watched: WatchedMaterial[] = [];

  /**
   * Draws the pass from its cull: replays its recorded draws, after recording them if the pass has none or they are
   * out of date. A pass that isn't `cacheable` encodes them each frame
   */
  public encode(
    renderer: WebGPURenderer,
    options: PipeDrawOptions,
    session: RenderSession,
    cull: MeshletCullState,
    pass: PassDraws,
  ): void {
    if (!options.cacheable) {
      this._encodeDraws(renderer, options, session, cull, pass);

      return;
    }

    const encoder = renderer.encoder;
    const gc = renderer.gc;
    const global = session.globalBindGroup;
    const camera = options.cameraData.bindGroup;
    const slot = options.phase === 'late' ? 1 : 0;
    const stageDraws = options.passBit === RenderPassBit.SHADOW ? this._shadowDraws : pass.materials.length;
    const kinds = (pass.colors ? 1 : 0) | (pass.canOverflow ? 2 : 0) | (stageDraws << 2);
    let recorded = cull.recorded[slot];

    // A replay binds nothing for pixi's GC to see, so recording again well inside its limit keeps what is bound alive.
    if (
      !recorded ||
      recorded.epoch !== this._epoch ||
      recorded.kinds !== kinds ||
      recorded.global !== global ||
      recorded.camera !== camera ||
      gc.now - recorded.at > gc.maxUnusedTime / 4 ||
      !encoder.isBundleValid(recorded.bundle)
    ) {
      const before = this.drawCount;

      encoder.beginBundle(`meshlets pass ${options.passUid}`);
      this._encodeDraws(renderer, options, session, cull, pass);
      recorded = cull.recorded[slot] = {
        bundle: encoder.endBundle(),
        epoch: this._epoch,
        global,
        camera,
        kinds,
        draws: this.drawCount - before,
        at: gc.now,
      };
    } else {
      this.drawCount += recorded.draws;
    }
    encoder.executeBundle(recorded.bundle);
  }

  /**
   * Looks for what no one tells the pipe: a material whose texture was swapped or resized, so that it binds another
   * group, or whose state changed. Either records every pass again. Call it once a frame, before any pass draws
   */
  public watch(renderer: WebGPURenderer, materials: readonly BaseMaterial3D[]): void {
    const watched = this._watched;

    for (let d = 0; d < watched.length; d++) {
      const seen = watched[d];
      const material = materials[d];
      const state = material.state;
      let same = seen.state === state.data && seen.blendMode === state.blendMode;

      if (same && seen.group) {
        renderer.material3d.bindMaterial(seen.shader, material);
        same = boundGroup(renderer, seen.shader) === seen.group;
      }
      if (same) continue;
      this.forgetRecorded();

      return;
    }
  }

  /** Makes every pass record its draws again, as after something they bind was made again */
  public forgetRecorded(): void {
    this._epoch++;
    this._watched.length = 0;
  }

  /** Encodes the pass's draws, grouping indexed draws before overflow draws to cut pipeline swaps */
  private _encodeDraws(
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
        if (!shadow && indexed === !!splits) this._watched[d] = watchedMaterial(renderer, shader, material);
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

  /** Forgets every shader, so the next draw compiles them again */
  public clearShaders(): void {
    this.forgetRecorded();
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

    this.forgetRecorded();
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

/** What the forward pass just drew the material with */
function watchedMaterial(renderer: WebGPURenderer, shader: Shader, material: BaseMaterial3D): WatchedMaterial {
  return {
    shader,
    group: boundGroup(renderer, shader),
    state: material.state.data,
    blendMode: material.state.blendMode,
  };
}

/* unused-internal-disable -- no public API names the group a material binds at, or tells a pipe that it changed */
/** The GPU bind group `bindMaterial` last gave the shader, or null for a shader that reads no material */
function boundGroup(renderer: WebGPURenderer, shader: Shader): GPUBindGroup | null {
  const group = shader.groups[MATERIAL_GROUP];

  return group ? renderer.bindGroup.getBindGroup(group, shader.gpuProgram, MATERIAL_GROUP) : null;
}
/* unused-internal-enable */

function leaveMaterial(user: MaterialUser, material: BaseMaterial3D): void {
  material.users.remove(user);
}
