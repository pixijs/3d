import { Buffer, BufferUsage } from 'pixi.js';
import type { Geometry, GpuEncoderSystem, Shader, State, UniformGroup, WebGPURenderer } from 'pixi.js';

import type { PipeDrawOptions } from '../../core/DrawPipe';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import { GRASS_FADE_END, grassBitsGpu } from './grassBits';
import { GRASS_CULL_BYTES, GrassCullStateGpu } from './GrassCullStateGpu';
import type { GrassCullInput, GrassField } from './grassField';

const WORKGROUP_SIZE = 64;

/**
 * One thread per patch. Past the thin distance, a patch keeps only the chunks whose blades still draw at its nearest
 * point, fading ones included. `atomicAdd` on the instance count returns where its chunks go in the visible list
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
  distances: vec4<f32>,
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
  let radius = cull.distances.x;

  for (var p = 0u; p < 6u; p = p + 1u) {
    let plane = cull.planes[p];
    if (dot(plane.xyz, centre) + plane.w < -radius) { return; }
  }
  let toEye = distance(centre, cull.eye.xyz);
  if (toEye > cull.eye.w + radius) { return; }

  let bladesPerPatch = cull.grid.y;
  let bladesPerChunk = cull.grid.w;
  let chunksPerPatch = (bladesPerPatch + bladesPerChunk - 1u) / bladesPerChunk;
  let share = min(1.0, cull.distances.y * GRASS_FADE_END / max(toEye - radius, 1e-4));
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
 * Each pass's cull submits its own encoder, after the `writeBuffer` calls it reads and before the frame's render
 * submit, since WebGPU runs submitted work in order
 * @internal
 */
export class GrassAdaptorGpu {
  public readonly bits: readonly ShaderBit[] = grassBitsGpu;

  private readonly _renderer: WebGPURenderer;
  private readonly _field: GrassField;
  private readonly _uniforms: UniformGroup;
  private readonly _geometry: Geometry;
  private readonly _blades: Buffer;
  private readonly _indexCount: number = 0;
  /** Each pass's cull by `passUid`, a shaded pass's or a shadow cascade's, until `releasePass` */
  private readonly _culls: Record<number, GrassCullStateGpu | undefined> = Object.create(null);
  private _pipeline: GPUComputePipeline | null = null;
  private _layout: GPUBindGroupLayout | null = null;
  /** The device `_pipeline` belongs to; pixi replaces a lost device with a new one */
  private _pipelineDevice: GPUDevice | null = null;
  private readonly _cullData = new Float32Array(GRASS_CULL_BYTES / 4);
  private readonly _cullGrid = new Uint32Array(this._cullData.buffer, GRASS_CULL_BYTES - 16, 4);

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

  /** Culls the field for the pass, into buffers of the pass's own */
  public prepare(options: PipeDrawOptions, cull: GrassCullInput): void {
    const field = this._field;
    const cullState = (this._culls[options.passUid] ??= new GrassCullStateGpu(
      this._uniforms,
      this._blades,
      field.patchCount * field.chunksPerPatch,
      this._indexCount,
    ));

    const renderer = this._renderer;
    const device = renderer.gpu.device;
    const data = this._cullData;

    data.set(options.cullFrustum.planesData);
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

    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(cullState.cullUniforms), 0, data);
    device.queue.writeBuffer(renderer.buffer.getGPUBuffer(cullState.args), 4, ZERO_COUNT);

    if (this._pipelineDevice !== device) this._buildPipeline(device);

    const pipeline = this._pipeline!;
    const encoder = device.createCommandEncoder({ label: 'grass_cull' });
    const pass = encoder.beginComputePass();

    pass.setPipeline(pipeline);
    pass.setBindGroup(0, cullState.computeBindGroup(renderer, this._layout!));
    pass.dispatchWorkgroups(Math.ceil(field.patchCount / WORKGROUP_SIZE));
    pass.end();

    submitList[0] = encoder.finish();
    device.queue.submit(submitList);
    submitList[0] = null!;
  }

  /** Draws what the pass's last cull kept; a pass that was never prepared draws nothing */
  public draw(options: PipeDrawOptions, shader: Shader, state: State): void {
    const cullState = this._culls[options.passUid];
    if (!cullState) return;

    const renderer = this._renderer;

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

  /** Frees the cull of a pass or a shadow cascade that went away */
  public releasePass(passUid: number): void {
    this._culls[passUid]?.destroy();
    delete this._culls[passUid];
  }

  /** Frees every GPU resource; the pipe makes a new one on its next frame */
  public destroy(): void {
    for (const passUid in this._culls) this._culls[passUid]!.destroy();
    (this._culls as Record<number, GrassCullStateGpu | undefined> | null) = null;
    this._blades.destroy();
    this._pipeline = null;
    this._layout = null;
    this._pipelineDevice = null;
  }

  private _buildPipeline(device: GPUDevice): void {
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: CULL_WGSL, label: 'grass_cull' }), entryPoint: 'main' },
      label: 'grass_cull',
    });

    this._pipeline = pipeline;
    this._layout = pipeline.getBindGroupLayout(0);
    this._pipelineDevice = device;
  }
}
