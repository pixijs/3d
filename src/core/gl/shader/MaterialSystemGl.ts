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
import { addPassMaterialBits } from '../../render-graph/sceneOutputs';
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
import { firstBitReadingMaterial } from '../../shader/bits/materialBindingsBit';
import type { MaterialShaderForm } from '../../shader/bits/materialBindingsBit';
import { normalBit } from '../../shader/bits/normalBit';
import { normalMappingBit } from '../../shader/bits/normalMappingBit';
import { noShadowBit } from '../../shader/bits/noShadowBit';
import { tangentNormalMappingBit } from '../../shader/bits/tangentNormalMappingBit';
import { srgbEncodeBit } from '../../shader/bits/tonemapping/srgbEncodeBit';
import { getUvs1Bit, getUvsBit } from '../../shader/bits/uvsBit';
import { vertexColorBit } from '../../shader/bits/vertexColorBit';
import { assertNoInstanceReads, readsInstanceData } from '../../shader/codegen/instanceAccess';
import { materialStructPackPlugin } from '../../shader/codegen/materialStructPackPlugin';
import { declaredOverrides } from '../../shader/collectOverrideDefs';
import type { MaterialShaderInputs } from '../../shader/MaterialShaderInputs';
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
import { materialUniformAccessPluginGl } from '../codegen/materialUniformAccessPluginGl';
import { globalBitGl } from './globalBitGl';
import { createTexturesPluginGl } from './texturesPluginGl';

const scratchDescriptor = new ShaderDescriptor({});

const MATERIAL_PLUGINS: Record<MaterialShaderForm, ShaderCompilerPlugin[]> = {
  direct: [materialStructPackPlugin, materialUniformAccessPluginGl, createTexturesPluginGl('direct')],
  merged: [materialStructPackPlugin, materialTextureAccessPluginGl, createTexturesPluginGl('merged')],
};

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

  private _destroyed = false;
  private readonly _renderer: WebGLRenderer;

  /** @internal */
  public _shaderCache = new Map<string, { shader: Shader; bindsMaterial: boolean }>();

  /** @internal */
  constructor(renderer: WebGLRenderer) {
    this._renderer = renderer;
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
   * {@link MaterialSystemGpu#compileMaterialShader} describes. It is the merged form, which reads the material's row
   * from the plain uniform `uMaterialRow`, as {@link MaterialSystemGl#bindMaterial | bindMaterial} sets it
   * @param material - The material to draw
   * @param passBit - The pass's bit, as {@link PipeDrawOptions#passBit} gives it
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
    const pass = view3d.passByBit[passBit];
    const ownDescriptor = material._passes[passBit]?.shaderDescriptor || pass.descriptor?.shaderDescriptor;
    const descriptor = ownDescriptor?.template
      ? ownDescriptor
      : this._passShaderDescriptor(material, pass, view3d, materialRowBitGl, ownDescriptor, inputs);
    assertNoInstanceReads(bits);
    assertNoInstanceReads(descriptor.bitsGl);
    const store = this._renderer.renderPipes.view3d.materialStoreBuffer;

    store.register(material);
    store.update();
    session.globalBindGroup.setResource(store.texture.source, 'uMaterialStorage');

    const { shader, bindsMaterial } = this.compileShader(
      bits,
      descriptor,
      material,
      undefined,
      undefined,
      undefined,
      'merged',
    );

    if (bindsMaterial) shader.groups[MATERIAL_GROUP] = material._getMergedBindGroup();

    return shader;
  }

  /**
   * Binds the material a shader from {@link MaterialSystemGl#compileMaterialShader | compileMaterialShader}
   * draws, as {@link MaterialSystemGpu#bindMaterial} describes
   * @param shader - The shader `compileMaterialShader` returned
   * @param material - The material to draw
   */
  public bindMaterial(shader: Shader, material: BaseMaterial3D): void {
    const readsMaterial = !!shader.groups[MATERIAL_GROUP];
    if (!readsMaterial) return;

    const renderer = this._renderer;
    const shaderSys = renderer.shader;

    material._refreshTextureBindings();
    shader.groups[MATERIAL_GROUP] = material._getMergedBindGroup();
    shaderSys.bind(shader, true);

    const location = shaderSys._getProgramData(shaderSys._activeProgram).uniformData.uMaterialRow?.location;
    if (location !== undefined) renderer.gl.uniform1i(location, material._materialIndex);
  }

  /** @internal */
  public compileIsolatedShader(bits: ShaderBit[], template: ShaderBitTemplate, groups: ShaderGroups): Shader {
    const gl = compileGlslSource({ bits, template, useLocations: false });
    return Shader.from({ gl, groups, groupMap: gl.groupMap });
  }

  /**
   * Lists the pipe's bits first, which bring its stores and its vertex stage, and its trailing bits last, after the
   * descriptor's, as the mesh pipe's position, morph and skinning bits need. Every bit added here joins the cache
   * key. A shader whose bits read the material gets its layout bit. The bit's name and the form join the key, so the
   * material is checked only when the shader compiles. The pipe's plugins run after the material's and before the
   * defaults, and don't join the key, as `MaterialSystemGpu.compileShader` says. Names the program by the key, so
   * pixi's compile error log lists the bits
   * @internal
   */
  public compileShader(
    pipeBits: readonly ShaderBit[],
    descriptor: ShaderDescriptor,
    material: BaseMaterial3D,
    pipeTrailingBits?: readonly ShaderBit[],
    pipePlugins: readonly ShaderCompilerPlugin[] = [],
    instanceLayout?: InstanceDataLayout,
    form: MaterialShaderForm = 'direct',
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
    let readsUv1 = false;
    for (let i = 0; i < bits.length; i++) {
      if (i === readingBit) finalBits.push(materialLayoutBit);
      finalBits.push(bits[i]);
      readsUv1 ||= bits[i].interStage?.vUV1 !== undefined;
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

    const textureUvSets = readsMaterial && readsUv1 ? material._textureUvSets : undefined;
    if (textureUvSets) key += `|uvSets:${textureUvSets.join('')}`;

    if (readsMaterial) key += `|${materialLayoutBit.name}|${form}`;

    let entry = this._shaderCache.get(key);

    if (!entry) {
      const gl = compileGlslSource({
        bits: finalBits,
        template: descriptor.template!,
        extraPlugins: [...(readsMaterial ? MATERIAL_PLUGINS[form] : []), ...pipePlugins],
        inputs: { instanceLayout, textureUvSets },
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
        gl: { ...gl, name: key },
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
   * Bits writing one slot run in list order: normal changes (flat shading, then the normal map), tint, billboard, the
   * geometry's bits, the material's bits, `alphaOpaqueBit`, fog, tone mapping, then the pass's output bits. A pass's
   * `level` then drops the bits above it, apart from the template's own. The pass's shader bits and the entry's
   * `extraBits` go after, and are never dropped. `materialRowBit` is how the drawing pipe's vertex stage learns the
   * material's row. `inputs` picks the bits that read the pipe's attributes; an attribute it leaves out gets no bit,
   * since the pipe's own vertex stage sets that local.
   * @returns `scratchDescriptor`, which the next call overwrites
   * @internal
   */
  public _passShaderDescriptor(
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
    const uvSets = material._textureUvSets;
    if (inputs?.uv) bitsGl.push(getUvsBit(inputs.uv));
    if (inputs?.uv1 && uvSets.includes(1)) bitsGl.push(getUvs1Bit(inputs.uv1));
    if (material.doubleSided) bitsGl.push(doubleSidedNormalBit);
    if (material.flatShading) bitsGl.push(flatShadingBit);

    const normalTexture = material.textures.normal;
    const hasTangent = !!inputs?.tangent;
    const normalHasUvs = !!inputs?.uv || (!!inputs?.uv1 && uvSets[material._slotByName.normal] === 1);
    if (normalTexture && normalTexture !== NORMAL_MAP && normalHasUvs) {
      bitsGl.push(hasTangent ? tangentNormalMappingBit : normalMappingBit);
    }

    if (vertexColored) {
      bitsGl.push(vertexColorBit);
    }

    const lit = material.lit;

    if (inputs?.billboard) bitsGl.push(inputs.billboard);

    const shapeBits = inputs?.shapeBits;
    if (shapeBits) {
      for (let i = 0; i < shapeBits.length; i++) bitsGl.push(shapeBits[i]);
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
