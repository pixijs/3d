import type { ShaderGroups, WebGPURenderer } from 'pixi.js';
import { ExtensionType, Shader, ShaderOverrides, ShaderStage } from 'pixi.js';

import type { BaseMaterial3D } from '../../../materials/BaseMaterial3D';
import {
  collectTextureNames,
  getMaterialLayout,
  validateMaterialStruct,
  validateMaterialTextureSlots,
} from '../../../materials/utils/validateMaterialTextureSlots';
import type { View3D } from '../../../scene/View3D';
import { MATERIAL_GROUP } from '../../batcher/batchConstants';
import type { InstanceDataLayout } from '../../batcher/instanceDataLayout';
import type { Mesh3DBatch } from '../../batcher/Mesh3DBatch';
import { Mesh3DBatcher } from '../../batcher/Mesh3DBatcher';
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
import type { MaterialShaderForm } from '../../shader/bits/materialBindingsBit';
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
import { resolveBindGroups } from '../../shader/ShaderBitTemplate';
import type { ShaderBitTemplate } from '../../shader/ShaderBitTemplate';
import type { ShaderCompilerPlugin } from '../../shader/ShaderCompilerPlugin';
import { ShaderDescriptor } from '../../shader/ShaderDescriptor';
import { NORMAL_MAP } from '../../textures/DefaultTextures';
import { shadowBitsGpu } from '../bits/shadowBitGpu';
import { compileWgslSource } from '../codegen/compileWgslSource';
import { materialTextureAccessPlugin } from '../codegen/materialTextureAccessPlugin';
import { globalBitGpu } from './globalBitGpu';
import { meshPipeBitsGpu, meshPipeTrailingBitsGpu } from './meshPipeBitGpu';
import { createTexturesPluginGpu } from './texturesPluginGpu';

const scratchDescriptor = new ShaderDescriptor({});

/** Pixi's `getPipelineKey` reads `overrides.id`, so a shader without overrides would key as NaN */
const NO_OVERRIDES = new ShaderOverrides({});

const MATERIAL_PLUGINS: Record<MaterialShaderForm, ShaderCompilerPlugin[]> = {
  direct: [materialStructPackPlugin, createTexturesPluginGpu('direct')],
  merged: [materialStructPackPlugin, materialTextureAccessPlugin, createTexturesPluginGpu('merged')],
};

/**
 * `{{vertexSource}}` takes a pipe's vertex stage, which a bit fills from its `vertex.source`, as `meshPipeVertexBitGpu`
 * does for meshes; a template with a vertex stage of its own leaves the hole out. `outputs.color` is premultiplied
 * for pixi's `normal` blend
 *
 * Bits read these by name, so every vertex stage declares them: the locals `position`, `normal`, `tangent`, `uv`,
 * `modelMatrix`, `modelMatrix3`, `worldPosition`, `worldNormal` and `clipPosition` (`gl_Position` in GLSL), and the
 * varyings `vPosition`, `vNormal` and `vUV`. It keeps the slots `vertexInput`, `vertexBeforeTransform`,
 * `vertexAfterTransform` and `vertexEnd`, in that order. `vMaterialIndex`, `inst`, `renderable` and `vid` serve the
 * mesh pipe's bits.
 */
const gpuTemplate = /*wgsl*/ `


{{header}}
{{textureGetters}}
{{vertexHeader}}

{{vertexSource}}

@fragment
fn mainFragment(input: FragmentInput) -> FragmentOutput {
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
 * It builds the shaders the engine draws with. Two methods are yours to call, both for a
 * {@link DrawPipe}: {@link MaterialSystemGpu#compileViewShader | compileViewShader} compiles a
 * shader of your own that draws in a {@link View3D}, and
 * {@link MaterialSystemGpu#compileMaterialShader | compileMaterialShader} draws a material with a
 * vertex stage of your own. A WebGL renderer has {@link MaterialSystemGl} under the same name,
 * with the same two methods.
 * @category rendering
 * @advanced
 */
export class MaterialSystemGpu {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGPUSystem],
    name: 'material3d',
  } as const;

  /** @internal */
  public batcher = new Mesh3DBatcher(this);

  private _destroyed = false;
  private readonly _renderer: WebGPURenderer;
  /** @internal */
  public _shaderCache = new Map<string, { shader: Shader; bindsMaterial: boolean }>();
  private readonly _pipeShaders = new PipeShaderCache();

  /** @internal */
  constructor(renderer: WebGPURenderer) {
    this._renderer = renderer;
  }

  /** @internal */
  public computeBatchKey(item: Mesh3DData, bit: number): number {
    const cache = item._passCache[bit];
    return this._renderer.pipeline.getPipelineKey(
      item.geometry,
      cache.shader.gpuProgram,
      cache.state,
      cache.topology,
      cache.shader._overrides ?? NO_OVERRIDES,
    );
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
   * groups of your own; the shader is for this renderer only, so compile it once and keep it.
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
   * const shader = session.renderer.material3d.compileViewShader([myBit], myTemplate);
   *
   * shader.groups[0] = session.globalBindGroup;
   * shader.groups[1] = draw.cameraData.bindGroup;
   * shader.groups[2] = myBindGroup;
   * session.renderer.encoder.draw({ geometry: myGeometry, shader, state: myState });
   * ```
   * @param bits - The shader's bits, in the order their code fills the template's slots
   * @param template - The shader's entry points and bind groups
   * @returns The compiled shader, with no bind group set
   */
  public compileViewShader(bits: ShaderBit[], template: ShaderBitTemplate): Shader {
    const gpu = compileWgslSource({ bits: [globalBitGpu, cameraBit, ...bits], template });
    assertBindGroups(gpu.bits, template);
    return Shader.from({ gpu });
  }

  /**
   * Compiles the shader that draws a material in one pass, with a vertex stage of your own
   *
   * A {@link DrawPipe} that wants a material's colour, lighting, shadows, fog and tone mapping
   * writes only where its vertices go. Give the vertex stage as a bit's `vertex.source`: it takes
   * the place of the one meshes use. The same bit declares its attributes, and its own values in
   * a bind group named `pipe`.
   *
   * Call it before each draw, with the same `bits` array and the same `inputs` object. It compiles
   * on the first call, and again only when the material or the view changes what the shader is
   * made of, such as a view that turns fog on. The shader comes back with the material bound, so
   * set `shader.groups[0]`
   * to {@link RenderSession#globalBindGroup}, `shader.groups[1]` to the camera's
   * {@link CameraData#bindGroup | bindGroup} and `shader.groups[2]` to your `pipe` group, then
   * draw at once.
   *
   * `inputs` names the standard attributes your geometry carries, such as `aNormal` and `aUV`.
   * The engine's bits declare and read each one, as they do for a mesh, so your bit lists only
   * the attributes its own code reads. See {@link MaterialShaderInputs}.
   *
   * The vertex stage declares the locals the engine's bits read: `position`, `normal`,
   * `tangent`, `uv`, `modelMatrix`, `modelMatrix3`, `worldPosition`, `worldNormal` and
   * `clipPosition`, which is `gl_Position` in GLSL. It keeps the slots `vertexInput`,
   * `vertexBeforeTransform`, `vertexAfterTransform` and `vertexEnd` in that order, which are
   * `input`, `beforeTransform`, `afterTransform` and `end` in GLSL. GLSL has one more,
   * `storeAccess`, straight after `input`: the material's values are read there. It writes the
   * varyings `vPosition`, `vNormal` and `vUV`.
   * @example
   * ```ts
   * const groundBit: ShaderBit = {
   *   name: 'ground',
   *   attributes: { aPosition: 'float32x3' },
   *   bindings: { pipe: { uGroundMatrix: 'mat4x4<f32>' } },
   *   gpu: {
   *     vertex: {
   *       source: `
   *         @vertex fn mainVertex(input: VertexInput) -> VertexOutput {
   *           var output: VertexOutput;
   *
   *           var position = vec4<f32>(input.aPosition, 1.0);
   *           var normal = vec3<f32>(0.0, 1.0, 0.0);
   *           var tangent = vec3<f32>(0.0);
   *           var uv = vec2<f32>(0.0);
   *           var modelMatrix = pipe.uGroundMatrix;
   *
   *           {{vertexInput}}
   *           {{vertexBeforeTransform}}
   *
   *           var worldPosition = modelMatrix * position;
   *           let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
   *           var worldNormal = modelMatrix3 * normal;
   *           var clipPosition = camera.uViewProjectionMatrix * worldPosition;
   *
   *           {{vertexAfterTransform}}
   *           {{vertexEnd}}
   *
   *           output.position = clipPosition;
   *           output.vPosition = worldPosition.xyz;
   *           output.vNormal = worldNormal;
   *           output.vUV = uv;
   *
   *           return output;
   *         }
   *       `,
   *     },
   *   },
   *   gl: {
   *     vertex: {
   *       source: `
   *         void main() {
   *           vec4 position = vec4(aPosition, 1.0);
   *           vec3 normal = vec3(0.0, 1.0, 0.0);
   *           vec3 tangent = vec3(0.0);
   *           vec2 uv = vec2(0.0);
   *           mat4 modelMatrix = uGroundMatrix;
   *
   *           {{input}}
   *           {{storeAccess}}
   *           {{beforeTransform}}
   *
   *           vec4 worldPosition = modelMatrix * position;
   *           mat3 modelMatrix3 = mat3(modelMatrix);
   *           vec3 worldNormal = modelMatrix3 * normal;
   *           gl_Position = uViewProjectionMatrix * worldPosition;
   *
   *           {{afterTransform}}
   *           {{end}}
   *
   *           vPosition = worldPosition.xyz;
   *           vNormal = worldNormal;
   *           vUV = uv;
   *         }
   *       `,
   *     },
   *   },
   * };
   *
   * const groundBits = [groundBit];
   * const groundInputs: MaterialShaderInputs = { uv: 'float32x2' };
   *
   * const shader = session.renderer.material3d.compileMaterialShader(
   *   material,
   *   draw.passBit,
   *   session,
   *   groundBits,
   *   groundInputs,
   * );
   *
   * shader.groups[0] = session.globalBindGroup;
   * shader.groups[1] = draw.cameraData.bindGroup;
   * shader.groups[2] = groundBindGroup;
   * session.renderer.encoder.draw({ geometry: groundGeometry, shader, state: material.state });
   * ```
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
    let entry = this._pipeShaders.get(material, passBit, bits, inputs, view3d);

    if (!entry) {
      const pass = view3d.passByBit[passBit];
      const ownDescriptor = material._passes[passBit]?.shaderDescriptor || pass.descriptor?.shaderDescriptor;
      const descriptor = ownDescriptor?.template
        ? ownDescriptor
        : this._passShaderDescriptor(material, pass, view3d, ownDescriptor, inputs);
      const store = this._renderer.renderPipes.view3d.materialStoreBuffer;

      store.register(material);
      store.update();
      entry = this._pipeShaders.set(
        material,
        passBit,
        bits,
        inputs,
        view3d,
        this.compileShader(bits, descriptor, material),
      );
    }

    if (entry.bindsMaterial) entry.shader.groups[MATERIAL_GROUP] = material._getBindGroup();

    return entry.shader;
  }

  /** @internal */
  public compileIsolatedShader(bits: ShaderBit[], template: ShaderBitTemplate, groups: ShaderGroups): Shader {
    return Shader.from({ gpu: compileWgslSource({ bits, template }), groups });
  }

  /**
   * Lists the pipe's bits first, which bring its stores and its vertex stage, and its trailing bits last, after the
   * descriptor's, as the mesh pipe's position, morph and skinning bits need. Every bit added here joins the key. A
   * shader whose bits read the material gets its layout bit. The bit's name and the form join the key, so the
   * material is checked only when the shader compiles
   * @internal
   */
  public compileShader(
    pipeBits: readonly ShaderBit[],
    descriptor: ShaderDescriptor,
    material: BaseMaterial3D,
    pipeTrailingBits?: readonly ShaderBit[],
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
      finalBits.push(globalBitGpu);
      key += `${globalBitGpu.name}|`;
    }
    if (descriptor.includeCamera ?? true) {
      finalBits.push(cameraBit);
      key += `${cameraBit.name}|`;
    }

    const bits = descriptor.bitsGpu;
    const materialLayoutBit = material._materialLayoutBit;
    const readingBit = firstBitReadingMaterial(bits);
    const readsMaterial = readingBit >= 0;
    for (let i = 0; i < bits.length; i++) {
      if (i === readingBit) finalBits.push(materialLayoutBit);
      finalBits.push(bits[i]);
    }
    key += descriptor.keyGpu;

    if (pipeTrailingBits) {
      for (let i = 0; i < pipeTrailingBits.length; i++) {
        assertBitIdentity(pipeTrailingBits[i]);
        finalBits.push(pipeTrailingBits[i]);
        key += `|${pipeTrailingBits[i].name}`;
      }
    }

    if (instanceLayout && readsInstanceData(finalBits)) key += `|inst:${instanceLayout.key}`;

    if (readsMaterial) key += `|${materialLayoutBit.name}|${form}`;

    let entry = this._shaderCache.get(key);

    if (!entry) {
      const gpu = compileWgslSource({
        bits: finalBits,
        template: descriptor.template!,
        extraPlugins: readsMaterial ? MATERIAL_PLUGINS[form] : undefined,
        instanceLayout,
        outputLocations: descriptor.outputLocations,
      });

      assertBindGroups(gpu.bits, descriptor.template!);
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

      entry = { shader: Shader.from({ gpu, overrides: descriptor.overrides }), bindsMaterial: readsMaterial };
      this._shaderCache.set(key, entry);
    }

    return entry;
  }

  /**
   * Writes the mesh's shader, state and topology for `pass` into its pass entry, in place, since
   * other code holds the entry; it drops the merged shader, which `ensureMergedShader` rebuilds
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
        `[MaterialSystemGpu] The '${pass.name}' pass draws ${material.constructor.name} with a shader that has no ` +
          "template. Give the pass a `level`, such as 'shape', to draw it with the material's own bits, or " +
          'give the shader a template of its own.',
      );
    }

    const descriptor =
      ownDescriptor && ownDescriptor.template
        ? ownDescriptor
        : this._passShaderDescriptor(material, pass, view3d, ownDescriptor, meshShaderInputs(mesh));
    const { shader, bindsMaterial } = this.compileShader(
      meshPipeBitsGpu,
      descriptor,
      material,
      meshPipeTrailingBitsGpu(mesh),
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
   * Call after `ensurePassShader` has built the mesh's entry for `pass` this frame
   * @internal
   */
  public ensureMergedShader(mesh: Mesh3DData, batch: Mesh3DBatch, pass: RenderPass, view3d: View3D): Shader {
    const cache = mesh._passCache[pass.bit];
    if (cache.mergedShader) return cache.mergedShader;

    const materialEntry = mesh.material._passes[pass.bit];
    const passEntry = pass.descriptor;
    const ownDescriptor =
      (materialEntry && materialEntry.shaderDescriptor) || (passEntry && passEntry.shaderDescriptor);

    const descriptor =
      ownDescriptor && ownDescriptor.template
        ? ownDescriptor
        : this._passShaderDescriptor(mesh.material, pass, view3d, ownDescriptor, meshShaderInputs(mesh));
    cache.mergedShader = this.compileShader(
      meshPipeBitsGpu,
      descriptor,
      mesh.material,
      meshPipeTrailingBitsGpu(mesh),
      batch.instanceStoreBuffer?.layout,
      'merged',
    ).shader;

    return cache.mergedShader;
  }

  /**
   * Bits share slots and run in list order, so the order is load-bearing: normals settle before the
   * material's bits, billboarding before fog, fog before tone mapping, and the pass's output bits go last.
   * A pass's `level` then drops the bits above it, apart from the template's own. The pass's shader
   * bits and the entry's `extraBits` go after, and are never dropped. `inputs` picks the bits that read
   * the drawing pipe's attributes; an attribute it leaves out gets no bit, since the pipe's own vertex
   * stage sets that local
   * @returns `scratchDescriptor`, which the next call overwrites
   */
  private _passShaderDescriptor(
    material: BaseMaterial3D,
    pass: RenderPass,
    view3d: View3D,
    ownDescriptor?: ShaderDescriptor,
    inputs?: MaterialShaderInputs,
  ): ShaderDescriptor {
    const fogBit = material.fog ? view3d._fogBit : null;
    const toneBit = view3d._toneMappingBit;
    const vertexColored = !!inputs?.color && material.vertexColors;
    const colorSpaceBit = selectColorSpaceBit(material, toneBit, !!fogBit || vertexColored);
    const materialDescriptor = material.getPrimaryDescriptor(view3d);

    const bitsGpu: ShaderBit[] = [globalBitGpu, layoutBit, colorSpaceBit];
    const templateBitCount = bitsGpu.length;

    if (inputs?.normal) bitsGpu.push(normalBit);
    if (inputs?.uv) bitsGpu.push(getUvsBit(inputs.uv));
    if (material.doubleSided) bitsGpu.push(doubleSidedNormalBit);

    if (material.flatShading) bitsGpu.push(flatShadingBit);

    const normalTexture = material.textures.normal;
    const hasTangent = !!inputs?.tangent;

    if (normalTexture && normalTexture !== NORMAL_MAP && inputs?.uv) {
      bitsGpu.push(hasTangent ? tangentNormalMappingBit : normalMappingBit);
    }

    if (vertexColored) {
      bitsGpu.push(vertexColorBit);
    }

    const lit = material.lit;

    const billboard = inputs?.billboard;

    if (billboard && billboard !== 'none') {
      bitsGpu.push(getMeshBillboardBit(billboard, lit));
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
   * Leaves the programs, which pixi's process-wide program cache owns; the batcher holds no GPU
   * resources, its bind groups belonging to each `DrawCommandList`
   * @internal
   */
  public destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    for (const { shader } of this._shaderCache.values()) shader.destroy();
    (this._shaderCache as Map<string, { shader: Shader; bindsMaterial: boolean }> | null) = null;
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
