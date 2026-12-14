/**
 * The hub's music director (AUDIO_SPEC §5, adapted: the hub has no combat or bosses).
 *
 *   silent ──unlock──► plaza ◄──► bar
 *                        │         │
 *                        └──► leaving (one-way: the page navigates to a game)
 *
 * Modifiers: portal focus (plaza only) ducks and low-passes the plaza theme voice (not the bus) as
 * the player nears a ring, so the ring's own hint loop (played by the world layer) takes over. Stingers duck the music.
 * Arrival (`#from=` return) plays stg_arrival before the plaza theme comes in. The plaza theme has
 * two takes; one is chosen per visit (only that one is decoded: a stereo take is ~30 MB of PCM).
 *
 * Pure apart from the port, so tests drive it with a fake engine and clock.
 */
import type { PlayOptions, Vec3, Voice } from './engine';
import type { Bus, SoundEntry } from './manifest';

export type MusicState = 'silent' | 'plaza' | 'bar' | 'leaving';

export interface MusicPort {
  now(): number;
  play(id: string, options?: PlayOptions): Voice | null;
  entry(id: string): SoundEntry | undefined;
  duck(bus: Bus, db: number, hold?: number): void;
}

export interface DirectorInput {
  /** The audio context exists (first gesture happened). */
  unlocked: boolean;
  /** Where the player is. */
  zone: 'plaza' | 'bar';
  /** Nearest ring within the focus radius, if any. */
  portal: { id: string; distance: number } | null;
  /** Distance to the Bar door from outside (Infinity inside or unknown). */
  barDoorDistance: number;
}

export interface DirectorConfig {
  /** World positions of the Bar's speakers (mus_bar_club plays from each, in sync). */
  barSpeakers: Vec3[];
  /** World position of the Bar door outside, where the club music leaks out. */
  barDoor: Vec3 | null;
  /** Returning from a game: open with the arrival stinger. */
  arrival?: boolean;
  /** Which plaza theme take to play this visit (alternated per visit by the caller). */
  themeVariant?: number;
}

export const PLAZA_THEME = 'mus_plaza_theme';
export const BAR_THEME = 'mus_bar_club';
export const ARRIVAL_STING = 'stg_arrival';
export const PORTAL_FOCUS_RADIUS = 18;
const PORTAL_FULL_RADIUS = 3;
const DOOR_LEAK_RADIUS = 26;
const PLAZA_FADE = 2;
const ZONE_FADE = 0.8;
const LEAVE_FADE = 0.35;

/** Seconds per bar for a track, or null without tempo metadata. */
export function barSeconds(entry: SoundEntry | undefined): number | null {
  if (!entry?.bpm || entry.bpm <= 0) return null;
  return (60 / entry.bpm) * (entry.beats_per_bar ?? 4);
}

/** Next bar boundary of a loop that started at `startedAt` (AUDIO_SPEC §5 quantise). */
export function nextBar(now: number, startedAt: number, bar: number): number {
  if (bar <= 0 || startedAt < 0) return now;
  const bars = Math.ceil((now - startedAt) / bar - 1e-6);
  return startedAt + Math.max(0, bars) * bar;
}

/** 0 outside the focus radius, 1 at the ring. */
export function portalCloseness(distance: number): number {
  if (!Number.isFinite(distance)) return 0;
  return Math.min(1, Math.max(0, (PORTAL_FOCUS_RADIUS - distance) / (PORTAL_FOCUS_RADIUS - PORTAL_FULL_RADIUS)));
}

/** Low-pass cutoff for a closeness: open at 0, ~1.2 kHz at 1 (exponential sweep). */
export function focusCutoff(closeness: number): number {
  return Math.round(20000 * Math.pow(1200 / 20000, Math.min(1, Math.max(0, closeness))));
}

export class MusicDirector {
  state: MusicState = 'silent';
  readonly log: string[] = [];
  private plaza: Voice | null = null;
  private readonly themeVariant: number;
  private bar: Voice[] = [];
  private leak: Voice | null = null;
  private arrival: boolean;
  private focus = 0;
  private plazaLevel = 1;

  constructor(private readonly port: MusicPort, private readonly config: DirectorConfig, private readonly onLog?: (line: string) => void) {
    this.arrival = !!config.arrival;
    this.themeVariant = Math.max(0, config.themeVariant ?? 0);
  }

  update(input: DirectorInput): void {
    if (this.state === 'leaving') return;
    if (!input.unlocked) return;
    const want: MusicState = input.zone === 'bar' ? 'bar' : 'plaza';
    if (want !== this.state) this.enter(want);
    if (this.state === 'plaza') {
      this.applyFocus(input.portal ? portalCloseness(input.portal.distance) : 0);
      this.updateLeak(input.barDoorDistance);
    }
  }

  /** Plays a stinger on the music bus and ducks the theme under it. */
  stinger(id: string): Voice | null {
    if (this.state === 'leaving') return null;
    const voice = this.port.play(id, { loop: false });
    const length = voice?.duration || 3;
    this.port.duck('music', 8, Math.max(0.5, length - 0.3));
    this.note(`stinger:${id}`);
    return voice;
  }

  /** The page is about to navigate to a game: everything fades inside the wipe. */
  leave(): void {
    if (this.state === 'leaving') return;
    this.note('state:leaving');
    this.state = 'leaving';
    this.stopPlaza(LEAVE_FADE);
    this.stopBar(LEAVE_FADE);
  }

  /** A launch failed after `leave()`: pick the music up again on the next update. */
  resume(): void {
    if (this.state !== 'leaving') return;
    this.state = 'silent';
    this.note('state:resume');
  }

  private enter(next: MusicState): void {
    const from = this.state;
    this.state = next;
    this.note(`state:${next}`);
    if (next === 'plaza') {
      this.stopBar(ZONE_FADE);
      let delay = 0;
      if (this.arrival) {
        this.arrival = false;
        const sting = this.stinger(ARRIVAL_STING);
        delay = sting?.duration ? sting.duration * 0.75 : 0;
      }
      this.startPlaza(from === 'bar' ? 1.5 : PLAZA_FADE, delay);
    } else if (next === 'bar') {
      this.stopPlaza(ZONE_FADE);
      this.stopLeak(ZONE_FADE);
      this.arrival = false;
      this.startBar();
    }
  }

  /** The visit's take, resolved when it first plays (the manifest may load after the director starts). */
  private get plazaVariant(): number {
    return this.themeVariant % Math.max(1, this.port.entry(PLAZA_THEME)?.variants ?? 1);
  }

  private startPlaza(fadeIn: number, delay = 0): void {
    this.plaza = this.port.play(PLAZA_THEME, { loop: true, fadeIn, variant: this.plazaVariant, at: this.port.now() + delay, lowpass: focusCutoff(this.focus) });
    this.plaza?.setGain(this.plazaLevel, 0.01);
    this.note(`track:${PLAZA_THEME}#${this.plazaVariant}`);
  }

  private stopPlaza(fade: number): void {
    this.plaza?.stop(fade);
    this.plaza = null;
    this.applyFocus(0, true);
  }

  private startBar(): void {
    this.stopBar(0);
    const at = this.port.now() + 0.05;
    const speakers = this.config.barSpeakers.length ? this.config.barSpeakers : [undefined];
    for (const position of speakers) {
      const v = this.port.play(BAR_THEME, { loop: true, fadeIn: ZONE_FADE, at, position });
      if (v) this.bar.push(v);
    }
    this.note(`track:${BAR_THEME}`);
  }

  private stopBar(fade: number): void {
    for (const v of this.bar) v.stop(fade);
    this.bar = [];
    this.stopLeak(fade);
  }

  private updateLeak(doorDistance: number): void {
    const near = this.config.barDoor && doorDistance < DOOR_LEAK_RADIUS;
    if (near && !this.leak) {
      this.leak = this.port.play(BAR_THEME, { loop: true, fadeIn: 1.5, position: this.config.barDoor!, gainDb: -8 });
      this.note('leak:on');
    } else if (!near && this.leak) {
      this.stopLeak(1.5);
      this.note('leak:off');
    }
  }

  private stopLeak(fade: number): void {
    this.leak?.stop(fade);
    this.leak = null;
  }

  private applyFocus(closeness: number, force = false): void {
    if (!force && Math.abs(closeness - this.focus) < 0.02) return;
    this.focus = closeness;
    // Theme down to about -10 dB at the ring; the ring's hint loop takes over.
    this.plazaLevel = 1 - 0.68 * closeness;
    this.plaza?.setGain(this.plazaLevel, 0.25);
    this.plaza?.setLowpass(focusCutoff(closeness), 0.4);
  }

  private note(line: string): void {
    this.log.push(line);
    this.onLog?.(line);
  }
}
