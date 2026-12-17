import type { UniformData } from 'pixi.js';

import { ENGINE_GLOBAL_UNIFORM_NAMES } from '../GlobalUniformGroup';
import {
  bindingFields,
  bindingType,
  isStorageType,
  isUniformBufferType,
  RESOURCE_TYPES,
} from './codegen/parseBindingType';
import type { ShaderBit } from './ShaderBit';

/**
 * The WGSL type of one of a view's {@link View3DOptions#globalUniforms | globalUniforms}
 *
 * Scalars, vectors and square matrices, the types that WebGL's uniform block and WebGPU's uniform
 * buffer lay out the same way.
 * @category scene
 * @advanced
 */
export type GlobalUniformType =
  | 'f32'
  | 'i32'
  | 'u32'
  | 'vec2<f32>'
  | 'vec3<f32>'
  | 'vec4<f32>'
  | 'vec2<i32>'
  | 'vec3<i32>'
  | 'vec4<i32>'
  | 'vec2<u32>'
  | 'vec3<u32>'
  | 'vec4<u32>'
  | 'mat2x2<f32>'
  | 'mat3x3<f32>'
  | 'mat4x4<f32>';

/**
 * The values of a view's {@link View3D#globalUniforms | globalUniforms}, keyed by the names its
 * options declared
 *
 * A scalar is a `number`. A vector or matrix is a typed array of its components, matrices in
 * column order: `Float32Array` for `f32`, `Int32Array` for `i32` and `Uint32Array` for `u32`.
 * @typeParam T - The field names and types the view was made with.
 * @category scene
 * @advanced
 */
export type GlobalUniforms<T extends Record<string, GlobalUniformType> = Record<string, GlobalUniformType>> = {
  -readonly [K in keyof T]: T[K] extends infer U
    ? U extends 'f32' | 'i32' | 'u32'
      ? number
      : U extends `${string}<i32>`
        ? Int32Array
        : U extends `${string}<u32>`
          ? Uint32Array
          : Float32Array
    : never;
};

const COMPONENTS: Record<GlobalUniformType, number> = {
  f32: 1,
  i32: 1,
  u32: 1,
  'vec2<f32>': 2,
  'vec3<f32>': 3,
  'vec4<f32>': 4,
  'vec2<i32>': 2,
  'vec3<i32>': 3,
  'vec4<i32>': 4,
  'vec2<u32>': 2,
  'vec3<u32>': 3,
  'vec4<u32>': 4,
  'mat2x2<f32>': 4,
  'mat3x3<f32>': 9,
  'mat4x4<f32>': 16,
};

/** @internal */
export function createGlobalUniformValues<T extends Record<string, GlobalUniformType>>(types: T): GlobalUniforms<T> {
  const values: GlobalUniforms = {};

  for (const name in types) {
    const type = types[name];
    const size = COMPONENTS[type];

    if (size === 1) values[name] = 0;
    else if (type.endsWith('<i32>')) values[name] = new Int32Array(size);
    else if (type.endsWith('<u32>')) values[name] = new Uint32Array(size);
    else values[name] = new Float32Array(size);
  }

  return values as GlobalUniforms<T>;
}

/**
 * The view's fields as uniforms, holding its own arrays, so a vector written in place needs no copy
 * @internal
 */
export function globalUniformData(
  types: Readonly<Record<string, GlobalUniformType>>,
  values: GlobalUniforms,
): Record<string, UniformData> {
  const data: Record<string, UniformData> = {};

  for (const name in types) data[name] = { value: values[name], type: types[name] };

  return data;
}

function engineNameError(name: string): Error {
  return new Error(
    `The View3D global uniform '${name}' has the name of one of the engine's own global uniforms. ` +
      `Rename it in \`globalUniforms\`, such as to 'my${name.charAt(0).toUpperCase()}${name.slice(1)}'.`,
  );
}

/**
 * Declares the view's fields in `global` after the engine's, the order the view's uniform group appends them in; named
 * by the fields and their types, so views with the same fields share shaders, and `null` with no fields. Throws for a
 * field named like an engine uniform, which the group would overwrite in the engine's slot
 * @internal
 */
export function createGlobalUniformsBit(types: Readonly<Record<string, GlobalUniformType>>): ShaderBit | null {
  const names = Object.keys(types);
  if (names.length === 0) return null;

  for (const name of names) if (ENGINE_GLOBAL_UNIFORM_NAMES.has(name)) throw engineNameError(name);

  return {
    name: `globalUniforms:${names.map((name) => `${name}=${types[name]}`).join(',')}`,
    bindings: { global: { ...types } },
  };
}

/**
 * Throws, naming the field and the fix, for a bit that lists a uniform under `bindings.global` that neither the
 * engine's global bit nor the view's declares, or lists one ahead of the engine's bit: the block takes its order from
 * the first bit to declare each field, so either would no longer match the buffer the view binds. Also throws for a
 * view field named like a backend's own global, such as a texture, which `createGlobalUniformsBit` can't see
 * @internal
 */
export function assertGlobalUniforms(
  bits: readonly ShaderBit[],
  engineBit: ShaderBit,
  viewBit: ShaderBit | null,
  compiledWithoutView = false,
): void {
  const engineFields = engineBit.bindings!.global!;
  const viewFields = viewBit?.bindings!.global;
  let afterEngine = false;

  if (viewFields) {
    for (const name in viewFields) if (name in engineFields) throw engineNameError(name);
  }

  for (const bit of bits) {
    if (bit === engineBit) afterEngine = true;
    const global = bit.bindings?.global;
    if (!global || bit === engineBit || bit === viewBit) continue;

    for (const { name, spec, uniformGroup } of bindingFields(global, 'global')) {
      const type = bindingType(spec);
      if (uniformGroup !== 'global' || RESOURCE_TYPES.has(type) || isStorageType(type) || isUniformBufferType(type)) {
        continue;
      }
      if (!afterEngine) {
        throw new Error(
          `The shader bit '${bit.name}' lists '${name}' under \`bindings.global\` ahead of the engine's global ` +
            `uniforms, which would reorder the view's uniform block. Leave it out of the bit's bindings: every ` +
            `shader in a view already declares the engine's and the view's global uniforms.`,
        );
      }
      if (name in engineFields || (viewFields && name in viewFields)) continue;

      throw new Error(
        `The shader bit '${bit.name}' lists '${name}' under \`bindings.global\`, but the view has no global ` +
          `uniform of that name. Declare it when you make the view: ` +
          `\`new View3D({ globalUniforms: { ${name}: '${type}' } })\`.` +
          (compiledWithoutView ? ' Then pass that view to `compileViewShader` as its third argument.' : ''),
      );
    }
  }
}
