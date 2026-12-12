/**
 * The meshlet cull for one camera: three dispatches in one compute pass that pick each mesh's level, then keep the
 * meshlets of that level the camera can see and write them into its visible list, each material's into its own range.
 * The WGSL and what each dispatch drops are in `cullShader.ts`. A camera with an index buffer takes two more, which
 * copy what fits of the visible list into it, as `indexShader.ts` says
 */

import { RenderPassBit } from '@pixi/3d';
import type { PipeDrawOptions, RenderSession } from '@pixi/3d';
import { DEG_TO_RAD } from 'pixi.js';
import type { WebGPURenderer } from 'pixi.js';

import { createCullPipelines, CULL_BYTES } from './cullShader';
import type { CullPipelines } from './cullShader';
import { createIndexPipelines } from './indexShader';
import type { IndexPipelines } from './indexShader';
import type { MeshletCullState } from './MeshletCullState';
import type { MeshletStore } from './MeshletStore';

/** The work list's counter as each cull starts it: no workgroups yet, one deep and one high, no items */
const WORK_ZERO = new Uint32Array([0, 1, 1, 0]);
/** Refilled per submit, so a cull allocates no array */
const submitList: GPUCommandBuffer[] = [];

/** What a cull does besides the frustum test, as bits of `run`'s `flags` */
export const CullFlag = {
  /** Drops meshlets whose every triangle faces away from the eye, or from an orthographic camera's way of looking */
  FACING: 1,
  /** Puts every survivor in draw 0, for a shadow map whose shader doesn't read the material */
  ONE_DRAW: 2,
  /** Copies the draw args out after the cull, for the pane's counts */
  READ_BACK: 4,
  /** Leaves the index buffer empty, so every meshlet draws from the visible list, as the meshlet colours need */
  NO_INDEX: 8,
  /** Leaves out of the index buffer each triangle that faces away, as the rasterizer would */
  TRIANGLES: 16,
} as const;

export class MeshletCull {
  /** Meshlets the main camera kept at its last read-back, a few frames late; -1 before the first one lands */
  public drawnMeshlets = -1;

  private _pipelines: CullPipelines | null = null;
  private _indexPipelines: IndexPipelines | null = null;
  /** The index buffer's room as the split args' last word takes it */
  private readonly _room = new Uint32Array(1);
  /** A copy of the main camera's draw args the CPU can map; one read in flight at a time */
  private _readback: GPUBuffer | null = null;
  private _reading = false;
  /** One cull's inputs, refilled per pass: the planes, eyes, matrix and viewport as floats, the flags as `u32`s */
  private readonly _inputs = new ArrayBuffer(CULL_BYTES);
  private readonly _floats = new Float32Array(this._inputs);
  private readonly _flags = new Uint32Array(this._inputs, 128, 4);
  /** The view camera's eye on the last frame it culled against its own frustum, for a frustum swapped in to freeze it */
  private readonly _liveEye = new Float32Array(3);

  /**
   * Culls for one camera: writes its inputs and zeroed counters, then dispatches and submits at once, so the cull
   * runs before every draw of the frame
   * @param renderer - The renderer drawing the view.
   * @param state - The camera's buffers.
   * @param store - The meshes and meshlets to cull.
   * @param options - The pass: its camera, its frustum, and whether it is a shadow map.
   * @param session - The frame, for the view's camera and size.
   * @param flags - `CullFlag` bits.
   * @param detail - The radius on screen, in pixels, under which a mesh drops a level; 0 keeps every mesh at level 0.
   */
  public run(
    renderer: WebGPURenderer,
    state: MeshletCullState,
    store: MeshletStore,
    options: PipeDrawOptions,
    session: RenderSession,
    flags: number,
    detail: number,
  ): void {
    const device = renderer.gpu.device;
    const queue = device.queue;
    const drawArgs = renderer.buffer.getGPUBuffer(state.drawArgs);
    const workArgs = renderer.buffer.getGPUBuffer(state.workArgs);
    const zeroArgs = store.zeroArgs;
    const pipelines = (this._pipelines ??= createCullPipelines(device));

    this._fillInputs(options, session, flags, detail);
    queue.writeBuffer(renderer.buffer.getGPUBuffer(state.cullInputs), 0, this._inputs);
    queue.writeBuffer(drawArgs, 0, zeroArgs);
    queue.writeBuffer(workArgs, 0, WORK_ZERO);

    const indexPipelines = state.splits ? (this._indexPipelines ??= createIndexPipelines(device)) : null;

    if (indexPipelines) {
      this._room[0] = flags & CullFlag.NO_INDEX ? 0 : state.indexRoom;
      queue.writeBuffer(renderer.buffer.getGPUBuffer(state.splits!), state.splitTail, this._room);
    }
    state.bindCompute(renderer, pipelines, indexPipelines, store);

    const encoder = device.createCommandEncoder({ label: 'meshlet_cull' });
    const pass = encoder.beginComputePass();

    pass.setBindGroup(0, state.sharedGroup);
    pass.setBindGroup(1, state.selectGroup);
    pass.setPipeline(pipelines.selectLevels);
    pass.dispatchWorkgroups(store.meshes.length);
    pass.setPipeline(pipelines.sizeWork);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(pipelines.cullMeshlets);
    pass.setBindGroup(1, state.cullGroup);
    pass.dispatchWorkgroupsIndirect(workArgs, 0);
    if (indexPipelines) {
      pass.setBindGroup(0, state.sizeGroup);
      pass.setPipeline(indexPipelines.sizeIndices);
      pass.dispatchWorkgroups(1);
      pass.setBindGroup(0, state.expandGroup);
      pass.setPipeline(flags & CullFlag.TRIANGLES ? indexPipelines.expandCulled : indexPipelines.expandFast);
      pass.dispatchWorkgroupsIndirect(renderer.buffer.getGPUBuffer(state.expandArgs!), 0);
    }
    pass.end();

    const reading = (flags & CullFlag.READ_BACK) !== 0 && !this._reading;

    if (reading) {
      if (this._readback?.size !== zeroArgs.byteLength) {
        this._readback?.destroy();
        this._readback = device.createBuffer({
          size: zeroArgs.byteLength,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          label: 'meshlet_readback',
        });
      }
      encoder.copyBufferToBuffer(drawArgs, 0, this._readback, 0, zeroArgs.byteLength);
    }

    submitList[0] = encoder.finish();
    queue.submit(submitList);
    submitList[0] = null!;
    if (reading) this._read(this._readback!);
  }

  /** Frees the pipelines and the read-back buffer; the next cull builds them again */
  public destroy(): void {
    this._readback?.destroy();
    this._readback = null;
    this._reading = false;
    this._pipelines = null;
    this._indexPipelines = null;
  }

  /**
   * The camera's planes and eye, the view camera's eye and scale for the levels, the flags, then the camera's matrix
   * and its target's size, as `Cull` declares
   */
  private _fillInputs(options: PipeDrawOptions, session: RenderSession, flags: number, detail: number): void {
    const floats = this._floats;
    const view = session.view3d;
    const camera = view.camera;
    const live = this._liveEye;
    const eye = options.cameraData.position;
    // A frustum swapped in for the camera's own, as `freeze cull` does, carries no eye: the last live one goes with it,
    // for the facing test and the levels both.
    const frozen = camera.cullFrustum !== camera.frustum;
    // A perspective projection's third column ends in -1, an orthographic one's in 0.
    const orthographic = options.cameraData.projection.elements[11] === 0;

    if (!frozen) {
      const world = camera.worldTransform.elements;

      live[0] = world[12];
      live[1] = world[13];
      live[2] = world[14];
    }
    floats.set(options.cullFrustum.planesData);
    if (orthographic) {
      // The way the camera looks: the view matrix's third row, negated.
      const look = options.cameraData.view.elements;

      floats[24] = -look[2];
      floats[25] = -look[6];
      floats[26] = -look[10];
    } else if (frozen && options.cullFrustum === camera.cullFrustum) {
      floats.set(live, 24);
    } else {
      floats[24] = eye.x;
      floats[25] = eye.y;
      floats[26] = eye.z;
    }
    floats.set(live, 28);
    floats[31] = detail > 0 ? view.height / (2 * Math.tan((camera.fov * DEG_TO_RAD) / 2)) / detail : 0;
    const shadow = options.passBit === RenderPassBit.SHADOW;

    this._flags[0] = flags & CullFlag.FACING ? (orthographic ? 2 : 1) : 0;
    this._flags[1] = flags & CullFlag.ONE_DRAW ? 1 : 0;
    this._flags[2] = shadow ? 1 : 0;
    this._flags[3] = flags & CullFlag.TRIANGLES ? (shadow && orthographic ? 2 : 1) : 0;
    floats.set(options.cameraData.viewProjection.elements, 36);
    floats[52] = shadow ? options.cameraData.frameSize.x : session.viewport.width;
    floats[53] = shadow ? options.cameraData.frameSize.y : session.viewport.height;
    floats[54] = shadow ? 1 : session.defaultTarget.colorTexture.source.antialias ? 4 : 1;
    floats[55] = options.cameraData.projection.elements[5] < 0 ? -1 : 1;
  }

  /** Maps the copy; `_onMapped` sums it. A buffer destroyed meanwhile rejects, and the read is let go */
  private _read(readback: GPUBuffer): void {
    this._reading = true;
    readback.mapAsync(GPUMapMode.READ).then(this._onMapped, this._onMapFailed);
  }

  private readonly _onMapped = (): void => {
    const readback = this._readback!;
    const args = new Uint32Array(readback.getMappedRange());
    let drawn = 0;

    for (let i = 1; i < args.length; i += 4) drawn += args[i];
    readback.unmap();
    this.drawnMeshlets = drawn;
    this._reading = false;
  };

  private readonly _onMapFailed = (): void => {
    this._reading = false;
  };
}
