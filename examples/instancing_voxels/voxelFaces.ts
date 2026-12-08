/**
 * The six face directions of a block, and the sizes every part of the pipe shares
 *
 * One table drives the mesher and both vertex stages: the WGSL and GLSL constants below are written from it, so the
 * three can't drift apart.
 */

/** Blocks along each side of a chunk; a local coordinate fits 5 bits of a quad */
export const CHUNK_SIZE = 32;
/** Quads a page holds; a page belongs to one chunk and one face direction */
export const PAGE_QUADS = 32;
/** Volume rows the pipe's table holds, one per scene node it draws */
export const MAX_VOLUMES = 64;
/**
 * `vec4`s in a volume row: the four columns of its matrix, then the chunk radius and the visible flag, then the first
 * three rows of the matrix's inverse
 */
export const VOLUME_ROW_VEC4S = 8;

/** One face direction: its normal axis and sign, and the two axes the face spans */
export interface VoxelFace {
  /** 0 for x, 1 for y, 2 for z */
  readonly axis: number;
  /** +1 or -1 */
  readonly sign: number;
  /** The axis a quad's width runs along */
  readonly first: number;
  /** The axis a quad's height runs along; first cross second is the normal, so corners run counter-clockwise */
  readonly second: number;
}

export const VOXEL_FACES: readonly VoxelFace[] = [
  { axis: 0, sign: 1, first: 1, second: 2 },
  { axis: 0, sign: -1, first: 2, second: 1 },
  { axis: 1, sign: 1, first: 2, second: 0 },
  { axis: 1, sign: -1, first: 0, second: 2 },
  { axis: 2, sign: 1, first: 0, second: 1 },
  { axis: 2, sign: -1, first: 1, second: 0 },
];

function unit(axis: number, scale = 1): [number, number, number] {
  const v: [number, number, number] = [0, 0, 0];

  v[axis] = scale;

  return v;
}

function vectors(pick: (face: VoxelFace) => [number, number, number], wrap: (v: string) => string): string {
  return VOXEL_FACES.map((face) =>
    wrap(
      pick(face)
        .map((n) => n.toFixed(1))
        .join(', '),
    ),
  ).join(', ');
}

const normal = (face: VoxelFace): [number, number, number] => unit(face.axis, face.sign);
const firstAxis = (face: VoxelFace): [number, number, number] => unit(face.first);
const secondAxis = (face: VoxelFace): [number, number, number] => unit(face.second);

/**
 * The table as WGSL. Private module-scope arrays, since every browser indexes those with a runtime value, and the
 * vertex stage picks the face at run time
 */
export const VOXEL_FACES_WGSL = /* wgsl */ `
const VOXEL_CHUNK: u32 = ${CHUNK_SIZE}u;
const VOXEL_PAGE_QUADS: u32 = ${PAGE_QUADS}u;
const VOXEL_ROW_VEC4S: u32 = ${VOLUME_ROW_VEC4S}u;
var<private> VOXEL_NORMAL: array<vec3<f32>, 6> = array<vec3<f32>, 6>(${vectors(normal, (v) => `vec3<f32>(${v})`)});
var<private> VOXEL_FIRST: array<vec3<f32>, 6> = array<vec3<f32>, 6>(${vectors(firstAxis, (v) => `vec3<f32>(${v})`)});
var<private> VOXEL_SECOND: array<vec3<f32>, 6> = array<vec3<f32>, 6>(${vectors(secondAxis, (v) => `vec3<f32>(${v})`)});
`;

/** The table as GLSL ES 3.00 constant arrays */
export const VOXEL_FACES_GLSL = /* glsl */ `
const int VOXEL_CHUNK = ${CHUNK_SIZE};
const int VOXEL_PAGE_QUADS = ${PAGE_QUADS};
const int VOXEL_ROW_VEC4S = ${VOLUME_ROW_VEC4S};
const vec3 VOXEL_NORMAL[6] = vec3[6](${vectors(normal, (v) => `vec3(${v})`)});
const vec3 VOXEL_FIRST[6] = vec3[6](${vectors(firstAxis, (v) => `vec3(${v})`)});
const vec3 VOXEL_SECOND[6] = vec3[6](${vectors(secondAxis, (v) => `vec3(${v})`)});
`;
