import { describe, expect, it } from 'vitest';

import { createGlobalUniformGroup } from '~/core/GlobalUniformGroup';

describe('createGlobalUniformGroup', () => {
  const lightData = new Float32Array(4);
  const shadowData = new Float32Array(4);
  const userData = new Float32Array(32);

  it('is static and a uniform block', () => {
    const group = createGlobalUniformGroup(lightData, shadowData, userData);

    expect(group.isStatic).toBe(true);
    expect(group.ubo).toBe(true);
  });

  it('uses the passed arrays as the light, shadow and user uniforms, last, after any extra uniforms', () => {
    const group = createGlobalUniformGroup(lightData, shadowData, userData, { uExtra: { value: 0, type: 'f32' } });

    expect(group.uniforms.uLightData).toBe(lightData);
    expect(group.uniforms.uShadowData).toBe(shadowData);
    expect(group.uniforms.uUser).toBe(userData);
    expect(Object.keys(group.uniformStructures).slice(-3)).toEqual(['uLightData', 'uShadowData', 'uUser']);
  });
});
