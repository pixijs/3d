/**
 * What one pass's cull counted, copied off the GPU every few frames and read when the copy maps, a few frames late
 *
 * The pane shows the main camera's. Every pass sizes its index buffer by its own, and a camera rests its occlusion
 * test by the share of clusters the test dropped. On a counted frame every surviving cluster increments `stats.drawn`
 * across both phases, and clusters that stay hidden increment `stats.hidden`, so the counts are exact.
 */

import { STATS_BYTES } from './cullShader';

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
   * Encodes the copy of a cull's stats, after its compute pass; call `read` once the encoder is submitted
   * @param device - The renderer's device.
   * @param encoder - The cull's encoder.
   * @param stats - `[triangles, hidden, dropped, drawn]`.
   * @param use - How the cull used the occlusion test.
   */
  public copy(device: GPUDevice, encoder: GPUCommandEncoder, stats: GPUBuffer, use: OcclusionUse): void {
    if (!this._buffer) {
      this._buffer = device.createBuffer({
        size: STATS_BYTES,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        label: 'meshlet_counts',
      });
    }
    encoder.copyBufferToBuffer(stats, 0, this._buffer, 0, STATS_BYTES);
    this._use = use;
    this._reading = true;
  }

  /** Maps the copy. A buffer destroyed meanwhile rejects, and the read is let go */
  public read(): void {
    const buffer = this._buffer;
    if (!buffer || !this._reading) return;
    buffer.mapAsync(GPUMapMode.READ).then(this._onMapped, this._onMapFailed);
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

    const words = new Uint32Array(buffer.getMappedRange());
    const triangles = words[0];
    const hidden = words[1];
    const dropped = words[2];
    const drawn = words[3];

    this.dropped = dropped;
    this.unhidden = drawn + hidden;
    if (this._use !== 'none') {
      this.hiddenShare = hidden / Math.max(drawn + hidden, 1);
      this.testedReads++;
    }
    if (this._use !== 'probe') {
      this.drawn = drawn;
      this.triangles = triangles;
    }
    buffer.unmap();
  };

  private readonly _onMapFailed = (): void => {
    this._reading = false;
  };
}
