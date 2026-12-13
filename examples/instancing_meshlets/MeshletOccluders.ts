/**
 * One camera's occluders: the pipe's own depth texture, its pyramid, and the draw and reduces that fill them each
 * frame before the cull, as `occluderShader.ts` says. The textures follow the camera's target in size
 *
 * The draw and the pyramid cost the same whatever they hide, so the test watches the share of clusters it drops. Where
 * little hides little, as from above, it rests, and runs one frame now and then to see whether that changed.
 */

import { SPLIT_WORDS } from './indexShader';
import { OCCLUDER_DEPTH_FORMAT, PYRAMID_FORMAT, REDUCE_GROUP } from './occluderShader';
import type { OccluderPipelines } from './occluderShader';

/**
 * The share of clusters the test must drop to be worth its depth draw and its pyramid. Measured on the stones: at a
 * fifth dropped the frame took a sixth longer with the test, at four fifths a sixth less
 */
const WORTH_SHARE = 0.5;
/** Reads in a row under that share before the test rests */
const READS_TO_REST = 3;
/** Frames between the single frames a resting test runs to measure itself again */
const PROBE_EVERY = 120;

/** The buffers the occluders' draw reads, which are last frame's until this frame's cull writes them */
export interface OccluderBuffers {
  cullInputs: GPUBuffer;
  visible: GPUBuffer;
  meshRows: GPUBuffer;
  clusterData: GPUBuffer;
  vertices: GPUBuffer;
  indices: GPUBuffer;
  /** Per material, its indexed draw's args first */
  splits: GPUBuffer;
}

export class MeshletOccluders {
  /** Every level of the pyramid, for the cull to read; null before the first `resize` */
  public pyramidView: GPUTextureView | null = null;
  /** Whether the test dropped too little to pay for itself, and so runs only when `probeDue` says, to measure again */
  public resting = false;

  private _lowReads = 0;
  private _probeAt = 0;

  private _depth: GPUTexture | null = null;
  private _depthView: GPUTextureView | null = null;
  private _pyramid: GPUTexture | null = null;
  /** The reduce's group for the first four levels, then one for each three after them */
  private readonly _reduceGroups: GPUBindGroup[] = [];
  private _drawGroup: GPUBindGroup | null = null;
  /** Refilled per frame, so a frame allocates no descriptor */
  private readonly _depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: null!,
    depthClearValue: 1,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  private readonly _passDescriptor: GPURenderPassDescriptor = {
    colorAttachments: [],
    depthStencilAttachment: this._depthAttachment,
    label: 'meshlet_occluders',
  };

  /**
   * Makes the textures for a target of this size, if they aren't that size already
   * @returns Whether it made them, so whoever holds `pyramidView` takes the new one.
   */
  public resize(device: GPUDevice, pipelines: OccluderPipelines, width: number, height: number): boolean {
    if (this._depth?.width === width && this._depth.height === height) return false;
    this._destroyTextures();

    // A power of two at most half each side, so every level halves exactly and a texel covers a few pixels.
    const pyramidWidth = 2 ** Math.max(Math.floor(Math.log2(width / 2)), 0);
    const pyramidHeight = 2 ** Math.max(Math.floor(Math.log2(height / 2)), 0);
    // The reduce makes four levels, then three at a time: as many of those as the texture has.
    const steps = Math.max(Math.floor((Math.log2(Math.max(pyramidWidth, pyramidHeight)) - 3) / 3), 0);
    const levels = 4 + steps * 3;

    this._depth = device.createTexture({
      size: [width, height],
      format: OCCLUDER_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      label: 'meshlet_occluder_depth',
    });
    this._depthView = this._depth.createView();
    this._depthAttachment.view = this._depthView;
    this._pyramid = device.createTexture({
      // Eight texels a side at least, so the texture has the first four levels.
      size: [Math.max(pyramidWidth, 8), Math.max(pyramidHeight, 8)],
      format: PYRAMID_FORMAT,
      mipLevelCount: levels,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      label: 'meshlet_depth_pyramid',
    });
    this.pyramidView = this._pyramid.createView();

    const level = (index: number) => this._pyramid!.createView({ baseMipLevel: index, mipLevelCount: 1 });
    const group = (pipeline: GPUComputePipeline, resources: (GPUTextureView | GPUSampler)[]) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: resources.map((resource, binding) => ({ binding, resource })),
      });

    this._reduceGroups.push(
      group(pipelines.reduceDepth, [this._depthView, level(0), level(1), level(2), level(3), pipelines.nearest]),
    );
    for (let s = 3; s < levels - 1; s += 3) {
      this._reduceGroups.push(group(pipelines.halveLevels, [level(s), level(s + 1), level(s + 2), level(s + 3)]));
    }

    return true;
  }

  /** Whether a resting test should run this frame, which then counts as its probe */
  public probeDue(frame: number): boolean {
    if (frame < this._probeAt) return false;
    this._probeAt = frame + PROBE_EVERY;

    return true;
  }

  /** Takes the share of clusters a tested cull dropped, and rests the test or wakes it */
  public measured(hiddenShare: number): void {
    if (hiddenShare >= WORTH_SHARE) {
      this.resting = false;
      this._lowReads = 0;
    } else if (++this._lowReads >= READS_TO_REST) {
      this.resting = true;
    }
  }

  /** Drops the draw's group, when one of the buffers it holds was made again */
  public rebind(): void {
    this._drawGroup = null;
  }

  /**
   * Encodes the depth draw of last frame's index buffer and the pyramid's reduces; call after `resize`, and before
   * the pass that writes this frame's cull
   * @param device - The renderer's device.
   * @param encoder - The frame's encoder for the cull.
   * @param pipelines - The occluders' pipelines.
   * @param buffers - What the draw reads.
   * @param draws - Whether each material's triangles can hide what is behind them: an opaque material's can.
   */
  public encode(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    pipelines: OccluderPipelines,
    buffers: OccluderBuffers,
    draws: readonly boolean[],
  ): void {
    this._drawGroup ??= device.createBindGroup({
      layout: pipelines.draw.getBindGroupLayout(0),
      entries: [buffers.cullInputs, buffers.visible, buffers.meshRows, buffers.clusterData, buffers.vertices].map(
        (buffer, binding) => ({ binding, resource: { buffer } }),
      ),
    });

    const draw = encoder.beginRenderPass(this._passDescriptor);

    draw.setPipeline(pipelines.draw);
    draw.setBindGroup(0, this._drawGroup);
    draw.setIndexBuffer(buffers.indices, 'uint32');
    for (let d = 0; d < draws.length; d++) {
      if (draws[d]) draw.drawIndexedIndirect(buffers.splits, d * SPLIT_WORDS * 4);
    }
    draw.end();

    const pyramid = this._pyramid!;
    const reduce = encoder.beginComputePass({ label: 'meshlet_depth_pyramid' });

    for (let g = 0; g < this._reduceGroups.length; g++) {
      // Each dispatch reads the level three below the last one's, a workgroup to 8 by 8 of its texels.
      const shift = g * 3;

      if (g < 2) reduce.setPipeline(g === 0 ? pipelines.reduceDepth : pipelines.halveLevels);
      reduce.setBindGroup(0, this._reduceGroups[g]);
      reduce.dispatchWorkgroups(
        Math.ceil(Math.max(pyramid.width >> shift, 1) / REDUCE_GROUP),
        Math.ceil(Math.max(pyramid.height >> shift, 1) / REDUCE_GROUP),
      );
    }
    reduce.end();
  }

  public destroy(): void {
    this._destroyTextures();
    this._drawGroup = null;
  }

  private _destroyTextures(): void {
    this._depth?.destroy();
    this._pyramid?.destroy();
    this._depth = this._pyramid = null;
    this._depthView = this.pyramidView = null;
    this._reduceGroups.length = 0;
  }
}
