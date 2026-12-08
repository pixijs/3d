/**
 * The props: a blossom tree made of Gaussian splats, grown from a seed, so it costs no bytes and draws the same
 * every run
 *
 * A branch skeleton comes first. Then each splat picks its kind from a hash of its own index: bark on a branch, a
 * petal in a cluster round a twig, a petal on the floor, or a faint dark splat of the shadow under the canopy. So the
 * splats come out shuffled, and any first stretch of them is an even sample of the whole tree, which is what lets the
 * pipe's budget draw fewer. Splats carry no lighting, so the shading is baked into their colours here.
 */

import { Vector3 } from '@pixi/3d';

import { BRAND, CLAY } from '../shared/theme/palette';
import { COVARIANCE_SCALE } from './GaussianSplats3D';
import type { SplatData } from './GaussianSplats3D';

/** Running shares of the kinds: 8% bark, 87% petals, 4% petals on the floor, and the last 1% the shadow */
const BARK_SHARE = 0.08;
const PETAL_SHARE = 0.95;
const FLOOR_SHARE = 0.99;

/** Branch levels from the trunk to the twigs, whose tips hold the blossom */
const LEVELS = 6;
const TRUNK = { length: 1.05, radius: 0.13 };
/** A blossom cluster's radius round a twig's tip, in metres */
const CLUSTER_RADIUS = 0.3;
/** How far from the trunk petals lie on the floor, and the shadow's radius, in metres */
const FLOOR_RADIUS = 2.4;
const SHADOW_RADIUS = 1.8;
/** How far a splat's square reaches from its centre, in standard deviations: the corners at 2, times the root of 2 */
const QUAD_REACH = 2 * Math.SQRT2;

/** Petal tints from the palette, palest first, and the running share of each */
const PETAL_TINTS = [0xfde4ee, 0xf8bbd0, CLAY.palePink, BRAND.hotPink];
const PETAL_SHARES = [0.2, 0.62, 0.9, 1];
/** Dark plum bark, and the shadow's violet near-black */
const BARK_TINT = 0x4a3442;
const SHADOW_TINT = BRAND.night;

interface Branch {
  start: Vector3;
  end: Vector3;
  axis: Vector3;
  length: number;
  radius: number;
  level: number;
}

/** The splat being made: its centre, covariance, colour, opacity, and the largest standard deviation so far */
const centre = new Vector3();
const covariance = new Float64Array(6);
const tint = new Vector3();
let opacity = 0;
let largest = 0;

/** Scratch directions for one splat */
const normal = new Vector3();
const across = new Vector3();
const along = new Vector3();
const offset = new Vector3();
const helper = new Vector3();

/** Builds the tree: `count` splats, about 3.2 metres tall, standing on the origin */
export function createBlossomTree(count: number, seed = 11): SplatData {
  seedRandom(seed);
  largest = 0;

  const branches = growBranch(new Vector3(), new Vector3(0.05, 1, 0.03).normalize(), TRUNK.length, TRUNK.radius, 0, []);
  const twigs = branches.filter((branch) => branch.level === LEVELS - 1);
  // Bark is spread by each branch's surface, so the trunk and the twigs are covered alike.
  const barkTotals = runningTotals(branches.map((branch) => branch.radius * branch.length));
  const words = new Uint32Array(count * 8);
  const floats = new Float32Array(words.buffer);
  const low = new Vector3(Infinity, Infinity, Infinity);
  const high = new Vector3(-Infinity, -Infinity, -Infinity);

  for (let i = 0; i < count; i++) {
    seedRandom(Math.imul(i + 1, 0x9e3779b1) ^ seed);
    covariance.fill(0);

    const kind = random();

    if (kind < BARK_SHARE) placeBark(branches[pick(barkTotals, random())]);
    else if (kind < PETAL_SHARE) placePetal(twigs[Math.floor(random() * twigs.length)]);
    else if (kind < FLOOR_SHARE) placeFloorPetal();
    else placeShadow();

    low.min(centre);
    high.max(centre);
    floats[i * 8] = centre.x;
    floats[i * 8 + 1] = centre.y;
    floats[i * 8 + 2] = centre.z;
    words[i * 8 + 3] = packColor();
    words[i * 8 + 4] = toHalf(covariance[0]) | (toHalf(covariance[1]) << 16);
    words[i * 8 + 5] = toHalf(covariance[2]) | (toHalf(covariance[3]) << 16);
    words[i * 8 + 6] = toHalf(covariance[4]) | (toHalf(covariance[5]) << 16);
  }

  const middle = low.clone().add(high).multiplyScalar(0.5);

  return {
    words,
    count,
    center: [middle.x, middle.y, middle.z],
    radius: middle.distanceTo(high),
    cullMargin: largest * QUAD_REACH,
  };
}

/** Each level splits into two or three, turning away from its parent and up, so the crown spreads into a dome */
function growBranch(
  start: Vector3,
  axis: Vector3,
  length: number,
  radius: number,
  level: number,
  out: Branch[],
): Branch[] {
  const end = start.clone().addScaledVector(axis, length);

  out.push({ start, end, axis, length, radius, level });
  if (level === LEVELS - 1) return out;

  const children = level === 0 || random() < 0.45 ? 3 : 2;
  const turn = random() * Math.PI * 2;

  for (let c = 0; c < children; c++) {
    const spread = level === 0 ? 0.75 + random() * 0.2 : 0.4 + random() * 0.35;
    const azimuth = turn + (c / children) * Math.PI * 2 + (random() - 0.5) * 0.9;

    perpendiculars(axis);
    const child = axis
      .clone()
      .multiplyScalar(Math.cos(spread))
      .addScaledVector(across, Math.sin(spread) * Math.cos(azimuth))
      .addScaledVector(along, Math.sin(spread) * Math.sin(azimuth));

    child.y += level < 3 ? 0.12 : 0.04;
    growBranch(end, child.normalize(), length * (0.72 + random() * 0.12), radius * 0.64, level + 1, out);
  }

  return out;
}

/** A long thin splat lying on the branch's surface, darker underneath, where the sky doesn't reach */
function placeBark(branch: Branch): void {
  const at = random();
  const angle = random() * Math.PI * 2;
  // The trunk flares at its foot, and every branch tapers by a third along its length.
  const flare = branch.level === 0 ? 1 + 0.6 * Math.max(0, 1 - (at * branch.length) / 0.25) : 1;
  const radius = branch.radius * (1 - 0.34 * at) * flare;

  perpendiculars(branch.axis);
  normal.set(0).addScaledVector(across, Math.cos(angle)).addScaledVector(along, Math.sin(angle));
  centre
    .copyFrom(branch.start)
    .addScaledVector(branch.axis, at * branch.length)
    .addScaledVector(normal, radius * 0.8);
  addAxis(branch.axis, Math.min(0.05, branch.length * 0.12));
  addAxis(branch.axis.cross(normal, offset), Math.max(radius * 0.4, 0.006));
  addAxis(normal, Math.max(radius * 0.1, 0.003));
  setTint(BARK_TINT, (0.6 + 0.4 * (normal.y * 0.5 + 0.5)) * (0.8 + 0.3 * random()));
  opacity = 0.9 + 0.1 * random();
}

/**
 * A flat disc in a cluster round a twig's tip. Some are larger, fainter fill near the middle, which gives the cluster
 * its body; all are darker low down and deep inside
 */
function placePetal(twig: Branch): void {
  const fill = random() < 0.15;
  const reach = CLUSTER_RADIUS * (fill ? 0.6 : 1) * Math.sqrt(random());
  const size = fill ? 0.045 + 0.03 * random() : 0.014 + 0.012 * random();

  randomDirection(offset).multiplyScalar(reach);
  offset.y *= 0.75;
  centre.copyFrom(twig.end).add(offset);
  addDisc(randomDirection(normal), size, size * (0.65 + 0.35 * random()), 0.002);

  const top = offset.y / CLUSTER_RADIUS + 0.5;
  const outer = reach / CLUSTER_RADIUS;
  const height = Math.min(1, Math.max(0, (centre.y - 1.8) / 1.3));

  setTint(petalTint(), (0.72 + 0.28 * top) * (0.8 + 0.2 * outer) * (0.85 + 0.15 * height) * (fill ? 0.88 : 1));
  opacity = fill ? 0.35 + 0.2 * random() : 0.7 + 0.25 * random();
}

/** A petal that has fallen: flat on the floor, more of them near the trunk */
function placeFloorPetal(): void {
  const reach = FLOOR_RADIUS * Math.pow(random(), 0.7);
  const angle = random() * Math.PI * 2;
  const size = 0.012 + 0.01 * random();

  centre.set(Math.cos(angle) * reach, 0.004 + 0.003 * random(), Math.sin(angle) * reach);
  addDisc(normal.set(random() * 0.3 - 0.15, 1, random() * 0.3 - 0.15).normalize(), size, size * 0.75, 0.0015);
  setTint(petalTint(), 0.9);
  opacity = 0.75 + 0.2 * random();
}

/** A large faint splat flat on the floor; many overlap into a soft shadow, darkest under the middle of the crown */
function placeShadow(): void {
  const reach = SHADOW_RADIUS * Math.sqrt(random());
  const angle = random() * Math.PI * 2;
  const size = 0.07 + 0.04 * random();

  centre.set(Math.cos(angle) * reach, 0.002, Math.sin(angle) * reach);
  addDisc(normal.set(0, 1, 0), size, size, 0.002);
  setTint(SHADOW_TINT, 1);
  // About 30 overlap at any point, so each is barely there: a few steps of the opacity's 255.
  opacity = 0.02 * (1 - (reach / SHADOW_RADIUS) ** 2) + 0.003;
}

function petalTint(): number {
  const roll = random();
  let index = 0;

  while (roll > PETAL_SHARES[index]) index++;

  return PETAL_TINTS[index];
}

function setTint(color: number, shade: number): void {
  tint.set((color >> 16) & 255, (color >> 8) & 255, color & 255).multiplyScalar(shade / 255);
}

/** Red, green, blue and opacity, a byte each, red lowest, as `unpack4x8unorm` reads them */
function packColor(): number {
  const byte = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 255);

  return (byte(tint.x) | (byte(tint.y) << 8) | (byte(tint.z) << 16) | (byte(opacity) << 24)) >>> 0;
}

/** A disc facing `facing`: two sizes across it and a thickness, each a standard deviation in metres */
function addDisc(facing: Vector3, width: number, height: number, thickness: number): void {
  perpendiculars(facing);
  addAxis(across, width);
  addAxis(along, height);
  addAxis(facing, thickness);
}

/** Adds one axis of the splat's ellipsoid, a unit vector and its standard deviation, to the covariance */
function addAxis(axis: Vector3, deviation: number): void {
  const variance = deviation * deviation * COVARIANCE_SCALE;

  covariance[0] += variance * axis.x * axis.x;
  covariance[1] += variance * axis.x * axis.y;
  covariance[2] += variance * axis.x * axis.z;
  covariance[3] += variance * axis.y * axis.y;
  covariance[4] += variance * axis.y * axis.z;
  covariance[5] += variance * axis.z * axis.z;
  largest = Math.max(largest, deviation);
}

/** Two unit vectors at right angles to `axis` and each other, into `across` and `along`, turned a random way */
function perpendiculars(axis: Vector3): void {
  const angle = random() * Math.PI * 2;

  if (Math.abs(axis.y) < 0.9) helper.set(0, 1, 0);
  else helper.set(1, 0, 0);

  axis.cross(helper, across).normalize();
  axis.cross(across, along);
  helper.copyFrom(across).multiplyScalar(Math.cos(angle)).addScaledVector(along, Math.sin(angle));
  axis.cross(helper, along);
  across.copyFrom(helper);
}

/** A direction picked evenly over the sphere */
function randomDirection(out: Vector3): Vector3 {
  const y = random() * 2 - 1;
  const angle = random() * Math.PI * 2;
  const ring = Math.sqrt(1 - y * y);

  return out.set(Math.cos(angle) * ring, y, Math.sin(angle) * ring);
}

function runningTotals(values: number[]): Float64Array {
  const totals = new Float64Array(values.length);
  let sum = 0;

  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    totals[i] = sum;
  }

  return totals.map((total) => total / sum);
}

/** The first index whose running total passes `roll`, a binary search */
function pick(totals: Float64Array, roll: number): number {
  let lowest = 0;
  let highest = totals.length - 1;

  while (lowest < highest) {
    const middle = (lowest + highest) >> 1;

    if (totals[middle] < roll) lowest = middle + 1;
    else highest = middle;
  }

  return lowest;
}

/** A float as a half float's bits: values here are positive or tiny, so the smallest flush to zero */
const floatBits = new Float32Array(1);
const intBits = new Uint32Array(floatBits.buffer);

function toHalf(value: number): number {
  floatBits[0] = value;

  const bits = intBits[0];
  const exponent = ((bits >>> 23) & 0xff) - 112;

  if (exponent <= 0) return 0;

  return ((bits >>> 16) & 0x8000) | ((exponent << 10) + (((bits & 0x7fffff) + 0x1000) >> 13));
}

/** mulberry32: small, fast and seeded, so every run grows the same tree */
let randomState = 0;

function seedRandom(seed: number): void {
  randomState = seed | 0;
}

function random(): number {
  randomState = (randomState + 0x6d2b79f5) | 0;

  let t = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);

  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
