import type { ShaderGroups, WebGLRenderer } from 'pixi.js';
import { ExtensionType, Shader } from 'pixi.js';

import type { BaseMaterial3D } from '../../../materials/BaseMaterial3D';
import {
  getMaterialLayout,
  validateMaterialStruct,
  validateMaterialTextureSlots,
} from '../../../materials/utils/validateMaterialTextureSlots';
import type { View3D } from '../../../scene/View3D';
import { MATERIAL_GROUP } from '../../batcher/batchConstants';
import type { InstanceDataLayout } from '../../batcher/instanceDataLayout';
import type { Mesh3DBatch } from '../../batcher/Mesh3DBatch';
import { MeshPassCache } from '../../batcher/Mesh3DData';
import type { Mesh3DData } from '../../batcher/Mesh3DData';
import { meshShaderInputs } from '../../MeshPipeBase';
import { addPassMaterialBits } from '../../render-graph/sceneOutputs';
import { RenderPassBit } from '../../render-passes/RenderPass';
import type { RenderPass } from '../../render-passes/RenderPass';
import type { RenderSession } from '../../render-passes/RenderSession';
import { assertBindGroups, assertBitIdentity } from '../../shader/bitRegistry';
import { alphaOpaqueBit } from '../../shader/bits/alphaOpaqueBit';
import { anisotropyTangentVariant } from '../../shader/bits/anisotropyBit';
import { cameraBit } from '../../shader/bits/cameraBit';
import { displayColorSpaceBit, selectColorSpaceBit } from '../../shader/bits/colorSpaceBits';
import { decodeToLinearBit } from '../../shader/bits/decodeToLinearBit';
import { doubleSidedNormalBit } from '../../shader/bits/doubleSidedNormalBit';
import { flatShadingBit } from '../../shader/bits/flatShadingBit';
import { instanceFetchMaterialBitGl } from '../../shader/bits/instanceFetchBitGl';
import { firstBitReadingMaterial } from '../../shader/bits/materialBindingsBit';
import { getMeshBillboardBit } from '../../shader/bits/meshBillboardBits';
import { normalBit } from '../../shader/bits/normalBit';
import { normalMappingBit } from '../../shader/bits/normalMappingBit';
import { noShadowBit } from '../../shader/bits/noShadowBit';
import { tangentNormalMappingBit } from '../../shader/bits/tangentNormalMappingBit';
import { srgbEncodeBit } from '../../shader/bits/tonemapping/srgbEncodeBit';
import { getUvsBit } from '../../shader/bits/uvsBit';
import { vertexColorBit } from '../../shader/bits/vertexColorBit';
import { readsInstanceData } from '../../shader/codegen/instanceAccess';
import { materialStructPackPlugin } from '../../shader/codegen/materialStructPackPlugin';
import { declaredOverrides } from '../../shader/collectOverrideDefs';
import type { MaterialShaderInputs } from '../../shader/MaterialShaderInputs';
import { PipeShaderCache } from '../../shader/PipeShaderCache';
import { isBitInLevel } from '../../shader/ShaderBit';
import type { ShaderBit } from '../../shader/ShaderBit';
import type { ShaderBitTemplate } from '../../shader/ShaderBitTemplate';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';
import { ShaderDescriptor } from '../../shader/ShaderDescriptor';
import { NORMAL_MAP } from '../../textures/DefaultTextures';
import { shadowBitsGl } from '../bits/shadowBitGl';
import { compileGlslSource } from '../codegen/compileGlslSource';
import type { CompileGlslSourceOptions } from '../codegen/compileGlslSource';
import { materialTextureAccessPluginGl } from '../codegen/materialTextureAccessPluginGl';
import { Mesh3DBatcherGl } from '../Mesh3DBatcherGl';
import { globalBitGl } from './globalBitGl';
import { meshPipeBitsGl, meshPipeTrailingBitsGl } from './meshPipeBitGl';
import { packGlBatchKey } from './packGlBatchKey';
import { createTexturesPluginGl } from './texturesPluginGl';

const scratchDescriptor = new ShaderDescriptor({});

/** WebGL compiles materials only in the merged form, since a direct form's uniform block rebinds per draw */
const MATERIAL_PLUGINS: ShaderCompilerPlugin[] = [
  materialStructPackPlugin,
  materialTextureAccessPluginGl,
  createTexturesPluginGl(),
];

/**
 * `{{source}}` takes a pipe's vertex stage, as `{{vertexSource}}` does in the WGSL template in `MaterialSystemGpu`;
 * `meshPipeVertexBitGl` fills it for meshes, and a template with a vertex stage of its own leaves the hole out
 */
const glVertexTemplate = `#version 300 es

{{header}}
{{textureGetters}}

{{source}}`;

/**
 * Mirrors the WGSL template in `MaterialSystemGpu`, premultiplying the output for pixi's `'normal'` blend. The
 * `inputExposure` it calls comes from the colour-space bit `_passShaderDescriptor` always adds.
 */
const glFragmentTemplate = `#version 300 es

{{header}}

{{textureGetters}}

void main() {
  {{declareOutputs}}
  vec3 normal = normalize(vNormal);
  vec3 albedo = vec3(1.0);
  vec3 finalColor;
  float alpha = 1.0;

  {{storeAccess}}

  {{material}}

  finalColor = albedo;

  {{lighting}}

  finalColor *= inputExposure(uExposure, uDisplayExposure);

  {{end}}

  outputs.color = vec4(finalColor * alpha, alpha);

  {{writeOutputs}}
}`;

const layoutBit: ShaderBit = {
  name: 'layout',
  outputs: {
    color: 'vec4<f32>',
  },
  interStage: {
    vNormal: 'vec3<f32>',
    vUV: 'vec2<f32>',
    vPosition: 'vec3<f32>',
    vMaterialIndex: 'u32',
  },
};

/**
 * Stands in for `instanceFetchMaterialBitGl` in a shader a pipe compiles for a material, which has no mesh row to
 * read the material's row from; `compileMaterialShader` sets the plain uniform before each draw, as
 * `Mesh3DBatcherGl` sets `uInstanceBase`
 */
const materialRowBitGl: ShaderBit = {
  name: 'materialRowGl',
  gl: {
    vertex: {
      header: 'uniform int uMaterialRow;',
      input: 'vMaterialIndex = uint(uMaterialRow);',
    },
  },
};

const template: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera', 'pipe', 'batch'],
  gl: {
    vertex: glVertexTemplate,
    fragment: glFragmentTemplate,
  },
};

/**
 * The 3D shader compiler of a WebGL renderer, reached as `renderer.material3d`
 *
 * The WebGL twin of {@link MaterialSystemGpu}, with the same two public methods.
 * @category rendering
 * @advanced
 */
export class MaterialSystemGl {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGLSystem],
    name: 'material3d',
  } as const;

  /** @internal */
  public batcher = new Mesh3DBatcherGl();

  private _destroyed = false;

  /** @internal */
  public _shaderCache = new Map<string, { shader: Shader; bindsMaterial: boolean }>();
  private readonly _pipeShaders = new PipeShaderCache();

  /** @internal */
  public computeBatchKey(item: Mesh3DData, bit: number): number {
    const cache = item._passCache[bit];

    return packGlBatchKey(cache.shader.uid, cache.state, cache.topology);
  }

  /**
   * Compiles a shader that draws in a {@link View3D}, from a template and bits of your own, as
   * {@link MaterialSystemGpu#compileViewShader} describes
   * @param bits - The shader's bits, in the order their code fills the template's slots
   * @param template - The shader's entry points and bind groups
   * @returns The compiled shader, with no bind group set
   */
  public compileViewShader(bits: ShaderBit[], template: ShaderBitTemplate): Shader {
    const gl = compileGlslSource({
      bits: [globalBitGl, cameraBit, ...bits],
      template,
      useLocations: false,
    });
    assertBindGroups(gl.bits, template);
    return Shader.from({ gl, groups: {}, groupMap: gl.groupMap });
  }

  /**
   * Compiles the shader that draws a material in one pass, with a vertex stage of your own, as
   * {@link MaterialSystemGpu#compileMaterialShader} describes
   * @param material - The material to draw
   * @param passBit - The pass's bit, as {@link PipeDraw#passBit} gives it
   * @param session - The frame being drawn
   * @param bits - The pipe's bits: its vertex stage and what that stage reads
   * @param inputs - The attributes the pipe's geometry carries and how it draws; none when left out
   * @returns The shader, with the material's bind group set
   */
  public compileMaterialShader(
    material: BaseMaterial3D,
    passBit: number,
    session: RenderSession,
    bits: readonly ShaderBit[],
    inputs?: MaterialShaderInputs,
  ): Shader {
    const view3d = session.view3d;
    const renderer = session.renderer as WebGLRenderer;
    let entry = this._pipeShaders.get(material, passBit, bits, inputs, view3d);

    if (!entry) {
      const pass = view3d.passByBit[passBit];
      const ownDescriptor = material._passes[passBit]?.shaderDescriptor || pass.descriptor?.shaderDescriptor;
      const descriptor = ownDescriptor?.template
        ? ownDescriptor
        : this._passShaderDescriptor(material, pass, view3d, materialRowBitGl, ownDescriptor, inputs);
      const store = renderer.renderPipes.view3d.materialStoreBuffer;

      store.register(material);
      store.update();
      session.globalBindGroup.setResource(store.texture.source, 'uMaterialStorage');
      entry = this._pipeShaders.set(
        material,
        passBit,
        bits,
        inputs,
        view3d,
        this.compileShader(bits, descriptor, material),
      );
    }

    const shader = entry.shader;

    if (entry.bindsMaterial) {
      const shaderSys = renderer.shader;

      shader.groups[MATERIAL_GROUP] = material._getMergedBindGroup();
      shaderSys.bind(shader, true);

      const location = shaderSys._getProgramData(shaderSys._activeProgram).uniformData.uMaterialRow?.location;
      if (location !== undefined) renderer.gl.uniform1i(location, material._materialIndex);
    }

    return shader;
  }

  /** @internal */
  public compileIsolatedShader(bits: ShaderBit[], template: ShaderBitTemplate, groups: ShaderGroups): Shader {
    const gl = compileGlslSource({ bits, template, useLocations: false });
    return Shader.from({ gl, groups, groupMap: gl.groupMap });
  }

  /**
   * Lists the pipe's bits first, which bring its stores and its vertex stage, and its trailing bits last, after the
   * descriptor's, as the mesh pipe's position, morph and skinning bits need. Every bit added here joins the cache
   * key. A shader whose bits read the material gets its layout bit. The bit's name joins the key, so the material
   * is checked only when the shader compiles
   * @internal
   */
  public compileShader(
    pipeBits: readonly ShaderBit[],
    descriptor: ShaderDescriptor,
    material: BaseMaterial3D,
    pipeTrailingBits?: readonly ShaderBit[],
    instanceLayout?: InstanceDataLayout,
    glslOptions: CompileGlslSourceOptions = { useLocations: false },
  ): { shader: Shader; bindsMaterial: boolean } {
    const finalBits: ShaderBit[] = [...pipeBits];
    let key = '';
    for (let i = 0; i < pipeBits.length; i++) {
      assertBitIdentity(pipeBits[i]);
      key += `${pipeBits[i].name}|`;
    }
    if (descriptor.includeGlobal ?? true) {
      finalBits.push(globalBitGl);
      key += `${globalBitGl.name}|`;
    }
    if (descriptor.includeCamera ?? true) {
      finalBits.push(cameraBit);
      key += `${cameraBit.name}|`;
    }

    const bits = descriptor.bitsGl;
    const materialLayoutBit = material._materialLayoutBit;
    const readingBit = firstBitReadingMaterial(bits);
    const readsMaterial = readingBit >= 0;
    for (let i = 0; i < bits.length; i++) {
      if (i === readingBit) finalBits.push(materialLayoutBit);
      finalBits.push(bits[i]);
    }
    key += descriptor.keyGl;

    if (pipeTrailingBits) {
      for (let i = 0; i < pipeTrailingBits.length; i++) {
        assertBitIdentity(pipeTrailingBits[i]);
        finalBits.push(pipeTrailingBits[i]);
        key += `|${pipeTrailingBits[i].name}`;
      }
    }

    if (instanceLayout && readsInstanceData(finalBits)) key += `|inst:${instanceLayout.key}`;

    if (readsMaterial) key += `|${materialLayoutBit.name}`;

    let entry = this._shaderCache.get(key);

    if (!entry) {
      const gl = compileGlslSource({
        bits: finalBits,
        template: descriptor.template!,
        extraPlugins: readsMaterial ? MATERIAL_PLUGINS : undefined,
        instanceLayout,
        ...glslOptions,
        overrides: descriptor.overrides,
        outputLocations: descriptor.outputLocations,
      });

      assertBindGroups(gl.bits, descriptor.template!);

      if (readsMaterial) {
        const layout = getMaterialLayout(gl.bits);
        validateMaterialTextureSlots(layout, material);
        validateMaterialStruct(layout, material);
      }

      const shader = Shader.from({
        gl,
        groups: {},
        overrides: descriptor.overrides,
        groupMap: gl.groupMap,
      });
      entry = { shader, bindsMaterial: readsMaterial };
      this._shaderCache.set(key, entry);
    }

    return entry;
  }

  /**
   * Writes the mesh's shader, state and topology for `pass` into its pass entry, in place, since
   * other code holds the entry
   * @internal
   */
  public ensurePassShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass, view3d: View3D): void {
    const bit = pass.bit;
    const material = mesh.material;
    const materialEntry = material._passes[bit];
    const ownDescriptor =
      (materialEntry && materialEntry.shaderDescriptor) || (pass.descriptor && pass.descriptor.shaderDescriptor);
    const level = pass.level;
    const drawsAsPass = !!level || !!ownDescriptor;

    if (!drawsAsPass && bit !== (material._passBit & RenderPassBit.MATERIAL_PASS_MASK)) return;

    const passEntry = drawsAsPass ? pass.descriptor : undefined;
    const state = (materialEntry && materialEntry.state) || (passEntry && passEntry.state) || material.state;
    const topology =
      (materialEntry && materialEntry.topology) ||
      (passEntry && passEntry.topology) ||
      material.topology ||
      mesh.geometry.topology;
    const viewShaderVersion = view3d._shaderVersion;
    const cache = mesh._passCache[bit];

    if (cache && !cache.isStaleFor(mesh, viewShaderVersion)) {
      cache.state = state;
      cache.topology = topology;

      return;
    }

    if (ownDescriptor && !level && !ownDescriptor.template) {
      throw new Error(
        `[MaterialSystemGl] The '${pass.name}' pass draws ${material.constructor.name} with a shader that has no ` +
          "template. Give the pass a `level`, such as 'shape', to draw it with the material's own bits, or " +
          'give the shader a template of its own.',
      );
    }

    const descriptor =
      ownDescriptor && ownDescriptor.template
        ? ownDescriptor
        : this._passShaderDescriptor(
            material,
            pass,
            view3d,
            instanceFetchMaterialBitGl,
            ownDescriptor,
            meshShaderInputs(mesh),
          );
    const { shader, bindsMaterial } = this.compileShader(
      meshPipeBitsGl,
      descriptor,
      material,
      meshPipeTrailingBitsGl(mesh),
      batch.instanceStoreBuffer?.layout,
    );

    if (cache) {
      cache.shader = shader;
      cache.mergedShader = null;
      cache.state = state;
      cache.topology = topology;
      cache.bindsMaterial = bindsMaterial;
      cache.claimBuiltFrom(mesh, viewShaderVersion);
    } else {
      (mesh._passCache[bit] = new MeshPassCache(shader, state, topology, bindsMaterial)).claimBuiltFrom(
        mesh,
        viewShaderVersion,
      );
    }
  }

  /**
   * Bits writing one slot run in list order: normal changes (flat shading, then the normal map), tint and billboard
   * before the material's bits, `alphaOpaqueBit` after them, fog before tone mapping, and the pass's bits last. A
   * pass's `level` then drops the bits above it, apart from the template's own. The pass's shader bits and the
   * entry's `extraBits` go after, and are never dropped. `materialRowBit` is how the drawing pipe's vertex stage
   * learns the material's row. `inputs` picks the bits that read the pipe's attributes; an attribute it leaves out
   * gets no bit, since the pipe's own vertex stage sets that local.
   * @returns `scratchDescriptor`, which the next call overwrites
   */
  private _passShaderDescriptor(
    material: BaseMaterial3D,
    pass: RenderPass,
    view3d: View3D,
    materialRowBit: ShaderBit,
    ownDescriptor?: ShaderDescriptor,
    inputs?: MaterialShaderInputs,
  ): ShaderDescriptor {
    const fogBit = material.fog ? view3d._fogBit : null;
    const toneBit = view3d._toneMappingBit;
    const vertexColored = !!inputs?.color && material.vertexColors;
    const colorSpaceBit = selectColorSpaceBit(material, toneBit, !!fogBit || vertexColored);
    const materialDescriptor = material.getPrimaryDescriptor(view3d);

    const bitsGl: ShaderBit[] = [globalBitGl, layoutBit, materialRowBit, colorSpaceBit];
    const templateBitCount = bitsGl.length;

    if (inputs?.normal) bitsGl.push(normalBit);
    if (inputs?.uv) bitsGl.push(getUvsBit(inputs.uv));
    if (material.doubleSided) bitsGl.push(doubleSidedNormalBit);
    if (material.flatShading) bitsGl.push(flatShadingBit);

    const normalTexture = material.textures.normal;
    const hasTangent = !!inputs?.tangent;
    if (normalTexture && normalTexture !== NORMAL_MAP && inputs?.uv) {
      bitsGl.push(hasTangent ? tangentNormalMappingBit : normalMappingBit);
    }

    if (vertexColored) {
      bitsGl.push(vertexColorBit);
    }

    const lit = material.lit;

    const billboard = inputs?.billboard;

    if (billboard && billboard !== 'none') {
      bitsGl.push(getMeshBillboardBit(billboard, lit));
    }

    for (let i = 0; i < materialDescriptor.bitsGl.length; i++) {
      const bit = materialDescriptor.bitsGl[i];
      bitsGl.push(hasTangent ? anisotropyTangentVariant(bit) : bit);
    }

    if (material.alphaMode === 'opaque') bitsGl.push(alphaOpaqueBit);

    if (fogBit) bitsGl.push(fogBit);

    if (colorSpaceBit !== displayColorSpaceBit && toneBit) {
      bitsGl.push(material._skipsToneCurve ? srgbEncodeBit : toneBit);
    }

    if (lit) {
      bitsGl.push(
        inputs?.receiveShadow !== false && view3d._hasShadows ? shadowBitsGl[view3d.shadowFilter] : noShadowBit,
        decodeToLinearBit(toneBit !== null),
      );
    }

    const level = pass.level;
    const filtered = level !== undefined && level !== 'color';
    /** A level that drops bits draws on the engine template, which the kept engine bits are written for */
    const ownTemplate = filtered ? undefined : materialDescriptor.template;
    const outputLocations = addPassMaterialBits(bitsGl, pass, !!ownTemplate);

    const materialOverrides = materialDescriptor.overrides;
    if (filtered) {
      let kept = templateBitCount;
      for (let i = templateBitCount; i < bitsGl.length; i++) {
        if (isBitInLevel(bitsGl[i], level)) bitsGl[kept++] = bitsGl[i];
      }
      bitsGl.length = kept;
    }

    if (ownDescriptor) {
      for (let i = 0; i < ownDescriptor.bitsGl.length; i++) bitsGl.push(ownDescriptor.bitsGl[i]);
    }

    const extraBits = material._passes[pass.bit]?.extraBits;
    if (extraBits) {
      for (let i = 0; i < extraBits.length; i++) bitsGl.push(extraBits[i]);
    }

    return scratchDescriptor.update({
      bitsGl,
      template: ownTemplate ?? template,
      overrides: {
        ...(filtered && materialOverrides ? declaredOverrides(materialOverrides, bitsGl) : materialOverrides),
        ...ownDescriptor?.overrides,
      },
      outputLocations,
      includeGlobal: false,
    });
  }

  /** @internal */
  public destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    for (const { shader } of this._shaderCache.values()) shader.destroy();
    (this._shaderCache as Map<string, { shader: Shader; bindsMaterial: boolean }> | null) = null;
  }
}

declare global {
  namespace PixiMixins {
    interface WebGLSystems {
      /** The 3D shader compiler; see {@link MaterialSystemGl} */
      material3d: MaterialSystemGl;
    }
  }
}
