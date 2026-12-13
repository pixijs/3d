/**
 * What one pass's cull counted, copied off the GPU every few frames and read when the copy maps, a few frames late
 *
 * The pane shows the main camera's. Every pass sizes its index buffer by its own, and a camera rests its occlusion
 * test by the share of clusters the test dropped. On a counted frame the clusters of a mesh the test dropped whole
 * still take every other test, so the counts are exact.
 */

import { STATS_BYTES, WORK_ARGS_BYTES } from './cullShader';

/** Bytes of a copy before the draw args: the work counter, then the stats */
const COUNTS_BYTES = WORK_ARGS_BYTES + STATS_BYTES;

/** How a counted cull used the occlusion test: not at all, every frame, or for one frame to measure it */
export type OcclusionUse = 'none' | 'tested' | 'probe';

export class CullCounts {
  /** Clusters the cull kept; -1 before the first read lands */
  public drawn = -1;
  /** Their triangles, before the index buffer's triangle cull */
  public triangles = -1;
  /** Clusters either list had no room for, which went undrawn */
  public dropped = 0;
  /**
   * Clusters the pass would draw with nothing hidden, which is what its index buffer has to hold: the occluders are
   * no help on a pass's first frame or after the camera jumps
   */
  public unhidden = -1;
  /** Of those, the share the occlusion test dropped, when the last read was of a tested cull */
  public hiddenShare = 0;
  /** Reads of a tested cull that have landed, so whoever rests the test sees each one once */
  public testedReads = 0;

  private _buffer: GPUBuffer | null = null;
  private _reading = false;
  private _use: OcclusionUse = 'none';

  /** Whether a copy is in flight; one at a time */
  public get reading(): boolean {
    return this._reading;
  }

  /**
   * Encodes the copy of a cull's counters, after its compute pass; call `read` once the encoder is submitted
   * @param device - The renderer's device.
   * @param encoder - The cull's encoder.
   * @param workArgs - The work list's counter.
   * @param stats - What the cull counted.
   * @param drawArgs - Each draw's args, the second word its count.
   * @param use - How the cull used the occlusion test.
   */
  public copy(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    workArgs: GPUBuffer,
    stats: GPUBuffer,
    drawArgs: GPUBuffer,
    use: OcclusionUse,
  ): void {
    const size = COUNTS_BYTES + drawArgs.size;

    if (this._buffer?.size !== size) {
      this._buffer?.destroy();
      this._buffer = device.createBuffer({
        size,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        label: 'meshlet_counts',
      });
    }
    encoder.copyBufferToBuffer(workArgs, 0, this._buffer, 0, WORK_ARGS_BYTES);
    encoder.copyBufferToBuffer(stats, 0, this._buffer, WORK_ARGS_BYTES, STATS_BYTES);
    encoder.copyBufferToBuffer(drawArgs, 0, this._buffer, COUNTS_BYTES, drawArgs.size);
    this._use = use;
    this._reading = true;
  }

  /** Maps the copy. A buffer destroyed meanwhile rejects, and the read is let go */
  public read(): void {
    this._buffer!.mapAsync(GPUMapMode.READ).then(this._onMapped, this._onMapFailed);
  }

  public destroy(): void {
    this._buffer?.destroy();
    this._buffer = null;
    this._reading = false;
  }

  private readonly _onMapped = (): void => {
    const buffer = this._buffer;

    this._reading = false;
    if (!buffer) return;

    // The work counter's four words, the stats' three, then four a draw, the second its count.
    const words = new Uint32Array(buffer.getMappedRange());
    const hidden = words[5];
    let drawn = 0;

    for (let i = COUNTS_BYTES / 4 + 1; i < words.length; i += 4) drawn += words[i];
    this.dropped = words[6];
    this.unhidden = drawn + hidden;
    if (this._use !== 'none') {
      this.hiddenShare = hidden / Math.max(drawn + hidden, 1);
      this.testedReads++;
    }
    // A probe's frame drew less than the frames round it; the pane keeps showing those.
    if (this._use !== 'probe') {
      this.drawn = drawn;
      this.triangles = words[4];
    }
    buffer.unmap();
  };

  private readonly _onMapFailed = (): void => {
    this._reading = false;
  };
}
