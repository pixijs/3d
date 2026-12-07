/** Frames a value outlives its key's last use: about two seconds at 60 frames a second */
const IDLE_FRAMES = 120;

/**
 * State a pipe keeps per key, such as per draw owner or per camera, freed once its key goes unused for 120 frames
 *
 * `DrawPipe` has no call that says a pass or a camera went away, so a pipe that keeps GPU state for one frees it this
 * way. `use` marks a key used, and `tick`, once a frame, frees what went unused. `get` reads without marking.
 * @internal
 */
export class IdleFreeMap<K, V extends { usedFrame: number }> extends Map<K, V> {
  /** Counts `tick` calls; `use` stamps a value's `usedFrame` with it */
  public frame = 0;

  private readonly _make: () => V;
  private readonly _free: (value: V) => void;
  private _kept: ((value: V) => void) | null = null;
  private readonly _sweep = (value: V, key: K): void => {
    if (this.frame - value.usedFrame > IDLE_FRAMES) {
      this._free(value);
      this.delete(key);
      return;
    }
    this._kept?.(value);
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

  /** Counts a frame, frees each value unused for more than 120 frames, and hands each one it keeps to `kept` */
  public tick(kept?: (value: V) => void): void {
    this.frame++;
    this._kept = kept ?? null;
    this.forEach(this._sweep);
    this._kept = null;
  }

  /** Frees every value and empties the map */
  public freeAll(): void {
    this.forEach(this._free);
    this.clear();
  }
}
