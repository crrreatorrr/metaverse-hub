/**
 * The mixer (AUDIO_SPEC §3): per bus input → [music low-pass] → duck → volume → master → limiter →
 * output. The ui bus has no duck stage, so nothing can duck it. Stingers enter the music bus after
 * its duck (they are what the rest of the music ducks under).
 */
import { type Bus, BUSES } from './manifest';
import { type SoundSettings, sliderGain } from './settings';
import { dbToGain } from './variation';

/** Ducking defaults (AUDIO_SPEC §3): 30 ms attack, 250 ms hold, 300 ms release. */
export const DUCK_ATTACK = 0.03;
export const DUCK_HOLD = 0.25;
export const DUCK_RELEASE = 0.3;
/** Stinger duck (AUDIO_SPEC §9): −8 dB, 50 ms attack, held for the stinger, 500 ms release. */
export const STINGER_DUCK = { db: -8, attack: 0.05, release: 0.5 } as const;
/** Hidden tab (AUDIO_SPEC §9): fade out before suspending, fade back in on return. */
export const HIDE_FADE = 0.05;
export const SHOW_FADE = 0.15;
/** Time constant of volume and mute changes. */
const VOLUME_SMOOTHING = 0.03;

export interface DuckOptions {
  bus: Bus;
  /** Depth in dB (the sign is ignored: a duck always lowers). */
  db: number;
  /** Seconds down (default DUCK_ATTACK). */
  attack?: number;
  /** Seconds held after the attack; omitted, held until `unduck(key)`. */
  hold?: number;
  /** Seconds back up once the hold ends (default DUCK_RELEASE). */
  release?: number;
}

interface Duck {
  key: string;
  gain: number;
  /** Context time the hold ends (attack included); Infinity until unducked. */
  until: number;
  release: number;
}

interface BusChain {
  input: AudioNode;
  duck: GainNode | null;
  volume: GainNode;
  /** Ducks in force, sorted by hold end. */
  ducks: Duck[];
}

/** Holds a param at its value at `t` and drops later automation (cancelAndHoldAtTime where available). */
export function holdAt(param: AudioParam, t: number): void {
  const p = param as AudioParam & { cancelAndHoldAtTime?: (time: number) => AudioParam };
  if (typeof p.cancelAndHoldAtTime === 'function') {
    p.cancelAndHoldAtTime(t);
    return;
  }
  const value = param.value;
  param.cancelScheduledValues(t);
  param.setValueAtTime(value, t);
}

export class Mixer {
  private readonly master: GainNode;
  private readonly limiter: DynamicsCompressorNode;
  private readonly chains = new Map<Bus, BusChain>();

  constructor(private readonly ctx: AudioContext, settings: SoundSettings) {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    limiter.connect(ctx.destination);
    this.limiter = limiter;
    this.master = ctx.createGain();
    this.master.connect(limiter);
    for (const bus of BUSES) {
      const volume = ctx.createGain();
      volume.connect(this.master);
      let input: AudioNode = volume;
      let duck: GainNode | null = null;
      if (bus !== 'ui') {
        duck = ctx.createGain();
        duck.connect(volume);
        input = duck;
      }
      this.chains.set(bus, { input, duck, volume, ducks: [] });
    }
    this.applyVolumes(settings, true);
  }

  /** Where a voice on `bus` connects; `afterDuck` skips the duck (stingers). */
  input(bus: Bus, afterDuck = false): AudioNode {
    const chain = this.chains.get(bus)!;
    return afterDuck ? chain.volume : chain.input;
  }

  applyVolumes(settings: SoundSettings, immediate = false): void {
    const t = this.ctx.currentTime;
    this.setLevel(this.master.gain, settings.muted ? 0 : sliderGain(settings.volumes.master), t, immediate);
    for (const [bus, chain] of this.chains) this.setLevel(chain.volume.gain, sliderGain(settings.volumes[bus]), t, immediate);
  }

  /**
   * Keyed duck: `key` names it, so the same key re-ducks in place and `unduck(key)` ends it early.
   * Ducks on a bus never multiply and never cut each other short: the deepest one in force wins,
   * and as each hold ends the level releases (with that duck's release) to the deepest remaining
   * one, so the bus is fully back only after the last hold. The ui bus is never ducked.
   */
  duck(key: string, options: DuckOptions): void {
    const chain = this.chains.get(options.bus);
    if (!chain?.duck) return;
    const t = this.ctx.currentTime;
    const attack = Math.max(0, options.attack ?? DUCK_ATTACK);
    const moved = this.dropKey(key);
    if (moved && moved.chain !== chain) this.plan(moved.chain, t, moved.duck.release);
    chain.ducks.push({
      key,
      gain: dbToGain(-Math.abs(options.db)),
      until: options.hold === undefined ? Infinity : t + attack + Math.max(0, options.hold),
      release: Math.max(0.005, options.release ?? DUCK_RELEASE),
    });
    this.plan(chain, t, attack);
  }

  /** Ends a keyed duck now, releasing over `release` (default: the duck's own). */
  unduck(key: string, release?: number): void {
    const dropped = this.dropKey(key);
    if (dropped) this.plan(dropped.chain, this.ctx.currentTime, Math.max(0.005, release ?? dropped.duck.release));
  }

  /** Ramps every bus volume except `keep` to silence over `seconds`. */
  fadeAll(seconds: number, keep: readonly Bus[]): void {
    const t = this.ctx.currentTime;
    for (const [bus, chain] of this.chains) {
      if (keep.includes(bus)) continue;
      const g = chain.volume.gain;
      holdAt(g, t);
      g.linearRampToValueAtTime(0, t + Math.max(0.005, seconds));
    }
  }

  /** Brings every bus volume back to its slider level (undoes fadeAll; ducks are left alone). */
  restoreAll(settings: SoundSettings, seconds: number): void {
    const t = this.ctx.currentTime;
    for (const [bus, chain] of this.chains) {
      holdAt(chain.volume.gain, t);
      chain.volume.gain.setTargetAtTime(sliderGain(settings.volumes[bus]), t, Math.max(0.005, seconds / 3));
    }
  }

  disconnect(): void {
    try {
      this.limiter.disconnect();
      this.master.disconnect();
      for (const chain of this.chains.values()) {
        chain.volume.disconnect();
        chain.duck?.disconnect();
      }
    } catch {
      // Already disconnected.
    }
  }

  /** Hidden tab: master down over HIDE_FADE (the context is suspended after it). */
  hide(): void {
    const t = this.ctx.currentTime;
    holdAt(this.master.gain, t);
    this.master.gain.linearRampToValueAtTime(0, t + HIDE_FADE);
  }

  /** Visible again: master back to its level over SHOW_FADE. */
  show(settings: SoundSettings): void {
    const t = this.ctx.currentTime;
    holdAt(this.master.gain, t);
    this.master.gain.linearRampToValueAtTime(settings.muted ? 0 : sliderGain(settings.volumes.master), t + SHOW_FADE);
  }

  /**
   * Schedules a bus's duck gain from `t`: to the deepest duck in force over `ramp`, then up a step
   * at each hold end. Ducks whose hold has ended are dropped first.
   */
  private plan(chain: BusChain, t: number, ramp: number): void {
    const ducks = chain.ducks.filter((d) => d.until > t).sort((a, b) => a.until - b.until);
    chain.ducks = ducks;
    const g = chain.duck!.gain;
    holdAt(g, t);
    let level = deepest(ducks, 0);
    let cursor = t + Math.max(0.001, ramp);
    g.linearRampToValueAtTime(level, cursor);
    for (let i = 0; i < ducks.length; i++) {
      const duck = ducks[i]!;
      if (!Number.isFinite(duck.until)) break;
      const next = deepest(ducks, i + 1);
      if (next === level) continue;
      const from = Math.max(cursor, duck.until);
      g.setValueAtTime(level, from);
      cursor = from + duck.release;
      g.linearRampToValueAtTime(next, cursor);
      level = next;
    }
  }

  private dropKey(key: string): { chain: BusChain; duck: Duck } | null {
    for (const chain of this.chains.values()) {
      const i = chain.ducks.findIndex((d) => d.key === key);
      if (i >= 0) return { chain, duck: chain.ducks.splice(i, 1)[0]! };
    }
    return null;
  }

  private setLevel(param: AudioParam, value: number, t: number, immediate: boolean): void {
    if (immediate) {
      param.value = value;
      return;
    }
    holdAt(param, t);
    param.setTargetAtTime(value, t, VOLUME_SMOOTHING);
  }
}

/** Linear gain of the deepest duck from index `from` on (ducks sorted by hold end), or 1. */
function deepest(ducks: readonly Duck[], from: number): number {
  let level = 1;
  for (let i = from; i < ducks.length; i++) level = Math.min(level, ducks[i]!.gain);
  return level;
}
