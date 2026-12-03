import type { ShaderBit } from '../ShaderBit';

/**
 * Clamps a caster's depth to the near plane of an orthographic shadow map, as a GPU depth clamp would, so a caster
 * between a directional light and its cascade still casts; `ShadowRenderPassBase._commitCascadeCamera` keeps such
 * casters from being culled. `uProjectionMatrix[3][3]` is 1 for orthographic and 0 for perspective, so a spot
 * light's map, whose near plane sits at the light, still clips
 * @internal
 */
export const shadowDepthClampBit: ShaderBit = {
  name: 'shadowDepthClamp',
  gpu: {
    vertex: {
      end: /* wgsl */ `
  clipPosition.z = select(clipPosition.z, max(clipPosition.z, 0.0), camera.uProjectionMatrix[3][3] == 1.0);`,
    },
  },
  gl: {
    vertex: {
      end: /* glsl */ `
  gl_Position.z = uProjectionMatrix[3][3] == 1.0 ? max(gl_Position.z, -1.0) : gl_Position.z;`,
    },
  },
};
