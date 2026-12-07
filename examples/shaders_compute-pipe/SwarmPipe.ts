/**
 * The pipe this example teaches: a swarm of dots that a compute pass moves each frame, drawn beside the view's meshes
 *
 * On WebGPU, `update` runs a compute pass on pixi's own device, `renderer.gpu.device`. The pass writes every dot's
 * position into a pixi `Buffer`, and `draw` reads that buffer as an instance attribute, one small square per dot. The
 * view calls `update` once a frame before any pass, and pixi submits the frame's draws at the end of the frame. WebGPU
 * runs submitted work in order, so a compute pass submitted in `update` has finished when the dots draw.
 *
 * WebGL has no compute, so there the CPU writes the same buffer with the same formula. Everything after the move, the
 * buffer, the geometry and the shader, is shared.
 */

import { DrawModeBit, RenderPassBit } from '@pixi/3d';
import type { DrawPipe, PipeDraw, RenderSession, ShaderBit, ShaderBitTemplate } from '@pixi/3d';
import { BindGroup, Buffer, BufferUsage, Color, Geometry, RendererType, State, UniformGroup } from 'pixi.js';
import type { ColorSource, Shader, WebGLRenderer, WebGPURenderer } from 'pixi.js';

export interface SwarmPipeOptions {
  /** How many dots: a multiple of 64, the compute pass's workgroup size */
  count: number;
  /** The widest orbit, in world units */
  radius: number;
  /** Side of each dot, in world units */
  size: number;
  /** The colour of every dot */
  color: ColorSource;
}

/** The compute pass's workgroup size, which `MOVE_WGSL` declares too */
const WORKGROUP_SIZE = 64;

/** Refilled for each submit, so a frame allocates no array, as `GrassPipe` does */
const submitList: GPUCommandBuffer[] = [];

/** Dots that circle the y axis, each at its own radius, height and speed, placed from the time alone */
export class SwarmPipe implements DrawPipe {
  /** `SHADED` is the opaque pass's mode; without `DEPTH`, no shadow map calls this pipe */
  public readonly modes = DrawModeBit.SHADED;

  /** Seconds of motion. `index.ts` adds each frame's time unless the pane pauses it */
  public time = 0;

  /** Which side moved the dots in the last frame, for the pane */
  public movedBy = '';

  private readonly _count: number;
  private readonly _radius: number;

  /** One `vec4` per dot: its position, and a lane the move leaves at 1. The move writes it and the draw reads it */
  private readonly _dots: Buffer;

  /** The compute pass's inputs: the time and the radius, padded to 16 bytes */
  private readonly _params: Buffer;

  private readonly _geometry: Geometry;
  private readonly _uniforms = new UniformGroup({
    uColor: { value: new Float32Array(3), type: 'vec3<f32>' },
    uSize: { value: 0, type: 'f32' },
  });

  private readonly _bindGroup = new BindGroup({ swarm: this._uniforms });
  private readonly _state = new State();

  /** Made in `init` on WebGPU; WebGL has none */
  private _move: { pipeline: GPUComputePipeline; bindGroup: GPUBindGroup } | null = null;

  /** Compiled on the first draw, for the renderer that draws it */
  private _shader: Shader | null = null;

  constructor({ count, radius, size, color }: SwarmPipeOptions) {
    this._count = count;
    this._radius = radius;
    // STORAGE lets the compute pass write it, VERTEX lets the draw read it.
    this._dots = new Buffer({
      data: new Float32Array(count * 4),
      usage: BufferUsage.VERTEX | BufferUsage.STORAGE | BufferUsage.COPY_DST,
    });
    this._params = new Buffer({
      data: new Float32Array([0, radius, 0, 0]),
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
    });
    this._geometry = new Geometry({
      attributes: {
        aCorner: { buffer: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), format: 'float32x2' },
        aDot: { buffer: this._dots, format: 'float32x4', instance: true },
      },
      indexBuffer: [0, 1, 2, 0, 2, 3],
      instanceCount: count,
    });

    this._state.depthTest = true;
    this._state.blend = false;
    this._state.culling = false;

    this._uniforms.uniforms.uSize = size / 2;
    Color.shared.setValue(color).toRgbArray(this._uniforms.uniforms.uColor);
  }

  /** Builds the compute pass on WebGPU; the view calls it before the first `update` */
  public init(renderer: WebGLRenderer | WebGPURenderer): void {
    if (renderer.type !== RendererType.WEBGPU) return;

    const gpuRenderer = renderer as WebGPURenderer;
    const device = gpuRenderer.gpu.device;
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: MOVE_WGSL }), entryPoint: 'main' },
    });

    // `getGPUBuffer` makes each buffer's GPU copy, so pixi and the pass share one.
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: gpuRenderer.buffer.getGPUBuffer(this._params) } },
        { binding: 1, resource: { buffer: gpuRenderer.buffer.getGPUBuffer(this._dots) } },
      ],
    });

    this._move = { pipeline, bindGroup };
  }

  /** Moves every dot once a frame, before any pass: in a compute pass on WebGPU, on the CPU on WebGL */
  public update(session: RenderSession): void {
    if (!this._move) {
      this._moveOnCpu();
      this.movedBy = 'CPU (WebGL)';

      return;
    }

    (this._params.data as Float32Array)[0] = this.time;
    // pixi uploads a buffer on `update()` once it has made its GPU copy, so the time lands before the pass runs.
    this._params.update();

    const device = (session.renderer as WebGPURenderer).gpu.device;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();

    pass.setPipeline(this._move.pipeline);
    pass.setBindGroup(0, this._move.bindGroup);
    pass.dispatchWorkgroups(this._count / WORKGROUP_SIZE);
    pass.end();
    // Submitted now, so it runs before the frame's draws, which pixi submits at the end of the frame.
    submitList[0] = encoder.finish();
    device.queue.submit(submitList);
    submitList[0] = null!;
    this.movedBy = 'GPU compute pass';
  }

  /** The dots are with the solid meshes, in the opaque pass */
  public hasDraws(passBit: number): boolean {
    return passBit === RenderPassBit.OPAQUE;
  }

  /** Every forward pass calls this, whatever `hasDraws` answered, so it checks the pass again */
  public draw(draw: PipeDraw, session: RenderSession): void {
    if (draw.passBit !== RenderPassBit.OPAQUE) return;

    const shader = (this._shader ??= session.renderer.material3d.compileViewShader([swarmBit], swarmTemplate));

    shader.groups[0] = session.globalBindGroup;
    shader.groups[1] = draw.cameraData.bindGroup;
    shader.groups[2] = this._bindGroup;

    session.renderer.encoder.draw({ geometry: this._geometry, shader, state: this._state });
  }

  /** Drops the compute pass with the renderer; the next `init` builds it again */
  public unload(): void {
    this._move = null;
    this._shader = null;
  }

  /** Only a directional light's shadow fit asks, and the dots cast no shadow */
  public renderableCount(): number {
    return 0;
  }

  /** Only a directional light's shadow fit asks, and the dots cast no shadow */
  public renderableBounds(): void {}

  /** `MOVE_WGSL`'s formula in TypeScript, for WebGL */
  private _moveOnCpu(): void {
    const dots = this._dots.data as Float32Array;
    const radius = this._radius;

    for (let i = 0; i < this._count; i++) {
      const orbit = radius * (0.35 + 0.65 * fract(i * 0.754877));
      const angle = i * 2.399963 + this.time * (0.2 + 0.6 * fract(i * 0.618034));

      dots[i * 4] = Math.cos(angle) * orbit;
      dots[i * 4 + 1] = 0.3 + 1.8 * fract(i * 0.56984) + 0.25 * Math.sin(this.time * 1.7 + i);
      dots[i * 4 + 2] = Math.sin(angle) * orbit;
      dots[i * 4 + 3] = 1;
    }

    this._dots.update();
  }
}

function fract(value: number): number {
  return value - Math.floor(value);
}

/** The move: one invocation per dot, writing its position for the time in `params` */
const MOVE_WGSL = /* wgsl */ `
  struct Params {
    time: f32,
    radius: f32,
  }

  @group(0) @binding(0) var<uniform> params: Params;
  @group(0) @binding(1) var<storage, read_write> dots: array<vec4<f32>>;

  @compute @workgroup_size(${WORKGROUP_SIZE})
  fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = f32(id.x);
    let orbit = params.radius * (0.35 + 0.65 * fract(i * 0.754877));
    let angle = i * 2.399963 + params.time * (0.2 + 0.6 * fract(i * 0.618034));
    let height = 0.3 + 1.8 * fract(i * 0.569840) + 0.25 * sin(params.time * 1.7 + i);

    dots[id.x] = vec4<f32>(cos(angle) * orbit, height, sin(angle) * orbit, 1.0);
  }`;

/** What the draw reads that is the swarm's own: a corner of the square, the dot it belongs to, and the colour and size */
const swarmBit: ShaderBit = {
  name: 'swarm',
  attributes: { aCorner: 'float32x2', aDot: 'float32x4' },
  interStage: { vCorner: 'vec2<f32>' },
  bindings: { swarm: { uColor: 'vec3<f32>', uSize: 'f32' } },
};

/**
 * Each square is pushed out from its dot in view space, so it faces the camera from any side; the fragment stage cuts
 * it to a round dot. `{{header}}` is where the compiler writes the declarations from `swarmBit` and the engine's groups.
 */
const swarmTemplate: ShaderBitTemplate = {
  bindGroups: [{ name: 'global', ubo: true }, 'camera', 'swarm'],
  gpu: /* wgsl */ `
    {{header}}

    @vertex
    fn mainVertex(input: VertexInput) -> VertexOutput {
      var output: VertexOutput;
      let center = camera.uViewMatrix * vec4<f32>(input.aDot.xyz, 1.0);

      output.position = camera.uProjectionMatrix * vec4<f32>(center.xy + input.aCorner * swarm.uSize, center.zw);
      output.vCorner = input.aCorner;
      return output;
    }

    @fragment
    fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
      if (dot(input.vCorner, input.vCorner) > 1.0) {
        discard;
      }
      return vec4<f32>(swarm.uColor, 1.0);
    }`,
  gl: {
    vertex: /* glsl */ `#version 300 es
      {{header}}

      void main() {
        vec4 center = uViewMatrix * vec4(aDot.xyz, 1.0);

        gl_Position = uProjectionMatrix * vec4(center.xy + aCorner * uSize, center.zw);
        vCorner = aCorner;
      }`,
    fragment: /* glsl */ `#version 300 es
      {{header}}

      out vec4 fragColor;

      void main() {
        if (dot(vCorner, vCorner) > 1.0) discard;
        fragColor = vec4(uColor, 1.0);
      }`,
  },
};
