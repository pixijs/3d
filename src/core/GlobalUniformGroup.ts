import { UniformGroup } from 'pixi.js';
import type { UniformData } from 'pixi.js';

import type { View3D } from '../scene/View3D';
import { MAX_LIGHTS } from './lightLimits';
import { MAX_SHADOW_SLOTS } from './render-passes/shadow/shadowPassUtils';
import type { GlobalUniforms } from './shader/globalUniforms';

/**
 * Builds the uniform group every 3D shader reads as `global`, its keys in the order `globalBitGpu` and
 * `globalBitGl` declare them, since pixi lays the buffer out in key order. It's static, so packed lights and
 * shadows upload only when each pipe's `_updateGlobalUniforms` calls `update()`, every frame.
 * @param lightData - `LightDataList.data`, held as `uLightData`, so packing a light writes the uniform.
 * @param shadowData - `ShadowDataList.data`, held as `uShadowData`.
 * @param extra - A backend's own uniforms, laid out before the light data.
 * @param viewUniforms - `View3D.globalUniforms`, laid out last, the order `createGlobalUniformsBit` declares them in.
 * @internal
 */
export function createGlobalUniformGroup<TExtra extends Record<string, UniformData> = Record<never, UniformData>>(
  lightData: Float32Array,
  shadowData: Float32Array,
  extra?: TExtra,
  viewUniforms?: Record<string, UniformData>,
) {
  return new UniformGroup(
    { ...engineGlobalUniforms(lightData, shadowData, extra), ...(viewUniforms as Record<never, UniformData>) },
    { isStatic: true, ubo: true },
  );
}

function engineGlobalUniforms<TExtra extends Record<string, UniformData>>(
  lightData: Float32Array,
  shadowData: Float32Array,
  extra?: TExtra,
) {
  return {
    uGlobalLightParams: { value: new Float32Array([0, 0, 0, 0]), type: 'vec4<f32>' },
    uTime: { value: 0, type: 'f32' },
    uFogColor: { value: new Float32Array([0, 0, 0]), type: 'vec3<f32>' },
    uDisplayExposure: { value: 1, type: 'f32' },
    uFogParams: { value: new Float32Array([0, 0, 0]), type: 'vec3<f32>' },
    uExposure: { value: 1, type: 'f32' },
    uHemisphereSky: { value: new Float32Array([0, 0, 0]), type: 'vec3<f32>' },
    uHemisphereGround: { value: new Float32Array([0, 0, 0]), type: 'vec3<f32>' },
    uHemisphereUp: { value: new Float32Array([0, 1, 0]), type: 'vec3<f32>' },
    ...(extra as TExtra),
    uLightData: { value: lightData, type: 'vec4<f32>', size: MAX_LIGHTS * 4 },
    uShadowData: { value: shadowData, type: 'vec4<f32>', size: MAX_SHADOW_SLOTS * 6 },
  } satisfies Record<string, UniformData>;
}

/**
 * The uniforms both backends' global groups hold, which a view's own `globalUniforms` can't reuse; a backend's own
 * names, such as WebGL's `uEnvironmentMaxMipLevel`, are checked at compile instead
 * @internal
 */
export const ENGINE_GLOBAL_UNIFORM_NAMES: ReadonlySet<string> = new Set(
  Object.keys(engineGlobalUniforms(new Float32Array(0), new Float32Array(0))),
);

/** @internal */
export type GlobalUniformGroup<TExtra extends Record<string, UniformData> = Record<never, UniformData>> = ReturnType<
  typeof createGlobalUniformGroup<TExtra>
>;

/**
 * Copies {@link View3D#globalUniforms} into the view's group each frame, since a scalar can't be held by reference
 * @internal
 */
export function writeViewGlobalUniforms(group: UniformGroup, view3d: View3D): void {
  if (!view3d._globalUniformsBit) return;

  const uniforms = group.uniforms as Record<string, unknown>;
  const values: GlobalUniforms = view3d.globalUniforms;

  for (const name in view3d._globalUniformTypes) uniforms[name] = values[name];
}
