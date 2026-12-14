/**
 * The hub's audio entry point. Game code calls `audio.*`; every call is guarded so a sound problem
 * never throws into the plaza (AUDIO_SPEC §1–§2).
 *
 * Boot: `audio.init()` early (no AudioContext yet), `audio.afterFirstFrame()` once the plaza has
 * rendered (fetches the manifest and the boot scope), and the first key, click or touch anywhere unlocks.
 */
import { AudioEngine, type DuckOptions, type PlayOptions, type Vec3, type Voice } from './engine';
import { MusicDirector, type DirectorConfig, type DirectorInput } from './director';
import { parseManifest, pickFormat, type SoundEntry } from './manifest';
import { type AudioLogEntry, appendAudioLog, audioLogRequested } from './log';
import { type SoundSettings, type VolumeKey, loadSoundSettings, saveMuted, saveVolume } from './settings';

export type { DuckOptions, Vec3, Voice } from './engine';
export { STINGER_DUCK } from './engine';
export type { VolumeKey } from './settings';

const MANIFEST_PATH = 'world/audio/sound_manifest.json';

let engine: AudioEngine | null = null;
let director: MusicDirector | null = null;
let settings: SoundSettings = { volumes: { master: 0.8, music: 0.7, ambience: 0.8, sfx: 0.9, ui: 0.8 }, muted: false };
let manifestRequested = false;
const settingsListeners = new Set<() => void>();
// Read through a cast: modules that play sounds are also imported by node tests (no Vite env there).
// Each field is read on its own so Vite substitutes just that value (not the whole env object);
// under node `import.meta.env` is undefined and the read throws, hence the try.
type ViteMeta = { env: { DEV: boolean; BASE_URL: string } };
function viteEnv(): { dev: boolean; base: string } {
  try {
    return { dev: !!(import.meta as unknown as ViteMeta).env.DEV, base: (import.meta as unknown as ViteMeta).env.BASE_URL };
  } catch {
    return { dev: false, base: '/' };
  }
}
const { dev, base: baseUrl } = viteEnv();

// `?audiolog=1`: transitions go to window.__audioLog. Without the flag this stays null and logging is a no-op.
const audioLogEntries: AudioLogEntry[] | null = guard(null, () => {
  if (typeof window === 'undefined' || !audioLogRequested(window.location.search)) return null;
  const entries: AudioLogEntry[] = [];
  (window as unknown as { __audioLog?: AudioLogEntry[] }).__audioLog = entries;
  return entries;
});

function traceAudio(from: string, to: string, reason: string): void {
  if (audioLogEntries) appendAudioLog(audioLogEntries, { t: Math.round(performance.now()), from, to, reason });
}

function guard<T>(fallback: T, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    report(error);
    return fallback;
  }
}

/** For the per-frame and per-play calls, which use try/catch directly instead of a guard closure. */
function report(error: unknown): void {
  if (dev) console.warn('audio:', error);
}

function canPlay(type: string): string {
  return typeof document === 'undefined' ? '' : document.createElement('audio').canPlayType(type);
}

function fetchBytes(url: string): Promise<ArrayBuffer> {
  return fetch(url).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.arrayBuffer();
  });
}

function createContext(): AudioContext {
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  return new Ctor({ latencyHint: 'interactive' });
}

export const audio = {
  /** Creates the engine (without an AudioContext) and installs the unlock and visibility listeners. */
  init(): void {
    guard(undefined, () => {
      if (engine || typeof window === 'undefined' || !('AudioContext' in window || 'webkitAudioContext' in window)) return;
      settings = loadSoundSettings();
      engine = new AudioEngine({
        createContext,
        fetchBytes,
        baseUrl: baseUrl,
        format: pickFormat(canPlay),
        settings,
        debug: dev,
        trace: audioLogEntries ? traceAudio : undefined,
      });
      // Every gesture, not just the first: it also resumes a context the browser suspended or
      // interrupted (iOS calls, audio route changes). Capture phase: runs before handlers that stop
      // propagation (the login gate, the menu).
      const unlock = (): void => audio.unlock();
      window.addEventListener('pointerdown', unlock, { capture: true });
      window.addEventListener('keydown', unlock, { capture: true });
      window.addEventListener('touchend', unlock, { capture: true });
      window.addEventListener('click', unlock, { capture: true });
      document.addEventListener('visibilitychange', () => guard(undefined, () => engine?.setHidden(document.visibilityState === 'hidden')));
      // Leaving for a game unloads the page (the context closes) or puts it in the back/forward
      // cache (suspended). Back with the Back button: resume, restore the buses and the music.
      window.addEventListener('pagehide', (event) => guard(undefined, () => engine?.pageHide(event.persisted)));
      window.addEventListener('pageshow', (event) =>
        guard(undefined, () => {
          engine?.pageShow(event.persisted);
          if (event.persisted) director?.resume();
        }),
      );
    });
  },

  /** After the first plaza frame: fetch the manifest, then the boot scope (UI, footsteps). */
  afterFirstFrame(): void {
    guard(undefined, () => {
      if (!engine || manifestRequested) return;
      manifestRequested = true;
      const e = engine;
      fetch(baseUrl + MANIFEST_PATH)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
        .then((raw) => {
          e.setManifest(parseManifest(raw));
          return e.loadScope('boot');
        })
        .then(() => e.loadScope('plaza'))
        .catch((error) => {
          if (dev) console.warn('audio: manifest unavailable', error);
        });
    });
  },

  unlock(): void {
    guard(undefined, () => engine?.unlock());
  },

  /** A context exists (a gesture happened); it may still be suspended. */
  get unlocked(): boolean {
    return !!engine?.unlocked;
  },

  /** The context exists and is running: sound is actually coming out. */
  get running(): boolean {
    return !!engine?.running;
  },

  play(id: string, options?: PlayOptions): Voice | null {
    try {
      return engine?.play(id, options) ?? null;
    } catch (error) {
      report(error);
      return null;
    }
  },

  loadScope(scope: string): void {
    guard(undefined, () => void engine?.loadScope(scope));
  },

  unloadScope(scope: string): void {
    guard(undefined, () => engine?.unloadScope(scope));
  },

  isLoaded(id: string, variant?: number): boolean {
    return !!engine?.isLoaded(id, variant);
  },

  /** A sound's manifest entry (radii, priority) once the manifest has loaded. */
  entry(id: string): SoundEntry | undefined {
    return engine?.entry(id);
  },

  /**
   * `duck(db, hold)` ducks the music bus for `hold` seconds (30 ms attack, 300 ms release);
   * `duck(key, { bus, db, attack, hold, release })` is a keyed duck (see AudioEngine.duck), ended
   * early or, without `hold`, at all by `unduck(key)`. The deepest duck in force wins.
   */
  duck(dbOrKey: number | string, holdOrOptions?: number | DuckOptions): void {
    guard(undefined, () => {
      if (typeof dbOrKey === 'string') {
        if (typeof holdOrOptions === 'object') engine?.duck(dbOrKey, holdOrOptions);
      } else {
        engine?.duck('music', dbOrKey, typeof holdOrOptions === 'number' ? holdOrOptions : undefined);
      }
    });
  },

  unduck(key: string, release?: number): void {
    guard(undefined, () => engine?.unduck(key, release));
  },

  /** Every frame; allocates nothing. */
  setListener(position: Vec3, forward: Vec3, up?: Vec3): void {
    try {
      engine?.setListener(position, forward, up);
    } catch (error) {
      report(error);
    }
  },

  // ---- music director ----------------------------------------------------------------------

  startDirector(config: DirectorConfig): void {
    guard(undefined, () => {
      if (!engine || director) return;
      director = new MusicDirector(engine, config, dev ? (line) => console.debug('[audio]', line) : undefined, audioLogEntries ? traceAudio : undefined);
    });
  },

  /** Every frame; allocates nothing: `unlocked` is written onto the caller's (reused) input object. */
  updateDirector(input: Omit<DirectorInput, 'unlocked'>): void {
    try {
      if (!director) return;
      const feed = input as DirectorInput;
      feed.unlocked = !!engine?.unlocked && !!engine.ready;
      director.update(feed);
    } catch (error) {
      report(error);
    }
  },

  stinger(id: string): void {
    guard(undefined, () => director?.stinger(id));
  },

  /** Leaving for a game: music and beds fade inside the 400 ms wipe. */
  leave(): void {
    guard(undefined, () => {
      director?.leave();
      engine?.fadeAll(0.38, ['sfx']);
    });
  },

  /** The launch failed: bring the sound back. */
  resume(): void {
    guard(undefined, () => {
      engine?.restoreAll(0.3);
      director?.resume();
    });
  },

  get musicState(): string {
    return director?.state ?? 'silent';
  },

  // ---- settings ----------------------------------------------------------------------------

  volume(key: VolumeKey): number {
    return engine?.volume(key) ?? settings.volumes[key];
  },

  setVolume(key: VolumeKey, value: number): void {
    guard(undefined, () => {
      settings.volumes[key] = value;
      engine?.setVolume(key, value);
      saveVolume(key, value);
      for (const listener of settingsListeners) listener();
    });
  },

  get muted(): boolean {
    return engine?.muted ?? settings.muted;
  },

  setMuted(muted: boolean): void {
    guard(undefined, () => {
      settings.muted = muted;
      engine?.setMuted(muted);
      saveMuted(muted);
      for (const listener of settingsListeners) listener();
    });
  },

  toggleMute(): boolean {
    audio.setMuted(!audio.muted);
    return audio.muted;
  },

  onSettingsChange(fn: () => void): () => void {
    settingsListeners.add(fn);
    return () => settingsListeners.delete(fn);
  },

  /** Dev/test hook: live voice count. */
  activeCount(id?: string): number {
    return engine?.activeCount(id) ?? 0;
  },
};

if (dev && typeof window !== 'undefined') {
  (window as unknown as { __hubAudio?: typeof audio }).__hubAudio = audio;
}
