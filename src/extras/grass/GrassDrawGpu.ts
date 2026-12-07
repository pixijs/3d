import { Buffer, BufferUsage } from 'pixi.js';
import type { Geometry, GpuEncoderSystem, Shader, State, UniformGroup, WebGPURenderer } from 'pixi.js';

import type { CameraData } from '../../core/CameraData';
import type { PipeDraw } from '../../core/DrawPipe';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import { GRASS_FADE_END, grassBitsGpu } from './grassBits';
import { GRASS_CULL_BYTES, GrassCullStateGpu } from './GrassCullStateGpu';
import type { GrassCullInput, GrassField } from './grassField';

/** Frames a camera's cull state outlives its last draw: about two seconds at 60 frames a second */
const IDLE_FRAMES = 120;

const WORKGROUP_SIZE = 64;

/**
 * One thread per patch. A patch past the thin distance keeps only the chunks its nearest blades still draw, enough
 * for the vertex stage's fade; it claims a run of the instance count and writes those chunks at that run's slots
 */
const CULL_WGSL = /* wgsl */ `
struct GrassDrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
};

struct GrassCull {
  planes: array<vec4<f32>, 6>,
  eye: vec4<f32>,
  origin: vec4<f32>,
  bounds: vec4<f32>,
  grid: vec4<u32>,
};

@group(0) @binding(0) var<uniform> cull: GrassCull;
@group(0) @binding(1) var<storage, read_write> drawArgs: GrassDrawArgs;
@group(0) @binding(2) var<storage, read_write> visibleChunks: array<u32>;

const GRASS_FADE_END: f32 = ${GRASS_FADE_END.toFixed(3)};

@compute @workgroup_size(${WORKGROUP_SIZE})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let patchIndex = id.x;
  if (patchIndex >= cull.grid.z) { return; }

  let side = cull.grid.x;
  let centre = vec3<f32>(
    cull.origin.x + f32(patchIndex % side) * cull.origin.w,
    cull.origin.y,
    cull.origin.z + f32(patchIndex / side) * cull.origin.w
  );
  let radius = cull.bounds.x;

  for (var p = 0u; p < 6u; p = p + 1u) {
    let plane = cull.planes[p];
    if (dot(plane.xyz, centre) + plane.w < -radius) { return; }
  }
  let toEye = distance(centre, cull.eye.xyz);
  if (toEye > cull.eye.w + radius) { return; }

  let bladesPerPatch = cull.grid.y;
  let bladesPerChunk = cull.grid.w;
  let chunksPerPatch = (bladesPerPatch + bladesPerChunk - 1u) / bladesPerChunk;
  let share = min(1.0, cull.bounds.y * GRASS_FADE_END / max(toEye - radius, 1e-4));
  let chunks = min(chunksPerPatch, u32(ceil(f32(bladesPerPatch) * share / f32(bladesPerChunk))));
  let first = atomicAdd(&drawArgs.instanceCount, chunks * bladesPerChunk) / bladesPerChunk;

  for (var c = 0u; c < chunks; c = c + 1u) {
    visibleChunks[first + c] = patchIndex * chunksPerPatch + c;
  }
}
`;

const ZERO_COUNT = new Uint32Array(1);

/** Refilled per submit, so a cull allocates no array */
const submitList: GPUCommandBuffer[] = [];

/** Refilled per draw and emptied after, so a draw allocates nothing and pins nothing */
const drawOptions: Parameters<GpuEncoderSystem['drawIndirect']>[0] = {
  geometry: null!,
  shader: null!,
  state: null!,
  indirectBuffer: null!,
  indirectOffset: 0,
};

/**
 * `GrassPipe` on WebGPU: it culls patches and thins far ones in a compute pass per camera, in `prepare`, and draws
 * the surviving chunks with one indirect draw. Each cull submits its own encoder, after the `writeBuffer` calls it reads and before the frame's
 * render submit, since WebGPU runs submitted work in order
 * @internal
 */
export class GrassDrawGpu {
  public readonly bits: readonly ShaderBit[] = grassBitsGpu;

  private readonly _renderer: WebGPURenderer;
  private readonly _field: GrassField;
  private readonly _uniforms: UniformGroup;
  private readonly _geometry: Geometry;
  private readonly _blades: Buffer;
  private readonly _indexCount: number = 0;
  private readonly _states = new Map<CameraData, GrassCullStateGpu>();
  private _pipeline: GPUComputePipeline | null = null;
  private _layout: GPUBindGroupLayout | null = null;
  private _frame = 0;
  private readonly _cullData = new Float32Array(GRASS_CULL_BYTES / 4);
  private readonly _cullGrid = new Uint32Array(this._cullData.buffer, GRASS_CULL_BYTES - 16, 4);
  private readonly _ageOut = (state: GrassCullStateGpu, cameraData: CameraData): void => {
    if (this._frame - state.usedFrame <= IDLE_FRAMES) return;
    state.destroy();
    this._states.delete(cameraData);
  };

  constructor(
    renderer: WebGPURenderer,
    field: GrassField,
    blades: Float32Array,
    uniforms: UniformGroup,
    geometry: Geometry,
    indexCount: number,
  ) {
    this._renderer = renderer;
    this._field = field;
    this._uniforms = uniforms;
    this._geometry = geometry;
    this._blades = new Buffer({
      data: blades,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
      label: 'grass_blades',
    });
    this._indexCount = indexCount;
    this._cullGrid.set([field.patchesPerSide, field.bladesPerPatch, field.patchCount, field.bladesPerChunk]);
  }

  /** Counts the frame and frees the states of cameras that stopped drawing */
  public update(): void {
    this._frame++;
    this._states.forEach(this._ageOut);
  }

  /** Culls once per camera per frame; a later pass from the same camera reuses the result */
  public prepare(draw: PipeDraw, cull: GrassCullInput): void {
    const state = this._stateFor(draw.cameraData);

    state.usedFrame = this._frame;
    if (state.culledFrame === this._frame) return;
    state.culledFrame = this._frame;

    const renderer = this._renderer;
    const device = renderer.gpu.device;
    const field = this._field;
    const data = this._cullData;

    data.set(draw.cullFrustum.planesData);
    data[24] = cull.eyeX;
    data[25] = cull.eyeY;
    data[26] = cull.eyeZ;
    data[27] = cull.drawDistance;
    data[28] = field.firstPatchX;
    data[29] = field.bladeHeight / 2;
    data[30] = field.firstPatchZ;
    data[31] = field.patchSize;
    data[32] = cull.patchRadius;
    data[33] = cull.thinDistance;

    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(state.cullUniforms), 0, data);
    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(state.args), 4, ZERO_COUNT);

    if (!this._pipeline) this._buildPipeline(device);

    const pipeline = this._pipeline!;
    const encoder = device.createCommandEncoder({ label: 'grass_cull' });
    const pass = encoder.beginComputePass();

    pass.setPipeline(pipeline);
    pass.setBindGroup(0, state.computeBindGroup(renderer, this._layout!));
    pass.dispatchWorkgroups(Math.ceil(field.patchCount / WORKGROUP_SIZE));
    pass.end();

    submitList[0] = encoder.finish();
    device.queue.submit(submitList);
    submitList[0] = null!;
  }

  /** Draws what this camera's last cull kept; a camera that was never prepared draws nothing */
  public draw(draw: PipeDraw, shader: Shader, state: State): void {
    const cullState = this._states.get(draw.cameraData);
    if (!cullState) return;

    const renderer = this._renderer;

    cullState.usedFrame = this._frame;
    shader.groups[2] = cullState.bindGroup;

    drawOptions.geometry = this._geometry;
    drawOptions.shader = shader;
    drawOptions.state = state;
    drawOptions.indirectBuffer = renderer.buffer.getGPUBuffer(cullState.args);
    renderer.encoder.drawIndirect(drawOptions);
    drawOptions.geometry = null!;
    drawOptions.shader = null!;
    drawOptions.state = null!;
    drawOptions.indirectBuffer = null!;
  }

  /** Frees every GPU resource; the pipe makes a new one on its next frame */
  public destroy(): void {
    this._states.forEach((state) => state.destroy());
    (this._states as Map<CameraData, GrassCullStateGpu> | null) = null;
    this._blades.destroy();
    this._pipeline = null;
    this._layout = null;
  }

  private _stateFor(cameraData: CameraData): GrassCullStateGpu {
    let state = this._states.get(cameraData);

    if (!state) {
      const field = this._field;

      state = new GrassCullStateGpu(
        this._uniforms,
        this._blades,
        field.patchCount * field.chunksPerPatch,
        this._indexCount,
      );
      this._states.set(cameraData, state);
    }

    return state;
  }

  private _buildPipeline(device: GPUDevice): void {
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: CULL_WGSL, label: 'grass_cull' }), entryPoint: 'main' },
      label: 'grass_cull',
    });

    this._pipeline = pipeline;
    this._layout = pipeline.getBindGroupLayout(0);
  }
}
