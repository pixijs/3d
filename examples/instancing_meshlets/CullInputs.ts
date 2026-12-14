/**
 * One cull's inputs, laid out as the `Cull` struct in `cullShader.ts` reads them, and refilled per pass
 *
 * A frustum swapped in for the camera's own, as the lesson's `freeze cull` does, is six planes and nothing else. So
 * the inputs keep the view camera's eye and matrices from the last frame it culled against its own frustum, and a
 * pinned cull tests facing, detail, triangles and occlusion from there, as it would have that frame.
 */

import { RenderPassBit } from '@pixi/3d';
import type { DepthPyramid, PipeDrawOptions, RenderSession } from '@pixi/3d';

import { CULL_BYTES } from './cullShader';

/** The nearest a cluster's sphere counts as being to a shadow map's eye, in metres */
const SHADOW_NEAR = 0.05;
/** Floats in: where the eye sits, then the world to clip, world to view and projection matrices */
const EYE = 0;
const VIEW_PROJECTION = 3;
const VIEW = 19;
const PROJECTION = 35;

/** Current-camera words before the occlusion pyramid camera fields (`detail.zw`, `view`, `projection`, `occViewProj`) */
const CAMERA_WORDS = 58;
/** Words `sameAs` keeps of a pass's last cull: its current-camera inputs, then the flags asked for and store version */
export const LAST_INPUT_WORDS = CAMERA_WORDS + 2;

/** What a cull does besides the frustum test, as bits of its `flags` */
export const CullFlag = {
  /** Drops clusters whose every triangle faces away from the eye, or from an orthographic camera's way of looking */
  FACING: 1,
  /** Puts every survivor in draw 0, for a shadow map whose shader doesn't read the material */
  ONE_DRAW: 2,
  /** The pass draws each mesh with its own material's state, so a mesh whose material shows both faces keeps both */
  OWN_FACES: 4,
  /** Leaves out of the index buffer each triangle the rasterizer would drop */
  TRIANGLES: 8,
  /** Drops what the scene depth pyramid hides */
  OCCLUSION: 16,
} as const;

export class CullInputs {
  public readonly bytes = new ArrayBuffer(CULL_BYTES);
  /** The target's size in pixels as of the last `fill` */
  public width = 1;
  public height = 1;

  private readonly _floats = new Float32Array(this.bytes);
  private readonly _words = new Uint32Array(this.bytes);
  private readonly _flags = new Uint32Array(this.bytes, 128, 4);
  /** The pass's camera, or the view's as it last culled for itself */
  private readonly _camera = new Float32Array(PROJECTION + 16);
  private readonly _live = new Float32Array(PROJECTION + 16);
  private _liveOrtho = false;

  /**
   * Fills the current-camera inputs for one pass, before `sameAs`, `fillPyramid` and `mark`
   * @param options - The pass: its camera, its frustum, and whether it is a shadow map.
   * @param session - The frame, for the view's camera and size.
   * @param flags - `CullFlag` bits.
   * @param error - The largest error a cluster may show, in pixels of the pass's target; 0 draws the finest.
   */
  public fill(options: PipeDrawOptions, session: RenderSession, flags: number, error: number): void {
    const floats = this._floats;
    const viewCamera = session.view3d.camera;
    const data = options.cameraData;
    const shadow = options.passBit === RenderPassBit.SHADOW;
    const frozen = !shadow && viewCamera.cullFrustum !== viewCamera.frustum;
    let camera = this._camera;
    let orthographic: boolean;

    if (frozen) {
      camera = this._live;
      orthographic = this._liveOrtho;
    } else {
      if (!shadow) {
        camera = this._live;
        this._liveOrtho = data.isOrthographic;
      }
      orthographic = data.isOrthographic;
      camera[EYE] = data.position.x;
      camera[EYE + 1] = data.position.y;
      camera[EYE + 2] = data.position.z;
      camera.set(data.viewProjection.elements, VIEW_PROJECTION);
      camera.set(data.view.elements, VIEW);
      camera.set(data.projection.elements, PROJECTION);
    }

    const scaleY = camera[PROJECTION + 5];

    this.width = Math.max(1, Math.round(shadow ? data.frameSize.x : session.viewport.width));
    this.height = Math.max(1, Math.round(shadow ? data.frameSize.y : session.viewport.height));
    floats.set(options.cullFrustum.planesData);
    if (orthographic) {
      // An orthographic camera has no eye, only the way it looks: the view matrix's third row, negated.
      floats[24] = -camera[VIEW + 2];
      floats[25] = -camera[VIEW + 6];
      floats[26] = -camera[VIEW + 10];
    } else {
      floats.set(camera.subarray(EYE, EYE + 3), 24);
    }
    floats.set(camera.subarray(EYE, EYE + 3), 28);
    floats[31] = error > 0 ? (Math.abs(scaleY) * this.height) / 2 / error : 0;

    this._flags[0] = flags & CullFlag.FACING ? (orthographic ? 2 : 1) : 0;
    this._flags[1] = flags & CullFlag.ONE_DRAW ? 1 : 0;
    this._flags[2] = (shadow ? 1 : 0) | (flags & CullFlag.OWN_FACES ? 16 : 0);
    this._flags[3] = flags & CullFlag.TRIANGLES ? (shadow && orthographic ? 2 : 1) : 0;
    floats.set(camera.subarray(VIEW_PROJECTION, VIEW_PROJECTION + 16), 36);
    floats[52] = this.width;
    floats[53] = this.height;
    floats[54] = shadow ? 1 : session.defaultTarget.colorTexture.source.antialias ? 4 : 1;
    floats[55] = scaleY < 0 ? -1 : 1;
    floats[56] = shadow ? SHADOW_NEAR : viewCamera.near;
    floats[57] = orthographic ? 1 : 0;
  }

  /** Copies the depth pyramid's camera matrices so `hidden()` projects into the exact view that drew the pyramid */
  public fillPyramid(pyramid: DepthPyramid | null): void {
    const floats = this._floats;

    if (!pyramid) {
      floats[58] = floats[56];
      floats[59] = floats[57];
      return;
    }

    const p = pyramid.projection.elements;

    floats[58] = pyramid.near;
    floats[59] = pyramid.isOrthographic ? 1 : 0;
    floats.set(pyramid.viewMatrix.elements, 60);
    floats[76] = p[0];
    floats[77] = p[5];
    floats[78] = p[8];
    floats[79] = p[9];
    floats.set(pyramid.viewProjection.elements, 80);
  }

  /**
   * Whether `last` holds these current-camera inputs, flags and store version, and copies them there. A cull with the
   * same inputs over the same meshes writes what the last one wrote, so its result still holds
   */
  public sameAs(last: Uint32Array, flags: number, version: number): boolean {
    const words = this._words;
    let same = last[CAMERA_WORDS] === flags && last[CAMERA_WORDS + 1] === version;

    for (let i = 0; i < CAMERA_WORDS; i++) {
      same &&= last[i] === words[i];
      last[i] = words[i];
    }
    last[CAMERA_WORDS] = flags;
    last[CAMERA_WORDS + 1] = version;

    return same;
  }

  /** Sets what one frame's cull adds to the filled inputs: occlusion, counting, and Phase 1 retest output */
  public mark(occlusion: boolean, counting: boolean, twoPhase: boolean): void {
    this._flags[2] |= (counting ? 2 : 0) | (occlusion ? 4 : 0) | (twoPhase ? 8 : 0);
  }
}
