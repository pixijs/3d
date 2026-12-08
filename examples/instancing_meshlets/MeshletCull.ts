/**
 * The meshlet cull: a compute pass, one thread per item, that keeps the meshlets a camera can see and writes them into
 * that camera's visible list, each material's into its own range
 *
 * A meshlet is dropped when its mesh is hidden, or casts no shadow in a shadow pass, when its sphere is wholly outside
 * one of the six frustum planes, or when every triangle in it faces away from the eye. The last is meshoptimizer's test for a cone with no apex: the
 * cone holds every triangle's facing, so if the eye is behind all of them, none can show.
 */

import { RenderPassBit } from '@pixi/3d';
import type { PipeDraw, RenderSession } from '@pixi/3d';
import type { WebGPURenderer } from 'pixi.js';

import { MESH_ROW_SHIFT, MESHLET_MASK } from './meshletBits';
import { CULL_BYTES } from './MeshletCullState';
import type { MeshletCullState } from './MeshletCullState';
import type { MeshletStore } from './MeshletStore';

const WORKGROUP_SIZE = 64;

/**
 * `cull.eye.w` turns the facing test on. `cull.counts` holds the item count, then 1 when every survivor goes in the
 * first draw, then 1 in a shadow pass. The binding order is `MeshletCullState.computeBindGroup`'s
 */
const CULL_WGSL = /* wgsl */ `
const MESH_ROW_SHIFT: u32 = ${MESH_ROW_SHIFT}u;
const MESHLET_MASK: u32 = ${MESHLET_MASK}u;

struct DrawArgs { vertexCount: u32, instanceCount: atomic<u32>, firstVertex: u32, firstInstance: u32 };
struct Cull { planes: array<vec4<f32>, 6>, eye: vec4<f32>, counts: vec4<u32> };
struct MeshRow { world: mat4x4<f32>, info: vec4<f32> };
struct MeshletBounds { sphere: vec4<f32>, cone: vec4<f32> };

@group(0) @binding(0) var<uniform> cull: Cull;
@group(0) @binding(1) var<storage, read> items: array<u32>;
@group(0) @binding(2) var<storage, read> meshes: array<MeshRow>;
@group(0) @binding(3) var<storage, read> meshletBounds: array<MeshletBounds>;
@group(0) @binding(4) var<storage, read_write> drawArgs: array<DrawArgs>;
@group(0) @binding(5) var<storage, read_write> visible: array<u32>;

@compute @workgroup_size(${WORKGROUP_SIZE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= cull.counts.x) { return; }

  let item = items[id.x];
  let meshRow = meshes[item >> MESH_ROW_SHIFT];
  if (meshRow.info.z == 0.0 || (cull.counts.z == 1u && meshRow.info.w == 0.0)) { return; }

  let bounds = meshletBounds[item & MESHLET_MASK];
  let centre = (meshRow.world * vec4<f32>(bounds.sphere.xyz, 1.0)).xyz;
  let radius = bounds.sphere.w * meshRow.info.x;

  for (var p = 0u; p < 6u; p = p + 1u) {
    if (dot(cull.planes[p].xyz, centre) + cull.planes[p].w < -radius) { return; }
  }

  let axis = normalize((meshRow.world * vec4<f32>(bounds.cone.xyz, 0.0)).xyz);
  let toMeshlet = centre - cull.eye.xyz;
  let facesAway = dot(toMeshlet, axis) >= bounds.cone.w * length(toMeshlet) + radius;
  if (cull.eye.w > 0.0 && facesAway) { return; }

  let draw = select(u32(meshRow.info.y), 0u, cull.counts.y == 1u);
  let slot = drawArgs[draw].firstInstance + atomicAdd(&drawArgs[draw].instanceCount, 1u);
  visible[slot] = item;
}
`;

/** Refilled per submit, so a cull allocates no array */
const submitList: GPUCommandBuffer[] = [];

/** What a cull does besides the frustum test, as bits of `run`'s `flags` */
export const CullFlag = {
  /** Drops meshlets whose every triangle faces away from the eye */
  FACING: 1,
  /** Puts every survivor in draw 0, for a shadow map whose shader doesn't read the material */
  ONE_DRAW: 2,
  /** Copies the draw args out after the cull, for the pane's counts */
  READ_BACK: 4,
} as const;

export class MeshletCull {
  /** Meshlets the main camera kept at its last read-back, a few frames late; -1 before the first one lands */
  public drawnMeshlets = -1;

  private _pipeline: GPUComputePipeline | null = null;
  private _layout: GPUBindGroupLayout | null = null;
  /** A copy of the main camera's draw args the CPU can map; one read in flight at a time */
  private _readback: GPUBuffer | null = null;
  private _reading = false;
  /** One cull's inputs, refilled per camera: the planes and eye as floats, the counts and flags as `u32`s */
  private readonly _inputs = new ArrayBuffer(CULL_BYTES);
  private readonly _floats = new Float32Array(this._inputs);
  private readonly _counts = new Uint32Array(this._inputs, CULL_BYTES - 16, 4);
  /** The view camera's eye on the last frame it culled against its own frustum, for a frustum swapped in to freeze it */
  private readonly _liveEye = new Float32Array(3);

  /**
   * Culls for one camera: writes its inputs and zeroed draw args, then dispatches and submits at once, so the cull
   * runs before every draw of the frame
   * @param renderer - The renderer drawing the view.
   * @param state - The camera's buffers.
   * @param store - The meshes and meshlets to cull.
   * @param draw - The pass: its camera, its frustum, and whether it is a shadow map.
   * @param session - The frame, for the view's camera.
   * @param flags - `CullFlag` bits.
   */
  public run(
    renderer: WebGPURenderer,
    state: MeshletCullState,
    store: MeshletStore,
    draw: PipeDraw,
    session: RenderSession,
    flags: number,
  ): void {
    const device = renderer.gpu.device;
    const drawArgs = renderer.buffer.getGPUBuffer(state.drawArgs);
    const zeroArgs = store.zeroArgs;

    this._fillInputs(draw, session, store.itemCount, flags);
    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(state.cullInputs), 0, this._inputs);
    device.queue.writeBuffer(drawArgs, 0, zeroArgs);
    if (!this._pipeline) this._buildPipeline(device);

    const encoder = device.createCommandEncoder({ label: 'meshlet_cull' });
    const pass = encoder.beginComputePass();

    pass.setPipeline(this._pipeline!);
    pass.setBindGroup(0, state.computeBindGroup(renderer, this._layout!, store));
    pass.dispatchWorkgroups(Math.ceil(store.itemCount / WORKGROUP_SIZE));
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
    device.queue.submit(submitList);
    submitList[0] = null!;
    if (reading) this._read(this._readback!);
  }

  /** Frees the pipeline and the read-back buffer; the next cull builds them again */
  public destroy(): void {
    this._readback?.destroy();
    this._readback = null;
    this._reading = false;
    this._pipeline = null;
    this._layout = null;
  }

  /** The camera's planes and eye, then the item count and the flags, as `CULL_WGSL` declares `Cull` */
  private _fillInputs(draw: PipeDraw, session: RenderSession, itemCount: number, flags: number): void {
    const floats = this._floats;
    const camera = session.view3d.camera;
    const eye = draw.cameraData.position;

    floats.set(draw.cullFrustum.planesData);
    floats[24] = eye.x;
    floats[25] = eye.y;
    floats[26] = eye.z;
    // A frustum swapped in for the camera's own, as `freeze cull` does, carries no eye: the last live one goes with it.
    if (draw.cullFrustum === camera.cullFrustum && camera.cullFrustum !== camera.frustum) {
      floats.set(this._liveEye, 24);
    } else if (draw.cullFrustum === camera.frustum) {
      this._liveEye[0] = eye.x;
      this._liveEye[1] = eye.y;
      this._liveEye[2] = eye.z;
    }
    floats[27] = flags & CullFlag.FACING ? 1 : 0;
    this._counts[0] = itemCount;
    this._counts[1] = flags & CullFlag.ONE_DRAW ? 1 : 0;
    this._counts[2] = draw.passBit === RenderPassBit.SHADOW ? 1 : 0;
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

  private _buildPipeline(device: GPUDevice): void {
    this._pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: CULL_WGSL, label: 'meshlet_cull' }), entryPoint: 'main' },
      label: 'meshlet_cull',
    });
    this._layout = this._pipeline.getBindGroupLayout(0);
  }
}
