/**
 * State kept per key, such as per camera, and freed once its key goes unused for 120 frames
 *
 * A copy of the engine's own, which grass and the mesh pipe use and which is internal. `DrawPipe` has no call that
 * says a camera or a shadow cascade went away, so a pipe that keeps GPU state per camera frees it this way.
 */

/** Frames a value outlives its key's last use: about two seconds at 60 frames a second */
const IDLE_FRAMES = 120;

export class IdleFreeMap<K, V extends { usedFrame: number }> extends Map<K, V> {
  /** Counts `tick` calls; `use` stamps a value's `usedFrame` with it */
  public frame = 0;

  private readonly _make: () => V;
  private readonly _free: (value: V) => void;
  private readonly _sweep = (value: V, key: K): void => {
    if (this.frame - value.usedFrame <= IDLE_FRAMES) return;
    this._free(value);
    this.delete(key);
  };

  constructor(make: () => V, free: (value: V) => void) {
    super();
    this._make = make;
    this._free = free;
  }

  /** The key's value, made on first use, marked used this frame */
  public use(key: K): V {
    let value = this.get(key);

    if (!value) this.set(key, (value = this._make()));
    value.usedFrame = this.frame;

    return value;
  }

  /** Counts a frame and frees each value unused for more than 120 frames */
  public tick(): void {
    this.frame++;
    this.forEach(this._sweep);
  }

  /** Frees every value and empties the map */
  public freeAll(): void {
    this.forEach(this._free);
    this.clear();
  }
}
