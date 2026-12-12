import type { ShaderBit } from '../ShaderBit';

/**
 * Flattens casters past an orthographic shadow map's near plane onto it; `ShadowRenderPassBase._commitCascadeCamera`
 * keeps them from being culled. `uProjectionMatrix[3][3]` is 0 for a spot light's perspective map, which still clips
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
