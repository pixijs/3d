import type { ShaderGroups, WebGPURenderer } from 'pixi.js';
import { ExtensionType, Shader, ShaderStage } from 'pixi.js';

import type { BaseMaterial3D } from '../../../materials/BaseMaterial3D';
import {
  collectTextureNames,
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
import type { MaterialShaderForm } from '../../shader/bits/materialBindingsBit';
import { firstBitReadingMaterial } from '../../shader/bits/materialBindingsBit';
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
import { assertGlobalUniforms } from '../../shader/globalUniforms';
import type { MaterialShaderInputs } from '../../shader/MaterialShaderInputs';
import { isBitInLevel } from '../../shader/ShaderBit';
import type { ShaderBit } from '../../shader/ShaderBit';
import { resolveBindGroups } from '../../shader/ShaderBitTemplate';
import type { ShaderBitTemplate } from '../../shader/ShaderBitTemplate';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';
import { ShaderDescriptor } from '../../shader/ShaderDescriptor';
import { NORMAL_MAP } from '../../textures/DefaultTextures';
import { shadowBitsGpu } from '../bits/shadowBitGpu';
import { compileWgslSource } from '../codegen/compileWgslSource';
import { materialTextureAccessPlugin } from '../codegen/materialTextureAccessPlugin';
import { globalBitGpu } from './globalBitGpu';
import { createTexturesPluginGpu } from './texturesPluginGpu';

const scratchDescriptor = new ShaderDescriptor({});

const MATERIAL_PLUGINS: Record<MaterialShaderForm, ShaderCompilerPlugin[]> = {
  direct: [materialStructPackPlugin, createTexturesPluginGpu('direct')],
  merged: [materialStructPackPlugin, materialTextureAccessPlugin, createTexturesPluginGpu('merged')],
};

/**
 * The vertex stage every material shader shares, with the same slots in the same order as `glVertexTemplate` in
 * `MaterialSystemGl`. `outputs.color` is premultiplied for pixi's `normal` blend
 */
const gpuTemplate = /*wgsl*/ `


{{header}}
{{textureGetters}}
{{vertexHeader}}

@vertex
fn mainVertex(
  {{vertexAttributesParam}}
  @builtin(instance_index) instanceIndex: u32,
  @builtin(vertex_index) vertexIndex: u32
) -> VertexOutput {
  var output: VertexOutput;

  var vMaterialIndex: u32 = 0u;
  var position = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  var normal = vec3<f32>(0.0, 0.0, 1.0);
  var tangent = vec3<f32>(0.0);
  var uv = vec2<f32>(0.0);
  var modelMatrix = mat4x4<f32>(
    vec4<f32>(1.0, 0.0, 0.0, 0.0),
    vec4<f32>(0.0, 1.0, 0.0, 0.0),
    vec4<f32>(0.0, 0.0, 1.0, 0.0),
    vec4<f32>(0.0, 0.0, 0.0, 1.0)
  );

  {{vertexFetch}}

  {{vertexInput}}

  {{vertexStoreAccess}}

  {{vertexDeform}}

  {{vertexBeforeTransform}}

  var worldPosition = modelMatrix * position;
  let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
  let normalScale = 1.0 / vec3<f32>(
    dot(modelMatrix3[0], modelMatrix3[0]),
    dot(modelMatrix3[1], modelMatrix3[1]),
    dot(modelMatrix3[2], modelMatrix3[2])
  );
  var worldNormal = modelMatrix3 * (normal * normalScale);
  var clipPosition = camera.uViewProjectionMatrix * worldPosition;

  {{vertexAfterTransform}}

  {{vertexEnd}}

  output.position = clipPosition;
  output.vPosition = worldPosition.xyz;
  output.vNormal = worldNormal;
  output.vUV = uv;
  output.vMaterialIndex = vMaterialIndex;

  return output;
}

@fragment
fn mainFragment({{fragmentInputParam}}) -> FragmentOutput {
  {{fragmentFetch}}
  {{fragmentDeclareOutputs}}
  var normal = normalize(input.vNormal);
  var albedo: vec3<f32> = vec3<f32>(1.0);
  var finalColor: vec3<f32>;
  var alpha: f32 = 1.0;

  let vMaterialIndex = input.vMaterialIndex;
  {{fragmentStoreAccess}}

  {{fragmentMaterial}}

  finalColor = albedo;

  {{fragmentLighting}}

  finalColor *= inputExposure(global.uExposure, global.uDisplayExposure);

  {{fragmentEnd}}

  outputs.color = vec4<f32>(finalColor * alpha, alpha);

  {{fragmentWriteOutputs}}
}
`;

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
  gpu: gpuTemplate,
};

const BUDGETED_STAGES = [
  [ShaderStage.VERTEX, 'vertex'],
  [ShaderStage.FRAGMENT, 'fragment'],
] as const;

/**
 * Throws before WebGPU sees the layout, since its own failure stops the whole canvas with an error
 * that names no material; every binding counts in each stage it's visible to, read or not
 * @param layout - The compiled shader's bind group layout, its entries by group index
 * @param materialGroup - Index of the `batch` group, or -1 for a template without one
 * @param limits - The device's limits
 * @param material - The material the error names
 * @param bits - The compiled shader's bits
 */
function assertStageBindingBudget(
  layout: GPUBindGroupLayoutEntry[][],
  materialGroup: number,
  limits: GPUSupportedLimits,
  material: BaseMaterial3D,
  bits: readonly ShaderBit[],
): void {
  const { maxSamplersPerShaderStage, maxSampledTexturesPerShaderStage, maxStorageBuffersPerShaderStage } = limits;

  for (const [stage, stageName] of BUDGETED_STAGES) {
    let textures = 0;
    let samplers = 0;
    let materialTextures = 0;
    let materialSamplers = 0;
    let storageBuffers = 0;

    for (let g = 0; g < layout.length; g++) {
      const entries = layout[g];
      if (!entries) continue;
      for (const entry of entries) {
        if (!(entry.visibility & stage)) continue;
        if (entry.texture) {
          textures++;
          if (g === materialGroup) materialTextures++;
        }
        if (entry.sampler) {
          samplers++;
          if (g === materialGroup) materialSamplers++;
        }
        if (entry.buffer && entry.buffer.type !== 'uniform') storageBuffers++;
      }
    }

    if (storageBuffers > maxStorageBuffersPerShaderStage) {
      throw new Error(
        `[MaterialSystemGpu] ${material.constructor.name}'s shader binds ${storageBuffers} storage buffers in ` +
          `the ${stageName} stage, but this device allows ${maxStorageBuffersPerShaderStage} ` +
          '(maxStorageBuffersPerShaderStage). Remove a storage binding from its bits, or tag one that a single ' +
          "stage reads with that stage's `visibility`.",
      );
    }

    const samplersOver = samplers > maxSamplersPerShaderStage;
    if (!samplersOver && textures <= maxSampledTexturesPerShaderStage) continue;

    const samplerCount = `${samplers} samplers`;
    const samplerLimit = `${maxSamplersPerShaderStage} (maxSamplersPerShaderStage)`;
    const textureCount = `${textures} sampled textures`;
    const textureLimit = `${maxSampledTexturesPerShaderStage} (maxSampledTexturesPerShaderStage)`;
    const [over, overLimit, other] = samplersOver
      ? [samplerCount, samplerLimit, `Sampled textures: ${textures} of ${textureLimit}`]
      : [textureCount, textureLimit, `Samplers: ${samplers} of ${samplerLimit}`];
    const names = collectTextureNames(bits);

    throw new Error(
      `[MaterialSystemGpu] ${material.constructor.name}'s shader binds ${over} in the ${stageName} ` +
        `stage, but this device allows ${overLimit}. ${other}. The engine's globals take ` +
        `${samplers - materialSamplers} samplers and ${textures - materialTextures} sampled textures, and ` +
        `the material's ${names.length} texture slots take ${materialSamplers} samplers and ` +
        `${materialTextures} sampled textures: ${names.join(', ')}. Turn off a feature group or remove a ` +
        'texture slot.',
    );
  }
}

/**
 * The 3D shader compiler of a WebGPU renderer, reached as `renderer.material3d`
 *
 * It builds the shaders the engine draws with. Its methods are yours to call for a {@link DrawPipe}:
 * {@link MaterialSystemGpu#compileViewShader | compileViewShader} compiles a shader of your own that draws in a
 * {@link View3D}, {@link MaterialSystemGpu#compilePassShader | compilePassShader} compiles a shader that draws a
 * material on vertices your own code fetches, and {@link MaterialSystemGpu#bindMaterial | bindMaterial} binds that
 * material before each draw. A WebGL renderer has {@link MaterialSystemGl} under the same name, with the same methods.
 * @category rendering
 * @advanced
 */
export class MaterialSystemGpu {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGPUSystem],
    name: 'material3d',
  } as const;

  private _destroyed = false;
  private readonly _renderer: WebGPURenderer;
  /** @internal */
  public _shaderCache = new Map<string, { shader: Shader; bindsMaterial: boolean }>();
  /**
   * `null` until something reads `materialStoreBuffer`; a view skips the store's upload until then
   * @internal
   */
  public _materialStoreBuffer: MaterialDataStoreBuffer | null = null;

  /** @internal */
  constructor(renderer: WebGPURenderer) {
    this._renderer = renderer;
  }

  /**
   * Every material's data, which each view uploads and binds as `uMaterialStorage` in its global group before it draws;
   * see {@link MaterialDataStoreBuffer}. Made on first read, since it needs the renderer's limits, and kept across a
   * device restore, since materials hold rows in it
   * @advanced
   */
  public get materialStoreBuffer(): MaterialDataStoreBuffer {
    return (this._materialStoreBuffer ??= new MaterialDataStoreBuffer({
      alignment: this._renderer.limits.minUniformBufferOffsetAlignment,
      rendererType: this._renderer.type,
    }));
  }

  /**
   * Compiles a shader that draws in a {@link View3D}, from a template and bits of your own
   *
   * The compiler adds the engine's `global` and `camera` bind groups, so the code reads
   * `camera.uViewProjectionMatrix` or `global.uExposure` in WGSL, and `uViewProjectionMatrix` or
   * `uExposure` in GLSL, and declares neither. The template lists them first, as
   * `{ name: 'global', ubo: true }` and `'camera'`, then its own groups. Before each draw, set
   * `shader.groups[0]` to {@link RenderSession#globalBindGroup}, `shader.groups[1]` to the
   * {@link CameraData#bindGroup | bindGroup} of the camera to draw from, and the rest to bind
   * groups of your own; the shader is for this renderer only, so compile it once and keep it. Pass
   * the view, and the shader also has its {@link View3D#globalUniforms | globalUniforms}.
   * @example
   * ```ts
   * const myBit: ShaderBit = {
   *   name: 'myPipe',
   *   attributes: { aPosition: 'float32x3' },
   *   bindings: { mine: { uColor: 'vec3<f32>' } },
   * };
   *
   * const myTemplate: ShaderBitTemplate = {
   *   bindGroups: [{ name: 'global', ubo: true }, 'camera', 'mine'],
   *   gpu: `
   *     {{header}}
   *     @vertex fn mainVertex(input: VertexInput) -> VertexOutput {
   *       var output: VertexOutput;
   *       output.position = camera.uViewProjectionMatrix * vec4<f32>(input.aPosition, 1.0);
   *       return output;
   *     }
   *     @fragment fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
   *       return vec4<f32>(mine.uColor, 1.0);
   *     }
   *   `,
   *   gl: {
   *     vertex: `#version 300 es
   *       {{header}}
   *       void main() {
   *         gl_Position = uViewProjectionMatrix * vec4(aPosition, 1.0);
   *       }
   *     `,
   *     fragment: `#version 300 es
   *       {{header}}
   *       out vec4 fragColor;
   *       void main() {
   *         fragColor = vec4(uColor, 1.0);
   *       }
   *     `,
   *   },
   * };
   *
   * const shader = session.renderer.material3d.compileViewShader([myBit], myTemplate, session.view3d);
   *
   * shader.groups[0] = session.globalBindGroup;
   * shader.groups[1] = options.cameraData.bindGroup;
   * shader.groups[2] = myBindGroup;
   * session.renderer.encoder.draw({ geometry: myGeometry, shader, state: myState });
   * ```
   * @param bits - The shader's bits, in the order their code fills the template's slots
   * @param template - The shader's entry points and bind groups
   * @param view3d - The view the shader draws in, so its bits can read the view's
   *   {@link View3D#globalUniforms | globalUniforms}
   * @returns The compiled shader, with no bind group set
   */
  public compileViewShader(bits: ShaderBit[], template: ShaderBitTemplate, view3d?: View3D): Shader {
    const globalUniformsBit = view3d?._globalUniformsBit ?? null;
    const gpu = compileWgslSource({
      bits: globalUniformsBit
        ? [globalBitGpu, globalUniformsBit, cameraBit, ...bits]
        : [globalBitGpu, cameraBit, ...bits],
      template,
    });
    assertBindGroups(gpu.bits, template);
    assertGlobalUniforms(gpu.bits, globalBitGpu, globalUniformsBit, !view3d);
    return Shader.from({ gpu });
  }

  /**
   * Compiles the shader that draws a material in one pass, from vertices your own code fetches
   *
   * A {@link DrawPipe} that wants a material's colour, lighting, shadows, fog and tone mapping
   * writes only where its vertices come from. Give that code as a bit's `vertex.fetch`: the
   * engine's vertex stage runs it first, then the material's bits, the world transform and the
   * pass's outputs. The same bit declares its attributes, and its own values in a bind group
   * named `pipe`.
   *
   * A material whose bits read instance data throws here, since only the mesh pipe supplies instance data. So
   * does a pass that draws the material with a shader of its own that has no template, unless the
   * pass has a `level`.
   *
   * Calls that compile the same bits get the same shader, and each call works those bits out
   * again, so call it on a pass's first draw and keep the shader. Compile again after your pipe's
   * {@link DrawPipe#onShaderSettingsChanged | onShaderSettingsChanged}, and after a change to the
   * material that picks other bits, such as its `alphaMode`. Another draw may share the shader, so
   * before each draw {@link MaterialSystemGpu#bindMaterial | bindMaterial} binds the material; then
   * set `shader.groups[0]` to {@link RenderSession#globalBindGroup}, `shader.groups[1]` to the
   * camera's {@link CameraData#bindGroup | bindGroup} and `shader.groups[2]` to your `pipe` group,
   * and draw straight away.
   *
   * `options.inputs` names the standard attributes your geometry carries, such as `aNormal` and
   * `aUV`. The engine's bits declare and read each one, as they do for a mesh, so your bit lists
   * only the attributes its own code reads. See {@link MaterialShaderInputs}. `options.form` picks
   * whether a draw draws one material or many; see {@link MaterialShaderForm}.
   *
   * The fetch sets these locals, which start as follows: `position` at the origin, `normal` at +Z, `tangent` and `uv`
   * at zero, `modelMatrix` at identity and, for the merged form, `vMaterialIndex` at 0. It reads the instance and
   * vertex number as `instanceIndex` and `vertexIndex` in WGSL,
   * `gl_InstanceID` and `gl_VertexID` in GLSL. Later slots see its locals, and the
   * `afterTransform` slot may overwrite `worldNormal`.
   *
   * On WebGPU a bit's `fragment.fetch` runs first in the fragment stage and may write any field of
   * `input`, such as `input.vNormal` or `input.frontFacing`, before the material's bits read it. A
   * varying the fetch leaves alone keeps the vertex stage's value. A texture's mip follows how fast
   * the UV the fetch wrote changes between pixels, so pixels along a jump in that UV sample a
   * blurrier mip. WebGL has no such slot, so there the material shades the vertex stage's values.
   * @example
   * ```ts
   * const groundBit: ShaderBit = {
   *   name: 'ground',
   *   attributes: { aPosition: 'float32x3' },
   *   bindings: { pipe: { uGroundMatrix: 'mat4x4<f32>' } },
   *   gpu: {
   *     vertex: {
   *       fetch: `
   *         position = vec4<f32>(input.aPosition, 1.0);
   *         normal = vec3<f32>(0.0, 1.0, 0.0);
   *         modelMatrix = pipe.uGroundMatrix;
   *       `,
   *     },
   *   },
   *   gl: {
   *     vertex: {
   *       fetch: `
   *         position = vec4(aPosition, 1.0);
   *         normal = vec3(0.0, 1.0, 0.0);
   *         modelMatrix = uGroundMatrix;
   *       `,
   *     },
   *   },
   * };
   *
   * const groundInputs: MaterialShaderInputs = { uv: 'float32x2' };
   * const materialSystem = session.renderer.material3d;
   * const view3d = session.view3d;
   * const pass = view3d.passByBit[options.passBit];
   *
   * groundShader ??= materialSystem.compilePassShader(material, pass, view3d, [groundBit], {
   *   inputs: groundInputs,
   * }).shader;
   * materialSystem.bindMaterial(groundShader, material);
   *
   * groundShader.groups[0] = session.globalBindGroup;
   * groundShader.groups[1] = options.cameraData.bindGroup;
   * groundShader.groups[2] = groundBindGroup;
   * session.renderer.encoder.draw({ geometry: groundGeometry, shader: groundShader, state: material.state });
   * ```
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
    const { inputs, form = 'direct', bind = true, plugins, instanceLayout } = options;
    const descriptor = this._buildPassDescriptor(material, pass, view3d, inputs);

    if (!plugins) {
      assertNoInstanceReads(pipeBits);
      assertNoInstanceReads(descriptor.bitsGpu);
    }

    if (bind) {
      const store = this.materialStoreBuffer;

      store.register(material);
      store.update();
    }

    const compiled = this.compileShader(
      pipeBits,
      descriptor,
      material,
      plugins,
      instanceLayout,
      form,
      view3d._globalUniformsBit,
    );

    if (bind && compiled.bindsMaterial) {
      compiled.shader.groups[MATERIAL_GROUP] =
        form === 'merged' ? material._getMergedBindGroup() : material._getBindGroup();
    }

    return compiled;
  }

  /**
   * Sets the material's bind group on a direct-form shader from
   * {@link MaterialSystemGpu#compilePassShader | compilePassShader}
   *
   * Call it before each draw, since materials of one kind share a shader.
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
    return Shader.from({ gpu: compileWgslSource({ bits, template }), groups });
  }

  /**
   * Every bit added here, the layout bit's name and the form join the key, so a material is checked only at
   * compile. Plugins don't: the only one, the mesh pipe's instance reader, changes only shaders keyed on the instance
   * layout. Names the program by the key, so the browser's warning about the failed pipeline lists the bits
   * @internal
   */
  public compileShader(
    pipeBits: readonly ShaderBit[],
    descriptor: ShaderDescriptor,
    material: BaseMaterial3D,
    pipePlugins: readonly ShaderCompilerPlugin[] = [],
    instanceLayout?: InstanceDataLayout,
    form: MaterialShaderForm = 'direct',
    globalUniformsBit: ShaderBit | null = null,
  ): { shader: Shader; bindsMaterial: boolean } {
    const finalBits: ShaderBit[] = [...pipeBits];
    let key = '';
    for (let i = 0; i < pipeBits.length; i++) {
      assertBitIdentity(pipeBits[i]);
      key += `${pipeBits[i].name}|`;
    }
    if (descriptor.includeGlobal ?? true) {
      finalBits.push(globalBitGpu);
      key += `${globalBitGpu.name}|`;
      if (globalUniformsBit) {
        assertBitIdentity(globalUniformsBit);
        finalBits.push(globalUniformsBit);
        key += `${globalUniformsBit.name}|`;
      }
    }
    if (descriptor.includeCamera ?? true) {
      finalBits.push(cameraBit);
      key += `${cameraBit.name}|`;
    }

    const bits = descriptor.bitsGpu;
    const materialLayoutBit = material._materialLayoutBit;
    const readingBit = firstBitReadingMaterial(bits);
    const readsMaterial = readingBit >= 0;
    let readsUv1 = false;
    for (let i = 0; i < bits.length; i++) {
      if (i === readingBit) finalBits.push(materialLayoutBit);
      finalBits.push(bits[i]);
      readsUv1 ||= bits[i].interStage?.vUV1 !== undefined;
    }
    key += descriptor.keyGpu;

    if (instanceLayout && readsInstanceData(finalBits)) key += `|inst:${instanceLayout.key}`;

    const textureUvSets = readsMaterial && readsUv1 ? material._textureUvSets : undefined;
    if (textureUvSets) key += `|uvSets:${textureUvSets.join('')}`;

    if (readsMaterial) key += `|${materialLayoutBit.name}|${form}`;

    let entry = this._shaderCache.get(key);

    if (!entry) {
      const gpu = compileWgslSource({
        bits: finalBits,
        template: descriptor.template!,
        extraPlugins: [...(readsMaterial ? MATERIAL_PLUGINS[form] : []), ...pipePlugins],
        inputs: { instanceLayout, textureUvSets },
        outputLocations: descriptor.outputLocations,
      });

      assertBindGroups(gpu.bits, descriptor.template!);
      assertGlobalUniforms(gpu.bits, globalBitGpu, globalUniformsBit);
      assertStageBindingBudget(
        gpu.gpuLayout,
        resolveBindGroups(descriptor.template!).findIndex((group) => group.name === 'batch'),
        this._renderer.gpu.device.limits,
        material,
        gpu.bits,
      );

      if (readsMaterial) {
        const layout = getMaterialLayout(gpu.bits);
        validateMaterialTextureSlots(layout, material);
        validateMaterialStruct(layout, material);
      }

      entry = {
        shader: Shader.from({ gpu: { ...gpu, name: key }, overrides: descriptor.overrides }),
        bindsMaterial: readsMaterial,
      };
      this._shaderCache.set(key, entry);
    }

    return entry;
  }

  /**
   * Bits share slots and run in list order, here and in `MaterialSystemGl`: normals, billboard, the geometry's bits,
   * the material's bits, fog, tone mapping and the pass's output bits, all of which a `level` filters, then the pass's
   * shader bits and `extraBits`, which no `level` drops. An attribute `inputs` leaves out gets no bit, since the
   * drawing pipe's own fetch sets it
   * @returns The own shader, or `scratchDescriptor`, which the next call overwrites
   */
  private _buildPassDescriptor(
    material: BaseMaterial3D,
    pass: RenderPass,
    view3d: View3D,
    inputs?: MaterialShaderInputs,
  ): ShaderDescriptor {
    const ownDescriptor = material._passes[pass.bit]?.shaderDescriptor || pass.descriptor?.shaderDescriptor;
    if (ownDescriptor?.template) return ownDescriptor;
    if (ownDescriptor && !pass.level) {
      throw new Error(
        `[MaterialSystemGpu] The '${pass.name}' pass draws ${material.constructor.name} with a shader that has no ` +
          "template. Give the pass a `level`, such as 'shape', to draw it with the material's own bits, or " +
          'give the shader a template of its own.',
      );
    }

    const fogBit = material.fog ? view3d._fogBit : null;
    const toneBit = view3d._toneMappingBit;
    const vertexColored = !!inputs?.color && material.vertexColors;
    const colorSpaceBit = selectColorSpaceBit(material, toneBit, !!fogBit || vertexColored);
    const materialDescriptor = material.getPrimaryDescriptor(view3d);

    const bitsGpu: ShaderBit[] = [globalBitGpu, layoutBit, colorSpaceBit];
    if (view3d._globalUniformsBit) bitsGpu.push(view3d._globalUniformsBit);
    const templateBitCount = bitsGpu.length;

    if (inputs?.normal) bitsGpu.push(normalBit);
    const uvSets = material._textureUvSets;
    if (inputs?.uv) bitsGpu.push(getUvsBit(inputs.uv));
    if (inputs?.uv1 && uvSets.includes(1)) bitsGpu.push(getUvs1Bit(inputs.uv1));
    if (material.doubleSided) bitsGpu.push(doubleSidedNormalBit);

    if (material.flatShading) bitsGpu.push(flatShadingBit);

    const normalTexture = material.textures.normal;
    const hasTangent = !!inputs?.tangent;

    const normalHasUvs = !!inputs?.uv || (!!inputs?.uv1 && uvSets[material._slotByName.normal] === 1);
    if (normalTexture && normalTexture !== NORMAL_MAP && normalHasUvs) {
      bitsGpu.push(hasTangent ? tangentNormalMappingBit : normalMappingBit);
    }

    if (vertexColored) {
      bitsGpu.push(vertexColorBit);
    }

    const lit = material.lit;

    if (inputs?.billboardBit) bitsGpu.push(inputs.billboardBit);

    const shapeBits = inputs?.shapeBits;
    if (shapeBits) {
      for (let i = 0; i < shapeBits.length; i++) bitsGpu.push(shapeBits[i]);
    }

    for (let i = 0; i < materialDescriptor.bitsGpu.length; i++) {
      const bit = materialDescriptor.bitsGpu[i];
      bitsGpu.push(hasTangent ? anisotropyTangentVariant(bit) : bit);
    }

    if (material.alphaMode === 'opaque') bitsGpu.push(alphaOpaqueBit);

    if (fogBit) bitsGpu.push(fogBit);

    if (colorSpaceBit !== displayColorSpaceBit && toneBit) {
      bitsGpu.push(material._skipsToneCurve ? srgbEncodeBit : toneBit);
    }

    if (lit) {
      bitsGpu.push(
        inputs?.receiveShadow !== false && view3d._hasShadows ? shadowBitsGpu[view3d.shadowFilter] : noShadowBit,
        decodeToLinearBit(toneBit !== null),
      );
    }

    const level = pass.level;
    const filtered = level !== undefined && level !== 'color';
    /** A level that drops bits draws on the engine template, which the kept engine bits are written for */
    const ownTemplate = filtered ? undefined : materialDescriptor.template;
    const outputLocations = addPassMaterialBits(bitsGpu, pass, !!ownTemplate);

    const materialOverrides = materialDescriptor.overrides;
    if (filtered) {
      let kept = templateBitCount;
      for (let i = templateBitCount; i < bitsGpu.length; i++) {
        if (isBitInLevel(bitsGpu[i], level)) bitsGpu[kept++] = bitsGpu[i];
      }
      bitsGpu.length = kept;
    }

    if (ownDescriptor) {
      for (let i = 0; i < ownDescriptor.bitsGpu.length; i++) bitsGpu.push(ownDescriptor.bitsGpu[i]);
    }

    const extraBits = material._passes[pass.bit]?.extraBits;
    if (extraBits) {
      for (let i = 0; i < extraBits.length; i++) bitsGpu.push(extraBits[i]);
    }

    return scratchDescriptor.update({
      bitsGpu,
      template: ownTemplate ?? template,
      overrides: {
        ...(filtered && materialOverrides ? declaredOverrides(materialOverrides, bitsGpu) : materialOverrides),
        ...ownDescriptor?.overrides,
      },
      outputLocations,
      includeGlobal: false,
    });
  }

  /**
   * Leaves the programs, which pixi's process-wide program cache owns
   * @internal
   */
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
    interface WebGPUSystems {
      /** The 3D shader compiler; see {@link MaterialSystemGpu} */
      material3d: MaterialSystemGpu;
    }
  }
}
