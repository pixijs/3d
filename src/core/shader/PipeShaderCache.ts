import type { Shader } from 'pixi.js';

import type { BaseMaterial3D } from '../../materials/BaseMaterial3D';
import type { View3D } from '../../scene/View3D';
import type { MaterialShaderInputs } from './MaterialShaderInputs';
import type { ShaderBit } from './ShaderBit';

interface PipeShaderEntry {
  shader: Shader;
  bindsMaterial: boolean;
  bits: readonly ShaderBit[];
  inputs: MaterialShaderInputs | undefined;
  descriptorDirtyId: number;
  viewShaderVersion: number;
}

/**
 * The shader a pipe draws each material with in each pass, kept until an input that picks a bit changes, as
 * `MeshPassCache` keeps a mesh's; `compileMaterialShader` on each material system fills it
 * @internal
 */
export class PipeShaderCache {
  private readonly _passesByMaterial = new WeakMap<BaseMaterial3D, Record<number, PipeShaderEntry>>();

  /**
   * The kept shader, or `undefined` when it has to compile again; `bits` and `inputs` are compared as objects, and
   * a view's shader version is no other view's
   */
  public get(
    material: BaseMaterial3D,
    passBit: number,
    bits: readonly ShaderBit[],
    inputs: MaterialShaderInputs | undefined,
    view3d: View3D,
  ): PipeShaderEntry | undefined {
    const entry = this._passesByMaterial.get(material)?.[passBit];

    return entry &&
      entry.bits === bits &&
      entry.inputs === inputs &&
      entry.descriptorDirtyId === material._descriptorDirtyId &&
      entry.viewShaderVersion === view3d._meshPipe.shaderVersion &&
      !entry.shader._destroyed
      ? entry
      : undefined;
  }

  public set(
    material: BaseMaterial3D,
    passBit: number,
    bits: readonly ShaderBit[],
    inputs: MaterialShaderInputs | undefined,
    view3d: View3D,
    compiled: { shader: Shader; bindsMaterial: boolean },
  ): PipeShaderEntry {
    let passes = this._passesByMaterial.get(material);
    if (!passes)
      this._passesByMaterial.set(material, (passes = Object.create(null) as Record<number, PipeShaderEntry>));

    return (passes[passBit] = {
      shader: compiled.shader,
      bindsMaterial: compiled.bindsMaterial,
      bits,
      inputs,
      descriptorDirtyId: material._descriptorDirtyId,
      viewShaderVersion: view3d._meshPipe.shaderVersion,
    });
  }
}
