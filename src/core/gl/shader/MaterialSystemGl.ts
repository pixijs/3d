import type { ShaderGroups, WebGLRenderer } from 'pixi.js';
import { ExtensionType, Shader } from 'pixi.js';

import type { BaseMaterial3D } from '../../../materials/BaseMaterial3D';
import {
  getMaterialLayout,
  validateMaterialStruct,
  validateMaterialTextureSlots,
} from '../../../materials/utils/validateMaterialTextureSlots';
import type { View3D } from '../../../scene/View3D';
import type { InstanceDataLayout } from '../../batcher/instanceDataLayout';
import { MaterialDataStoreBuffer } from '../../buffers/MaterialDataStoreBuffer';
import { addPassMaterialBits } from '../../render-graph/sceneOutputs';
import type { RenderPass } from '../../render-passes/RenderPass';
import { assertBindGroups, assertBitIdentity, MATERIAL_GROUP } from '../../shader/bitRegistry';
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
import type { CompilePassShaderOptions } from '../../shader/CompilePassShaderOptions';
import type { MaterialShaderInputs } from '../../shader/MaterialShaderInputs';
import { isBitInLevel } from '../../shader/ShaderBit';
import type { ShaderBit } from '../../shader/ShaderBit';
import type { ShaderBitTemplate } from '../../shader/ShaderBitTemplate';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';
import { ShaderDescriptor } from '../../shader/ShaderDescriptor';
import { NORMAL_MAP } from '../../textures/DefaultTextures';
import { shadowBitsGl } from '../bits/shadowBitGl';
import { compileGlslSource } from '../codegen/compileGlslSource';
import { materialTextureAccessPluginGl } from '../codegen/materialTextureAccessPluginGl';
import { materialUniformAccessPluginGl } from '../codegen/materialUniformAccessPluginGl';
import { globalBitGl } from './globalBitGl';
import { createTexturesPluginGl } from './texturesPluginGl';

const scratchDescriptor = new ShaderDescriptor({});

const MATERIAL_PLUGINS: Record<MaterialShaderForm, ShaderCompilerPlugin[]> = {
  direct: [materialStructPackPlugin, materialUniformAccessPluginGl, createTexturesPluginGl('direct')],
  merged: [materialStructPackPlugin, materialTextureAccessPluginGl, createTexturesPluginGl('merged')],
};

/** The GLSL twin of the WGSL template in `MaterialSystemGpu`, with the same slots in the same order */
const glVertexTemplate = `#version 300 es

{{header}}
{{textureGetters}}

void main() {
  vMaterialIndex = 0u;
  vec4 position = vec4(0.0, 0.0, 0.0, 1.0);
  vec3 normal = vec3(0.0, 0.0, 1.0);
  vec3 tangent = vec3(0.0);
  vec2 uv = vec2(0.0);
  mat4 modelMatrix = mat4(1.0);

  {{fetch}}

  {{input}}

  {{storeAccess}}

  {{deform}}

  {{beforeTransform}}

  vec4 worldPosition = modelMatrix * position;
  mat3 modelMatrix3 = mat3(modelMatrix);
  vec3 normalScale = 1.0 / vec3(
    dot(modelMatrix3[0], modelMatrix3[0]),
    dot(modelMatrix3[1], modelMatrix3[1]),
    dot(modelMatrix3[2], modelMatrix3[2])
  );
  vec3 worldNormal = modelMatrix3 * (normal * normalScale);
  gl_Position = uViewProjectionMatrix * worldPosition;

  {{afterTransform}}

  {{end}}

  vPosition = worldPosition.xyz;
  vNormal = worldNormal;
  vUV = uv;
}`;

/**
 * Mirrors the WGSL template in `MaterialSystemGpu`, premultiplying the output for pixi's `'normal'` blend. The
 * `inputExposure` it calls comes from the colour-space bit `_buildPassDescriptor` always adds.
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
 * The WebGL twin of {@link MaterialSystemGpu}, with the same public members.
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
  /**
   * `null` until something reads `materialStoreBuffer`; a view skips the store's upload until then
   * @internal
   */
  public _materialStoreBuffer: MaterialDataStoreBuffer | null = null;

  /** @internal */
  constructor(renderer: WebGLRenderer) {
    this._renderer = renderer;
  }

  /**
   * Every material's data, which each view uploads and binds as `uMaterialStorage` in its global group before it draws;
   * see {@link MaterialDataStoreBuffer}. Made the first time it is read, which needs the limits it aligns to, and kept
   * across a context restore, since materials hold rows in it
   * @advanced
   */
  public get materialStoreBuffer(): MaterialDataStoreBuffer {
    return (this._materialStoreBuffer ??= new MaterialDataStoreBuffer({
      alignment: this._renderer.limits.minUniformBufferOffsetAlignment,
      rendererType: this._renderer.type,
    }));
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
   * Compiles the shader that draws a material in one pass, from vertices your own code fetches, as
   * {@link MaterialSystemGpu#compilePassShader} describes
   * @param material - The material to draw
   * @param pass - The pass to draw in: {@link View3D#passByBit} at the draw's {@link PipeDrawOptions#passBit | passBit}
   * @param view3d - The view being drawn, as {@link RenderSession#view3d} gives it
   * @param pipeBits - The pipe's bits: its fetch and what that reads
   * @param options - The pipe's inputs and the shader's form
   * @returns The shader, with the material's bind group set, and whether it reads the material
   */
  public compilePassShader(
    material: BaseMaterial3D,
    pass: RenderPass,
    view3d: View3D,
    pipeBits: readonly ShaderBit[],
    options: CompilePassShaderOptions = {},
  ): {
    /** The compiled shader, shared by every call that compiles the same bits */
    shader: Shader;
    /** Whether the shader reads the material, so a draw binds one */
    bindsMaterial: boolean;
  } {
    const { inputs, form = 'direct', bind = true, plugins, instanceLayout, materialRowBitGl } = options;
    const descriptor = this._buildPassDescriptor(material, pass, view3d, materialRowBitGl, inputs);

    if (!plugins) {
      assertNoInstanceReads(pipeBits);
      assertNoInstanceReads(descriptor.bitsGl);
    }

    if (bind) {
      const store = this.materialStoreBuffer;

      store.register(material);
      store.update();
    }

    const compiled = this.compileShader(pipeBits, descriptor, material, plugins, instanceLayout, form);

    if (bind && compiled.bindsMaterial) {
      compiled.shader.groups[MATERIAL_GROUP] =
        form === 'merged' ? material._getMergedBindGroup() : material._getBindGroup();
    }

    return compiled;
  }

  /**
   * Binds the material a direct shader from {@link MaterialSystemGl#compilePassShader | compilePassShader}
   * draws, as {@link MaterialSystemGpu#bindMaterial} describes
   * @param shader - The shader `compilePassShader` returned
   * @param material - The material to draw
   */
  public bindMaterial(shader: Shader, material: BaseMaterial3D): void {
    const readsMaterial = !!shader.groups[MATERIAL_GROUP];
    if (!readsMaterial) return;

    material._refreshTextureBindings();
    shader.groups[MATERIAL_GROUP] = material._getBindGroup();
  }

  /** @internal */
  public compileIsolatedShader(bits: ShaderBit[], template: ShaderBitTemplate, groups: ShaderGroups): Shader {
    const gl = compileGlslSource({ bits, template, useLocations: false });
    return Shader.from({ gl, groups, groupMap: gl.groupMap });
  }

  /**
   * Lists the pipe's bits first, which bring its stores, its fetch and, for a mesh, its position, morph and skinning,
   * then the descriptor's. Every bit added here joins the cache key. A shader whose bits read the material gets its
   * layout bit. The bit's name and the form join the key, so the material is checked only when the shader compiles.
   * The pipe's plugins run after the material's and before the defaults, and don't join the key, as
   * `MaterialSystemGpu.compileShader` says. Names the program by the key, so pixi's compile error log lists the bits
   * @internal
   */
  public compileShader(
    pipeBits: readonly ShaderBit[],
    descriptor: ShaderDescriptor,
    material: BaseMaterial3D,
    pipePlugins: readonly ShaderCompilerPlugin[] = [],
    instanceLayout?: InstanceDataLayout,
    form: MaterialShaderForm = 'direct',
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
        useLocations: false,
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
   * The material's descriptor for the pass, as `MaterialSystemGpu._buildPassDescriptor` describes. Bits writing one
   * slot run in list order: normal changes (flat shading, then the normal map), tint, billboard, the geometry's bits,
   * the material's bits, `alphaOpaqueBit`, fog, tone mapping, then the pass's output bits. A pass's `level` then drops
   * the bits above it, apart from the template's own. The pass's shader bits and the entry's `extraBits` go after, and
   * are never dropped. `materialRowBitGl` is the mesh pipe's, and sets `vMaterialIndex` from its fetch. It goes here
   * rather than in the pipe's bits, since a pass's own template, drawn as written, declares no `vMaterialIndex`;
   * another pipe sets the row in its own fetch and leaves it out. `inputs` picks
   * the bits that read the pipe's attributes; an attribute it leaves out gets no bit, since the pipe's own fetch sets
   * that local. Throws for an own shader with no template at no `level`, as the WebGPU twin does
   * @returns The own shader, or `scratchDescriptor`, which the next call overwrites
   */
  private _buildPassDescriptor(
    material: BaseMaterial3D,
    pass: RenderPass,
    view3d: View3D,
    materialRowBitGl: ShaderBit | undefined,
    inputs?: MaterialShaderInputs,
  ): ShaderDescriptor {
    const ownDescriptor = material._passes[pass.bit]?.shaderDescriptor || pass.descriptor?.shaderDescriptor;
    if (ownDescriptor?.template) return ownDescriptor;
    if (ownDescriptor && !pass.level) {
      throw new Error(
        `[MaterialSystemGl] The '${pass.name}' pass draws ${material.constructor.name} with a shader that has no ` +
          "template. Give the pass a `level`, such as 'shape', to draw it with the material's own bits, or " +
          'give the shader a template of its own.',
      );
    }

    const fogBit = material.fog ? view3d._fogBit : null;
    const toneBit = view3d._toneMappingBit;
    const vertexColored = !!inputs?.color && material.vertexColors;
    const colorSpaceBit = selectColorSpaceBit(material, toneBit, !!fogBit || vertexColored);
    const materialDescriptor = material.getPrimaryDescriptor(view3d);

    const bitsGl: ShaderBit[] = materialRowBitGl
      ? [globalBitGl, layoutBit, materialRowBitGl, colorSpaceBit]
      : [globalBitGl, layoutBit, colorSpaceBit];
    const templateBitCount = bitsGl.length;

    if (inputs?.normal) bitsGl.push(normalBit);
    const uvSets = material._textureUvSets;
    if (inputs?.uv) bitsGl.push(getUvsBit(inputs.uv));
    if (inputs?.uv1 && uvSets.includes(1)) bitsGl.push(getUvs1Bit(inputs.uv1));
    if (material.doubleSided) bitsGl.push(doubleSidedNormalBit);
    if (material.flatShading) bitsGl.push(flatShadingBit);

    const normalTexture = material.textures.normal;
    const hasTangent = !!inputs?.tangent;
    const normalHasUvs =
      !!inputs?.uv || !!inputs?.pipeUv || (!!inputs?.uv1 && uvSets[material._slotByName.normal] === 1);
    if (normalTexture && normalTexture !== NORMAL_MAP && normalHasUvs) {
      bitsGl.push(hasTangent ? tangentNormalMappingBit : normalMappingBit);
    }

    if (vertexColored) {
      bitsGl.push(vertexColorBit);
    }

    const lit = material.lit;

    if (inputs?.billboardBit) bitsGl.push(inputs.billboardBit);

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
    this._materialStoreBuffer?.destroy();
    this._materialStoreBuffer = null;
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
