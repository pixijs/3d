/**
 * Tracks whether a camera's two-phase occlusion culling is hiding enough clusters to pay for splitting the opaque
 * pass and building the engine's depth pyramid. Where little hides little, as from above, it rests and runs a
 * two-frame probe every 120 frames (build pyramid on frame 1, count hidden share on frame 2) to see whether that
 * changed
 */

/** The share of clusters the test must drop to pay for the two-phase pass split and pyramid build */
const WORTH_SHARE = 0.45;
/** Reads in a row under that share before the test rests */
const READS_TO_REST = 3;
/** Frames between the probes a resting test runs to measure itself again */
const PROBE_EVERY = 120;

export class MeshletOccluders {
  /** Whether the test dropped too little to pay for itself, and runs only when a probe is due */
  public resting = false;
  /** Whether a resting probe is in flight (frame 1 warms the engine's pyramid, frame 2 counts hidden share) */
  public probing = false;

  private _lowReads = 0;
  private _probeAt = 0;

  /** Whether this frame should opt into `OpaqueRenderPass`'s two-phase depth pyramid */
  public wantPyramid(frame: number, reading: boolean): boolean {
    if (!this.resting || this.probing) return true;
    if (reading || frame < this._probeAt) return false;
    this.probing = true;
    this._probeAt = frame + PROBE_EVERY;

    return true;
  }

  /** Ends an active probe after its counted frame runs */
  public finishProbe(): void {
    this.probing = false;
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
}
