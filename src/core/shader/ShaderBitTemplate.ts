/**
 * One bind group of a {@link ShaderBitTemplate}: its name, or its name with options
 *
 * A bare name is the same as `{ name }` with every option off.
 * @category rendering
 * @advanced
 */
export type TemplateBindGroup =
  | string
  | {
      /** The group's name, which bits use as the key of their `bindings` */
      readonly name: string;
      /**
       * Whether WebGL declares the group's uniform fields as one `std140` uniform block, named after
       * the group, rather than as plain uniforms
       *
       * A block doesn't count against the device's uniform vector limit. The `UniformGroup` bound to
       * the group must then be made with `ubo: true`. WebGPU ignores it.
       * @default false
       */
      readonly ubo?: boolean;
    };

/** @internal */
export interface ResolvedBindGroup {
  readonly name: string;
  readonly ubo: boolean;
}

/**
 * The source a shader compiles from: its entry points, with `{{slot}}` markers the bits fill
 *
 * `{{header}}` takes every bit's header code and the generated declarations for the attributes,
 * varyings and bindings. Every other marker takes the bits' code for that slot, in bit order, and a
 * marker no bit fills is removed.
 *
 * The WGSL template holds both entry points, so its slots carry the stage as a prefix: a bit's
 * `vertex.body` fills `{{vertexBody}}`. Each GLSL template holds one stage, so `vertex.body` fills
 * the vertex template's `{{body}}`. To write the bits' `outputs`, a template adds the slots
 * {@link ShaderBit#outputs} lists; any other template writes its fragment outputs itself. To take
 * a pipe's `fragment.fetch`, a WGSL template writes its fragment entry as
 * `fn mainFragment({{fragmentInputParam}})` and opens it with `{{fragmentFetch}}`.
 *
 * A template that draws meshes needs the vertex `deform` slot, where the engine skins and morphs them, and on WebGPU
 * the vertex `fetch` slot, where it reads each mesh;
 * [Toon and custom materials](../../extras/__docs__/custom-materials.md#adding-your-own-shader-code) lists what to
 * declare around them.
 *
 * Shaders are cached by template identity, so build a template once and don't change it.
 * @example
 * ```ts
 * const myMeshTemplate: ShaderBitTemplate = {
 *   bindGroups: [{ name: 'global', ubo: true }, 'camera', 'pipe', 'batch'],
 *   gpu: `
 *     {{header}}
 *     {{textureGetters}}
 *     {{vertexHeader}}
 *
 *     @vertex
 *     fn mainVertex(
 *       input: VertexInput,
 *       @builtin(instance_index) instanceIndex: u32,
 *       @builtin(vertex_index) vertexIndex: u32
 *     ) -> VertexOutput {
 *       var output: VertexOutput;
 *       var position: vec4<f32>;
 *       var normal = vec3<f32>(0.0, 0.0, 1.0);
 *       var tangent: vec3<f32>;
 *       var uv: vec2<f32>;
 *       var modelMatrix: mat4x4<f32>;
 *       var vMaterialIndex: u32;
 *
 *       {{vertexFetch}}
 *       {{vertexInput}}
 *       {{vertexStoreAccess}}
 *       {{vertexDeform}}
 *       {{vertexBeforeTransform}}
 *
 *       var worldPosition = modelMatrix * position;
 *       let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
 *       let normalScale = 1.0 / vec3<f32>(
 *         dot(modelMatrix3[0], modelMatrix3[0]),
 *         dot(modelMatrix3[1], modelMatrix3[1]),
 *         dot(modelMatrix3[2], modelMatrix3[2])
 *       );
 *       var worldNormal = modelMatrix3 * (normal * normalScale);
 *       var clipPosition = camera.uViewProjectionMatrix * worldPosition;
 *
 *       {{vertexAfterTransform}}
 *       {{vertexEnd}}
 *
 *       output.position = clipPosition;
 *       output.vPosition = worldPosition.xyz;
 *       output.vNormal = worldNormal;
 *       output.vUV = uv;
 *       output.vMaterialIndex = vMaterialIndex;
 *       return output;
 *     }
 *
 *     @fragment
 *     fn mainFragment({{fragmentInputParam}}) -> @location(0) vec4<f32> {
 *       {{fragmentFetch}}
 *       var normal = normalize(input.vNormal);
 *       var albedo = vec3<f32>(1.0);
 *       var finalColor: vec3<f32>;
 *       var alpha = 1.0;
 *       let vMaterialIndex = input.vMaterialIndex;
 *
 *       {{fragmentStoreAccess}}
 *       {{fragmentMaterial}}
 *       finalColor = albedo;
 *       {{fragmentLighting}}
 *       finalColor *= inputExposure(global.uExposure, global.uDisplayExposure);
 *       {{fragmentEnd}}
 *
 *       return vec4<f32>(finalColor * alpha, alpha);
 *     }
 *   `,
 *   gl: {
 *     vertex: `#version 300 es
 *       {{header}}
 *       {{textureGetters}}
 *
 *       void main() {
 *         vec4 position;
 *         vec3 normal = vec3(0.0, 0.0, 1.0);
 *         vec3 tangent = vec3(0.0);
 *         vec2 uv = vec2(0.0);
 *         mat4 modelMatrix;
 *
 *         {{input}}
 *         {{storeAccess}}
 *         {{deform}}
 *         {{beforeTransform}}
 *
 *         vec4 worldPosition = modelMatrix * position;
 *         mat3 modelMatrix3 = mat3(modelMatrix);
 *         vec3 normalScale = 1.0 / vec3(
 *           dot(modelMatrix3[0], modelMatrix3[0]),
 *           dot(modelMatrix3[1], modelMatrix3[1]),
 *           dot(modelMatrix3[2], modelMatrix3[2])
 *         );
 *         vec3 worldNormal = modelMatrix3 * (normal * normalScale);
 *         gl_Position = uViewProjectionMatrix * worldPosition;
 *
 *         {{afterTransform}}
 *         {{end}}
 *
 *         vPosition = worldPosition.xyz;
 *         vNormal = worldNormal;
 *         vUV = uv;
 *       }
 *     `,
 *     fragment: `#version 300 es
 *       {{header}}
 *       {{textureGetters}}
 *       out vec4 fragColor;
 *
 *       void main() {
 *         vec3 normal = normalize(vNormal);
 *         vec3 albedo = vec3(1.0);
 *         vec3 finalColor;
 *         float alpha = 1.0;
 *
 *         {{storeAccess}}
 *         {{material}}
 *         finalColor = albedo;
 *         {{lighting}}
 *         finalColor *= inputExposure(uExposure, uDisplayExposure);
 *         {{end}}
 *
 *         fragColor = vec4(finalColor * alpha, alpha);
 *       }
 *     `,
 *   },
 * };
 * ```
 * @category rendering
 * @advanced
 */
export interface ShaderBitTemplate {
  /**
   * The bind groups the shader binds, in `@group` index order
   *
   * A template that draws meshes lists `global`, `camera` and `pipe` in that order, since the
   * engine binds them by index, and a material's template adds `batch` after them for the
   * material's data. The `pipe` group holds what the drawing pipe's vertex stage reads, such as the mesh pipe's
   * stores or grass's own values, and a template that draws meshes without it throws at compile. List `global` as
   * `{ name: 'global', ubo: true }` wherever it appears, or the compile throws.
   */
  readonly bindGroups: readonly TemplateBindGroup[];

  /** The WGSL source for WebGPU, holding both entry points, named `mainVertex` and `mainFragment` */
  readonly gpu?: string;

  /** The GLSL sources for WebGL, one per stage, each with a `#version 300 es` line */
  readonly gl?: {
    /** GLSL vertex shader template */
    readonly vertex: string;
    /** GLSL fragment shader template */
    readonly fragment: string;
  };

  /** @internal */
  _uid?: number;
}

/** @internal */
export function resolveBindGroups(template: ShaderBitTemplate): readonly ResolvedBindGroup[] {
  return template.bindGroups.map((group) =>
    typeof group === 'string' ? { name: group, ubo: false } : { name: group.name, ubo: group.ubo ?? false },
  );
}
