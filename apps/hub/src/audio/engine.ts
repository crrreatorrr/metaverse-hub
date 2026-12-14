/**
 * The hub's audio engine (AUDIO_SPEC §3–§4): one AudioContext, buses with user volumes, a master
 * limiter, decode-once buffers by scope, voice limits with stealing, variation, 3D panners and
 * ducking. Nothing here throws into callers; a missing sound is a silent no-op (logged once in debug).
 *
 * The context is created on the first user gesture (`unlock`), so the page never logs an autoplay
 * warning. Sounds asked for before then (loops) wait and start once unlocked and loaded.
 */
import { type Bus, BUSES, type Format, type Manifest, type SoundEntry, variantFiles } from './manifest';
import { type SoundSettings, type VolumeKey, sliderGain } from './settings';
import { type Random, dbToGain, jitterGain, jitterRate, nextVariant } from './variation';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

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
}

export interface PlayOptions {
  /** World position for positional sounds; omit for 2D. */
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

interface BusNodes {
  input: AudioNode;
  duck: GainNode;
  volume: GainNode;
  filter?: BiquadFilterNode;
}

const BUS_CAP: Record<Bus, number> = { music: 8, ambience: 20, sfx: 28, ui: 8 };
const DEFAULT_SPATIAL = { refDistance: 2, maxDistance: 60, rolloff: 1 };

class VoiceImpl implements Voice {
  done = false;
  startedAt = -1;
  duration = 0;
  source: AudioBufferSourceNode | null = null;
  gain: GainNode | null = null;
  panner: PannerNode | null = null;
  filter: BiquadFilterNode | null = null;
  cutoff: number;
  level = 1;
  position: Vec3 | undefined;
  stopAt: number | null = null;

  constructor(
    readonly id: string,
    readonly entry: SoundEntry,
    readonly options: PlayOptions,
    private readonly engine: AudioEngine,
  ) {
    this.position = options.position;
    this.cutoff = options.lowpass ?? 20000;
  }

  get priority(): number {
    return this.options.priority ?? this.entry.priority;
  }

  stop(fade = 0, at?: number): void {
    if (this.done) return;
    if (!this.source || !this.gain) {
      this.finish();
      return;
    }
    const ctx = this.source.context;
    const when = Math.max(ctx.currentTime, at ?? ctx.currentTime);
    try {
      const g = this.gain.gain;
      if (fade > 0) {
        g.cancelScheduledValues(when);
        g.setValueAtTime(g.value, when);
        g.linearRampToValueAtTime(0, when + fade);
        this.source.stop(when + fade + 0.02);
      } else {
        this.source.stop(when);
      }
      this.stopAt = when + fade;
    } catch {
      this.finish();
    }
  }

  setGain(gain: number, ramp = 0.05): void {
    this.level = gain;
    if (!this.gain) return;
    try {
      const ctx = this.gain.context;
      const g = this.gain.gain;
      const target = gain * this.engine.baseGain(this.entry, this.options);
      g.cancelScheduledValues(ctx.currentTime);
      g.setValueAtTime(g.value, ctx.currentTime);
      g.linearRampToValueAtTime(target, ctx.currentTime + Math.max(0.005, ramp));
    } catch {
      // A closed context ignores gain changes.
    }
  }

  setPosition(position: Vec3): void {
    this.position = position;
    if (this.panner) setPannerPosition(this.panner, position);
  }

  setLowpass(hz: number, ramp = 0.4): void {
    this.cutoff = Math.min(20000, Math.max(80, hz));
    if (!this.filter) return;
    try {
      const f = this.filter.frequency;
      f.cancelScheduledValues(this.filter.context.currentTime);
      f.setTargetAtTime(this.cutoff, this.filter.context.currentTime, Math.max(0.01, ramp / 3));
    } catch {
      // Cosmetic.
    }
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    try {
      this.source?.disconnect();
      this.gain?.disconnect();
      this.panner?.disconnect();
      this.filter?.disconnect();
    } catch {
      // Already disconnected.
    }
    this.engine.release(this);
  }
}

function setPannerPosition(panner: PannerNode, p: Vec3): void {
  if (panner.positionX) {
    panner.positionX.value = p.x;
    panner.positionY.value = p.y;
    panner.positionZ.value = p.z;
  } else {
    (panner as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(p.x, p.y, p.z);
  }
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buses = new Map<Bus, BusNodes>();
  private entries = new Map<string, SoundEntry>();
  /** Decoded buffers per id, sparse by variant index. */
  private buffers = new Map<string, (AudioBuffer | undefined)[]>();
  /** Fetches and decodes keyed by `id#variant`. */
  private bytes = new Map<string, Promise<ArrayBuffer | null>>();
  private decoding = new Map<string, Promise<AudioBuffer | null>>();
  private failed = new Set<string>();
  private logged = new Set<string>();
  private lastVariant = new Map<string, number>();
  private active: VoiceImpl[] = [];
  private pending: VoiceImpl[] = [];
  private manifest: Manifest | null = null;
  private settings: SoundSettings;
  private hidden = false;
  private readonly random: Random;

  constructor(private readonly options: EngineOptions) {
    this.settings = { volumes: { ...options.settings.volumes }, muted: options.settings.muted };
    this.random = options.random ?? Math.random;
  }

  // ---- setup -------------------------------------------------------------------------------

  setManifest(manifest: Manifest): void {
    this.manifest = manifest;
    this.entries = new Map(manifest.sounds.map((s) => [s.id, s]));
    // Calls made before the manifest arrived: keep loops (and explicit waits), drop one-shots.
    for (const voice of this.pending) {
      const entry = this.entries.get(voice.id);
      if (!entry || entry.status === 'pending' || !(voice.options.waitForLoad ?? voice.options.loop ?? entry.loop)) voice.done = true;
    }
    this.pending = this.pending.filter((v) => !v.done);
    this.flushPending();
  }

  get ready(): boolean {
    return this.manifest !== null;
  }

  get unlocked(): boolean {
    return this.ctx !== null;
  }

  entry(id: string): SoundEntry | undefined {
    return this.entries.get(id);
  }

  /** Creates or resumes the context. Call from a user gesture handler. Safe to call often. */
  unlock(): void {
    try {
      if (!this.ctx) this.build();
      if (this.ctx && this.ctx.state !== 'running' && !this.hidden) void this.ctx.resume().catch(() => undefined);
      this.flushPending();
    } catch (error) {
      this.note('unlock', `audio: could not start (${String(error)})`);
    }
  }

  now(): number {
    return this.ctx?.currentTime ?? 0;
  }

  private build(): void {
    const ctx = this.options.createContext();
    this.ctx = ctx;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    limiter.connect(ctx.destination);
    const master = ctx.createGain();
    master.connect(limiter);
    this.master = master;
    for (const bus of BUSES) {
      const volume = ctx.createGain();
      volume.connect(master);
      const duck = ctx.createGain();
      duck.connect(volume);
      let input: AudioNode = duck;
      let filter: BiquadFilterNode | undefined;
      if (bus === 'music') {
        filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 20000;
        filter.Q.value = 0.7;
        filter.connect(duck);
        input = filter;
      }
      this.buses.set(bus, { input, duck, volume, filter });
    }
    this.applyVolumes();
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
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t = ctx.currentTime;
    const masterGain = this.settings.muted ? 0 : sliderGain(this.settings.volumes.master);
    this.master.gain.setTargetAtTime(masterGain, t, 0.03);
    for (const [bus, nodes] of this.buses) nodes.volume.gain.setTargetAtTime(sliderGain(this.settings.volumes[bus]), t, 0.03);
  }

  /** Hidden tab: suspend the context; visible again: resume (AUDIO_SPEC §4). */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      if (hidden) void ctx.suspend().catch(() => undefined);
      else void ctx.resume().catch(() => undefined);
    } catch {
      // Older browsers without suspend/resume promises.
    }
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
    const ctx = this.ctx;
    if (!ctx) return bytes.then(() => undefined);
    let job = this.decoding.get(key);
    if (!job) {
      job = bytes
        .then((data) => (data ? ctx.decodeAudioData(data.slice(0)) : null))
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
   * unknown, dropped by voice limits, or a one-shot that is not ready.
   */
  play(id: string, options: PlayOptions = {}): Voice | null {
    try {
      if (!this.manifest) {
        // Unknown yet whether this is a loop: hold it; setManifest drops it if it is a one-shot.
        const voice = new VoiceImpl(id, placeholderEntry(id), options, this);
        this.pending.push(voice);
        return voice;
      }
      const entry = this.entries.get(id);
      if (!entry) {
        this.note(id, `audio: unknown sound id "${id}"`);
        return null;
      }
      if (entry.status === 'pending') return null;
      const loop = options.loop ?? entry.loop;
      const voice = new VoiceImpl(id, entry, options, this);
      if (this.ctx && this.isLoaded(id, options.variant) && this.ctx.state !== 'closed') {
        return this.start(voice) ? voice : null;
      }
      if (options.waitForLoad ?? loop) {
        this.pending.push(voice);
        void this.load(id, options.variant).then(() => this.flushPending());
        return voice;
      }
      void this.load(id, options.variant);
      return null;
    } catch (error) {
      this.note('play:' + id, `audio: play ${id} failed (${String(error)})`);
      return null;
    }
  }

  /** Ducks a bus by `db` for `hold` seconds (AUDIO_SPEC §3: 30 ms attack, 300 ms release). */
  duck(bus: Bus, db: number, hold = 0.25, attack = 0.03, release = 0.3): void {
    const nodes = this.buses.get(bus);
    const ctx = this.ctx;
    if (!nodes || !ctx) return;
    try {
      const g = nodes.duck.gain;
      const t = ctx.currentTime;
      const target = Math.min(g.value, dbToGain(-Math.abs(db)));
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(target, t + attack);
      g.setValueAtTime(target, t + attack + hold);
      g.linearRampToValueAtTime(1, t + attack + hold + release);
    } catch {
      // Ignore: ducking is cosmetic.
    }
  }

  /** Music low-pass (portal focus); 20000 = open. */
  setMusicLowpass(hz: number, ramp = 0.4): void {
    const filter = this.buses.get('music')?.filter;
    const ctx = this.ctx;
    if (!filter || !ctx) return;
    try {
      filter.frequency.cancelScheduledValues(ctx.currentTime);
      filter.frequency.setTargetAtTime(Math.min(20000, Math.max(80, hz)), ctx.currentTime, ramp / 3);
    } catch {
      // Cosmetic.
    }
  }

  /**
   * Fades every bus to silence (leaving for a game). Buses in `keep` stay up, so the portal whoosh
   * that plays as the wipe comes down is heard whole.
   */
  fadeAll(seconds: number, keep: readonly Bus[] = []): void {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      for (const [bus, nodes] of this.buses) {
        if (keep.includes(bus)) continue;
        const g = nodes.volume.gain;
        g.cancelScheduledValues(t);
        g.setValueAtTime(g.value, t);
        g.linearRampToValueAtTime(0, t + seconds);
      }
    } catch {
      // Cosmetic.
    }
  }

  /** Undo fadeAll (a launch that failed, or a bfcache return). */
  restoreAll(seconds = 0.3): void {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      for (const [bus, nodes] of this.buses) {
        nodes.volume.gain.cancelScheduledValues(t);
        nodes.volume.gain.setTargetAtTime(sliderGain(this.settings.volumes[bus]), t, seconds / 3);
      }
    } catch {
      // Cosmetic.
    }
  }

  setListener(position: Vec3, forward: Vec3, up: Vec3 = { x: 0, y: 1, z: 0 }): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const l = ctx.listener;
    try {
      if (l.positionX) {
        l.positionX.value = position.x;
        l.positionY.value = position.y;
        l.positionZ.value = position.z;
        l.forwardX.value = forward.x;
        l.forwardY.value = forward.y;
        l.forwardZ.value = forward.z;
        l.upX.value = up.x;
        l.upY.value = up.y;
        l.upZ.value = up.z;
      } else {
        const legacy = l as unknown as {
          setPosition(x: number, y: number, z: number): void;
          setOrientation(a: number, b: number, c: number, d: number, e: number, f: number): void;
        };
        legacy.setPosition(position.x, position.y, position.z);
        legacy.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
      }
    } catch {
      // Cosmetic.
    }
  }

  /** Number of live (started) voices, optionally for one id. For tests and the debug overlay. */
  activeCount(id?: string): number {
    return this.active.filter((v) => !v.done && (id === undefined || v.id === id)).length;
  }

  stopAll(fade = 0.2): void {
    for (const v of [...this.active, ...this.pending]) v.stop(fade);
  }

  // ---- internals ---------------------------------------------------------------------------

  /** Manifest gain plus per-play gain, as linear (without jitter). */
  baseGain(entry: SoundEntry, options: PlayOptions): number {
    return dbToGain(entry.gainDb + (options.gainDb ?? 0));
  }

  release(voice: VoiceImpl): void {
    this.active = this.active.filter((v) => v !== voice);
    this.pending = this.pending.filter((v) => v !== voice);
  }

  private flushPending(): void {
    if (!this.ctx || !this.manifest) {
      // Without a manifest yet, keep placeholders; once it arrives, rebind them.
      return;
    }
    const waiting = this.pending;
    this.pending = [];
    for (const voice of waiting) {
      if (voice.done) continue;
      const entry = this.entries.get(voice.id);
      if (!entry) {
        voice.done = true;
        continue;
      }
      const bound = voice.entry === entry ? voice : rebind(voice, entry, this);
      if (this.isLoaded(voice.id, voice.options.variant)) {
        if (!this.start(bound)) bound.done = true;
      } else if (!this.failed.has(voice.id)) {
        this.pending.push(bound);
        void this.load(voice.id, voice.options.variant).then(() => this.flushPending());
      } else {
        bound.done = true;
      }
    }
  }

  private start(voice: VoiceImpl): boolean {
    const ctx = this.ctx!;
    const entry = voice.entry;
    const list = this.buffers.get(voice.id);
    const o = voice.options;
    const loaded = list ? list.map((b, i) => (b ? i : -1)).filter((i) => i >= 0) : [];
    if (loaded.length === 0 || (o.variant !== undefined && !list![o.variant])) return false;
    if (!this.makeRoom(entry, voice.priority)) return false;
    let index: number;
    if (o.variant !== undefined) index = o.variant;
    else {
      const last = loaded.indexOf(this.lastVariant.get(voice.id) ?? -1);
      index = loaded[nextVariant(loaded.length, last, this.random)]!;
    }
    this.lastVariant.set(voice.id, index);
    const buffer = list![index]!;
    const loop = o.loop ?? entry.loop;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    // Music loops are whole bars: loop on the bar grid, not the buffer end (AAC adds padding).
    const grid = loop ? loopSeconds(entry) : null;
    if (grid && Math.abs(grid - buffer.duration) < 0.25) {
      source.loopStart = 0;
      source.loopEnd = Math.min(grid, buffer.duration);
    }
    const rate = o.rate ?? jitterRate(entry.pitchJitter, this.random);
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    const jittered = entry.bus === 'music' || loop ? this.baseGain(entry, o) : jitterGain(entry.gainDb + (o.gainDb ?? 0), entry.pitchJitter > 0 ? 1.5 : 0, this.random);
    const target = jittered * voice.level;
    const at = Math.max(ctx.currentTime, o.at ?? ctx.currentTime);
    if (o.fadeIn && o.fadeIn > 0) {
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(target, at + o.fadeIn);
    } else {
      gain.gain.value = target;
    }
    let out: AudioNode = gain;
    if (o.lowpass !== undefined) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = voice.cutoff;
      filter.Q.value = 0.7;
      source.connect(filter);
      filter.connect(gain);
      voice.filter = filter;
    } else {
      source.connect(gain);
    }
    const position = voice.position;
    if (position && (entry.positional ?? true)) {
      const panner = ctx.createPanner();
      const sp = entry.spatial ?? DEFAULT_SPATIAL;
      panner.panningModel = voice.priority >= 60 ? 'HRTF' : 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = sp.refDistance;
      panner.maxDistance = sp.maxDistance;
      panner.rolloffFactor = sp.rolloff;
      setPannerPosition(panner, position);
      gain.connect(panner);
      out = panner;
      voice.panner = panner;
    }
    // Stingers skip the bus duck (and filter): they are what the rest of the music ducks under.
    const nodes = this.buses.get(entry.bus)!;
    out.connect(entry.group === 'stinger' ? nodes.volume : nodes.input);
    source.onended = () => voice.finish();
    source.start(at, Math.max(0, o.offset ?? 0) % Math.max(0.001, buffer.duration));
    voice.source = source;
    voice.gain = gain;
    voice.startedAt = at;
    voice.duration = buffer.duration / rate;
    this.active.push(voice);
    return true;
  }

  /** Voice limits: per-sound cap steals that sound's oldest; per-bus cap steals the lowest priority. */
  private makeRoom(entry: SoundEntry, priority: number): boolean {
    this.active = this.active.filter((v) => !v.done && !(v.stopAt !== null && v.stopAt <= this.now()));
    const same = this.active.filter((v) => v.id === entry.id);
    if (same.length >= entry.maxInstances) same[0]!.stop(0.02);
    const onBus = this.active.filter((v) => v.entry.bus === entry.bus && !v.done && v.stopAt === null);
    if (onBus.length >= BUS_CAP[entry.bus]) {
      const victim = [...onBus].sort((a, b) => a.priority - b.priority || a.startedAt - b.startedAt)[0]!;
      if (victim.priority > priority) return false;
      victim.stop(0.03);
    }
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
  if (!entry.bpm || !entry.bars) return null;
  return (Math.round(entry.bars) * (entry.beats_per_bar ?? 4) * 60) / entry.bpm;
}

function placeholderEntry(id: string): SoundEntry {
  return { id, bus: 'sfx', group: 'pending', files: [], variants: 1, loop: true, priority: 0, maxInstances: 1, gainDb: 0, pitchJitter: 0, scope: 'boot', status: 'synth' };
}

function rebind(voice: VoiceImpl, entry: SoundEntry, engine: AudioEngine): VoiceImpl {
  const next = new VoiceImpl(voice.id, entry, voice.options, engine);
  next.level = voice.level;
  next.position = voice.position;
  // The caller holds the old handle: forward its controls to the bound voice.
  voice.stop = (fade?: number, at?: number) => next.stop(fade, at);
  voice.setGain = (gain: number, ramp?: number) => next.setGain(gain, ramp);
  voice.setPosition = (p: Vec3) => next.setPosition(p);
  voice.setLowpass = (hz: number, ramp?: number) => next.setLowpass(hz, ramp);
  Object.defineProperty(voice, 'done', { get: () => next.done });
  Object.defineProperty(voice, 'startedAt', { get: () => next.startedAt });
  Object.defineProperty(voice, 'duration', { get: () => next.duration });
  return next;
}
