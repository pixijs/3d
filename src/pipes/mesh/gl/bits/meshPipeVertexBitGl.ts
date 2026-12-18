import { glTexelAddress } from '../../../../core/buffers/dataTextureLayout';
import type { ShaderBit } from '../../../../core/shader/ShaderBit';
import {
  MESH3D_LANE_BONES,
  MESH3D_LANE_GEOMETRY,
  MESH3D_LANE_MATERIAL,
  MESH3D_LANE_MORPH_WEIGHT,
  MESH3D_STORE_STRIDE,
} from '../../stores/Mesh3DDataStoreBuffer';

const TEXELS_PER_ROW = MESH3D_STORE_STRIDE / 4;

const COMPONENT = ['x', 'y', 'z', 'w'];
const at = (lane: number) => ({ texel: lane >> 2, component: COMPONENT[lane & 3] });

/**
 * Reads one `u32` lane of the mesh's store row, for a bit in a slot after `input`, where `meshPipeVertexBitGl`
 * declares `storeTexel`
 * @internal
 */
export function fetchStoreLaneGl(lane: number): string {
  const { texel, component } = at(lane);
  return `fetchStoreTexel(storeTexel + ${texel}).${component}`;
}

const BONES = at(MESH3D_LANE_BONES);
const GEOMETRY = at(MESH3D_LANE_GEOMETRY);
const MORPH = at(MESH3D_LANE_MORPH_WEIGHT);
const MATERIAL = at(MESH3D_LANE_MATERIAL);

/**
 * The mesh pipe's fetch, the GLSL twin of `meshPipeVertexBitGpu`: one fetch reads three lanes, which
 * `Mesh3DDataStoreBuffer` keeps in one texel. It fills `input`, the slot a pass's own template has too, and reads the
 * textures `meshPipeBitGl` declares
 * @internal
 */
export const meshPipeVertexBitGl: ShaderBit = {
  name: 'meshPipeVertexGl',
  gl: {
    vertex: {
      header: /* glsl */ `
      uniform int uInstanceBase;

      uvec4 fetchStoreTexel(int texel) {
        return texelFetch(uMeshStoreTexture, ${glTexelAddress('texel')}, 0);
      }
      `,
      input: /* glsl */ `
      int instanceSlot = uInstanceBase + gl_InstanceID;
      uvec4 renderInstance = texelFetch(uRenderInstanceTexture, ${glTexelAddress('instanceSlot')}, 0);

      int storeTexel = int(renderInstance.x) * ${TEXELS_PER_ROW};

      modelMatrix = uBatchWorldMatrix * mat4(
        uintBitsToFloat(fetchStoreTexel(storeTexel)),
        uintBitsToFloat(fetchStoreTexel(storeTexel + 1)),
        uintBitsToFloat(fetchStoreTexel(storeTexel + 2)),
        uintBitsToFloat(fetchStoreTexel(storeTexel + 3)));

      uvec4 indexLanes = fetchStoreTexel(storeTexel + ${BONES.texel});
      float bonePitIndex = float(indexLanes.${BONES.component});
      vec2 morphData = vec2(
        float(fetchStoreTexel(storeTexel + ${MORPH.texel}).${MORPH.component}),
        float(int(indexLanes.${GEOMETRY.component})));
      `,
    },
  },
};

/**
 * Sets the material's row from `meshPipeVertexBitGl`'s `indexLanes`. The mesh pipe passes it to the compile apart
 * from its bits, since only the engine's template declares `vMaterialIndex`
 * @internal
 */
export const materialRowBitGl: ShaderBit = {
  name: 'materialRowGl',
  gl: {
    vertex: {
      input: /* glsl */ `vMaterialIndex = indexLanes.${MATERIAL.component};`,
    },
  },
};
