/**
 * The meshlet draw's vertex fetch, which the engine's vertex stage runs first in place of reading a vertex buffer
 *
 * There is no vertex buffer. The fetch finds its cluster in the pass's visible list, whose items are a mesh's row and
 * a cluster's number, then the vertex's number in the cluster's data, then the vertex itself, all in storage buffers.
 * The indexed draw's index holds the cluster's place in the list and the vertex's slot in the cluster, as
 * `indexShader.ts` writes it. The instance draw, for what the index buffer has no room for, takes an instance per
 * cluster and a vertex per corner. `compilePassShader` wraps either in a material's whole shader, so the meshes are
 * lit, textured, shadowed, fogged and tone mapped like any mesh.
 */

import type { ShaderBit, ShaderBitTemplate } from '@pixi/3d';
import type { Shader, WebGPURenderer } from 'pixi.js';

import { MESHLET_STRIDE, MESHLET_VERTICES, SLOT_SHIFT } from './meshletLayout';

/** Undoes the octahedral packing `packVertices` writes into each vertex's fourth float */
const MESHLET_WGSL = /* wgsl */ `
const MESHLET_STRIDE: u32 = ${MESHLET_STRIDE}u;
const MESHLET_VERTICES: u32 = ${MESHLET_VERTICES}u;

fn meshletNormal(packed: u32) -> vec3<f32> {
  let folded = unpack2x16snorm(packed);
  var normal = vec3<f32>(folded.x, folded.y, 1.0 - abs(folded.x) - abs(folded.y));
  let fold = max(-normal.z, 0.0);

  normal.x += select(fold, -fold, normal.x >= 0.0);
  normal.y += select(fold, -fold, normal.y >= 0.0);
  return normalize(normal);
}
`;

/** The indexed draw's first lines: the index is the cluster's place in the list over the vertex's slot in it */
const INDEXED_FETCH = /* wgsl */ `let item = uMeshletVisible[vertexIndex >> ${SLOT_SHIFT}u];
  let vertexNumber = uMeshletData[item.y * MESHLET_STRIDE + (vertexIndex & ${(1 << SLOT_SHIFT) - 1}u)];`;

/** The instance draw's first lines: an instance a cluster, and three vertices for each of its triangles */
const INSTANCE_FETCH = /* wgsl */ `let item = uMeshletVisible[instanceIndex];
  let triangle = uMeshletData[item.y * MESHLET_STRIDE + MESHLET_VERTICES + vertexIndex / 3u];
  let vertexNumber = uMeshletData[item.y * MESHLET_STRIDE + ((triangle >> ((vertexIndex % 3u) * 8u)) & 0xffu)];`;

/** Each fetch's last lines: the engine's vertex stage then moves the vertex into the world, as it does a mesh's */
const FETCH_END = /* wgsl */ `
  let stored = uMeshletVertices[vertexNumber];
  position = vec4<f32>(stored.xyz, 1.0);
  normal = meshletNormal(bitcast<u32>(stored.w));
  modelMatrix = uMeshletMeshes[item.x].world;`;

/**
 * One fetch. The pipe's group holds the storage buffers it reads: the camera's visible list, a row a mesh, every
 * cluster's vertex numbers and triangles, the vertices of every geometry and, for a material that reads them, their
 * UVs
 */
function fetchBit(name: string, indexed: boolean, uvs: boolean): ShaderBit {
  return {
    name,
    structs: { MeshletMesh: { world: 'mat4x4<f32>', info: 'vec4<f32>' } },
    bindings: {
      pipe: {
        uMeshletVisible: { type: 'storage<vec2<u32>>', visibility: 'vertex' },
        uMeshletMeshes: { type: 'storage<MeshletMesh>', visibility: 'vertex' },
        uMeshletData: { type: 'storage<u32>', visibility: 'vertex' },
        uMeshletVertices: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
        ...(uvs ? { uMeshletUvs: { type: 'storage<vec2<f32>>', visibility: 'vertex' } } : null),
      },
    },
    gpu: {
      vertex: {
        header: MESHLET_WGSL,
        fetch: `${indexed ? INDEXED_FETCH : INSTANCE_FETCH}${FETCH_END}${uvs ? '\n  uv = uMeshletUvs[vertexNumber];' : ''}`,
      },
    },
  };
}

/**
 * Each cluster in its own colour, from a hash of its item, so two stones sharing a geometry differ too. A pipe's bits
 * run before the material's, and the material multiplies `albedo` by its base colour, so the cluster's colour shows
 * under the material's and is lit, shadowed and fogged like it
 */
const meshletColorBit: ShaderBit = {
  name: 'meshletPipeColor',
  interStage: { vMeshletItem: 'u32' },
  gpu: {
    header: /* wgsl */ `
// The darkest a channel goes, so every colour stays bright enough to read under the material's own.
const MESHLET_COLOR_FLOOR: f32 = 0.25;

fn meshletColor(item: u32) -> vec3<f32> {
  var hash = item * 747796405u + 2891336453u;
  hash = ((hash >> ((hash >> 28u) + 4u)) ^ hash) * 277803737u;
  let hue = f32((hash >> 22u) ^ hash) / 4294967295.0;
  let rgb = clamp(abs(fract(hue + vec3<f32>(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, vec3<f32>(0.0), vec3<f32>(1.0));

  return mix(vec3<f32>(MESHLET_COLOR_FLOOR), vec3<f32>(1.0), rgb);
}`,
    vertex: { end: 'output.vMeshletItem = item.y ^ (item.x * 2654435761u);' },
    fragment: { material: 'albedo = meshletColor(input.vMeshletItem);' },
  },
};

/** Every list of bits a draw compiles with, made once: a shader is kept by the list it was compiled from */
const BITS: readonly (readonly ShaderBit[])[] = [false, true].flatMap((uvs) =>
  [false, true].flatMap((indexed) => {
    const fetch = fetchBit(`meshlet${indexed ? 'Indexed' : 'Instance'}Fetch${uvs ? 'Uv' : ''}`, indexed, uvs);

    return [[fetch], [fetch, meshletColorBit]];
  }),
);

/** Position-only vertex fetch for a single-draw opaque shadow map: skips normal unpack and all varyings */
function depthBit(name: string, indexed: boolean): ShaderBit {
  return {
    name,
    structs: { MeshletMesh: { world: 'mat4x4<f32>', info: 'vec4<f32>' } },
    bindings: {
      pipe: {
        uMeshletVisible: { type: 'storage<vec2<u32>>', visibility: 'vertex' },
        uMeshletMeshes: { type: 'storage<MeshletMesh>', visibility: 'vertex' },
        uMeshletData: { type: 'storage<u32>', visibility: 'vertex' },
        uMeshletVertices: { type: 'storage<vec4<f32>>', visibility: 'vertex' },
      },
    },
    gpu: {
      vertex: {
        header: `const MESHLET_STRIDE: u32 = ${MESHLET_STRIDE}u;\nconst MESHLET_VERTICES: u32 = ${MESHLET_VERTICES}u;`,
        fetch: `${indexed ? INDEXED_FETCH : INSTANCE_FETCH}
  let position = vec4<f32>(uMeshletVertices[vertexNumber].xyz, 1.0);
  let modelMatrix = uMeshletMeshes[item.x].world;`,
      },
    },
  };
}

const DEPTH_BITS: readonly ShaderBit[] = [
  depthBit('meshletInstanceDepth', false),
  depthBit('meshletIndexedDepth', true),
];

const DEPTH_TEMPLATE: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera', 'pipe'],
  gpu: /* wgsl */ `
{{header}}
{{vertexHeader}}

@vertex
fn mainVertex(
  @builtin(instance_index) instanceIndex: u32,
  @builtin(vertex_index) vertexIndex: u32
) -> @builtin(position) vec4<f32> {
  {{vertexFetch}}
  var clipPosition = camera.uViewProjectionMatrix * (modelMatrix * position);
  // Flatten casters past an orthographic shadow map's near plane onto it, matching shadowDepthClampBit.
  clipPosition.z = select(clipPosition.z, max(clipPosition.z, 0.0), camera.uProjectionMatrix[3][3] == 1.0);
  return clipPosition;
}

@fragment
fn mainFragment() {}
`,
};

/**
 * What `compilePassShader` takes as the pipe's bits
 * @param indexed - Whether the draw is the indexed one.
 * @param uvs - Whether the material reads UVs.
 * @param colors - Whether each cluster shows in its own colour.
 */
export function meshletBits(indexed: boolean, uvs: boolean, colors: boolean): readonly ShaderBit[] {
  return BITS[(uvs ? 4 : 0) + (indexed ? 2 : 0) + (colors ? 1 : 0)];
}

/** Compiles the position-only shadow shader, skipping normal unpacking, `normalScale` and unused varyings */
export function compileMeshletDepthShader(renderer: WebGPURenderer, indexed: boolean): Shader {
  return renderer.material3d.compileViewShader([DEPTH_BITS[indexed ? 1 : 0]], DEPTH_TEMPLATE);
}
