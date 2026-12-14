/**
 * The hub's music director (AUDIO_SPEC §5 and §9 music timing, adapted: the hub has no combat or
 * bosses).
 *
 *   silent ──unlock──► plaza ◄──► bar
 *                        │         │
 *                        └──► leaving ──resume──► silent (a failed launch)
 *
 * Timing:
 * - The bar grid comes from the loop's real length: the decoded voice `duration` once known, cut to
 *   the bar grid the way the engine sets `loopEnd`, and `loopSeconds(entry)` (bars × beats × 60 / bpm)
 *   until then. Bar = loop / bars, beat = bar / beatsPerBar. Bar lines count from the track's real
 *   start (`voice.startedAt`, minus any start offset).
 * - Zone change (plaza ↔ bar): the incoming track starts on the next bar line of the playing track at
 *   least 0.1 s ahead (the next beat if that bar is more than 2.5 s away), scheduled with `at`, and the
 *   two cross with equal-power curves over one bar (clamped 0.8–2.5 s). Without tempo data: a 1.5 s
 *   equal-power crossfade from 0.1 s ahead. A zone must hold 0.4 s before the music follows it, and a
 *   track still fading out is brought back instead of started again, so flip-flopping at the club
 *   door never stacks voices or restarts a track.
 * - Walking into the Bar while the door leak plays: the speakers pick up in phase with the leak (same
 *   track); walking out, the leak picks up in phase with the speakers.
 * - A failed launch resumes on the old grid, at the point the track would have reached.
 *
 * Modifiers (plaza only): portal focus ducks and low-passes the theme voice (not the bus) as the
 * player nears a ring, so the ring's own hint loop (played by the world layer) takes over; standing in
 * the ring (dwell) dips it 10 dB more and closes the low-pass to 600 Hz over the dwell; stepping out
 * restores it over 0.8 s. Stingers duck the music −8 dB (50 ms attack, held for the stinger, 500 ms
 * release), and the same stinger never overlaps itself. Arrival (`#from=` return) plays stg_arrival
 * before the plaza theme comes in. The plaza theme has two takes; one is chosen per visit (only that
 * one is decoded: a stereo take is ~30 MB of PCM).
 *
 * Fades are gain envelopes the director steps from `update()` (Voice.setGain ramps linearly, so an
 * equal-power curve is sent as short linear segments), and voices are stopped only once silent, so a
 * fade can be taken back. `update()` runs every frame: in steady state it compares numbers and
 * allocates nothing; logging and option objects only happen on transitions.
 *
 * Pure apart from the port, so tests drive it with a fake engine and clock.
 */
import { STINGER_DUCK, loopSeconds, type PlayOptions, type Vec3, type Voice } from './engine';
import type { Bus, SoundEntry } from './manifest';
import { dbToGain } from './variation';

export type MusicState = 'silent' | 'plaza' | 'bar' | 'leaving';

/** Why the state changed (AUDIO_SPEC §9 debug log `{ t, from, to, reason }`). */
export type TransitionReason = 'unlock' | 'zone' | 'zone-reuse' | 'leave' | 'launch-failed' | 'resume';

export interface DuckOptions {
  bus: Bus;
  db: number;
  attack: number;
  hold: number;
  release: number;
}

export interface MusicPort {
  now(): number;
  play(id: string, options?: PlayOptions): Voice | null;
  entry(id: string): SoundEntry | undefined;
  duck(bus: Bus, db: number, hold?: number, attack?: number, release?: number): void;
  /**
   * Optional keyed duck (AUDIO_SPEC §9: the deepest active duck wins, never multiplied or
   * overwritten). Used for stingers when present; otherwise `duck(bus, db, hold, attack, release)`.
   */
  duckKeyed?(key: string, options: DuckOptions): void;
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
  /**
   * The ring the player stands in while its dwell charges (`elapsed` seconds of PORTAL_ENTER_DWELL),
   * or null/absent. Pass it only while the dwell can launch, not for a held dwell (a player who came
   * back standing in a ring), or the theme stays dipped until they step out.
   */
  dwell?: { id: string; elapsed: number } | null;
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

/** Called on every state change (the facade's `?audiolog=1` log). */
export type TransitionListener = (from: MusicState, to: MusicState, reason: TransitionReason) => void;

export const PLAZA_THEME = 'mus_plaza_theme';
export const BAR_THEME = 'mus_bar_club';
export const ARRIVAL_STING = 'stg_arrival';
export const PORTAL_FOCUS_RADIUS = 18;
const PORTAL_FULL_RADIUS = 3;
/** Club music leaks out of the door inside this distance, and stops past the off distance. */
const DOOR_LEAK_ON = 26;
const DOOR_LEAK_OFF = 28;
const LEAK_DB = -8;
const LEAK_FADE = 1.5;
/** The first theme of a visit fades in over this. */
const FIRST_FADE = 2;
/** Crossfade without tempo data (AUDIO_SPEC §9). */
export const FALLBACK_FADE = 1.5;
/** Bar-aligned crossfade window: one bar of the outgoing track, clamped to this range. */
export const MIN_CROSSFADE = 0.8;
export const MAX_CROSSFADE = 2.5;
/** A zone must hold this long before the music follows it (flip-flopping at the club door). */
export const ZONE_HOLD = 0.4;
/** Transitions land at least this far ahead (AUDIO_SPEC §9). */
export const SCHEDULE_LEAD = 0.1;
/** A bar line further away than this: take the next beat instead (AUDIO_SPEC §9). */
export const MAX_BAR_WAIT = 2.5;
/** Leaving for a game: everything fades inside the 400 ms wipe. */
export const LEAVE_FADE = 0.35;
const FOCUS_GAIN_RAMP = 0.25;
const FOCUS_CUTOFF_RAMP = 0.4;
/** Theme level at the ring: 1 − 0.68 ≈ −10 dB. */
const FOCUS_DEPTH = 0.68;
/** travel.ts PORTAL_ENTER_DWELL: the dwell dip lands as the dwell completes. */
const DWELL_SECONDS = 1;
const DWELL_MIN_RAMP = 0.2;
/** Standing in a ring: a further dip and low-pass on top of the focus. */
export const DWELL_DIP_DB = -10;
export const DWELL_CUTOFF = 600;
/** Stepping out of a ring before launch. */
export const DWELL_RESTORE = 0.8;
/** A stinger whose length is not known yet (the engine reports 0 while waiting). */
const STINGER_FALLBACK = 4;
/** Linear segments per equal-power fade. */
export const FADE_SEGMENTS = 6;
/** Gain changes smaller than this are not sent. */
const GAIN_EPSILON = 0.004;
/** How far the decoded length may differ from the bar grid and still loop on it (engine.ts loopEnd). */
const LOOP_TRIM_TOLERANCE = 0.25;
const DWELL_GAIN = dbToGain(DWELL_DIP_DB);

/**
 * The loop's real period: the decoded length once known (> 0), cut to the bar grid when it is within
 * 0.25 s of it, as the engine sets `loopEnd` (AAC padding); `loopSeconds(entry)` until then.
 */
export function loopPeriod(entry: SoundEntry | undefined, decoded = 0): number | null {
  const grid = entry ? loopSeconds(entry) : null;
  if (decoded > 0) return grid && Math.abs(grid - decoded) < LOOP_TRIM_TOLERANCE ? Math.min(grid, decoded) : decoded;
  return grid;
}

/**
 * Seconds per bar, or null without tempo data: the real loop period over its bars when both are
 * known, else from bpm and beatsPerBar.
 */
export function barSeconds(entry: SoundEntry | undefined, decoded = 0): number | null {
  const music = entry?.music;
  if (!music?.bpm || music.bpm <= 0) return null;
  const loop = loopPeriod(entry, decoded);
  if (loop && music.bars && Math.round(music.bars) > 0) return loop / Math.round(music.bars);
  return (60 / music.bpm) * (music.beatsPerBar || 4);
}

/**
 * Next bar boundary at or after `now` of a loop whose top played at `origin` (AUDIO_SPEC §5
 * quantise). `origin` may be negative (a track started part-way into its loop); a loop scheduled
 * ahead starts on its own downbeat.
 */
export function nextBar(now: number, origin: number, bar: number): number {
  if (!(bar > 0) || !Number.isFinite(origin)) return now;
  const bars = Math.ceil((now - origin) / bar - 1e-6);
  return origin + Math.max(0, bars) * bar;
}

/**
 * Where a transition lands (AUDIO_SPEC §9): the next bar line at least 0.1 s ahead, or the next beat
 * when that bar is more than 2.5 s away.
 */
export function transitionTime(now: number, origin: number, bar: number, beatsPerBar = 4): number {
  const line = nextBar(now + SCHEDULE_LEAD, origin, bar);
  if (line - now <= MAX_BAR_WAIT + 1e-9) return line;
  return nextBar(now + SCHEDULE_LEAD, origin, bar / Math.max(1, beatsPerBar));
}

/** Crossfade length for a zone change: one bar of the outgoing track, clamped; 1.5 s without tempo. */
export function crossfadeSeconds(bar: number | null): number {
  if (!bar || bar <= 0) return FALLBACK_FADE;
  return Math.min(MAX_CROSSFADE, Math.max(MIN_CROSSFADE, bar));
}

/** Where a loop of `loop` seconds is, `elapsed` seconds after its top (0 without a loop length). */
export function loopPhase(elapsed: number, loop: number | null): number {
  if (!loop || loop <= 0) return 0;
  const phase = elapsed % loop;
  return phase < 0 ? phase + loop : phase;
}

/** Equal-power gain at `p` (0–1) of a fade from `from` to `to`: sine up, cosine down. */
export function equalPower(from: number, to: number, p: number): number {
  if (p <= 0) return from;
  if (p >= 1) return to;
  const x = p * (Math.PI / 2);
  return to >= from ? from + (to - from) * Math.sin(x) : to + (from - to) * Math.cos(x);
}

/** The duck for a stinger of `length` seconds (AUDIO_SPEC §9). */
export function stingerDuck(length: number): { db: number; attack: number; hold: number; release: number } {
  return { db: STINGER_DUCK.db, attack: STINGER_DUCK.attack, hold: length > 0 ? length : STINGER_FALLBACK, release: STINGER_DUCK.release };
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

/**
 * One music track: the voices of one sound started together (the club plays from two speakers), and
 * a gain envelope stepped from `update()`. A fade-out stops the voices only once silent, so it can be
 * taken back (Voice.stop cannot be undone).
 */
class Track {
  readonly voices: Voice[] = [];
  /** Seconds into the loop the voices started at (a track continuing another in phase). */
  offset = 0;
  /** Gain multiplier last sent with setGain. */
  applied = 1;
  /** Envelope: from → to with an equal-power curve over `envLen` from `envAt`. */
  env = false;
  envAt = 0;
  envLen = 0;
  envFrom = 0;
  envTo = 1;
  /** Segments sent so far. */
  envStep = 0;
  /** Count the envelope from the voices' real start (a fade-in on a voice that may wait to load). */
  envOnStart = false;
  /** Stop the voices when the envelope ends (a fade-out). */
  envStop = false;

  constructor(readonly id: string) {}

  get live(): boolean {
    return this.voices.length > 0;
  }

  get fading(): boolean {
    return this.env && this.envStop;
  }

  /** Context time the first voice really started, or -1 (not started, waiting or gone). */
  get startedAt(): number {
    const v = this.voices[0];
    return v && !v.done ? v.startedAt : -1;
  }

  /** Decoded length of the first voice (0 until known). */
  get decoded(): number {
    const v = this.voices[0];
    return v ? v.duration : 0;
  }

  /**
   * When the top of the loop played (or would have): the start minus the start offset; may be
   * negative. Bar lines and loop phase count from here (offsets are whole bars, so the grid is the
   * same). Only meaningful while `playing`.
   */
  get origin(): number {
    return this.startedAt - this.offset;
  }

  /** Audible now: started at or before `now`. */
  playing(now: number): boolean {
    const s = this.startedAt;
    return s >= 0 && s <= now + 1e-6;
  }

  setGain(gain: number, ramp: number): void {
    for (let i = 0; i < this.voices.length; i++) this.voices[i]!.setGain(gain, ramp);
    this.applied = gain;
  }

  setLowpass(hz: number, ramp: number): void {
    for (let i = 0; i < this.voices.length; i++) this.voices[i]!.setLowpass(hz, ramp);
  }

  envelope(from: number, to: number, at: number, length: number, stop: boolean, onStart: boolean): void {
    this.env = true;
    this.envAt = at;
    this.envLen = Math.max(0.02, length);
    this.envFrom = from;
    this.envTo = to;
    this.envStep = 0;
    this.envStop = stop;
    this.envOnStart = onStart;
  }

  stop(fade: number): void {
    for (let i = 0; i < this.voices.length; i++) this.voices[i]!.stop(fade);
    this.voices.length = 0;
    this.env = false;
    this.applied = 1;
    this.offset = 0;
  }
}

/** The grid of a track that stopped (leaving), kept for a failed launch. */
interface SavedGrid {
  track: Track;
  origin: number;
  bar: number;
  beats: number;
  loop: number | null;
}

export class MusicDirector {
  state: MusicState = 'silent';
  readonly log: string[] = [];
  private readonly themeVariant: number;
  private readonly plaza = new Track(PLAZA_THEME);
  private readonly club = new Track(BAR_THEME);
  private readonly leak = new Track(BAR_THEME);
  private arrival: boolean;
  /** A zone the player is in that the music has not followed yet, and since when. */
  private pending: MusicState | null = null;
  private pendingSince = 0;
  /** Portal focus closeness and the ring being dwelt in. */
  private focus = 0;
  private dwelling: string | null = null;
  /** Plaza theme gain and cutoff the modifiers ask for, and the ramp for the next gain change. */
  private level = 1;
  private levelRamp = FOCUS_GAIN_RAMP;
  private cutoff = 20000;
  /** Grid of the track playing when the page left, for a failed launch. */
  private saved: SavedGrid | null = null;
  private resuming = false;
  /** Last play of each stinger, so one never overlaps itself. */
  private readonly stingers = new Map<string, { voice: Voice; end: number }>();

  constructor(
    private readonly port: MusicPort,
    private readonly config: DirectorConfig,
    private readonly onLog?: (line: string) => void,
    private readonly onTransition?: TransitionListener,
  ) {
    this.arrival = !!config.arrival;
    this.themeVariant = Math.max(0, config.themeVariant ?? 0);
  }

  update(input: DirectorInput): void {
    if (this.state === 'leaving' || !input.unlocked) return;
    const now = this.port.now();
    const want: MusicState = input.zone === 'bar' ? 'bar' : 'plaza';
    if (this.state === 'silent') {
      this.pending = null;
      this.enter(want, now);
    } else if (want === this.state) {
      this.pending = null;
    } else if (this.pending !== want) {
      this.pending = want;
      this.pendingSince = now;
    } else if (now - this.pendingSince >= ZONE_HOLD - 1e-6) {
      this.pending = null;
      this.enter(want, now);
    }
    if (this.state === 'plaza') {
      const dwell = input.dwell;
      const dwellRamp = this.setDwell(dwell ? dwell.id : null, dwell ? dwell.elapsed : 0);
      const focused = this.setFocus(input.portal ? portalCloseness(input.portal.distance) : 0);
      // One change per frame; stepping out of a ring also moves the focus, and the slower ramp wins.
      if (dwellRamp > 0) this.recompute(Math.max(dwellRamp, focused ? FOCUS_GAIN_RAMP : 0), Math.max(dwellRamp, focused ? FOCUS_CUTOFF_RAMP : 0));
      else if (focused) this.recompute(FOCUS_GAIN_RAMP, FOCUS_CUTOFF_RAMP);
      // Walking into the Bar: hold the leak until the speakers take over from it.
      if (this.pending !== 'bar') this.updateLeak(input.barDoorDistance, now);
    }
    this.tick(now);
  }

  /** Plays a stinger on the music bus and ducks the music under it for its length. */
  stinger(id: string): Voice | null {
    if (this.state === 'leaving') return null;
    const now = this.port.now();
    const last = this.stingers.get(id);
    if (last && !last.voice.done && now < last.end) {
      this.note(`stinger:skip:${id}`);
      return null;
    }
    const voice = this.port.play(id, { loop: false });
    if (!voice) return null;
    const length = voice.duration > 0 ? voice.duration : STINGER_FALLBACK;
    this.stingers.set(id, { voice, end: (voice.startedAt >= 0 ? voice.startedAt : now) + length });
    const duck = stingerDuck(length);
    if (this.port.duckKeyed) this.port.duckKeyed(`stinger:${id}`, { bus: 'music', ...duck });
    else this.port.duck('music', duck.db, duck.hold, duck.attack, duck.release);
    this.note(`stinger:${id}`);
    return voice;
  }

  /** The page is about to navigate to a game: everything fades inside the wipe. */
  leave(): void {
    if (this.state === 'leaving') return;
    const now = this.port.now();
    const track = this.state === 'plaza' ? this.plaza : this.state === 'bar' ? this.club : null;
    const entry = track ? this.port.entry(track.id) : undefined;
    const bar = track ? barSeconds(entry, track.decoded) : null;
    this.saved = track && bar && track.playing(now)
      ? { track, origin: track.origin, bar, beats: entry?.music?.beatsPerBar ?? 4, loop: loopPeriod(entry, track.decoded) }
      : null;
    this.transition('leaving', 'leave');
    this.pending = null;
    this.plaza.stop(LEAVE_FADE);
    this.club.stop(LEAVE_FADE);
    this.leak.stop(LEAVE_FADE);
    this.dwelling = null;
  }

  /** A launch failed after `leave()`: pick the music up again on the next update, on its old grid. */
  resume(): void {
    if (this.state !== 'leaving') return;
    this.transition('silent', 'launch-failed');
    this.resuming = true;
  }

  private transition(to: MusicState, reason: TransitionReason): void {
    const from = this.state;
    this.state = to;
    this.note(to === 'silent' ? 'state:resume' : `state:${to}`);
    this.onTransition?.(from, to, reason);
  }

  private enter(next: MusicState, now: number): void {
    const from = this.state;
    const into = next === 'bar' ? this.club : this.plaza;
    const out = next === 'bar' ? this.plaza : this.club;
    const reuse = from !== 'silent' && into.live;
    this.transition(next, from === 'silent' ? (this.resuming ? 'resume' : 'unlock') : reuse ? 'zone-reuse' : 'zone');
    this.resuming = false;
    if (next === 'bar') this.arrival = false;
    if (from === 'silent') this.open(into, now);
    else this.cross(out, into, now);
    if (next === 'bar') {
      // Portal modifiers belong to the plaza: the theme comes back clean (the fading take keeps its own).
      this.dwelling = null;
      this.focus = 0;
      this.recompute(FOCUS_GAIN_RAMP, FOCUS_CUTOFF_RAMP);
    }
  }

  /** First music of a visit, or after a failed launch (on the old grid). */
  private open(into: Track, now: number): void {
    const saved = this.saved;
    this.saved = null;
    if (saved && saved.track === into) {
      const at = transitionTime(now, saved.origin, saved.bar, saved.beats);
      this.start(into, at, crossfadeSeconds(saved.bar), loopPhase(at - saved.origin, saved.loop));
      return;
    }
    if (into === this.club) {
      this.start(into, now + SCHEDULE_LEAD, crossfadeSeconds(barSeconds(this.port.entry(BAR_THEME))), 0);
      return;
    }
    let delay = SCHEDULE_LEAD;
    if (this.arrival) {
      this.arrival = false;
      const sting = this.stinger(ARRIVAL_STING);
      if (sting) delay = Math.max(delay, (sting.duration > 0 ? sting.duration : STINGER_FALLBACK) * 0.75);
    }
    this.start(into, now + delay, FIRST_FADE, 0);
  }

  /** Zone change: bar-quantised equal-power crossfade, or bring back the track still fading out. */
  private cross(out: Track, into: Track, now: number): void {
    if (into.live) {
      // Back within the fade (door flip-flop): the same voices return; nothing restarts.
      const fade = crossfadeSeconds(barSeconds(this.port.entry(into.id), into.decoded));
      this.revive(into, fade);
      this.fadeOut(out, now, fade, now);
      if (into === this.club) this.fadeOut(this.leak, now, fade, now);
      this.note(`reuse:${into.id}`);
      return;
    }
    // Into the Bar while the leak plays: the speakers continue it, on its grid and in phase.
    const sync = into === this.club && this.leak.playing(now) ? this.leak : null;
    const grid = sync ?? (out.playing(now) ? out : null);
    const gridEntry = grid ? this.port.entry(grid.id) : undefined;
    const bar = grid ? barSeconds(gridEntry, grid.decoded) : null;
    let at = now + SCHEDULE_LEAD;
    let fade: number;
    let offset = 0;
    if (grid && bar) {
      at = transitionTime(now, grid.origin, bar, gridEntry?.music?.beatsPerBar ?? 4);
      fade = crossfadeSeconds(bar);
      if (sync) offset = loopPhase(at - grid.origin, loopPeriod(gridEntry, grid.decoded));
    } else if (grid) {
      fade = FALLBACK_FADE;
    } else {
      fade = crossfadeSeconds(barSeconds(this.port.entry(into.id)));
    }
    this.fadeOut(out, at, fade, now);
    if (into === this.club) this.fadeOut(this.leak, at, fade, now);
    this.start(into, at, fade, offset);
  }

  /** The visit's take, resolved when it first plays (the manifest may load after the director starts). */
  private get plazaVariant(): number {
    return this.themeVariant % Math.max(1, this.port.entry(PLAZA_THEME)?.variants ?? 1);
  }

  /** Starts a track silent at `at` and fades it in (equal-power) from its real start. */
  private start(track: Track, at: number, fadeIn: number, offset: number): void {
    track.stop(0);
    const base: PlayOptions = { loop: true, at };
    if (offset > 0) base.offset = offset;
    if (track === this.plaza) {
      const v = this.port.play(PLAZA_THEME, { ...base, variant: this.plazaVariant, lowpass: this.cutoff });
      if (v) track.voices.push(v);
      this.note(`track:${PLAZA_THEME}#${this.plazaVariant}`);
    } else if (track === this.club) {
      const speakers = this.config.barSpeakers;
      if (!speakers.length) {
        const v = this.port.play(BAR_THEME, base);
        if (v) track.voices.push(v);
      }
      for (const position of speakers) {
        const v = this.port.play(BAR_THEME, { ...base, position });
        if (v) track.voices.push(v);
      }
      this.note(`track:${BAR_THEME}`);
    } else {
      const v = this.port.play(BAR_THEME, { ...base, position: this.config.barDoor!, gainDb: LEAK_DB });
      if (v) track.voices.push(v);
      this.note('leak:on');
    }
    if (!track.live) return;
    // Silent before `at` (a waiting voice starts at its level, 0); the envelope brings it in.
    track.setGain(0, 0.005);
    track.offset = offset;
    track.envelope(0, track === this.plaza ? this.level : 1, at, fadeIn, false, true);
  }

  /** Fades a track out (equal-power) over `fade` from `at` (now or a bar line); one never heard just stops. */
  private fadeOut(track: Track, at: number, fade: number, now: number): void {
    if (!track.live || track.fading) return;
    if (!track.playing(now)) {
      track.stop(0);
      return;
    }
    track.envelope(track.applied, 0, at, fade, true, false);
  }

  private revive(track: Track, ramp: number): void {
    track.env = false;
    track.setGain(track === this.plaza ? this.level : 1, ramp);
    if (track === this.plaza) track.setLowpass(this.cutoff, ramp);
  }

  /** Steps envelopes, stops silent tracks and applies the theme level once its fade-in is done. */
  private tick(now: number): void {
    this.tickEnvelope(this.plaza, now);
    this.tickEnvelope(this.club, now);
    this.tickEnvelope(this.leak, now);
    const plaza = this.plaza;
    if (this.state === 'plaza' && plaza.live && !plaza.env && Math.abs(plaza.applied - this.level) > GAIN_EPSILON) {
      plaza.setGain(this.level, this.levelRamp);
    }
  }

  private tickEnvelope(track: Track, now: number): void {
    if (!track.env) return;
    if (track.envOnStart) {
      if (!track.playing(now)) return;
      track.envAt = Math.max(track.envAt, track.startedAt);
      track.envOnStart = false;
    }
    if (now < track.envAt - 0.008) return;
    const u = (now - track.envAt) / track.envLen;
    const step = u >= 1 ? FADE_SEGMENTS : Math.min(FADE_SEGMENTS, Math.floor(u * FADE_SEGMENTS) + 1);
    if (step > track.envStep) {
      track.envStep = step;
      const p = step / FADE_SEGMENTS;
      track.setGain(equalPower(track.envFrom, track.envTo, p), Math.max(0.005, track.envAt + p * track.envLen - now));
    }
    if (step === FADE_SEGMENTS && now >= track.envAt + track.envLen + 0.05) {
      track.env = false;
      if (track.envStop) track.stop(0);
    }
  }

  private updateLeak(doorDistance: number, now: number): void {
    if (!this.config.barDoor) return;
    const leak = this.leak;
    const on = leak.live && !leak.fading;
    if (!on && doorDistance < DOOR_LEAK_ON) {
      if (leak.live) {
        this.revive(leak, LEAK_FADE);
        this.note('leak:on');
      } else {
        this.startLeak(now);
      }
    } else if (on && doorDistance > DOOR_LEAK_OFF) {
      this.fadeOut(leak, now, LEAK_FADE, now);
      this.note('leak:off');
    }
  }

  /** Out of the Bar while the speakers still play: the leak continues them, on their grid and in phase. */
  private startLeak(now: number): void {
    const club = this.club;
    const entry = this.port.entry(BAR_THEME);
    const bar = barSeconds(entry, club.decoded);
    if (club.playing(now) && bar) {
      const at = transitionTime(now, club.origin, bar, entry?.music?.beatsPerBar ?? 4);
      this.start(this.leak, at, LEAK_FADE, loopPhase(at - club.origin, loopPeriod(entry, club.decoded)));
    } else {
      this.start(this.leak, now + SCHEDULE_LEAD, LEAK_FADE, 0);
    }
  }

  /** True when the focus moved enough to matter (always when it reaches 0 or 1). */
  private setFocus(closeness: number): boolean {
    const delta = Math.abs(closeness - this.focus);
    if (delta < 0.02 && !(delta > 0 && (closeness === 0 || closeness === 1))) return false;
    this.focus = closeness;
    return true;
  }

  /** The ramp for a dwell change (into a ring: over what is left of the dwell; out: the restore), or 0. */
  private setDwell(id: string | null, elapsed: number): number {
    if (id === this.dwelling) return 0;
    this.dwelling = id;
    this.note(id ? `dwell:${id}` : 'dwell:off');
    return id ? Math.max(DWELL_MIN_RAMP, DWELL_SECONDS - elapsed) : DWELL_RESTORE;
  }

  /** Theme gain and cutoff from focus and dwell; the low-pass moves now, the gain in `tick`. */
  private recompute(gainRamp: number, cutoffRamp: number): void {
    const focusLevel = 1 - FOCUS_DEPTH * this.focus;
    const focusHz = focusCutoff(this.focus);
    this.level = this.dwelling ? focusLevel * DWELL_GAIN : focusLevel;
    const cutoff = this.dwelling ? Math.min(DWELL_CUTOFF, focusHz) : focusHz;
    this.levelRamp = gainRamp;
    if (cutoff !== this.cutoff) {
      this.cutoff = cutoff;
      if (this.plaza.live && !this.plaza.fading) this.plaza.setLowpass(cutoff, cutoffRamp);
    }
  }

  private note(line: string): void {
    this.log.push(line);
    this.onLog?.(line);
  }
}
