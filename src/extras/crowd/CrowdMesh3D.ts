import { Ticker, UPDATE_PRIORITY } from 'pixi.js';

import type { Scene3DSource } from '../../assets/Scene3DSource';
import type { ShaderBit } from '../../core/shader/ShaderBit';
import type { BaseMaterial3D } from '../../materials/BaseMaterial3D';
import { Matrix4 } from '../../math/matrix/Matrix4';
import { clamp } from '../../math/utils/clamp';
import { BatchedMesh3D } from '../../scene/BatchedMesh3D';
import type { BatchedMesh3DOptions } from '../../scene/BatchedMesh3D';
import type { Destroy3DOptions } from '../../utils/Destroy3DOptions';
import { CROWD_INSTANCE_DATA, crowdBit } from './crowdBit';
import type { CrowdClip, CrowdClips, CrowdKind } from './CrowdClips';

/**
 * Constructor options for {@link CrowdMesh3D}
 *
 * The {@link BatchedMesh3DOptions} apply too. `size` counts slots, and a character takes one slot
 * per skinned mesh of its kind. `instanceData` fields of your own sit beside the crowd's, for
 * `extraBits` to read.
 * @example
 * ```ts
 * const crowd = new CrowdMesh3D({ clips, size: 1000, cull: 'gpu', parent: view3d.root });
 * ```
 * @category extras:crowd
 * @standard
 */
export interface CrowdMesh3DOptions extends BatchedMesh3DOptions {
  /**
   * The baked clips of every kind the crowd will hold, from {@link bakeCrowd}; required
   * @example
   * ```ts
   * new CrowdMesh3D({ clips: bakeCrowd([{ source: fox }]), size: 500 });
   * ```
   */
  clips: CrowdClips;
  /**
   * Whether the crowd's clock advances on {@link Ticker.shared}; turn it off to call
   * {@link CrowdMesh3D#update | update} from your own loop
   * @default true
   * @example
   * ```ts
   * const crowd = new CrowdMesh3D({ clips, size: 500, autoUpdate: false });
   * app.ticker.add((ticker) => crowd.update(ticker));
   * ```
   */
  autoUpdate?: boolean;
  /**
   * Shader bits added to the crowd's copy of each material, as
   * {@link BaseMaterial3DOptions#extraBits} adds them to one material
   *
   * With an `instanceData` field, a bit can vary per character, such as a tint. Set the fields a
   * bit declares on {@link CrowdMesh3D#materials | materials}.
   * @example
   * ```ts
   * const crowd = new CrowdMesh3D({
   *   clips,
   *   size: 500,
   *   instanceData: { tint: { value: [1, 1, 1, 1], type: 'vec4<f32>' } },
   *   extraBits: [tintBit],
   * });
   * ```
   * @advanced
   */
  extraBits?: readonly ShaderBit[];
}

/**
 * How a character plays a clip, for {@link CrowdMesh3D#play} and {@link CrowdMesh3D#crossfade}
 * @example
 * ```ts
 * crowd.play(id, 'Walk', { animationSpeed: 1.2, offset: Math.random() });
 * ```
 * @category extras:crowd
 * @standard
 */
export interface CrowdPlayOptions {
  /**
   * Playback speed multiplier, as {@link AnimationState#animationSpeed}: negative values play
   * backwards and 0 holds the pose
   * @default 1
   * @example
   * ```ts
   * crowd.play(id, 'Run', { animationSpeed: 1.5 });
   * ```
   */
  animationSpeed?: number;
  /**
   * Where in the clip to start, as a fraction of its length from 0 to 1; a random offset stops a
   * crowd stepping in time
   * @default 0
   * @example
   * ```ts
   * crowd.play(id, 'Walk', { offset: Math.random() });
   * ```
   */
  offset?: number;
  /**
   * Whether the clip repeats; one that doesn't holds its last pose, or its first when playing
   * backwards
   * @default true
   * @example
   * ```ts
   * crowd.crossfade(id, 'Wave', 0.3, { loop: false });
   * ```
   */
  loop?: boolean;
}

/**
 * What the CPU keeps of a character: its slots, and its clip time as `clock * animationSpeed + timeAtClockZero`, the
 * rule `crowdBit`'s `sampleCrowdSkin` repeats on the GPU; keep the two in step
 */
interface Character {
  kind: CrowdKind;
  slots: number[];
  clip: CrowdClip;
  animationSpeed: number;
  timeAtClockZero: number;
  loop: boolean;
}

const _matrix = new Matrix4();

/**
 * A {@link BatchedMesh3D} of animated characters, posed on the GPU from clips {@link bakeCrowd}
 * baked, so thousands play their own clips in a few draw calls
 *
 * A character is one id, of any kind the bake holds, however many skinned meshes that kind has:
 * {@link CrowdMesh3D#add | add} takes a slot per mesh. {@link CrowdMesh3D#play | play} and
 * {@link CrowdMesh3D#crossfade | crossfade} write a character's clip, start and speed once, and
 * the CPU advances one clock per crowd instead of posing each character.
 * {@link CrowdMesh3D#getClipTime | getClipTime} gives the clip time without asking the GPU.
 *
 * Each character skins its vertices from the bake, as a {@link Mesh3D} with a skeleton would, in
 * every pass, so shadows follow the pose and GPU culling knows how far each clip reaches. It's
 * still a batch: your own `instanceData` fields and `extraBits` work as on any batch, and
 * raycasts skip its slots as they skip any batch's. Where it can't follow a {@link Model3D}: no
 * root motion extraction (move each character yourself), no morph targets, no bones to attach things to,
 * and no animation events beyond `getClipTime`.
 * @example
 * ```ts
 * import { Assets } from 'pixi.js';
 * import type { Scene3DSource } from '@pixi/3d';
 * import { CrowdMesh3D, bakeCrowd } from '@pixi/3d/extras';
 *
 * const fox = await Assets.load<Scene3DSource>('fox.glb');
 * const clips = bakeCrowd([{ source: fox, clips: ['Survey', 'Walk', 'Run'] }]);
 * const crowd = new CrowdMesh3D({ clips, size: 1000, cull: 'gpu', parent: view3d.root });
 *
 * for (let i = 0; i < 1000; i++) {
 *   const id = crowd.add(fox);
 *
 *   crowd.setTransform(id, Math.random() * 100 - 50, 0, Math.random() * 100 - 50, Math.random() * 6.28, 0.01);
 *   crowd.play(id, 'Walk', { offset: Math.random() });
 * }
 * ```
 * @see {@link bakeCrowd} For baking the clips.
 * @category extras:crowd
 * @standard
 */
export class CrowdMesh3D extends BatchedMesh3D {
  /**
   * The baked clips the crowd plays
   * @example
   * ```ts
   * const other = new CrowdMesh3D({ clips: crowd.clips, size: 200 });
   * ```
   */
  public readonly clips: CrowdClips;

  /**
   * The crowd's copies of its kinds' materials, one per material, with the crowd's shader bit and
   * `extraBits`; the crowd destroys them
   *
   * They start as copies, so a change to the source's materials doesn't reach them. Write here to
   * change how the crowd looks, or to set the fields of your `extraBits`.
   * @example
   * ```ts
   * for (const material of crowd.materials) material.data.dissolve = 0.5;
   * ```
   */
  public readonly materials: readonly BaseMaterial3D[];

  private _time = 0;
  private _autoUpdate = false;
  private readonly _materialCopies = new Map<BaseMaterial3D, BaseMaterial3D>();
  /** Indexed by id; `null` for an id that's free */
  private readonly _characters: (Character | null)[] = [];
  private readonly _freeIds: number[] = [];
  /** Popped from the end, so slots fill from 0 */
  private readonly _freeSlots: number[];
  private readonly _onTick = (ticker: Ticker): void => this.update(ticker);

  /**
   * Creates an empty crowd; {@link CrowdMesh3D#add | add} its characters
   * @param options - Construction options; see {@link CrowdMesh3DOptions}.
   */
  constructor(options: CrowdMesh3DOptions) {
    const { clips, autoUpdate = true, extraBits = [], instanceData, ...rest } = options;

    super({ label: 'CrowdMesh3D', ...rest, instanceData: { ...instanceData, ...CROWD_INSTANCE_DATA } });

    const { width, height } = clips.texture.source;

    this.clips = clips;
    for (const kind of clips.kinds.values()) {
      for (const { material } of kind.meshes) {
        if (this._materialCopies.has(material)) continue;

        const copy = material.clone({ extraBits: [crowdBit, ...extraBits], textures: { crowdClips: clips.texture } });
        copy.data.crowdTexelSize = [1 / width, 1 / height];
        this._materialCopies.set(material, copy);
      }
    }
    this.materials = [...this._materialCopies.values()];
    this._freeSlots = Array.from({ length: this.size }, (_, i) => this.size - 1 - i);
    this.autoUpdate = autoUpdate;
  }

  /**
   * The crowd's clock in seconds, which every character's clip time follows
   *
   * {@link CrowdMesh3D#update | update} advances it. Setting it moves every character by the
   * difference, as if that much time had passed.
   * @example
   * ```ts
   * crowd.autoUpdate = false;
   * crowd.time = replayTime;
   * ```
   */
  public get time(): number {
    return this._time;
  }

  /**
   * Sets the clock, moving every character with it
   * @param value - Seconds.
   */
  public set time(value: number) {
    this._time = value;
    for (const material of this.materials) material.data.crowdClock = value;
  }

  /**
   * Whether the clock advances on {@link Ticker.shared}
   * @example
   * ```ts
   * crowd.autoUpdate = false;
   * app.ticker.add((ticker) => crowd.update(ticker));
   * ```
   */
  public get autoUpdate(): boolean {
    return this._autoUpdate;
  }

  /**
   * Sets whether the clock advances on `Ticker.shared`
   * @param value - `false` to call `update` yourself.
   */
  public set autoUpdate(value: boolean) {
    if (value === this._autoUpdate) return;

    this._autoUpdate = value;
    if (value) Ticker.shared.add(this._onTick, undefined, UPDATE_PRIORITY.HIGH);
    else Ticker.shared.remove(this._onTick);
  }

  /**
   * Advances the clock, and with it every character
   *
   * Runs every frame from `Ticker.shared` while {@link CrowdMesh3D#autoUpdate | autoUpdate} is on.
   * @example
   * ```ts
   * app.ticker.add((ticker) => crowd.update(ticker));
   * ```
   * @param ticker - The ticker driving this update; its `deltaMS` sets how far the clock moves.
   *   Omitted, one 60 fps frame is assumed.
   */
  public update(ticker?: Ticker): void {
    this.time = this._time + (ticker ? ticker.deltaMS / 1000 : 1 / 60);
  }

  /**
   * Adds a character of the kind baked from `source`, at the crowd's origin, playing the kind's
   * first clip from its start
   * @example
   * ```ts
   * const id = crowd.add(fox);
   * crowd.setTransform(id, 4, 0, -2);
   * ```
   * @param source - The source of one of the bake's kinds.
   * @returns The character's id, which a removed character's next add may reuse.
   * @throws {Error} When the bake holds no kind from `source`, or too few slots are free.
   */
  public add(source: Scene3DSource): number {
    const kind = this.clips.getKind(source);
    const count = kind.meshes.length;

    if (this._freeSlots.length < count) {
      throw new Error(
        `CrowdMesh3D: this kind takes ${count} slots and ${this._freeSlots.length} are free. Raise size.`,
      );
    }

    const slots = this._freeSlots.splice(this._freeSlots.length - count);
    const items = this.batch.items;

    slots.forEach((slot, m) => {
      const { geometry, passMask, material: original } = kind.meshes[m];
      const material = this._materialCopies.get(original)!;

      if (items[slot].geometry !== geometry) this.setGeometryAt(slot, geometry);
      if (items[slot].material !== material) this.setMaterialAt(slot, material);
      this.setPassesAt(slot, passMask);
      this.setMatrixAt(slot, Matrix4.IDENTITY);
      this.setVisibleAt(slot, true);
    });

    const id = this._freeIds.pop() ?? this._characters.length;
    const clip = kind.clips.values().next().value!;
    const character = { kind, slots, clip, animationSpeed: 1, timeAtClockZero: -this._time, loop: true };

    this._characters[id] = character;
    this._writeClip(character, clip, 0);

    return id;
  }

  /**
   * Removes a character; its id and slots go to the next characters added
   *
   * Its slots stay in their passes, so another character of the same kind can reuse them
   * without a rebuild.
   * @example
   * ```ts
   * crowd.remove(id);
   * ```
   * @param id - The character, from {@link CrowdMesh3D#add | add}.
   */
  public remove(id: number): void {
    const { slots } = this._getCharacter(id);

    for (const slot of slots) this.setVisibleAt(slot, false);
    this._freeSlots.push(...slots);
    this._characters[id] = null;
    this._freeIds.push(id);
  }

  /**
   * The slots a character draws with, one per mesh of its kind, for the batch's own per-slot
   * calls, such as {@link BatchedMesh3D#setInstanceDataAt | setInstanceDataAt}
   * @example
   * ```ts
   * for (const slot of crowd.getSlots(id)) crowd.setInstanceDataAt(slot, 'tint', 1, 0.3, 0.3, 1);
   * ```
   * @param id - The character, from {@link CrowdMesh3D#add | add}.
   * @returns The slots, which stay the character's until it's removed.
   */
  public getSlots(id: number): readonly number[] {
    return this._getCharacter(id).slots;
  }

  /**
   * Places a character: a position relative to the crowd, a turn about the y axis and a uniform
   * scale
   *
   * It allocates nothing, so it's fine for every character every frame.
   * @example
   * ```ts
   * crowd.setTransform(id, x, 0, z, Math.atan2(vx, vz), 0.01);
   * ```
   * @param id - The character, from {@link CrowdMesh3D#add | add}.
   * @param x - Position on x.
   * @param y - Position on y.
   * @param z - Position on z.
   * @param yaw - Turn about y in radians.
   * @param scale - Uniform scale.
   */
  public setTransform(id: number, x: number, y: number, z: number, yaw = 0, scale = 1): void {
    const c = Math.cos(yaw) * scale;
    const s = Math.sin(yaw) * scale;

    _matrix.set(c, 0, s, x, 0, scale, 0, y, -s, 0, c, z, 0, 0, 0, 1);
    for (const slot of this._getCharacter(id).slots) this.setMatrixAt(slot, _matrix);
  }

  /**
   * Plays a clip on a character from where `options` says, at once
   * @example
   * ```ts
   * crowd.play(id, 'Walk', { animationSpeed: 1.2, offset: Math.random() });
   * ```
   * @param id - The character, from {@link CrowdMesh3D#add | add}.
   * @param clip - The clip's label, one the bake holds for the character's kind.
   * @param options - Speed, start and looping; see {@link CrowdPlayOptions}.
   * @throws {Error} When the bake holds no clip of that label for the kind.
   */
  public play(id: number, clip: string, options?: CrowdPlayOptions): void {
    this.crossfade(id, clip, 0, options);
  }

  /**
   * Blends a character from what it's playing into a clip over `duration` seconds
   *
   * The clip it leaves keeps playing as it fades. Crossfading again before one ends starts from the
   * clip the first was fading into.
   * @example
   * ```ts
   * crowd.crossfade(id, 'Run', 0.25, { offset: crowd.getClipTime(id) / walkLength });
   * crowd.crossfade(id, 'Wave', 0.3, { loop: false });
   * ```
   * @param id - The character, from {@link CrowdMesh3D#add | add}.
   * @param clip - The clip's label, one the bake holds for the character's kind.
   * @param duration - Seconds the blend takes; 0 or less plays the clip at once.
   * @param options - Speed, start and looping of the new clip; see {@link CrowdPlayOptions}.
   * @throws {Error} When the bake holds no clip of that label for the kind.
   */
  public crossfade(id: number, clip: string, duration: number, options?: CrowdPlayOptions): void {
    const character = this._getCharacter(id);
    const next = character.kind.clips.get(clip);
    if (!next) throw new Error(`CrowdMesh3D: the bake holds no clip "${clip}" for this kind.`);

    this._writeClip(character, next, duration, options);
  }

  /**
   * Where a character is in the clip it plays, in seconds, worked out on the CPU
   * @example
   * ```ts
   * if (crowd.getClipTime(id) > 0.4) spawnFootstep(id);
   * ```
   * @param id - The character, from {@link CrowdMesh3D#add | add}.
   * @returns Seconds from the start of the clip.
   */
  public getClipTime(id: number): number {
    const { clip, animationSpeed, timeAtClockZero, loop } = this._getCharacter(id);
    const { duration } = clip;
    const time = this._time * animationSpeed + timeAtClockZero;

    return loop ? ((time % duration) + duration) % duration : clamp(time, 0, duration);
  }

  /**
   * Destroys the crowd and its {@link CrowdMesh3D#materials | materials}
   *
   * The {@link CrowdClips} stay, for other crowds; destroy them once none is left. The slots'
   * geometry belongs to the clips, so the `geometry` and `material` flags change nothing.
   * @example
   * ```ts
   * crowd.destroy();
   * clips.destroy();
   * ```
   * @param options - Teardown flags; see {@link Destroy3DOptions}.
   */
  public override destroy(options?: Destroy3DOptions): void {
    if (this.destroyed) return;

    this.autoUpdate = false;
    super.destroy(
      typeof options === 'object' ? { ...options, geometry: false, material: false } : { children: options },
    );
    for (const material of this.materials) material.destroy();
    (this._materialCopies as Map<BaseMaterial3D, BaseMaterial3D> | null) = null;
    (this._characters as (Character | null)[] | null) = null;
    (this._freeSlots as number[] | null) = null;
    (this._freeIds as number[] | null) = null;
    (this.clips as CrowdClips | null) = null;
    (this.materials as readonly BaseMaterial3D[] | null) = null;
  }

  private _getCharacter(id: number): Character {
    const character = this._characters[id];
    if (!character) throw new Error(`CrowdMesh3D: there's no character ${id}.`);

    return character;
  }

  private _writeClip(character: Character, clip: CrowdClip, fade: number, options?: CrowdPlayOptions): void {
    const { kind, slots, clip: previous } = character;
    const animationSpeed = options?.animationSpeed ?? 1;
    const timeAtClockZero = (options?.offset ?? 0) * clip.duration - this._time * animationSpeed;
    const loop = options?.loop ?? true;

    for (let m = 0; m < slots.length; m++) {
      const slot = slots[m];
      const rig = kind.meshes[m].rig;
      const { x, y } = clip.blocks[rig];

      this.setInstanceDataAt(slot, 'crowdClip', x, y, clip.lastFrame, loop ? clip.duration : -clip.duration);
      this.setInstanceDataAt(
        slot,
        'crowdPlayback',
        animationSpeed,
        timeAtClockZero,
        character.animationSpeed,
        character.timeAtClockZero,
      );
      if (fade > 0) {
        const block = previous.blocks[rig];
        const duration = character.loop ? previous.duration : -previous.duration;

        this.setInstanceDataAt(slot, 'crowdPreviousClip', block.x, block.y, previous.lastFrame, duration);
        this.setInstanceDataAt(slot, 'crowdFade', this._time + fade, 1 / fade, 0, 0);
      } else {
        this.setInstanceDataAt(slot, 'crowdFade', 0, 0, 0, 0);
      }
    }

    character.clip = clip;
    character.animationSpeed = animationSpeed;
    character.timeAtClockZero = timeAtClockZero;
    character.loop = loop;
  }
}
