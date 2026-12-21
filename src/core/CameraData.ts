import { BindGroup, Point, Rectangle, UniformGroup } from 'pixi.js';
import type { PointData } from 'pixi.js';

import { Matrix4 } from '../math/matrix/Matrix4';
import { Frustum } from '../math/misc/Frustum';
import { shiftProjection } from '../math/utils/shiftProjection';
import { Vector3 } from '../math/vector/Vector3';
import type { Camera3D } from '../scene/cameras/Camera3D';
import { LIGHT_DEPTH_LANES, LIGHT_TILE_LANES, LightTiles } from './LightTiles';
import type { ReadonlyRect, RenderSession } from './render-passes/RenderSession';

const scratchCameraPosition = new Vector3();
const scratchJitter = new Point();
const scratchFrameSize = new Point();
const NO_JITTER: PointData = { x: 0, y: 0 };

function flipProjectionY(projection: Matrix4): void {
  const e = projection.elements;
  e[1] = -e[1];
  e[5] = -e[5];
  e[9] = -e[9];
  e[13] = -e[13];
}

function remapProjectionZeroToOne(projection: Matrix4): void {
  const e = projection.elements;
  e[2] = 0.5 * (e[2] + e[3]);
  e[6] = 0.5 * (e[6] + e[7]);
  e[10] = 0.5 * (e[10] + e[11]);
  e[14] = 0.5 * (e[14] + e[15]);
}

/**
 * Turns a GL-convention matrix into the GPU's: jitter, then Y flip, so the jitter keeps its direction on screen,
 * then depth remap; all are row operations, so a view-projection works as well as a projection
 * @param matrix - A projection or view-projection, edited in place.
 * @param jitter - NDC offset, Y up.
 * @param flipY - Whether the target's front face is inverted.
 * @param zeroToOneDepth - Whether to remap clip z to `[0, w]`, for WebGPU.
 */
function toGpuMatrix(matrix: Matrix4, jitter: PointData, flipY: boolean, zeroToOneDepth: boolean): void {
  shiftProjection(matrix, jitter, 1, 1);
  if (flipY) flipProjectionY(matrix);
  if (zeroToOneDepth) remapProjectionZeroToOne(matrix);
}

/**
 * What one render draws from, as the GPU reads it: a {@link Camera3D}'s matrices, or one shadow
 * cascade's
 *
 * A {@link DrawPipe} reads it from {@link PipeDrawOptions#cameraData}. The engine makes and fills these,
 * and rewrites them every render, so copy what you keep.
 * @category rendering
 * @advanced
 */
export class CameraData {
  /**
   * Fields and order must match `cameraBit`
   * @internal
   */
  public readonly uniformGroup: UniformGroup;
  /**
   * The camera as a shader binds it: one uniform block, filled before the pass draws
   *
   * Set it as one of your shader's bind groups before each draw, and every pass draws from its own
   * camera. The block starts with these fields, in this order:
   *
   * - `uCameraPosition`, a `vec3<f32>`: {@link CameraData#position | position}
   * - `uViewMatrix`, a `mat4x4<f32>`: {@link CameraData#view | view}
   * - `uProjectionMatrix`, a `mat4x4<f32>`: {@link CameraData#projection | projection}
   * - `uViewProjectionMatrix`, a `mat4x4<f32>`: {@link CameraData#viewProjection | viewProjection}
   * - `uPreviousViewProjectionMatrix`, a `mat4x4<f32>`:
   *   {@link CameraData#previousViewProjection | previousViewProjection}
   * - `uViewportUVScale`, a `vec2<f32>`: {@link CameraData#viewportUvScale | viewportUvScale}
   * - `uFrameSize`, a `vec2<f32>`: {@link CameraData#frameSize | frameSize}
   * - `uNearFar`, a `vec2<f32>`: {@link CameraData#nearFar | nearFar}
   *
   * A shader from `renderer.material3d`'s `compileViewShader` reads them with no
   * declaration. In a raw shader, any pixi `Shader` you build yourself, a WGSL struct declares them in that order, up
   * to the last one it reads, and GLSL declares only the uniforms it reads, by name. The fields after these eight are
   * the engine's.
   * @example
   * ```ts
   * const source = `
   *   struct Camera {
   *     uCameraPosition: vec3<f32>,
   *     uViewMatrix: mat4x4<f32>,
   *     uProjectionMatrix: mat4x4<f32>,
   *     uViewProjectionMatrix: mat4x4<f32>,
   *   }
   *   @group(0) @binding(0) var<uniform> camera: Camera;
   * `;
   *
   * myShader.groups[0] = options.cameraData.bindGroup;
   * ```
   */
  public readonly bindGroup: BindGroup;
  /** The eye, in world space */
  public readonly position = new Vector3();
  /** World space to view space */
  public readonly view = new Matrix4();
  /**
   * View space to clip space, in the form the bound target takes
   *
   * Unlike {@link Camera3D#projection}, its Y is flipped where the target's is, its depth runs 0
   * to 1 on WebGPU, and it carries the camera's jitter.
   */
  public readonly projection = new Matrix4();
  /** World space to clip space: {@link CameraData#projection | projection} times {@link CameraData#view | view} */
  public readonly viewProjection = new Matrix4();
  /**
   * The camera's view-projection at its last render, or the one a `'manual'` {@link Camera3D#historyMode | historyMode}
   * keeps, in this render's GPU form, jitter included
   *
   * The jitter cancels out of the motion a shader measures against {@link CameraData#viewProjection | viewProjection}.
   * It equals `viewProjection` on a camera's first render, and stays the identity for a shadow cascade. Read it, but
   * don't write it.
   */
  public readonly previousViewProjection = new Matrix4();
  /**
   * Scales a view UV, 0 to 1, onto the part of a pooled scene texture the image fills
   *
   * The pool can make the scene's textures larger than the view, so multiply a view UV by this before sampling one;
   * shaders read it as `uViewportUVScale`. It's 1 for a camera with its own render texture and for a shadow cascade.
   * Read it, but don't write it.
   */
  public readonly viewportUvScale = new Point(1, 1);
  /**
   * The image's size in pixels: {@link CameraData#frame | frame}'s logical pixels, a render texture's texels over
   * its resolution, or the shadow map's texels. Read it, but don't write it.
   */
  public readonly frameSize = new Point(1, 1);
  /**
   * The camera's near and far plane distances, in `x` and `y`
   *
   * They're 0 for a shadow cascade. Read it, but don't write it.
   */
  public readonly nearFar = new Point();
  /** @internal */
  public readonly lightTiles = new LightTiles();
  /**
   * The volume this render sees, in world space: the camera's {@link Camera3D#frustum}, or the shadow cascade's
   *
   * Read it, but don't write it. To skip what this render can't see, test bounds against
   * {@link PipeDrawOptions#cullFrustum | cullFrustum} instead, which follows {@link Camera3D#cullFrustum} when an app
   * points it elsewhere.
   */
  public readonly frustum: Frustum;

  /**
   * Where the camera's image lands, clipped to its target, in logical pixels on screen or texels in a render texture
   *
   * It's empty when the image lands nowhere, and for a shadow cascade. Read it, but don't write it.
   */
  public readonly frame = new Rectangle();

  /**
   * The session this was last built for; identity is enough, since each frame makes a new session
   * @internal
   */
  public _currentSession: RenderSession | null = null;

  /** `Camera3D.viewProjection` at the last render, as built */
  private _lastViewProjection = new Matrix4();
  /**
   * The `Camera3D.viewProjection` renders compare with, as built, so `syncFromCamera` can give it each render's GPU
   * form; swapped with `_lastViewProjection` rather than copied when every render moves the history on, for speed
   */
  private _historyViewProjection = new Matrix4();
  /**
   * Whether `_lastViewProjection` and `_historyViewProjection` hold an earlier render
   * @internal
   */
  public _hasHistory = false;

  /** @internal */
  constructor(frustum: Frustum = new Frustum()) {
    this.frustum = frustum;
    this.uniformGroup = new UniformGroup({
      uCameraPosition: { value: this.position, type: 'vec3<f32>' },
      uViewMatrix: { value: this.view, type: 'mat4x4<f32>' },
      uProjectionMatrix: { value: this.projection, type: 'mat4x4<f32>' },
      uViewProjectionMatrix: { value: this.viewProjection, type: 'mat4x4<f32>' },
      uPreviousViewProjectionMatrix: { value: this.previousViewProjection, type: 'mat4x4<f32>' },
      uViewportUVScale: { value: this.viewportUvScale, type: 'vec2<f32>' },
      uFrameSize: { value: this.frameSize, type: 'vec2<f32>' },
      uNearFar: { value: this.nearFar, type: 'vec2<f32>' },
      uLightTiles: { value: this.lightTiles.masks, type: 'vec4<i32>', size: LIGHT_TILE_LANES },
      uLightDepthMasks: { value: this.lightTiles.depthMasks, type: 'vec4<i32>', size: LIGHT_DEPTH_LANES },
      uLightDepthPlane: { value: this.lightTiles.depthPlane, type: 'vec4<f32>' },
    });
    this.uniformGroup.isStatic = true;
    this.uniformGroup.ubo = false;
    this.bindGroup = new BindGroup({ camera: this.uniformGroup });
  }

  /**
   * Writes the lanes from copies, so callers may pass scratch matrices, and builds the projection's GPU form
   * @param position - Eye position in world space.
   * @param view - World to view.
   * @param projection - As built, in the GL convention.
   * @param frameSize - The size in pixels the projection's NDC spans; see `frameSize`.
   * @param flipY - Whether the target's front face is inverted.
   * @param zeroToOneDepth - Whether to remap clip z to `[0, w]`, for WebGPU.
   * @param jitter - In NDC with Y up, not the pixels `Camera3D.jitter` holds.
   * @internal
   */
  public set(
    position: Vector3,
    view: Matrix4,
    projection: Matrix4,
    frameSize: PointData,
    flipY = false,
    zeroToOneDepth = false,
    jitter: PointData = NO_JITTER,
  ): this {
    this.position.copyFrom(position);
    this.view.copyFrom(view);
    this.projection.copyFrom(projection);
    this.frameSize.copyFrom(frameSize);
    toGpuMatrix(this.projection, jitter, flipY, zeroToOneDepth);
    this.viewProjection.multiplyMatrices(this.projection, view);
    this.lightTiles.invalidate();
    this.uniformGroup.update();

    return this;
  }

  /** @internal */
  public setViewportUvScale(x: number, y: number): this {
    this.viewportUvScale.set(x, y);
    this.uniformGroup.update();

    return this;
  }

  /** @internal */
  public prepareLightTiles(session: RenderSession): void {
    if (this.lightTiles.prepare(session, this.viewProjection, this.view)) this.uniformGroup.update();
  }

  /**
   * Writes the camera's lanes and, unless the camera's `historyMode` is `'manual'`, moves its history on first
   * @param camera - The camera, with its matrices built for this render.
   * @param flipY - Whether the target's front face is inverted.
   * @param zeroToOneDepth - Whether to remap clip z to `[0, w]`, for WebGPU.
   * @param viewport - The GPU viewport, which turns the camera's pixel jitter into NDC; no jitter without one.
   * @internal
   */
  public syncFromCamera(camera: Camera3D, flipY = false, zeroToOneDepth = false, viewport?: ReadonlyRect | null): this {
    camera.worldTransform.extractPosition(scratchCameraPosition);

    const { x, y } = camera.jitter;
    const valid = viewport && viewport.width > 0 && viewport.height > 0;
    scratchJitter.set(valid ? (2 * x) / viewport.width : 0, valid ? (-2 * y) / viewport.height : 0);

    const pixelScale = camera.renderTexture?.source.resolution ?? 1;
    scratchFrameSize.set(this.frame.width / pixelScale, this.frame.height / pixelScale);
    this.nearFar.set(camera.near, camera.far);

    this.set(
      scratchCameraPosition,
      camera.view,
      camera.projection,
      scratchFrameSize,
      flipY,
      zeroToOneDepth,
      scratchJitter,
    );

    if (!this._hasHistory) {
      this._historyViewProjection.copyFrom(camera.viewProjection);
    } else if (camera.historyMode === 'render') {
      const last = this._lastViewProjection;
      this._lastViewProjection = this._historyViewProjection;
      this._historyViewProjection = last;
    }
    this._lastViewProjection.copyFrom(camera.viewProjection);
    this._hasHistory = true;

    const previous = this.previousViewProjection.copyFrom(this._historyViewProjection);
    toGpuMatrix(previous, scratchJitter, flipY, zeroToOneDepth);

    return this;
  }

  /**
   * Makes the camera's last render the one later renders compare with
   * @internal
   */
  public advanceHistory(): void {
    if (this._hasHistory) this._historyViewProjection.copyFrom(this._lastViewProjection);
  }

  /**
   * Destroys the bind group before the buffer it binds; nothing else frees a cascade's buffer, which
   * `ShadowRenderPassGpu` takes out of the renderer GC
   * @internal
   */
  public destroy(): void {
    this.lightTiles.destroy();
    this._currentSession = null;
    this.bindGroup.destroy();
    this.uniformGroup.buffer?.destroy();
  }
}

/**
 * A camera's data, made on first use and sharing the camera's `frustum`
 * @internal
 */
export function getCameraData(camera: Camera3D): CameraData {
  return (camera._cameraData ??= new CameraData(camera.frustum));
}
