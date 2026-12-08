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
import type { SplatData } from './GaussianSplats3D';
import { SplatPacker } from './SplatPacker';

/** Running shares of the kinds: 8% bark, 88% petals, 2% petals on the floor, and the last 2% the shadow */
const BARK_SHARE = 0.08;
const PETAL_SHARE = 0.96;
const FLOOR_SHARE = 0.98;

/** Branch levels from the trunk to the twigs, whose tips hold the blossom */
const LEVELS = 6;
const TRUNK = { length: 1.05, radius: 0.13 };
/** A blossom cluster's spread round a twig's tip, a standard deviation in metres */
const CLUSTER_SPREAD = 0.15;
/** The fallen petals' spread from the trunk, a standard deviation in metres, and the shadow's radius */
const FLOOR_SPREAD = 0.9;
const SHADOW_RADIUS = 1.8;

/** Petal tints from the palette, palest first, and the running share of each */
const PETAL_TINTS = [0xfde4ee, 0xf8bbd0, CLAY.palePink, BRAND.hotPink];
const PETAL_SHARES = [0.2, 0.62, 0.9, 1];
/** Dark plum bark, and the shadow's violet near-black */
const BARK_TINT = 0x4a3442;
const SHADOW_TINT = BRAND.night;

interface Branch {
  start: Vector3;
  axis: Vector3;
  length: number;
  radius: number;
  level: number;
  /** Filled in as it grows */
  end?: Vector3;
}

/** The splat being made: the packer takes its axes as they come, then its centre, colour and opacity */
let packer = new SplatPacker(0);
const centre = new Vector3();
const tint = new Vector3();
let opacity = 0;

/** Scratch directions for one splat */
const normal = new Vector3();
const across = new Vector3();
const along = new Vector3();
const offset = new Vector3();
const helper = new Vector3();

/** Builds the tree: `count` splats, about 3.8 metres tall, standing on the origin */
export function createBlossomTree(count: number, seed = 11): SplatData {
  randomState = seed;
  packer = new SplatPacker(count);

  const trunk = { start: new Vector3(), axis: new Vector3(0.05, 1, 0.03).normalize(), ...TRUNK, level: 0 };
  const branches = growBranch(trunk, []);
  const twigs = branches.filter((branch) => branch.level === LEVELS - 1);

  for (let i = 0; i < count; i++) {
    randomState = Math.imul(i + 1, 0x9e3779b1) ^ seed;

    const kind = random();

    if (kind < BARK_SHARE) placeBark(barkBranch(branches));
    else if (kind < PETAL_SHARE) placePetal(twigs[Math.floor(random() * twigs.length)]);
    else if (kind < FLOOR_SHARE) placeFloorPetal();
    else placeShadow();
    packer.write(centre, tint, opacity);
  }

  return packer.finish();
}

/** Each level splits into two or three, turning away from its parent and up, so the crown spreads into a dome */
function growBranch(branch: Branch, out: Branch[]): Branch[] {
  const { axis, length, radius, level } = branch;
  const end = branch.start.clone().addScaledVector(axis, length);

  branch.end = end;
  out.push(branch);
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

    child.y += level < 3 ? 0.12 : 0.08;
    const next = { start: end, axis: child.normalize(), radius: radius * 0.64, level: level + 1 };

    growBranch({ ...next, length: length * (0.72 + random() * 0.12) }, out);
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
  packer.addAxis(branch.axis, Math.min(0.05, branch.length * 0.12));
  packer.addAxis(branch.axis.cross(normal, offset), Math.max(radius * 0.4, 0.006));
  packer.addAxis(normal, Math.max(radius * 0.1, 0.003));
  setTint(BARK_TINT, (0.6 + 0.4 * (normal.y * 0.5 + 0.5)) * (0.8 + 0.3 * random()));
  opacity = 0.9 + 0.1 * random();
}

/**
 * A small flattened blob in a cluster round a twig's tip, thickest at the middle and thinning out, so a cluster has no
 * edge. Some are larger, fainter fill near the middle, which gives the cluster its body; all are darker low down and
 * deep inside
 */
function placePetal(twig: Branch): void {
  const fill = random() < 0.15;
  const spread = CLUSTER_SPREAD * (fill ? 0.6 : 1);
  const size = fill ? 0.045 + 0.03 * random() : 0.014 + 0.012 * random();

  offset.set(gaussian() * spread, gaussian() * spread * 0.75, gaussian() * spread);
  centre.copyFrom(twig.end!).add(offset);
  addDisc(randomDirection(normal), size, size * (0.65 + 0.35 * random()), size * 0.3);

  const top = Math.min(1, Math.max(0, offset.y / (CLUSTER_SPREAD * 3) + 0.5));
  const outer = Math.min(1, offset.magnitude() / (CLUSTER_SPREAD * 2));
  const height = Math.min(1, Math.max(0, (centre.y - 1.8) / 1.3));

  setTint(petalTint(), (0.72 + 0.28 * top) * (0.8 + 0.2 * outer) * (0.85 + 0.15 * height) * (fill ? 0.88 : 1));
  opacity = fill ? 0.35 + 0.2 * random() : 0.7 + 0.25 * random();
}

/** A petal that has fallen: flat on the floor, thinning out away from the trunk */
function placeFloorPetal(): void {
  const size = 0.012 + 0.01 * random();

  centre.set(gaussian() * FLOOR_SPREAD, 0.004 + 0.003 * random(), gaussian() * FLOOR_SPREAD);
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
  opacity = 0.03 * (1 - (reach / SHADOW_RADIUS) ** 2) + 0.004;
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

/** A disc facing `facing`: two sizes across it and a thickness, each a standard deviation in metres */
function addDisc(facing: Vector3, width: number, height: number, thickness: number): void {
  perpendiculars(facing);
  packer.addAxis(across, width);
  packer.addAxis(along, height);
  packer.addAxis(facing, thickness);
}

/** Two unit vectors at right angles to `axis` and each other, into `across` and `along`, turned a random way */
function perpendiculars(axis: Vector3): void {
  const angle = random() * Math.PI * 2;

  helper.set(Math.abs(axis.y) < 0.9 ? 0 : 1, Math.abs(axis.y) < 0.9 ? 1 : 0, 0);
  axis.cross(helper, across).normalize();
  axis.cross(across, along);
  helper.copyFrom(across).multiplyScalar(Math.cos(angle)).addScaledVector(along, Math.sin(angle));
  axis.cross(helper, along);
  across.copyFrom(helper);
}

/** A number from a normal distribution, mean 0 and standard deviation 1 (Box and Muller) */
function gaussian(): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(random() * Math.PI * 2);
}

/** A direction picked evenly over the sphere */
function randomDirection(out: Vector3): Vector3 {
  const y = random() * 2 - 1;
  const angle = random() * Math.PI * 2;
  const ring = Math.sqrt(1 - y * y);

  return out.set(Math.cos(angle) * ring, y, Math.sin(angle) * ring);
}

/** A branch picked by its surface, so the trunk and the twigs are covered alike; picks again, by chance, until one takes */
function barkBranch(branches: Branch[]): Branch {
  for (;;) {
    const branch = branches[Math.floor(random() * branches.length)];

    if (random() * TRUNK.radius * TRUNK.length < branch.radius * branch.length) return branch;
  }
}

/** mulberry32: small, fast and seeded, so every run grows the same tree */
let randomState = 0;

function random(): number {
  randomState = (randomState + 0x6d2b79f5) | 0;

  let t = Math.imul(randomState ^ (randomState >>> 15), 1 | randomState);

  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
