import { Geometry } from 'pixi.js';

/** The side of a patch the field aims for, in metres; the field's size rounds it so patches tile exactly */
const TARGET_PATCH_SIZE = 4;

/** A patch is cut into at most this many chunks, the steps a far patch thins its blade count in */
const MAX_CHUNKS_PER_PATCH = 32;

/** Height bands along a blade; each band is two triangles */
const BLADE_BANDS = 4;

/** How much narrower a blade's tip is than its root */
const TIP_WIDTH = 0.35;

/** Each blade's height is this share of the tallest, up to all of it */
const SHORTEST_BLADE = 0.7;

/**
 * Blades per row of the WebGL blade texture, so the blade array is padded to a whole number of rows
 * @internal
 */
export const BLADE_TEXTURE_WIDTH = 4096;

/**
 * Where a field's patches and blades sit; patch `p` owns blades `p * bladesPerPatch` up to the next patch's first
 *
 * A cull keeps a patch's first chunks, so a patch's blades must be in no spatial order, as `buildGrassBlades` lays
 * them.
 * @internal
 */
export interface GrassField {
  patchesPerSide: number;
  patchCount: number;
  patchSize: number;
  bladesPerPatch: number;
  /** The last chunk of a patch can run past its blades; the vertex stage hides those */
  bladesPerChunk: number;
  chunksPerPatch: number;
  bladeCount: number;
  /** The centre of patch 0, which sits at the field's most negative x and z */
  firstPatchX: number;
  firstPatchZ: number;
  bladeHeight: number;
}

/**
 * What one cull needs beyond the frustum, refilled by `GrassPipe` before each `prepare` or `draw`
 * @internal
 */
export interface GrassCullInput {
  /** The camera the draw distance is measured from: the pass's own, or for a shadow map the view's */
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  drawDistance: number;
  /** Where thinning starts, in metres; a huge number, never `Infinity`, for a field that doesn't thin */
  thinDistance: number;
  /** One radius for every patch's bounding sphere, around its centre at half the tallest blade, wind included */
  patchRadius: number;
}

/** @internal */
export function layOutGrassField(size: number, density: number, bladeHeight: number): GrassField {
  const patchesPerSide = Math.max(1, Math.round(size / TARGET_PATCH_SIZE));
  const patchSize = size / patchesPerSide;
  const bladesPerPatch = Math.max(1, Math.round(density * patchSize * patchSize));
  const bladesPerChunk = Math.ceil(bladesPerPatch / MAX_CHUNKS_PER_PATCH);
  const patchCount = patchesPerSide * patchesPerSide;

  return {
    patchesPerSide,
    patchCount,
    patchSize,
    bladesPerPatch,
    bladesPerChunk,
    chunksPerPatch: Math.ceil(bladesPerPatch / bladesPerChunk),
    bladeCount: patchCount * bladesPerPatch,
    firstPatchX: (patchSize - size) / 2,
    firstPatchZ: (patchSize - size) / 2,
    bladeHeight,
  };
}

/**
 * One `vec4` per blade: x and z on the ground, its turn about y in radians, and its height. Seeded, so a field
 * looks the same on every run; padded to whole rows of {@link BLADE_TEXTURE_WIDTH} with zero-height blades
 * @internal
 */
export function buildGrassBlades(field: GrassField): Float32Array {
  const { patchesPerSide, patchSize, bladesPerPatch, bladeHeight } = field;
  const padded = Math.ceil(field.bladeCount / BLADE_TEXTURE_WIDTH) * BLADE_TEXTURE_WIDTH;
  const blades = new Float32Array(padded * 4);
  let seed = 0x2f6b9d1;

  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let patch = 0, i = 0; patch < field.patchCount; patch++) {
    const left = field.firstPatchX + ((patch % patchesPerSide) - 0.5) * patchSize;
    const back = field.firstPatchZ + (Math.floor(patch / patchesPerSide) - 0.5) * patchSize;

    for (let b = 0; b < bladesPerPatch; b++, i += 4) {
      blades[i] = left + random() * patchSize;
      blades[i + 1] = back + random() * patchSize;
      blades[i + 2] = random() * Math.PI * 2;
      blades[i + 3] = bladeHeight * (SHORTEST_BLADE + (1 - SHORTEST_BLADE) * random());
    }
  }

  return blades;
}

/**
 * One blade in its own space: `aPosition.x` across it in metres, `aPosition.y` up it from 0 at the root to 1 at the
 * tip, which the vertex stage scales by the blade's height; wound so its front faces the blade's facing direction
 * @internal
 */
export function createGrassBladeGeometry(bladeWidth: number): Geometry {
  const positions = new Float32Array((BLADE_BANDS + 1) * 2 * 3);
  const uvs = new Float32Array((BLADE_BANDS + 1) * 2 * 2);
  const indices = new Uint16Array(BLADE_BANDS * 6);

  for (let level = 0; level <= BLADE_BANDS; level++) {
    const up = level / BLADE_BANDS;
    const half = (bladeWidth / 2) * (1 - (1 - TIP_WIDTH) * up);
    const p = level * 6;
    const t = level * 4;

    positions.set([-half, up, 0, half, up, 0], p);
    uvs.set([0, 1 - up, 1, 1 - up], t);
  }

  for (let band = 0; band < BLADE_BANDS; band++) {
    const left = band * 2;

    indices.set([left, left + 1, left + 2, left + 1, left + 3, left + 2], band * 6);
  }

  return new Geometry({
    attributes: {
      aPosition: { buffer: positions, format: 'float32x3' },
      aUV: { buffer: uvs, format: 'float32x2' },
    },
    indexBuffer: indices,
  });
}
