import type { TestScene } from '@test-utils';

import { depthOfFieldScene } from './helpers/depthOfFieldScene';

export const scene: TestScene = depthOfFieldScene({
  focusDistance: 7.3,
  focusRange: 0.6,
  focusFalloff: 0.6,
  maxBlur: 10,
  quality: 'high',
});
