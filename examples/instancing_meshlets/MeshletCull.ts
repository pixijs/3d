/**
 * The meshlet cull: a compute pass, one thread per item, that keeps the meshlets a camera can see and writes them into
 * that camera's visible list, each material's into its own range
 *
 * A meshlet is dropped when its mesh is hidden, or casts no shadow in a shadow pass, when its sphere is wholly outside
 * one of the six frustum planes, or when every triangle in it faces away from the eye. The last is meshoptimizer's test for a cone with no apex: the
 * cone holds every triangle's facing, so if the eye is behind all of them, none can show.
 */

import type { WebGPURenderer } from 'pixi.js';

import { MESH_ROW_SHIFT, MESHLET_MASK } from './meshletBits';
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

export class MeshletCull {
  /** Meshlets the main camera kept at its last read-back, a few frames late; -1 before the first one lands */
  public drawnMeshlets = -1;

  private _pipeline: GPUComputePipeline | null = null;
  private _layout: GPUBindGroupLayout | null = null;
  /** A copy of the main camera's draw args the CPU can map; one read in flight at a time */
  private _readback: GPUBuffer | null = null;
  private _reading = false;

  /**
   * Culls for one camera: writes its inputs and zeroed draw args, then dispatches and submits at once, so the cull
   * runs before every draw of the frame
   * @param renderer - The renderer drawing the view.
   * @param state - The camera's buffers.
   * @param store - The meshes and meshlets to cull.
   * @param inputs - The six planes, the eye and the flags, as `CULL_WGSL` declares `Cull`.
   * @param zeroArgs - The draw args with every count at 0.
   * @param readBack - Whether to copy the draw args out for the pane after the cull.
   */
  public run(
    renderer: WebGPURenderer,
    state: MeshletCullState,
    store: MeshletStore,
    inputs: ArrayBuffer,
    zeroArgs: Uint32Array,
    readBack: boolean,
  ): void {
    const device = renderer.gpu.device;
    const drawArgs = renderer.buffer.getGPUBuffer(state.drawArgs);

    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(state.cullInputs), 0, inputs);
    device.queue.writeBuffer(drawArgs, 0, zeroArgs);
    if (!this._pipeline) this._buildPipeline(device);

    const encoder = device.createCommandEncoder({ label: 'meshlet_cull' });
    const pass = encoder.beginComputePass();

    pass.setPipeline(this._pipeline!);
    pass.setBindGroup(0, state.computeBindGroup(renderer, this._layout!, store));
    pass.dispatchWorkgroups(Math.ceil(store.itemCount / WORKGROUP_SIZE));
    pass.end();

    const reading = readBack && !this._reading;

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
