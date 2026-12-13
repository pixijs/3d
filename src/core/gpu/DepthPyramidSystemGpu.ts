import { BufferUsage, ExtensionType } from 'pixi.js';
import type { TextureSource, WebGPURenderer } from 'pixi.js';

import { Matrix4 } from '../../math/matrix/Matrix4';
import type { CameraData } from '../CameraData';
import type { DepthPyramid } from '../DrawPipe';
import type { ReadonlyRect } from '../render-passes/RenderSession';

const PYRAMID_FORMAT: GPUTextureFormat = 'r32float';
const REDUCE_GROUP = 8;
const DEPTH_ONLY_VIEW: GPUTextureViewDescriptor = { aspect: 'depth-only' };
/** WebGPU `GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING`, avoiding globals absent from TS 7 lib */
const PYRAMID_USAGE = 0x04 | 0x08;
/** WebGPU `GPUShaderStage.COMPUTE` */
const STAGE_COMPUTE = 0x04;

/** Shared workgroup fold that reduces an 8x8 tile into 3 coarser mip levels in place */
const FOLD_WGSL = /* wgsl */ `
var<workgroup> block: array<f32, ${REDUCE_GROUP * REDUCE_GROUP}>;

fn fold(slot: u32, step: u32) -> f32 {
  return max(
    max(block[slot], block[slot + step]),
    max(block[slot + step * ${REDUCE_GROUP}u], block[slot + step * ${REDUCE_GROUP + 1}u])
  );
}

fn foldLevels(texel: vec2<u32>, lane: vec2<u32>) {
  let slot = lane.y * ${REDUCE_GROUP}u + lane.x;
  workgroupBarrier();
  if (all(lane % vec2<u32>(2u) == vec2<u32>(0u))) {
    block[slot] = fold(slot, 1u);
    textureStore(level1, texel / 2u, vec4<f32>(block[slot]));
  }
  workgroupBarrier();
  if (all(lane % vec2<u32>(4u) == vec2<u32>(0u))) {
    block[slot] = fold(slot, 2u);
    textureStore(level2, texel / 4u, vec4<f32>(block[slot]));
  }
  workgroupBarrier();
  if (all(lane == vec2<u32>(0u))) {
    textureStore(level3, texel / 8u, vec4<f32>(fold(slot, 4u)));
  }
}
`;

const REDUCE_1X_WGSL = /* wgsl */ `
@group(0) @binding(0) var depth: texture_depth_2d;
@group(0) @binding(1) var level0: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(2) var level1: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(3) var level2: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(4) var level3: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(5) var nearest: sampler;
@group(0) @binding(6) var<uniform> vp: vec4<u32>;
${FOLD_WGSL}
@compute @workgroup_size(${REDUCE_GROUP}, ${REDUCE_GROUP})
fn reduceDepth(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) lane: vec3<u32>) {
  let size = textureDimensions(level0);
  let texel = group.xy * ${REDUCE_GROUP}u + lane.xy;
  var farthest = 0.0;
  if (all(texel < size)) {
    let vpOrigin = vp.xy;
    let vpSize = vp.zw;
    let low = (texel * vpSize) / size;
    let high = min(((texel + 1u) * vpSize + size - 1u) / size, vpSize);
    if (high.x > low.x + 1u && high.y > low.y + 1u) {
      let corner = 1.0 / vec2<f32>(textureDimensions(depth));
      let maxX = vpOrigin.x + high.x - 2u;
      let maxY = vpOrigin.y + high.y - 2u;
      for (var y = low.y; y < high.y; y = y + 2u) {
        let py = min(vpOrigin.y + y, maxY);
        for (var x = low.x; x < high.x; x = x + 2u) {
          let px = min(vpOrigin.x + x, maxX);
          let four = textureGather(depth, nearest, vec2<f32>(vec2<u32>(px + 1u, py + 1u)) * corner);
          farthest = max(farthest, max(max(four.x, four.y), max(four.z, four.w)));
        }
      }
    } else {
      for (var y = low.y; y < high.y; y = y + 1u) {
        for (var x = low.x; x < high.x; x = x + 1u) {
          farthest = max(farthest, textureLoad(depth, vpOrigin + vec2<u32>(x, y), 0));
        }
      }
    }
    textureStore(level0, texel, vec4<f32>(farthest));
  }
  block[lane.y * ${REDUCE_GROUP}u + lane.x] = farthest;
  foldLevels(texel, lane.xy);
}
`;

const REDUCE_MSAA_WGSL = /* wgsl */ `
@group(0) @binding(0) var depth: texture_depth_multisampled_2d;
@group(0) @binding(1) var level0: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(2) var level1: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(3) var level2: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(4) var level3: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(5) var<uniform> vp: vec4<u32>;
${FOLD_WGSL}
@compute @workgroup_size(${REDUCE_GROUP}, ${REDUCE_GROUP})
fn reduceDepthMsaa(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) lane: vec3<u32>) {
  let size = textureDimensions(level0);
  let texel = group.xy * ${REDUCE_GROUP}u + lane.xy;
  var farthest = 0.0;
  if (all(texel < size)) {
    let vpOrigin = vp.xy;
    let vpSize = vp.zw;
    let low = (texel * vpSize) / size;
    let high = min(((texel + 1u) * vpSize + size - 1u) / size, vpSize);
    for (var y = low.y; y < high.y; y = y + 1u) {
      for (var x = low.x; x < high.x; x = x + 1u) {
        let coord = vpOrigin + vec2<u32>(x, y);
        let d0 = textureLoad(depth, coord, 0);
        let d1 = textureLoad(depth, coord, 1);
        let d2 = textureLoad(depth, coord, 2);
        let d3 = textureLoad(depth, coord, 3);
        farthest = max(farthest, max(max(d0, d1), max(d2, d3)));
      }
    }
    textureStore(level0, texel, vec4<f32>(farthest));
  }
  block[lane.y * ${REDUCE_GROUP}u + lane.x] = farthest;
  foldLevels(texel, lane.xy);
}
`;

const HALVE_WGSL = /* wgsl */ `
@group(0) @binding(0) var finer: texture_2d<f32>;
@group(0) @binding(1) var level1: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(2) var level2: texture_storage_2d<${PYRAMID_FORMAT}, write>;
@group(0) @binding(3) var level3: texture_storage_2d<${PYRAMID_FORMAT}, write>;
${FOLD_WGSL}
@compute @workgroup_size(${REDUCE_GROUP}, ${REDUCE_GROUP})
fn halveLevels(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) lane: vec3<u32>) {
  let texel = group.xy * ${REDUCE_GROUP}u + lane.xy;
  var farthest = 0.0;
  if (all(texel < textureDimensions(finer))) {
    farthest = textureLoad(finer, texel, 0).x;
  }
  block[lane.y * ${REDUCE_GROUP}u + lane.x] = farthest;
  foldLevels(texel, lane.xy);
}
`;

interface PyramidPipelines {
  reduce1x: GPUComputePipeline;
  reduceMsaa: GPUComputePipeline;
  halveLevels: GPUComputePipeline;
  nearest: GPUSampler;
}

interface MutableDepthPyramid {
  view: GPUTextureView;
  width: number;
  height: number;
  mipLevelCount: number;
  readonly viewProjection: Matrix4;
  readonly viewMatrix: Matrix4;
  readonly projection: Matrix4;
  near: number;
  isOrthographic: boolean;
}

interface PyramidEntry {
  pyramid: GPUTexture;
  mipViews: GPUTextureView[];
  halveGroups: GPUBindGroup[];
  viewportBuffer: GPUBuffer;
  readonly viewportData: Uint32Array;
  lastVpX: number;
  lastVpY: number;
  lastVpW: number;
  lastVpH: number;
  frameWidth: number;
  frameHeight: number;
  reduceGroup: GPUBindGroup | null;
  boundDepthView: GPUTextureView | null;
  boundSampleCount: number;
  valid: boolean;
  readonly data: MutableDepthPyramid;
}

/**
 * Builds and retains a per-pass farthest-depth `r32float` mip pyramid on `renderer.encoder.commandEncoder`,
 * supporting both 1x and 4x multisampled depth attachments over arbitrary viewport subrects
 * @internal
 */
export class DepthPyramidSystemGpu {
  /** @ignore */
  public static extension = {
    type: [ExtensionType.WebGPUSystem],
    name: 'depthPyramid3d',
  } as const;

  private readonly _renderer: WebGPURenderer;
  private _pipelines: PyramidPipelines | null = null;
  private _entries: Record<number, PyramidEntry | undefined> = Object.create(null);

  constructor(renderer: WebGPURenderer) {
    this._renderer = renderer;
  }

  /** Returns the pass's last built pyramid when its frame size still matches, or `null` */
  public getPrevious(passUid: number, frameWidth: number, frameHeight: number): DepthPyramid | null {
    const entry = this._entries[passUid];
    if (!entry || !entry.valid) return null;
    if (entry.frameWidth !== frameWidth || entry.frameHeight !== frameHeight) return null;

    return entry.data;
  }

  /** Marks a pass's pyramid stale without freeing its texture, for frames that skip two-phase occlusion */
  public invalidate(passUid: number): void {
    const entry = this._entries[passUid];
    if (entry) entry.valid = false;
  }

  /**
   * Reduces `depthSource` over `viewport` into `passUid`'s pyramid on `renderer.encoder.commandEncoder`; call
   * only after `renderer.renderTarget.finishRenderPass()`. Skips transient multisampled depth and returns `null`
   */
  public build(
    passUid: number,
    depthSource: TextureSource,
    viewport: ReadonlyRect,
    cameraData: CameraData,
    near: number,
    frameWidth: number,
    frameHeight: number,
  ): DepthPyramid | null {
    if (depthSource.transient) {
      this.invalidate(passUid);
      return null;
    }

    const vpX = Math.max(0, Math.round(viewport.x));
    const vpY = Math.max(0, Math.round(viewport.y));
    const vpW = Math.max(1, Math.round(viewport.width));
    const vpH = Math.max(1, Math.round(viewport.height));

    const device = this._renderer.gpu.device;
    const pipelines = (this._pipelines ??= this._createPipelines(device));
    const pyramidWidth = Math.max(2 ** Math.max(Math.floor(Math.log2(vpW / 2)), 0), REDUCE_GROUP);
    const pyramidHeight = Math.max(2 ** Math.max(Math.floor(Math.log2(vpH / 2)), 0), REDUCE_GROUP);
    const steps = Math.max(Math.floor((Math.log2(Math.max(pyramidWidth, pyramidHeight)) - 3) / 3), 0);
    const mipLevelCount = 4 + steps * 3;

    let entry = this._entries[passUid];
    if (!entry || entry.data.width !== pyramidWidth || entry.data.height !== pyramidHeight) {
      entry = this._recreateEntry(device, pipelines, entry, pyramidWidth, pyramidHeight, mipLevelCount);
      this._entries[passUid] = entry;
    }

    if (entry.lastVpX !== vpX || entry.lastVpY !== vpY || entry.lastVpW !== vpW || entry.lastVpH !== vpH) {
      entry.lastVpX = vpX;
      entry.lastVpY = vpY;
      entry.lastVpW = vpW;
      entry.lastVpH = vpH;
      entry.viewportData[0] = vpX;
      entry.viewportData[1] = vpY;
      entry.viewportData[2] = vpW;
      entry.viewportData[3] = vpH;
      device.queue.writeBuffer(entry.viewportBuffer, 0, entry.viewportData);
    }

    const gpuDepth = this._renderer.texture.getGpuSource(depthSource);
    const sampleCount = gpuDepth.sampleCount;
    const depthView = this._renderer.texture.getTextureView(depthSource, DEPTH_ONLY_VIEW);

    if (!entry.reduceGroup || entry.boundDepthView !== depthView || entry.boundSampleCount !== sampleCount) {
      const mips = entry.mipViews;
      const multisampled = sampleCount > 1;
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: depthView },
        { binding: 1, resource: mips[0] },
        { binding: 2, resource: mips[1] },
        { binding: 3, resource: mips[2] },
        { binding: 4, resource: mips[3] },
      ];

      if (multisampled) {
        entries.push({ binding: 5, resource: { buffer: entry.viewportBuffer } });
      } else {
        entries.push({ binding: 5, resource: pipelines.nearest });
        entries.push({ binding: 6, resource: { buffer: entry.viewportBuffer } });
      }

      entry.reduceGroup = device.createBindGroup({
        layout: (multisampled ? pipelines.reduceMsaa : pipelines.reduce1x).getBindGroupLayout(0),
        entries,
      });
      entry.boundDepthView = depthView;
      entry.boundSampleCount = sampleCount;
    }

    const encoder = this._renderer.encoder.commandEncoder;
    const pass = encoder.beginComputePass({ label: 'depth_pyramid_3d' });

    pass.setPipeline(sampleCount > 1 ? pipelines.reduceMsaa : pipelines.reduce1x);
    pass.setBindGroup(0, entry.reduceGroup);
    pass.dispatchWorkgroups(Math.ceil(pyramidWidth / REDUCE_GROUP), Math.ceil(pyramidHeight / REDUCE_GROUP));

    const halveGroups = entry.halveGroups;
    if (halveGroups.length > 0) {
      pass.setPipeline(pipelines.halveLevels);
      for (let g = 0; g < halveGroups.length; g++) {
        const shift = (g + 1) * 3;
        pass.setBindGroup(0, halveGroups[g]);
        pass.dispatchWorkgroups(
          Math.ceil(Math.max(pyramidWidth >> shift, 1) / REDUCE_GROUP),
          Math.ceil(Math.max(pyramidHeight >> shift, 1) / REDUCE_GROUP),
        );
      }
    }
    pass.end();

    entry.frameWidth = frameWidth;
    entry.frameHeight = frameHeight;
    entry.data.viewProjection.copyFrom(cameraData.viewProjection);
    entry.data.viewMatrix.copyFrom(cameraData.view);
    entry.data.projection.copyFrom(cameraData.projection);
    entry.data.near = near;
    entry.data.isOrthographic = cameraData.isOrthographic;
    entry.valid = true;

    return entry.data;
  }

  /** Frees the pyramid texture and uniform buffer kept for `passUid` */
  public release(passUid: number): void {
    const entry = this._entries[passUid];
    if (!entry) return;

    entry.pyramid.destroy();
    entry.viewportBuffer.destroy();
    delete this._entries[passUid];
  }

  public contextChange(): void {
    this._releaseAll();
    this._pipelines = null;
  }

  public destroy(): void {
    this._releaseAll();
    this._pipelines = null;
  }

  private _releaseAll(): void {
    for (const key in this._entries) {
      const entry = this._entries[key]!;
      entry.pyramid.destroy();
      entry.viewportBuffer.destroy();
    }
    this._entries = Object.create(null);
  }

  private _recreateEntry(
    device: GPUDevice,
    pipelines: PyramidPipelines,
    existing: PyramidEntry | undefined,
    width: number,
    height: number,
    mipLevelCount: number,
  ): PyramidEntry {
    existing?.pyramid.destroy();

    const pyramid = device.createTexture({
      size: [width, height],
      format: PYRAMID_FORMAT,
      mipLevelCount,
      usage: PYRAMID_USAGE,
      label: 'depth_pyramid_3d',
    });
    const view = pyramid.createView();
    const mipViews: GPUTextureView[] = [];
    for (let m = 0; m < mipLevelCount; m++) {
      mipViews.push(pyramid.createView({ baseMipLevel: m, mipLevelCount: 1 }));
    }

    const halveLayout = pipelines.halveLevels.getBindGroupLayout(0);
    const halveGroups: GPUBindGroup[] = [];
    for (let s = 3; s < mipLevelCount - 1; s += 3) {
      halveGroups.push(
        device.createBindGroup({
          layout: halveLayout,
          entries: [
            { binding: 0, resource: mipViews[s] },
            { binding: 1, resource: mipViews[s + 1] },
            { binding: 2, resource: mipViews[s + 2] },
            { binding: 3, resource: mipViews[s + 3] },
          ],
        }),
      );
    }

    if (existing) {
      existing.pyramid = pyramid;
      existing.mipViews = mipViews;
      existing.halveGroups = halveGroups;
      existing.reduceGroup = null;
      existing.boundDepthView = null;
      existing.boundSampleCount = 0;
      existing.valid = false;
      existing.data.view = view;
      existing.data.width = width;
      existing.data.height = height;
      existing.data.mipLevelCount = mipLevelCount;
      return existing;
    }

    const viewportBuffer = device.createBuffer({
      size: 16,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
      label: 'depth_pyramid_3d_viewport',
    });

    return {
      pyramid,
      mipViews,
      halveGroups,
      viewportBuffer,
      viewportData: new Uint32Array(4),
      lastVpX: -1,
      lastVpY: -1,
      lastVpW: -1,
      lastVpH: -1,
      frameWidth: 0,
      frameHeight: 0,
      reduceGroup: null,
      boundDepthView: null,
      boundSampleCount: 0,
      valid: false,
      data: {
        view,
        width,
        height,
        mipLevelCount,
        viewProjection: new Matrix4(),
        viewMatrix: new Matrix4(),
        projection: new Matrix4(),
        near: 0,
        isOrthographic: false,
      },
    };
  }

  /** Explicit layouts: `'auto'` takes a depth sampler as filtering and disagrees on non-filtering depth bindings */
  private _createPipelines(device: GPUDevice): PyramidPipelines {
    const level: GPUStorageTextureBindingLayout = { access: 'write-only', format: PYRAMID_FORMAT };
    const visibility = STAGE_COMPUTE;

    const layout1x = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility, texture: { sampleType: 'depth' } },
        { binding: 1, visibility, storageTexture: level },
        { binding: 2, visibility, storageTexture: level },
        { binding: 3, visibility, storageTexture: level },
        { binding: 4, visibility, storageTexture: level },
        { binding: 5, visibility, sampler: { type: 'non-filtering' } },
        { binding: 6, visibility, buffer: { type: 'uniform' } },
      ],
    });
    const layoutMsaa = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility, texture: { sampleType: 'depth', multisampled: true } },
        { binding: 1, visibility, storageTexture: level },
        { binding: 2, visibility, storageTexture: level },
        { binding: 3, visibility, storageTexture: level },
        { binding: 4, visibility, storageTexture: level },
        { binding: 5, visibility, buffer: { type: 'uniform' } },
      ],
    });

    return {
      reduce1x: device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout1x] }),
        compute: {
          module: device.createShaderModule({ code: REDUCE_1X_WGSL, label: 'depth_pyramid_reduce_1x' }),
          entryPoint: 'reduceDepth',
        },
        label: 'depth_pyramid_reduce_1x',
      }),
      reduceMsaa: device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layoutMsaa] }),
        compute: {
          module: device.createShaderModule({ code: REDUCE_MSAA_WGSL, label: 'depth_pyramid_reduce_msaa' }),
          entryPoint: 'reduceDepthMsaa',
        },
        label: 'depth_pyramid_reduce_msaa',
      }),
      halveLevels: device.createComputePipeline({
        layout: 'auto',
        compute: {
          module: device.createShaderModule({ code: HALVE_WGSL, label: 'depth_pyramid_halve' }),
          entryPoint: 'halveLevels',
        },
        label: 'depth_pyramid_halve',
      }),
      nearest: device.createSampler(),
    };
  }
}

declare global {
  namespace PixiMixins {
    interface WebGPUSystems {
      /** Builds farthest-depth mip pyramids for two-phase opaque occlusion culling */
      depthPyramid3d: DepthPyramidSystemGpu;
    }
  }
}
