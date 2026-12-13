import { extensions } from 'pixi.js';

import { ComputeSystemGpu } from '../../pipes/mesh/gpu/ComputeSystemGpu';
import { MeshSystemGpu } from '../../pipes/mesh/gpu/MeshSystemGpu';
import { EnvironmentSystem } from '../EnvironmentSystem';
import { DepthPyramidSystemGpu } from './DepthPyramidSystemGpu';
import { MipChainSystemGpu } from './MipChainSystemGpu';
import { MaterialSystemGpu } from './shader/MaterialSystemGpu';
import { View3DPipeGpu } from './View3DPipeGpu';

extensions.add(
  ComputeSystemGpu,
  DepthPyramidSystemGpu,
  EnvironmentSystem,
  MeshSystemGpu,
  MipChainSystemGpu,
  MaterialSystemGpu,
  View3DPipeGpu,
);

export * from './index';
export * from '../../pipes/mesh/gpu';
