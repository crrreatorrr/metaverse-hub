/**
 * One playing sound and its node chain:
 *
 *   source → [low-pass] → fade (fade-in / stop envelope) → gain (level × setGain) → [panner] → bus
 *
 * The fade and the level are separate gains, so `setGain` never cancels a fade-in or a stop fade.
 * The source is made per play (it cannot be restarted); the other nodes come from a NodePool and
 * go back to it, reset and disconnected, when the voice ends.
 */
import type { Distance, SoundEntry } from './manifest';
import { holdAt } from './mixer';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PlayOptions {
  /** World position for positional sounds; omit for 2D. Copied: the caller may reuse the object. */
  position?: Vec3;
  /** Extra gain in dB on top of the manifest gain. */
  gainDb?: number;
  /** Playback rate; when omitted, the manifest pitch jitter applies. */
  rate?: number;
  /** Overrides the manifest loop flag. */
  loop?: boolean;
  /** Fade in over seconds (loops and music). */
  fadeIn?: number;
  /** Context time to start at (for quantised music). Defaults to now. */
  at?: number;
  /** Start offset into the buffer in seconds. */
  offset?: number;
  /** Which variant to use; otherwise round-robin. */
  variant?: number;
  /** Voice priority for limits (e.g. remote players' copies of the local player's sounds). */
  priority?: number;
  /** Give the voice its own low-pass filter, starting at this cutoff (Hz); see Voice.setLowpass. */
  lowpass?: number;
  /**
   * Start once the buffer (and the context) is ready instead of being dropped. Defaults to true
   * for loops and false for one-shots, so a late UI click never plays seconds after the fact.
   */
  waitForLoad?: boolean;
  /**
   * One-shots only: milliseconds within which another start of the same id at the same or lower
   * priority is dropped (many sources firing the same sound at once collapse into one).
   * Defaults to the manifest `minGapMs`, else DEFAULT_MIN_GAP_MS (25 ms).
   */
  minGapMs?: number;
}

export interface Voice {
  readonly id: string;
  /** True once stopped or ended (or dropped). */
  readonly done: boolean;
  /** Context time the sound started, or -1 while waiting. */
  readonly startedAt: number;
  /** Seconds of the chosen buffer at its rate, 0 while waiting. */
  readonly duration: number;
  stop(fade?: number, at?: number): void;
  /** Linear gain multiplier on top of the manifest gain, ramped over `ramp` seconds. */
  setGain(gain: number, ramp?: number): void;
  setPosition(position: Vec3): void;
  /** Ramps the voice's own low-pass (only when played with `lowpass`). */
  setLowpass(hz: number, ramp?: number): void;
}

/** Seconds a position (listener or source) glides to its new value, so per-frame moves do not zipper. */
export const SPATIAL_RAMP = 0.03;
/**
 * Sources at or above this priority get HRTF panning while fewer than HRTF_CAP voices use it
 * (AUDIO_SPEC §9); the rest equal-power. HRTF costs a convolver per voice.
 */
export const HRTF_PRIORITY = 60;
export const HRTF_CAP = 8;
export const DEFAULT_DISTANCE: Distance = { refDistance: 2, maxDistance: 60, rolloff: 1 };
/** Idle nodes kept for reuse, per kind (two gains per voice). */
export const POOL_CAP = { gain: 64, panner: 32, filter: 8 } as const;

export interface VoiceHost {
  release(voice: VoiceImpl): void;
  recycle(voice: VoiceImpl): void;
  /** A positioned voice moved (updates its edge fade). */
  moved(voice: VoiceImpl): void;
}

/**
 * Positional loops fade to silence over the last EDGE_FADE of the way from refDistance to
 * maxDistance, on top of the inverse curve (which alone holds about −17 dB at maxDistance), so a
 * loop that starts or stops just past maxDistance never pops in or out.
 */
export const EDGE_FADE = 0.25;

/** Edge fade for a listener at `distance` (1 inside the band's start, 0 at maxDistance and beyond). */
export function edgeGain(distance: number, spatial: Distance): number {
  const end = spatial.maxDistance;
  const start = spatial.refDistance + (1 - EDGE_FADE) * (end - spatial.refDistance);
  if (distance <= start) return 1;
  if (distance >= end) return 0;
  return (end - distance) / (end - start);
}

/** The play options a voice keeps: everything but the caller's position object. */
export type VoiceOptions = Omit<PlayOptions, 'position'>;

export class VoiceImpl implements Voice {
  done = false;
  startedAt = -1;
  duration = 0;
  /** Context time the voice falls silent once stopping, else null. Stopping voices do not count toward limits. */
  stopAt: number | null = null;
  source: AudioBufferSourceNode | null = null;
  fade: GainNode | null = null;
  gain: GainNode | null = null;
  panner: PannerNode | null = null;
  filter: BiquadFilterNode | null = null;
  /** Set when started: loops are never replaced by an equal-priority loop. */
  loop = false;
  /** Holds one of the HRTF_CAP slots. */
  hrtf = false;
  /** A positional loop: its level follows the edge fade (see EDGE_FADE). */
  edged = false;
  edge = 1;
  private edgeAt = -1;
  /** Manifest + play gain (with jitter) as linear; setGain multiplies it. */
  base = 1;
  level = 1;
  cutoff: number;
  readonly positioned: boolean;
  px = 0;
  py = 0;
  pz = 0;
  private movedAt = -1;

  constructor(
    readonly id: string,
    /** Replaced once when a voice asked for before the manifest gets its real entry. */
    public entry: SoundEntry,
    readonly options: VoiceOptions,
    position: Vec3 | undefined,
    private readonly host: VoiceHost,
  ) {
    this.positioned = !!position;
    if (position) {
      this.px = position.x;
      this.py = position.y;
      this.pz = position.z;
    }
    this.cutoff = clampCutoff(options.lowpass ?? 20000);
  }

  get priority(): number {
    return this.options.priority ?? this.entry.priority;
  }

  stop(fade = 0, at?: number): void {
    if (this.done) return;
    const source = this.source;
    if (!source || !this.fade) {
      this.finish();
      return;
    }
    try {
      const now = source.context.currentTime;
      const when = Math.max(now, at ?? now);
      const end = when + Math.max(0, fade);
      if (this.stopAt !== null && this.stopAt <= end) return;
      if (fade > 0) {
        holdAt(this.fade.gain, when);
        this.fade.gain.linearRampToValueAtTime(0, end);
      }
      source.stop(end);
      this.stopAt = end;
    } catch {
      this.finish();
    }
  }

  setGain(gain: number, ramp = 0.05): void {
    if (gain === this.level) return;
    this.level = gain;
    const node = this.gain;
    if (!node) return;
    try {
      const t = node.context.currentTime;
      holdAt(node.gain, t);
      node.gain.linearRampToValueAtTime(this.base * gain * this.edge, t + Math.max(0.005, ramp));
    } catch {
      // A closed context ignores gain changes.
    }
  }

  /** Sets the edge fade, gliding the level over SPATIAL_RAMP like the positions it follows. */
  setEdge(edge: number): void {
    if (edge === this.edge || (Math.abs(edge - this.edge) < 0.002 && edge > 0 && edge < 1)) return;
    this.edge = edge;
    const node = this.gain;
    if (!node) return;
    try {
      const t = node.context.currentTime;
      if (t > this.edgeAt) holdAt(node.gain, t);
      else node.gain.cancelScheduledValues(t);
      node.gain.linearRampToValueAtTime(this.base * this.level * edge, t + SPATIAL_RAMP);
      this.edgeAt = t;
    } catch {
      // Cosmetic.
    }
  }

  setPosition(position: Vec3): void {
    const { x, y, z } = position;
    if (x === this.px && y === this.py && z === this.pz) return;
    this.px = x;
    this.py = y;
    this.pz = z;
    if (!this.panner) return;
    try {
      this.movedAt = glidePanner(this.panner, x, y, z, this.movedAt);
    } catch {
      // Cosmetic.
    }
    this.host.moved(this);
  }

  setLowpass(hz: number, ramp = 0.4): void {
    const cutoff = clampCutoff(hz);
    if (cutoff === this.cutoff) return;
    this.cutoff = cutoff;
    const filter = this.filter;
    if (!filter) return;
    try {
      const t = filter.context.currentTime;
      holdAt(filter.frequency, t);
      filter.frequency.setTargetAtTime(cutoff, t, Math.max(0.01, ramp / 3));
    } catch {
      // Cosmetic.
    }
  }

  /** Ends the voice: disconnects the source, returns the chain to the pool, leaves the engine's lists. */
  finish(): void {
    if (this.done) return;
    this.done = true;
    const source = this.source;
    if (source) {
      source.onended = null;
      try {
        source.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.host.recycle(this);
    this.source = this.fade = this.gain = this.panner = this.filter = null;
    this.host.release(this);
  }
}

/** Reusable gain, panner and filter nodes for one context (AudioBufferSourceNodes cannot be reused). */
export class NodePool {
  private readonly gains: GainNode[] = [];
  private readonly panners: PannerNode[] = [];
  private readonly filters: BiquadFilterNode[] = [];

  constructor(private readonly ctx: AudioContext) {}

  gain(): GainNode {
    return this.gains.pop() ?? this.ctx.createGain();
  }

  panner(): PannerNode {
    return this.panners.pop() ?? this.ctx.createPanner();
  }

  filter(): BiquadFilterNode {
    return this.filters.pop() ?? this.ctx.createBiquadFilter();
  }

  /** Disconnects a voice's nodes, resets them and keeps them while the pool has room. */
  take(voice: VoiceImpl): void {
    try {
      if (voice.fade) this.takeGain(voice.fade);
      if (voice.gain) this.takeGain(voice.gain);
      const panner = voice.panner;
      if (panner) {
        panner.disconnect();
        if (panner.positionX) {
          panner.positionX.cancelScheduledValues(0);
          panner.positionY.cancelScheduledValues(0);
          panner.positionZ.cancelScheduledValues(0);
        }
        if (this.panners.length < POOL_CAP.panner) this.panners.push(panner);
      }
      const filter = voice.filter;
      if (filter) {
        filter.disconnect();
        filter.frequency.cancelScheduledValues(0);
        if (this.filters.length < POOL_CAP.filter) this.filters.push(filter);
      }
    } catch {
      // A node that cannot be reset is simply not reused.
    }
  }

  get size(): { gain: number; panner: number; filter: number } {
    return { gain: this.gains.length, panner: this.panners.length, filter: this.filters.length };
  }

  private takeGain(node: GainNode): void {
    node.disconnect();
    node.gain.cancelScheduledValues(0);
    node.gain.value = 1;
    if (this.gains.length < POOL_CAP.gain) this.gains.push(node);
  }
}

/** Sets up a (fresh or pooled) panner for a voice: panning model, inverse distance, position now. */
export function setupPanner(panner: PannerNode, spatial: Distance, hrtf: boolean, x: number, y: number, z: number): void {
  panner.panningModel = hrtf ? 'HRTF' : 'equalpower';
  panner.distanceModel = 'inverse';
  panner.refDistance = spatial.refDistance;
  panner.maxDistance = spatial.maxDistance;
  panner.rolloffFactor = spatial.rolloff;
  if (panner.positionX) {
    panner.positionX.value = x;
    panner.positionY.value = y;
    panner.positionZ.value = z;
  } else {
    (panner as unknown as LegacyPanner).setPosition(x, y, z);
  }
}

/**
 * Glides a panner to a new position over SPATIAL_RAMP. Returns the context time of this move;
 * a second move in the same render quantum (or while the clock is stopped) replaces the first
 * instead of stacking events.
 */
function glidePanner(panner: PannerNode, x: number, y: number, z: number, lastAt: number): number {
  if (!panner.positionX) {
    (panner as unknown as LegacyPanner).setPosition(x, y, z);
    return lastAt;
  }
  const t = panner.context.currentTime;
  glide(panner.positionX, x, t, lastAt);
  glide(panner.positionY, y, t, lastAt);
  glide(panner.positionZ, z, t, lastAt);
  return t;
}

/** Linear glide of a param to `value` by t + SPATIAL_RAMP (see glidePanner). */
export function glide(param: AudioParam, value: number, t: number, lastAt: number): void {
  if (t <= lastAt) param.cancelScheduledValues(t);
  param.linearRampToValueAtTime(value, t + SPATIAL_RAMP);
}

interface LegacyPanner {
  setPosition(x: number, y: number, z: number): void;
}

function clampCutoff(hz: number): number {
  return Math.min(20000, Math.max(80, hz));
}
