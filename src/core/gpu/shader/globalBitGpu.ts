import { BindGroup, Texture, TextureStyle } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import type { View3D } from '../../../scene/View3D';
import { View3DGlobalData } from '../../../scene/View3DGlobalData';
import { createGlobalUniformGroup, USER_UNIFORM_VEC4S } from '../../GlobalUniformGroup';
import { MAX_LIGHTS } from '../../lightLimits';
import { MAX_SHADOW_SLOTS } from '../../render-passes/shadow/shadowPassUtils';
import { LightStructGpu } from '../../shader/bits/shaderStructs';
import type { ShaderBit } from '../../shader/ShaderBit';
import { CUBETEXTURE_EMPTY, DEPTH_EMPTY, DEPTH_VIEW_PLACEHOLDER, UINT_EMPTY } from '../../textures/DefaultTextures';

/**
 * Uniform members keep `createGlobalUniformGroup`'s key order, and every binding needs a resource of
 * its name in `getGlobalGpuData`. It declares no storage buffer, so the sky and effect shaders, which
 * include it, spend none of WebGPU's default of 8 per stage
 * @internal
 */
export const globalBitGpu: ShaderBit = {
  name: 'global',
  structs: {
    Light: LightStructGpu,
  },
  bindings: {
    global: {
      /** Ambient in `xyz`; `w` holds the light count, which no shader reads */
      uGlobalLightParams: 'vec4<f32>',
      uTime: 'f32',
      /** Premultiplied by `uExposure`, since the fog bits run after the template applies exposure */
      uFogColor: 'vec3<f32>',
      /** `uExposure` raised to `1 / 2.2`, for shaders that run in display space */
      uDisplayExposure: 'f32',
      /** `(near, far, density)` */
      uFogParams: 'vec3<f32>',
      uExposure: 'f32',
      /**
       * Sky colour; it and the next two members are written only under a `Hemisphere` environment, the
       * only one whose bits read them
       */
      uHemisphereSky: 'vec3<f32>',
      uHemisphereGround: 'vec3<f32>',
      uHemisphereUp: 'vec3<f32>',
      /** Four `vec4` per light, as `LightDataList` lays them out */
      uLightData: `array<vec4<f32>, ${MAX_LIGHTS * 4}>`,
      uShadowData: `array<vec4<f32>, ${MAX_SHADOW_SLOTS * 6}>`,
      /** `View3D.userUniforms`; last, as it is the last key of the group */
      uUser: `array<vec4<f32>, ${USER_UNIFORM_VEC4S}>`,
      uSampler: 'sampler',
      uEnvironmentTexture: 'texture_cube<f32>',
      uBrdfLutTexture: 'texture_2d<f32>',
      uBrdfLutSampler: 'sampler',
      uShadowMap: 'texture_depth_2d_array',
      uShadowSampler: 'sampler_comparison',
      uOpaqueDepthTexture: 'texture_depth_2d',
      uOpaqueColorTexture: 'texture_2d<f32>',
      /** `u32` texels, so `getMaterial` reads exact bits */
      uMaterialStorage: 'texture_2d<u32>',
    },
  },
  /** The `Light.kind` values, as `LightDataList` writes them */
  gpu: {
    header: /*wgsl*/ `
const LIGHT_DIRECTIONAL: f32 = 0.0;
const LIGHT_POINT: f32 = 1.0;
const LIGHT_SPOT: f32 = 2.0;
`,
  },
};

/**
 * Made on first use, and freed as `View3DGlobalData` says; the uniform buffer is made here so it can
 * opt out of the renderer GC before a bundle bakes it
 * @internal
 */
export function getGlobalGpuData(view3d: View3D, renderer: WebGPURenderer): View3DGlobalData {
  let data = view3d._gpuData[renderer.uid];
  if (!data) {
    const globalUniformGroup = createGlobalUniformGroup(
      view3d._lightDataList.data,
      view3d._shadowDataList.data,
      view3d.userUniforms,
    );

    renderer.ubo.ensureUniformGroup(globalUniformGroup);
    globalUniformGroup.buffer!.autoGarbageCollect = false;

    const style = new TextureStyle();
    style.addressMode = 'repeat';

    const shadowStyle = new TextureStyle();
    shadowStyle.compare = 'less';

    /** `transmissionBit` also blurs the opaque copy through this sampler, so it needs linear mip filtering */
    const brdfLutStyle = new TextureStyle();
    brdfLutStyle.addressMode = 'clamp-to-edge';

    const group = new BindGroup({
      global: globalUniformGroup,
      uSampler: style,
      uEnvironmentTexture: CUBETEXTURE_EMPTY.source,
      uBrdfLutTexture: Texture.EMPTY.source,
      uBrdfLutSampler: brdfLutStyle,
      uShadowMap: DEPTH_EMPTY.source,
      uShadowSampler: shadowStyle,
      uOpaqueDepthTexture: DEPTH_VIEW_PLACEHOLDER,
      uOpaqueColorTexture: Texture.EMPTY.source,
      uMaterialStorage: UINT_EMPTY.source,
    });

    data = new View3DGlobalData(globalUniformGroup, group, {
      opaqueColor: { group, slot: 'uOpaqueColorTexture' },
      opaqueDepth: { group, slot: 'uOpaqueDepthTexture' },
      shadowMap: { group, slot: 'uShadowMap' },
    });
    view3d._gpuData[renderer.uid] = data;
  }
  return data;
}
