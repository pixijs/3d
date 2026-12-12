import { CubeTexture } from 'pixi.js';

import { addLinearRgb } from '../materials/BaseMaterial3D';
import type { Light } from '../scene/lights/Light';
import type { View3D } from '../scene/View3D';
import type { View3DGlobalData } from '../scene/View3DGlobalData';
import { MAX_LIGHTS } from './lightLimits';
import { RenderPassBit } from './render-passes/RenderPass';
import type { ShadowRenderPassBase } from './render-passes/shadow/ShadowRenderPassBase';
import { writeHemisphere } from './writeHemisphere';

/**
 * Packs a view's lights into its global uniforms for this frame. Calls the shadow pass's `beginFrame` first, every
 * frame, even when the pass is culled, then `prepareShadow` on each light before packing it, so the light's shadow
 * slot index is current when written
 * @param view3d - The view drawing this frame.
 * @param lights - The view's lights.
 * @param globalData - The view's global data on the drawing renderer.
 * @internal
 */
export function prepareLights(view3d: View3D, lights: Light[], globalData: View3DGlobalData): void {
  const shadowPass = view3d.passByBit[RenderPassBit.SHADOW] as ShadowRenderPassBase | undefined;

  shadowPass?.beginFrame(view3d);

  const globalUniforms = globalData.globalUniformGroup.uniforms;
  const globalLightParams = globalUniforms.uGlobalLightParams;

  globalLightParams[0] = 0;
  globalLightParams[1] = 0;
  globalLightParams[2] = 0;

  const environment = view3d.environment;
  if (environment !== null && !(environment instanceof CubeTexture)) {
    writeHemisphere(
      environment,
      globalUniforms.uHemisphereSky,
      globalUniforms.uHemisphereGround,
      globalUniforms.uHemisphereUp,
    );
  }

  const lightDataList = view3d._lightDataList;

  lightDataList.reset();

  for (let i = 0; i < lights.length; i++) {
    const light = lights[i];

    if (!light._worldVisible) continue;

    if (light.type === 'ambient') {
      addLinearRgb(globalLightParams, 0, light.color, light.intensity);
      continue;
    }

    if (lightDataList.count >= MAX_LIGHTS) continue;

    shadowPass?.prepareShadow(light, view3d);

    lightDataList.add(light);
  }

  globalLightParams[3] = lightDataList.count;
}
