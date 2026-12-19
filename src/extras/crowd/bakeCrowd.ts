import { BufferImageSource, Texture } from 'pixi.js';

import type { Scene3DSource } from '../../assets/Scene3DSource';
import { DATA_TEXTURE_WIDTH } from '../../core/buffers/dataTextureLayout';
import { Geometry3D } from '../../geometry/Geometry3D';
import { getAttributeData } from '../../geometry/utils/getAttributeData';
import { Matrix4 } from '../../math/matrix/Matrix4';
import { Box } from '../../math/shapes/Box';
import { Vector3 } from '../../math/vector/Vector3';
import { BONE_MATRIX_FLOATS } from '../../pipes/mesh/stores/BonePit';
import { Mesh3D } from '../../scene/Mesh3D';
import { Model3D } from '../../scene/Model3D';
import { CrowdClips } from './CrowdClips';
import type { CrowdClip, CrowdKind } from './CrowdClips';

/**
 * One kind of character for {@link bakeCrowd}: a loaded model and the clips its characters play
 * @example
 * ```ts
 * const kind: CrowdKindOptions = { source: fox, clips: ['Walk', 'Run'], fps: 30 };
 * ```
 * @category extras:crowd
 * @standard
 */
export interface CrowdKindOptions {
  /**
   * The loaded model; every skinned mesh in it becomes part of each character
   *
   * Meshes without a skin are left out.
   * @example
   * ```ts
   * bakeCrowd([{ source: await Assets.load<Scene3DSource>('fox.glb') }]);
   * ```
   */
  source: Scene3DSource;
  /**
   * The labels of the animations to bake, from {@link Scene3DSource#animations}; every one when
   * left out
   * @example
   * ```ts
   * bakeCrowd([{ source: fox, clips: ['Walk', 'Run'] }]);
   * ```
   */
  clips?: readonly string[];
  /**
   * Poses baked per second of each clip; the GPU blends the two either side of a character's time
   *
   * Memory grows with it: each pose takes 24 bytes per joint.
   * @default 30
   * @example
   * ```ts
   * bakeCrowd([{ source: fox, fps: 15 }]);
   * ```
   */
  fps?: number;
}

/**
 * A kind's skinned meshes, read from a model built from its source. Meshes that share a skeleton and sit in the same
 * place share a rig, whose matrices skin them all
 */
interface KindPlan {
  clips: Map<string, CrowdClip>;
  probe: Model3D;
  meshes: Mesh3D[];
  /** Each mesh's rig */
  rigByMesh: number[];
  /** Each rig's first mesh, whose skeleton and place it bakes */
  firstMeshByRig: number[];
}

const _half = new Float32Array(1);
const _halfBits = new Uint32Array(_half.buffer);

/** The bits of the half float nearest `value` */
function toHalf(value: number): number {
  _half[0] = value;
  const bits = _halfBits[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 112;
  const mantissa = bits & 0x7fffff;

  if (exponent >= 31) return sign | 0x7c00;
  if (exponent <= 0) {
    return exponent < -10 ? sign : sign | ((((mantissa | 0x800000) >> (1 - exponent)) + 0x1000) >> 13);
  }

  return sign | ((exponent << 10) + ((mantissa + 0x1000) >> 13));
}

function findSkinnedMeshes(model: Model3D): Mesh3D[] {
  const meshes: Mesh3D[] = [];
  model.traverse((node) => {
    if (node instanceof Mesh3D && node.skeleton) meshes.push(node);
  });

  return meshes;
}

function planKind({ source, fps = 30, clips: labels = Object.keys(source.animations) }: CrowdKindOptions): KindPlan {
  const clips = new Map<string, CrowdClip>();
  for (const label of labels) {
    const animation = source.animations[label];
    if (!animation) throw new Error(`bakeCrowd: the source has no animation "${label}".`);

    const duration = Math.max(animation.duration, 1 / fps);
    const lastFrame = Math.round(duration * fps);
    if (lastFrame + 1 > DATA_TEXTURE_WIDTH) {
      throw new Error(
        `bakeCrowd: "${label}" takes ${lastFrame + 1} poses at ${fps} fps, over ${DATA_TEXTURE_WIDTH}. Lower fps.`,
      );
    }
    clips.set(label, { duration: Math.fround(duration), lastFrame, blocks: [] });
  }

  const probe = new Model3D({ source, autoUpdate: false, castShadow: true });
  const meshes = findSkinnedMeshes(probe);
  if (meshes.length === 0) throw new Error('bakeCrowd: the source has no skinned mesh.');

  const places = meshes.map((mesh) => mesh.getGlobalTransform().elements);
  const firstMeshByRig: number[] = [];

  const rigByMesh = meshes.map((mesh, m) => {
    const rig = firstMeshByRig.findIndex(
      (first) =>
        meshes[first].skeleton === mesh.skeleton &&
        places[first].every((value, i) => Math.abs(value - places[m][i]) < 1e-6),
    );

    return rig === -1 ? firstMeshByRig.push(m) - 1 : rig;
  });

  return { clips, probe, meshes, rigByMesh, firstMeshByRig };
}

/** Each clip runs horizontally, with one shelf of blocks up to DATA_TEXTURE_WIDTH frames across */
function packBlocks(plans: KindPlan[]): { width: number; height: number } {
  let x = 0;
  let y = 0;
  let shelf = 0;
  let width = 0;

  for (const { clips, firstMeshByRig, meshes } of plans) {
    for (const { lastFrame, blocks } of clips.values()) {
      const frames = lastFrame + 1;
      for (const first of firstMeshByRig) {
        if (x + frames > DATA_TEXTURE_WIDTH) {
          x = 0;
          y += shelf;
          shelf = 0;
        }
        blocks.push({ x, y });
        x += frames;
        shelf = Math.max(shelf, meshes[first].skeleton!.jointCount * 3);
        width = Math.max(width, x);
      }
    }
  }

  return { width, height: y + shelf };
}

/** Each joint's box holds the bind-pose vertices it moves. The union of the posed boxes bounds every weighted blend */
function computeJointBounds(geometry: Geometry3D, jointCount: number): Box[] {
  const positions = getAttributeData(geometry, 'aPosition', 3);
  const joints = getAttributeData(geometry, 'aJoints', 4);
  const weights = getAttributeData(geometry, 'aWeights', 4);
  const boxes = Array.from({ length: jointCount }, () => new Box());
  const point = new Vector3();

  for (let v = 0; v < positions.length / 3; v++) {
    point.fromArray(positions, v * 3);
    for (let k = 0; k < 4; k++) {
      if (weights[v * 4 + k] > 0) boxes[joints[v * 4 + k]].expandByPoint(point);
    }
  }

  return boxes;
}

/**
 * Poses a fresh, unparented model per clip, so tracks one clip omits start at rest and a mesh's global transform is its
 * place in the model, which the skin matrices are baked in
 */
function bakeKind(
  { clips, probe, meshes, rigByMesh, firstMeshByRig }: KindPlan,
  texels: Uint16Array,
  width: number,
): CrowdKind {
  const skin = new Matrix4();
  const place = new Matrix4();
  const posed = new Box();
  const boxes = meshes.map((mesh) => computeJointBounds(mesh.geometry, mesh.skeleton!.jointCount));
  const bounds = meshes.map(() => new Box());

  for (const [label, { lastFrame, blocks }] of clips) {
    const model = new Model3D({ source: probe.source, autoUpdate: false });
    const state = model.player!.getState(label);
    const modelMeshes = findSkinnedMeshes(model);

    for (let frame = 0; frame <= lastFrame; frame++) {
      state.gotoAndStop((frame / lastFrame) * state.animation.duration);

      for (let rig = 0; rig < firstMeshByRig.length; rig++) {
        const { x, y } = blocks[rig];
        const mesh = modelMeshes[firstMeshByRig[rig]];
        const skeleton = mesh.skeleton!;
        const w = skeleton.worldMatrix;

        mesh.getGlobalTransform(place);
        skeleton.updateWorld();

        for (let j = 0; j < skeleton.jointCount; j++) {
          const o = j * BONE_MATRIX_FLOATS;

          for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 4; c++) skin.elements[c * 4 + r] = w[o + r * 4 + c];
          }
          skin.premultiply(place);

          for (let r = 0; r < 3; r++) {
            const offset = ((y + j * 3 + r) * width + x + frame) * 4;
            for (let c = 0; c < 4; c++) texels[offset + c] = toHalf(skin.elements[c * 4 + r]);
          }

          for (let m = 0; m < meshes.length; m++) {
            if (rigByMesh[m] === rig) bounds[m].union(boxes[m][j].applyMatrix4(skin, posed));
          }
        }
      }
    }

    model.destroy({ children: true });
  }

  const kind: CrowdKind = {
    clips,
    meshes: meshes.map((mesh, m) => ({
      geometry: new Geometry3D({
        attributes: mesh.geometry.attributes,
        indices: mesh.geometry.indexBuffer,
        topology: mesh.geometry.topology,
        bounds3D: bounds[m],
      }),
      material: mesh.material,
      rig: rigByMesh[m],
      passMask: mesh.renderPassMask,
    })),
  };

  probe.destroy({ children: true });

  return kind;
}

/**
 * Bakes the clips of one or more character kinds into {@link CrowdClips}, for {@link CrowdMesh3D}
 *
 * Run it once at load. For each clip it poses a {@link Model3D} built from the source at `fps`
 * poses per second and records every joint, so a clip plays as the source's
 * {@link AnimationPlayer} would play it, sampled at that rate. Each pose is three half-float
 * texels per joint, so a 30-joint character with ten 2-second clips takes about 430 KB.
 *
 * Only skinned meshes join the crowd, and a clip's morph target weights and material values
 * don't play.
 * @example
 * ```ts
 * const fox = await Assets.load<Scene3DSource>('fox.glb');
 * const worker = await Assets.load<Scene3DSource>('worker.glb');
 *
 * const clips = bakeCrowd([
 *   { source: fox, clips: ['Survey', 'Walk', 'Run'] },
 *   { source: worker, fps: 15 },
 * ]);
 * ```
 * @param kinds - The character kinds the crowds will hold.
 * @returns The baked clips, which crowds share.
 * @throws {Error} When a source has no skinned mesh, lacks a listed clip, or a clip needs more
 *   than 4096 poses at the chosen frame rate.
 * @category extras:crowd
 * @standard
 */
export function bakeCrowd(kinds: readonly CrowdKindOptions[]): CrowdClips {
  const plans = kinds.map(planKind);
  const { width, height } = packBlocks(plans);
  const texels = new Uint16Array(width * height * 4);
  const baked = new Map(plans.map((plan, i) => [kinds[i].source, bakeKind(plan, texels, width)]));

  const source = new BufferImageSource({
    resource: texels,
    width,
    height,
    format: 'rgba16float',
    scaleMode: 'linear',
    alphaMode: 'no-premultiply-alpha',
    autoGenerateMipmaps: false,
  });

  return new CrowdClips(new Texture({ source }), baked);
}
