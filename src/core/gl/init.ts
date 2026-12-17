import { extensions } from 'pixi.js';

import { MeshSystemGl } from '../../pipes/mesh/gl/MeshSystemGl';
import { EnvironmentSystem } from '../EnvironmentSystem';
import { MaterialSystemGl } from './shader/MaterialSystemGl';
import { View3DPipeGl } from './View3DPipeGl';

extensions.add(EnvironmentSystem, MeshSystemGl, MaterialSystemGl, View3DPipeGl);

export * from './index';
export * from '../../pipes/mesh/gl';
