/**
 * The hub's audio engine (AUDIO_SPEC §3–§4): one AudioContext, the mixer (mixer.ts), decode-once
 * buffers by scope, voice limits with stealing, variation, 3D panners and pooled voice chains
 * (voice.ts). Nothing here throws into callers; a missing sound is a silent no-op (logged once in debug).
 *
 * The context is created on the first user gesture (`unlock`), so the page never logs an autoplay
 * warning. Sounds asked for before then (loops) wait and start once unlocked and loaded. Later
 * gestures resume a context the browser suspended or interrupted (iOS calls, audio route changes);
 * a hidden tab or a page in the back/forward cache is suspended, an unloading page closes it.
 */
import { type Bus, type Format, type Manifest, type SoundEntry, variantFiles } from './manifest';
import { DUCK_ATTACK, DUCK_HOLD, DUCK_RELEASE, type DuckOptions, HIDE_FADE, Mixer } from './mixer';
import type { SoundSettings, VolumeKey } from './settings';
import { GAIN_JITTER_DB, type Random, dbToGain, jitterGain, jitterRate, nextVariant } from './variation';
import { DEFAULT_DISTANCE, HRTF_CAP, HRTF_PRIORITY, NodePool, edgeGain, type PlayOptions, type Vec3, type Voice, type VoiceHost, VoiceImpl, glide, setupPanner } from './voice';

export type { PlayOptions, Vec3, Voice } from './voice';
export type { DuckOptions } from './mixer';
export { STINGER_DUCK } from './mixer';

export interface EngineOptions {
  createContext: () => AudioContext;
  fetchBytes: (url: string) => Promise<ArrayBuffer>;
  /** Site base URL (Vite BASE_URL), joined with the manifest base and file path. */
  baseUrl: string;
  format: Format;
  settings: SoundSettings;
  random?: Random;
  debug?: boolean;
  log?: (message: string) => void;
  /** Runs `fn` after `ms` (the hidden-tab suspend); defaults to setTimeout. */
  schedule?: (fn: () => void, ms: number) => void;
  /** Lifecycle transitions (context state, tab, page) for the `?audiolog=1` log. */
  trace?: (from: string, to: string, reason: string) => void;
}

/** Live (not stopping) voices per bus; past it the lowest priority, oldest among equals, is stolen. */
export const BUS_CAP: Readonly<Record<Bus, number>> = { music: 8, ambience: 20, sfx: 28, ui: 8 };
/** Live (not stopping) voices in all (AUDIO_SPEC §9), on top of the bus caps. */
export const VOICE_CAP = 32;
/** Default PlayOptions.minGapMs for one-shots (AUDIO_SPEC §9): same-id starts closer than this collapse. */
export const DEFAULT_MIN_GAP_MS = 25;
/** Fade on a voice stolen by the limits (AUDIO_SPEC §9). */
const STEAL_FADE = 0.015;
const WORLD_UP: Readonly<Vec3> = Object.freeze({ x: 0, y: 1, z: 0 });

/** iOS Safari adds `interrupted` (calls, Siri, other apps taking the audio session). */
type ContextState = AudioContextState | 'interrupted';

export class AudioEngine implements VoiceHost {
  private ctx: AudioContext | null = null;
  private mixer: Mixer | null = null;
  private pool: NodePool | null = null;
  private entries = new Map<string, SoundEntry>();
  /** Decoded buffers per id, sparse by variant index. */
  private buffers = new Map<string, (AudioBuffer | undefined)[]>();
  /** Fetches and decodes keyed by `id#variant`. */
  private bytes = new Map<string, Promise<ArrayBuffer | null>>();
  private decoding = new Map<string, Promise<AudioBuffer | null>>();
  private failed = new Set<string>();
  private logged = new Set<string>();
  private lastVariant = new Map<string, number>();
  /** Context time and priority of each id's last one-shot start (minGap). */
  private lastStartAt = new Map<string, number>();
  private lastStartPriority = new Map<string, number>();
  private active: VoiceImpl[] = [];
  private pending: VoiceImpl[] = [];
  /** Waiting voices that already have a load → flush queued. */
  private watched = new WeakSet<VoiceImpl>();
  private manifest: Manifest | null = null;
  private settings: SoundSettings;
  private hidden = false;
  /** pagehide (back/forward cache) until pageshow. */
  private pageAway = false;
  /** resume() calls in flight. */
  private resuming = 0;
  /** Bumped on every hide/show, so a late hidden-tab suspend from an earlier hide does nothing. */
  private visibility = 0;
  private hrtfInUse = 0;
  private duckSerial = 0;
  /** Last listener position, forward and up, to skip unchanged frames. */
  private readonly listener = new Float64Array(9).fill(NaN);
  private listenerAt = -1;
  private readonly variants: number[] = [];
  private readonly random: Random;

  constructor(private readonly options: EngineOptions) {
    this.settings = { volumes: { ...options.settings.volumes }, muted: options.settings.muted };
    this.random = options.random ?? Math.random;
  }

  // ---- setup and lifecycle -----------------------------------------------------------------

  setManifest(manifest: Manifest): void {
    this.manifest = manifest;
    this.entries = new Map(manifest.sounds.map((s) => [s.id, s]));
    // Calls made before the manifest arrived: keep loops (and explicit waits), drop one-shots.
    for (const voice of this.pending) {
      const entry = this.entries.get(voice.id);
      if (!entry || entry.status === 'pending' || !(voice.options.waitForLoad ?? voice.options.loop ?? entry.loop)) voice.done = true;
      else voice.entry = entry;
    }
    this.pending = this.pending.filter((v) => !v.done);
    this.flushPending();
  }

  get ready(): boolean {
    return this.manifest !== null;
  }

  /** A context exists (a gesture happened); it may still be suspended or interrupted. */
  get unlocked(): boolean {
    return this.ctx !== null;
  }

  /** The context exists and is running. */
  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  entry(id: string): SoundEntry | undefined {
    return this.entries.get(id);
  }

  /** Creates or resumes the context. Call from every user gesture: cheap when already running. */
  unlock(): void {
    try {
      if (!this.ctx) this.build();
      this.resume();
      this.flushPending();
    } catch (error) {
      this.note('unlock', `audio: could not start (${String(error)})`);
    }
  }

  now(): number {
    return this.ctx?.currentTime ?? 0;
  }

  /**
   * Hidden tab: fade out over 50 ms, then suspend; visible again: resume and fade in over 150 ms
   * (AUDIO_SPEC §9). While the page is in the back/forward cache, pageShow does the waking.
   */
  setHidden(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.trace('tab', hidden ? 'hidden' : 'visible', 'visibilitychange');
    const token = ++this.visibility;
    if (!this.live()) return;
    if (hidden) {
      this.mixerCall((m) => m.hide());
      const schedule = this.options.schedule ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms));
      schedule(() => {
        if (token === this.visibility && this.hidden) this.suspend();
      }, HIDE_FADE * 1000);
    } else {
      this.wake();
    }
  }

  /**
   * `pagehide`: a page going into the back/forward cache is suspended; one being unloaded (leaving
   * for a game) closes its context. Nothing plays until `pageShow`.
   */
  pageHide(persisted: boolean): void {
    this.pageAway = true;
    this.trace('page', persisted ? 'cached' : 'unloaded', 'pagehide');
    if (persisted) this.suspend();
    else this.teardown();
  }

  /** `pageshow`: back from the back/forward cache, resume and bring the buses back up. */
  pageShow(persisted: boolean): void {
    this.pageAway = false;
    if (!persisted) return;
    this.trace('page', 'shown', 'pageshow');
    this.wake();
    this.restoreAll(0.2);
  }

  /** Resume and fade the master back in, unless the tab is hidden or the page is cached. */
  private wake(): void {
    if (this.hidden || this.pageAway || !this.live()) return;
    this.resume();
    this.mixerCall((m) => m.show(this.settings));
  }

  private build(): void {
    const ctx = this.options.createContext();
    try {
      this.mixer = new Mixer(ctx, this.settings);
      this.pool = new NodePool(ctx);
    } catch (error) {
      settle(() => ctx.close());
      throw error;
    }
    this.ctx = ctx;
    this.listener.fill(NaN);
    this.listenerAt = -1;
    ctx.addEventListener('statechange', this.onStateChange);
  }

  /** The browser suspended or interrupted the context while we want sound: try to resume (gestures retry). */
  private readonly onStateChange = (): void => {
    const state = this.ctx?.state as ContextState | undefined;
    this.trace('context', state ?? 'none', 'statechange');
    if (state === 'closed') this.teardown();
    else if (state && state !== 'running') this.resume();
  };

  private resume(): void {
    const ctx = this.ctx;
    const state = ctx?.state as ContextState | undefined;
    if (!ctx || this.hidden || this.pageAway || state === 'running' || state === 'closed') return;
    this.resuming++;
    settle(
      () => ctx.resume(),
      () => (this.resuming = Math.max(0, this.resuming - 1)),
    );
  }

  private suspend(): void {
    const ctx = this.ctx;
    if (ctx && ctx.state !== 'closed') settle(() => ctx.suspend());
  }

  /** Ends every voice, releases the graph and closes the context. Buffers stay (they outlive contexts). */
  private teardown(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    for (const voice of this.active.splice(0)) voice.finish();
    for (const voice of this.pending.splice(0)) voice.finish();
    this.mixer?.disconnect();
    this.ctx = null;
    this.mixer = null;
    this.pool = null;
    this.resuming = 0;
    this.hrtfInUse = 0;
    // Start times are on this context's clock; a new context starts again from 0.
    this.lastStartAt.clear();
    this.lastStartPriority.clear();
    try {
      ctx.removeEventListener('statechange', this.onStateChange);
    } catch {
      // Ignore.
    }
    if (ctx.state !== 'closed') settle(() => ctx.close());
  }

  /** The context while it can take calls (not closed). */
  private live(): AudioContext | null {
    const ctx = this.ctx;
    return ctx && ctx.state !== 'closed' ? ctx : null;
  }

  /** True when a sound started now is heard now (not queued for when the context wakes). */
  private audible(ctx: AudioContext): boolean {
    if (this.hidden || this.pageAway) return false;
    return ctx.state === 'running' || (ctx.state === 'suspended' && this.resuming > 0);
  }

  // ---- settings ----------------------------------------------------------------------------

  setVolume(key: VolumeKey, value: number): void {
    this.settings.volumes[key] = Math.min(1, Math.max(0, value));
    this.applyVolumes();
  }

  setMuted(muted: boolean): void {
    this.settings.muted = muted;
    this.applyVolumes();
  }

  get muted(): boolean {
    return this.settings.muted;
  }

  volume(key: VolumeKey): number {
    return this.settings.volumes[key];
  }

  private applyVolumes(): void {
    this.mixerCall((m) => m.applyVolumes(this.settings));
  }

  /** Runs a mixer change on a live context; mixer changes are cosmetic and never throw out. */
  private mixerCall(change: (mixer: Mixer) => void): void {
    if (!this.live() || !this.mixer) return;
    try {
      change(this.mixer);
    } catch {
      // Cosmetic.
    }
  }

  private trace(from: string, to: string, reason: string): void {
    this.options.trace?.(from, to, reason);
  }

  // ---- loading -----------------------------------------------------------------------------

  /** Fetches (and once unlocked, decodes) every sound in a scope. Resolves when done; never rejects. */
  loadScope(scope: string): Promise<void> {
    if (!this.manifest) return Promise.resolve();
    // Music with several takes loads only the take the director plays (decoded music is large).
    const ids = this.manifest.sounds.filter((s) => s.scope === scope && !(s.bus === 'music' && s.variants > 1)).map((s) => s.id);
    return Promise.all(ids.map((id) => this.load(id))).then(() => undefined);
  }

  /** Drops decoded buffers of a scope that no live voice is using. */
  unloadScope(scope: string): void {
    if (!this.manifest) return;
    const busy = new Set([...this.active, ...this.pending].map((v) => v.id));
    for (const s of this.manifest.sounds) {
      if (s.scope !== scope || busy.has(s.id)) continue;
      this.buffers.delete(s.id);
      for (const key of [...this.decoding.keys()]) if (key.startsWith(s.id + '#')) this.decoding.delete(key);
    }
  }

  /** True when the variant (or, without one, any variant) is decoded. */
  isLoaded(id: string, variant?: number): boolean {
    const list = this.buffers.get(id);
    if (!list) return false;
    return variant === undefined ? list.some(Boolean) : !!list[variant];
  }

  /** Fetches (and once unlocked, decodes) one variant, or every variant. Never rejects. */
  load(id: string, variant?: number): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry || entry.status === 'pending' || this.failed.has(id)) return Promise.resolve();
    const files = variantFiles(entry, this.options.format);
    const indices = variant === undefined ? files.map((_, i) => i) : [Math.min(files.length - 1, Math.max(0, variant))];
    return Promise.all(indices.map((i) => this.loadOne(id, i, files[i]!))).then(() => undefined);
  }

  private loadOne(id: string, index: number, file: string): Promise<void> {
    if (this.buffers.get(id)?.[index]) return Promise.resolve();
    const key = `${id}#${index}`;
    let bytes = this.bytes.get(key);
    if (!bytes) {
      const base = this.options.baseUrl + (this.manifest?.base ?? '');
      bytes = this.options.fetchBytes(base + file).catch((error) => {
        this.failed.add(id);
        this.note(id, `audio: ${id} failed to load (${String(error)})`);
        return null;
      });
      this.bytes.set(key, bytes);
    }
    const ctx = this.live();
    if (!ctx) return bytes.then(() => undefined);
    let job = this.decoding.get(key);
    if (!job) {
      job = bytes
        // decodeAudioData detaches its input: decode a copy so the bytes survive an unload.
        .then((data) => (data ? decode(ctx, data.slice(0)) : null))
        .then((buffer) => {
          if (buffer) {
            const list = this.buffers.get(id) ?? [];
            list[index] = buffer;
            this.buffers.set(id, list);
          }
          return buffer;
        })
        .catch((error) => {
          this.failed.add(id);
          this.note(id, `audio: ${id} failed to decode (${String(error)})`);
          return null;
        });
      this.decoding.set(key, job);
    }
    return job.then(() => undefined);
  }

  // ---- playing -----------------------------------------------------------------------------

  /**
   * Plays a sound. Returns a voice handle (possibly waiting for load) or null when the sound is
   * unknown, dropped by voice limits, or a one-shot that cannot be heard now.
   */
  play(id: string, options: PlayOptions = {}): Voice | null {
    try {
      const { position, ...rest } = options;
      if (!this.manifest) {
        // Unknown yet whether this is a loop: hold it; setManifest drops it if it is a one-shot.
        const voice = new VoiceImpl(id, placeholderEntry(id), rest, position, this);
        this.pending.push(voice);
        return voice;
      }
      const entry = this.entries.get(id);
      if (!entry) {
        this.note(id, `audio: unknown sound id "${id}"`);
        return null;
      }
      if (entry.status === 'pending') return null;
      const waits = options.waitForLoad ?? options.loop ?? entry.loop;
      const ctx = this.live();
      if (ctx && this.isLoaded(id, options.variant)) {
        // A one-shot while the context sleeps would play late, all at once, when it wakes.
        if (!waits && !this.audible(ctx)) return null;
        const voice = new VoiceImpl(id, entry, rest, position, this);
        return this.start(voice) ? voice : null;
      }
      if (waits) {
        const voice = new VoiceImpl(id, entry, rest, position, this);
        this.pending.push(voice);
        this.watch(voice);
        return voice;
      }
      void this.load(id, options.variant);
      return null;
    } catch (error) {
      this.note('play:' + id, `audio: play ${id} failed (${String(error)})`);
      return null;
    }
  }

  /**
   * Ducks a bus (AUDIO_SPEC §3, §9). Two forms:
   * - `duck(key, { bus, db, attack, hold, release })`: keyed; the same key re-ducks in place and
   *   `unduck(key)` ends it. Without `hold` it lasts until unducked.
   * - `duck(bus, db, hold, attack, release)`: an anonymous duck with a hold (defaults 250 ms hold,
   *   30 ms attack, 300 ms release).
   * Ducks never multiply or cut each other short: the deepest in force wins and the bus comes
   * fully back only after the last hold ends. The ui bus is never ducked.
   */
  duck(key: string, options: DuckOptions): void;
  duck(bus: Bus, db: number, hold?: number, attack?: number, release?: number): void;
  duck(target: string, dbOrOptions: number | DuckOptions, hold = DUCK_HOLD, attack = DUCK_ATTACK, release = DUCK_RELEASE): void {
    if (typeof dbOrOptions === 'object') this.mixerCall((m) => m.duck(target, dbOrOptions));
    else this.mixerCall((m) => m.duck(`duck#${++this.duckSerial}`, { bus: target as Bus, db: dbOrOptions, hold, attack, release }));
  }

  /** The keyed form of `duck` under the name the director's MusicPort uses. */
  duckKeyed(key: string, options: DuckOptions): void {
    this.mixerCall((m) => m.duck(key, options));
  }

  /** Ends a keyed duck, releasing over `release` seconds (default: the duck's own). */
  unduck(key: string, release?: number): void {
    this.mixerCall((m) => m.unduck(key, release));
  }

  /**
   * Fades every bus to silence (leaving for a game). Buses in `keep` stay up, so the portal whoosh
   * that plays as the wipe comes down is heard whole.
   */
  fadeAll(seconds: number, keep: readonly Bus[] = []): void {
    this.mixerCall((m) => m.fadeAll(seconds, keep));
  }

  /** Undo fadeAll (a launch that failed, or a bfcache return). */
  restoreAll(seconds = 0.3): void {
    this.mixerCall((m) => m.restoreAll(this.settings, seconds));
  }

  /**
   * Moves the listener. Call every frame: the AudioParams glide over SPATIAL_RAMP (no zipper),
   * unchanged frames are skipped, and older browsers get setPosition/setOrientation.
   */
  setListener(position: Vec3, forward: Vec3, up: Vec3 = WORLD_UP): void {
    const ctx = this.live();
    if (!ctx || (forward.x === 0 && forward.y === 0 && forward.z === 0)) return;
    const s = this.listener;
    if (
      s[0] === position.x && s[1] === position.y && s[2] === position.z &&
      s[3] === forward.x && s[4] === forward.y && s[5] === forward.z &&
      s[6] === up.x && s[7] === up.y && s[8] === up.z
    ) return;
    s[0] = position.x; s[1] = position.y; s[2] = position.z;
    s[3] = forward.x; s[4] = forward.y; s[5] = forward.z;
    s[6] = up.x; s[7] = up.y; s[8] = up.z;
    try {
      const l = ctx.listener;
      if (l.positionX) {
        const t = ctx.currentTime;
        const last = this.listenerAt;
        this.listenerAt = t;
        glide(l.positionX, position.x, t, last);
        glide(l.positionY, position.y, t, last);
        glide(l.positionZ, position.z, t, last);
        glide(l.forwardX, forward.x, t, last);
        glide(l.forwardY, forward.y, t, last);
        glide(l.forwardZ, forward.z, t, last);
        glide(l.upX, up.x, t, last);
        glide(l.upY, up.y, t, last);
        glide(l.upZ, up.z, t, last);
      } else {
        const legacy = l as unknown as {
          setPosition(x: number, y: number, z: number): void;
          setOrientation(fx: number, fy: number, fz: number, ux: number, uy: number, uz: number): void;
        };
        legacy.setPosition(position.x, position.y, position.z);
        legacy.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
      }
    } catch {
      // Cosmetic.
    }
    for (const v of this.active) if (v.edged) v.setEdge(this.edgeOf(v));
  }

  /** Number of live (started, not ended) voices, optionally for one id. For tests and the debug overlay. */
  activeCount(id?: string): number {
    let n = 0;
    for (const v of this.active) if (!v.done && (id === undefined || v.id === id)) n++;
    return n;
  }

  // ---- VoiceHost ---------------------------------------------------------------------------

  release(voice: VoiceImpl): void {
    if (!removeFrom(this.active, voice)) removeFrom(this.pending, voice);
  }

  moved(voice: VoiceImpl): void {
    if (voice.edged) voice.setEdge(this.edgeOf(voice));
  }

  recycle(voice: VoiceImpl): void {
    if (voice.hrtf) {
      voice.hrtf = false;
      this.hrtfInUse--;
    }
    this.pool?.take(voice);
  }

  // ---- internals ---------------------------------------------------------------------------

  /** Queues one flush for when a waiting voice's buffer has loaded. */
  private watch(voice: VoiceImpl): void {
    if (this.watched.has(voice)) return;
    this.watched.add(voice);
    void this.load(voice.id, voice.options.variant).then(() => {
      this.watched.delete(voice);
      this.flushPending();
    });
  }

  private flushPending(): void {
    // Without a context or a manifest yet, waiting voices keep waiting.
    if (!this.live() || !this.manifest) return;
    const waiting = this.pending;
    this.pending = [];
    for (const voice of waiting) {
      if (voice.done) continue;
      if (this.isLoaded(voice.id, voice.options.variant)) {
        if (!this.start(voice)) voice.done = true;
      } else if (!this.failed.has(voice.id)) {
        this.pending.push(voice);
        this.watch(voice);
      } else {
        voice.done = true;
      }
    }
  }

  private start(voice: VoiceImpl): boolean {
    const ctx = this.live();
    const mixer = this.mixer;
    const pool = this.pool;
    const list = this.buffers.get(voice.id);
    if (!ctx || !mixer || !pool || !list) return false;
    const entry = voice.entry;
    const o = voice.options;
    const index = this.pickVariant(voice.id, list, o.variant);
    if (index < 0) return false;
    const loop = o.loop ?? entry.loop;
    const now = ctx.currentTime;
    if (!this.admit(voice, loop, now)) return false;
    this.lastVariant.set(voice.id, index);
    const buffer = list[index]!;
    try {
      voice.loop = loop;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = loop;
      // Music loops are whole bars: loop on the bar grid, not the buffer end (AAC adds padding).
      const grid = loop ? loopSeconds(entry) : null;
      if (grid && Math.abs(grid - buffer.duration) < 0.25) {
        source.loopStart = 0;
        source.loopEnd = Math.min(grid, buffer.duration);
      }
      // Variation (AUDIO_SPEC §4): pitch and gain jitter on everything but music; no gain jitter on loops.
      const music = entry.bus === 'music';
      const rate = o.rate ?? (music ? 1 : jitterRate(entry.pitchJitter, this.random));
      source.playbackRate.value = rate;
      const baseDb = entry.gainDb + (o.gainDb ?? 0);
      voice.base = !music && !loop && entry.pitchJitter > 0 ? jitterGain(baseDb, GAIN_JITTER_DB, this.random) : dbToGain(baseDb);
      voice.source = source;
      const fade = (voice.fade = pool.gain());
      const gain = (voice.gain = pool.gain());
      const at = Math.max(now, o.at ?? now);
      if (o.fadeIn && o.fadeIn > 0) {
        fade.gain.setValueAtTime(0, at);
        fade.gain.linearRampToValueAtTime(1, at + o.fadeIn);
      }
      if (o.lowpass !== undefined) {
        const filter = (voice.filter = pool.filter());
        filter.type = 'lowpass';
        filter.Q.value = 0.7;
        filter.frequency.value = voice.cutoff;
        source.connect(filter);
        filter.connect(fade);
      } else {
        source.connect(fade);
      }
      fade.connect(gain);
      let out: AudioNode = gain;
      if (voice.positioned && entry.spatial === '3d') {
        const panner = (voice.panner = pool.panner());
        if (voice.priority >= HRTF_PRIORITY && this.hrtfInUse < HRTF_CAP) {
          voice.hrtf = true;
          this.hrtfInUse++;
        }
        setupPanner(panner, entry.distance ?? DEFAULT_DISTANCE, voice.hrtf, voice.px, voice.py, voice.pz);
        gain.connect(panner);
        out = panner;
        voice.edged = loop;
        if (loop) voice.edge = this.edgeOf(voice);
      }
      gain.gain.value = voice.base * voice.level * voice.edge;
      out.connect(mixer.input(entry.bus, entry.group === 'stinger'));
      source.onended = () => voice.finish();
      source.start(at, Math.max(0, o.offset ?? 0) % Math.max(0.001, buffer.duration));
      voice.startedAt = at;
      voice.duration = buffer.duration / rate;
    } catch (error) {
      voice.finish();
      this.note('start:' + voice.id, `audio: ${voice.id} could not start (${String(error)})`);
      return false;
    }
    this.active.push(voice);
    if (!loop) {
      this.lastStartAt.set(voice.id, now);
      this.lastStartPriority.set(voice.id, voice.priority);
    }
    return true;
  }

  /** Edge fade for a positioned voice from the listener's last position (1 before the first). */
  private edgeOf(voice: VoiceImpl): number {
    const s = this.listener;
    if (Number.isNaN(s[0])) return 1;
    const dx = voice.px - s[0]!;
    const dy = voice.py - s[1]!;
    const dz = voice.pz - s[2]!;
    return edgeGain(Math.sqrt(dx * dx + dy * dy + dz * dz), voice.entry.distance ?? DEFAULT_DISTANCE);
  }

  /** The requested variant if decoded, else a decoded one other than the last played (-1: none). */
  private pickVariant(id: string, list: readonly (AudioBuffer | undefined)[], requested: number | undefined): number {
    if (requested !== undefined) return list[requested] ? requested : -1;
    const loaded = this.variants;
    loaded.length = 0;
    for (let i = 0; i < list.length; i++) if (list[i]) loaded.push(i);
    if (loaded.length === 0) return -1;
    return loaded[nextVariant(loaded.length, loaded.indexOf(this.lastVariant.get(id) ?? -1), this.random)]!;
  }

  /**
   * Voice limits (AUDIO_SPEC §4, §9). One-shots of an id restarted within its minGapMs at no higher
   * priority are dropped. Then the caps, in order: per sound (maxInstances), per bus (BUS_CAP), in
   * all (VOICE_CAP). At a full cap the weakest voice under it (lowest priority, then oldest) is the
   * victim; one victim frees a slot under every cap it counts toward. The victim is stopped only
   * once the new voice is accepted: it is refused when the victim has a higher priority, or the
   * same priority and both are loops (a running loop is not swapped for its equal). Stopping
   * voices do not count.
   */
  private admit(voice: VoiceImpl, loop: boolean, now: number): boolean {
    const entry = voice.entry;
    const priority = voice.priority;
    if (!loop) {
      const gap = (voice.options.minGapMs ?? entry.minGapMs ?? DEFAULT_MIN_GAP_MS) / 1000;
      const last = this.lastStartAt.get(entry.id);
      if (last !== undefined && now - last < gap && priority <= (this.lastStartPriority.get(entry.id) ?? 0)) return false;
    }
    let all = 0;
    let onBus = 0;
    let same = 0;
    let allVictim: VoiceImpl | null = null;
    let busVictim: VoiceImpl | null = null;
    let sameVictim: VoiceImpl | null = null;
    for (const v of this.active) {
      if (v.done || v.stopAt !== null) continue;
      all++;
      if (!allVictim || weaker(v, allVictim)) allVictim = v;
      if (v.entry.bus !== entry.bus) continue;
      onBus++;
      if (!busVictim || weaker(v, busVictim)) busVictim = v;
      if (v.id !== entry.id) continue;
      same++;
      if (!sameVictim || weaker(v, sameVictim)) sameVictim = v;
    }
    const victim =
      same >= entry.maxInstances ? sameVictim : onBus >= BUS_CAP[entry.bus] ? busVictim : all >= VOICE_CAP ? allVictim : null;
    if (!victim) return true;
    if (victim.priority > priority || (victim.priority === priority && loop && victim.loop)) return false;
    victim.stop(STEAL_FADE);
    return true;
  }

  private note(key: string, message: string): void {
    if (!this.options.debug || this.logged.has(key)) return;
    this.logged.add(key);
    (this.options.log ?? console.warn)(message);
  }
}

/** Loop length from tempo metadata (bars × beats per bar × 60 / bpm), or null. */
export function loopSeconds(entry: SoundEntry): number | null {
  const m = entry.music;
  if (!m?.bpm || !m.bars) return null;
  return (Math.round(m.bars) * (m.beatsPerBar || 4) * 60) / m.bpm;
}

function weaker(a: VoiceImpl, b: VoiceImpl): boolean {
  return a.priority < b.priority || (a.priority === b.priority && a.startedAt < b.startedAt);
}

function removeFrom(list: VoiceImpl[], voice: VoiceImpl): boolean {
  const i = list.indexOf(voice);
  if (i < 0) return false;
  list[i] = list[list.length - 1]!;
  list.pop();
  return true;
}

/** decodeAudioData as a promise; old Safari only has the callback form. */
function decode(ctx: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const result = ctx.decodeAudioData(data, resolve, reject) as Promise<AudioBuffer> | undefined;
    result?.then(resolve, reject);
  });
}

/** Runs a context call that may return a promise, may return nothing (old Safari) or may throw. */
function settle(call: () => Promise<unknown> | undefined, done: () => void = () => undefined): void {
  try {
    const result = call();
    if (result && typeof result.then === 'function') {
      result.then(done, done);
      return;
    }
  } catch {
    // A closed or broken context: nothing to do.
  }
  done();
}

function placeholderEntry(id: string): SoundEntry {
  return { id, bus: 'sfx', group: 'pending', files: [], variants: 1, loop: true, priority: 0, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'boot', status: 'synth' };
}
