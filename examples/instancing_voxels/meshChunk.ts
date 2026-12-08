/**
 * One chunk's blocks to quads: a quad for each face of a solid block whose neighbour that way is empty, with runs of
 * alike faces merged into one rectangle
 *
 * A quad is two `u32` words and no vertices. Word 0 holds its block in the chunk (5 bits each of x, y and z), its
 * width and height less one (5 bits each) and a bit that flips its diagonal; word 1 holds its colour as the screen
 * shows it (8 bits each of red, green and blue) and its corner shading (2 bits a corner). The vertex stage builds the
 * four corners from those bits and the face table.
 *
 * Merging is greedy, slice by slice: a face grows along its first axis while the next face matches, then along its
 * second while the whole row matches. Faces match when they have the same colour and the same corner shading. Shading
 * interpolates across a quad, so a face grows only along an axis its shading doesn't change along: open ground both
 * ways, the shaded strip along the foot of a step along the step, and a face shaded at one corner not at all.
 */

import { CHUNK_SIZE, VOXEL_FACES } from './voxelFaces';
import type { VoxelVolume } from './VoxelVolume';

/** The chunk with a ring of its neighbours' blocks round it, so the inner loop never checks a bound */
const PAD = CHUNK_SIZE + 2;
/** Steps through the padded copy along x, y and z */
const STRIDE = [1, PAD * PAD, PAD];
/** The most quads one face direction of a chunk can need */
const MAX_FACE_QUADS = CHUNK_SIZE * CHUNK_SIZE * CHUNK_SIZE;

const padded = new Uint8Array(PAD * PAD * PAD);
/** One slice's faces that can merge, by place: colour and shade as in a quad's word 1, 0 for none or one written */
const mask = new Uint32Array(CHUNK_SIZE * CHUNK_SIZE);
/** A face's local coordinates, refilled per face */
const local = [0, 0, 0];

/** What `meshChunk` writes: the quads of each face direction and how many there are */
export class ChunkMesh {
  public readonly quads: Uint32Array[] = VOXEL_FACES.map(() => new Uint32Array(MAX_FACE_QUADS * 2));
  public readonly counts = new Int32Array(6);
}

/** Corner shading from the two blocks beside a corner and the one across it: 3 is open, 0 is a closed corner */
function cornerShade(sideA: number, sideB: number, across: number): number {
  return sideA && sideB ? 0 : 3 - sideA - sideB - across;
}

/** Copies the chunk and its one-block border out of the volume; returns how many of the chunk's own blocks are solid */
function copyPadded(volume: VoxelVolume, chunkX: number, chunkY: number, chunkZ: number): number {
  const x0 = chunkX * CHUNK_SIZE - 1;
  const y0 = chunkY * CHUNK_SIZE - 1;
  const z0 = chunkZ * CHUNK_SIZE - 1;
  let solid = 0;
  let i = 0;

  for (let y = 0; y < PAD; y++) {
    for (let z = 0; z < PAD; z++) {
      for (let x = 0; x < PAD; x++, i++) {
        const block = volume.get(x0 + x, y0 + y, z0 + z);

        padded[i] = block;
        if (block && x > 0 && y > 0 && z > 0 && x <= CHUNK_SIZE && y <= CHUNK_SIZE && z <= CHUNK_SIZE) solid++;
      }
    }
  }

  return solid;
}

/**
 * Meshes one chunk into `out`; `palette` holds each block type's colour as 0xrrggbb. With `merge` off, every face is a
 * quad of its own.
 */
export function meshChunk(
  volume: VoxelVolume,
  chunkX: number,
  chunkY: number,
  chunkZ: number,
  palette: Uint32Array,
  out: ChunkMesh,
  merge = true,
): ChunkMesh {
  out.counts.fill(0);
  if (copyPadded(volume, chunkX, chunkY, chunkZ) === 0) return out;

  for (let f = 0; f < 6; f++) {
    const { axis, sign, first, second } = VOXEL_FACES[f];
    const toFront = STRIDE[axis] * sign;
    const alongU = STRIDE[first];
    const alongV = STRIDE[second];
    const quads = out.quads[f];
    let count = 0;

    for (let d = 0; d < CHUNK_SIZE; d++) {
      local[axis] = d;
      for (let j = 0; j < CHUNK_SIZE; j++) {
        local[second] = j;
        for (let i = 0; i < CHUNK_SIZE; i++) {
          local[first] = i;

          const p = local[0] + 1 + STRIDE[1] * (local[1] + 1) + PAD * (local[2] + 1);
          const type = padded[p];

          mask[j * CHUNK_SIZE + i] = 0;
          if (!type || padded[p + toFront]) continue;

          const front = p + toFront;
          const u0 = padded[front - alongU] ? 1 : 0;
          const u1 = padded[front + alongU] ? 1 : 0;
          const v0 = padded[front - alongV] ? 1 : 0;
          const v1 = padded[front + alongV] ? 1 : 0;
          const shade0 = cornerShade(u0, v0, padded[front - alongU - alongV] ? 1 : 0);
          const shade1 = cornerShade(u1, v0, padded[front + alongU - alongV] ? 1 : 0);
          const shade2 = cornerShade(u1, v1, padded[front + alongU + alongV] ? 1 : 0);
          const shade3 = cornerShade(u0, v1, padded[front - alongU + alongV] ? 1 : 0);
          const colour = (palette[type] | (shade0 << 24) | (shade1 << 26) | (shade2 << 28) | (shade3 << 30)) >>> 0;

          // A face whose shading is flat along an axis waits in the mask to be merged; the rest are written now, 1 × 1.
          // So is a black face in four dark corners: it packs to 0, which the mask reads as no face.
          const flat = (shade0 === shade1 && shade3 === shade2) || (shade0 === shade3 && shade1 === shade2);

          if (merge && flat && colour !== 0) {
            mask[j * CHUNK_SIZE + i] = colour;
            continue;
          }

          // The diagonal joins the brighter pair, so a dark corner shades a triangle rather than a streak.
          const flip = shade0 + shade2 < shade1 + shade3 ? 1 : 0;

          quads[count * 2] = local[0] | (local[1] << 5) | (local[2] << 10) | (flip << 25);
          quads[count * 2 + 1] = colour;
          count++;
        }
      }

      if (merge) count = mergeSlice(quads, count, first, second);
    }

    out.counts[f] = count;
  }

  return out;
}

/** Writes the mask's faces as few rectangles as the greedy walk finds, after `count` quads; returns the new count */
function mergeSlice(quads: Uint32Array, count: number, first: number, second: number): number {
  for (let j = 0; j < CHUNK_SIZE; j++) {
    for (let i = 0; i < CHUNK_SIZE;) {
      const colour = mask[j * CHUNK_SIZE + i];

      if (!colour) {
        i++;
        continue;
      }

      // Shades 0 and 1 sit at the face's low edge along its second axis, 3 and 2 at the high one.
      const shades = colour >>> 24;
      const flatAlongFirst = (shades & 3) === ((shades >> 2) & 3) && ((shades >> 6) & 3) === ((shades >> 4) & 3);
      const flatAlongSecond = (shades & 3) === ((shades >> 6) & 3) && ((shades >> 2) & 3) === ((shades >> 4) & 3);
      let width = 1;

      while (flatAlongFirst && i + width < CHUNK_SIZE && mask[j * CHUNK_SIZE + i + width] === colour) width++;

      let height = 1;

      grow: while (flatAlongSecond && j + height < CHUNK_SIZE) {
        const row = (j + height) * CHUNK_SIZE + i;

        for (let k = 0; k < width; k++) if (mask[row + k] !== colour) break grow;
        height++;
      }

      for (let h = 0; h < height; h++) mask.fill(0, (j + h) * CHUNK_SIZE + i, (j + h) * CHUNK_SIZE + i + width);

      local[first] = i;
      local[second] = j;
      quads[count * 2] = local[0] | (local[1] << 5) | (local[2] << 10) | ((width - 1) << 15) | ((height - 1) << 20);
      quads[count * 2 + 1] = colour;
      count++;
      i += width;
    }
  }

  return count;
}
