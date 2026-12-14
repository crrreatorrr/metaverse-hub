/**
 * The hub's audio entry point. Game code calls `audio.*`; every call is guarded so a sound problem
 * never throws into the plaza (AUDIO_SPEC §1–§2).
 *
 * Boot: `audio.init()` early (no AudioContext yet), `audio.afterFirstFrame()` once the plaza has
 * rendered (fetches the manifest and the boot scope), and the first key or click anywhere unlocks.
 */
import { AudioEngine, type PlayOptions, type Vec3, type Voice } from './engine';
import { MusicDirector, type DirectorConfig, type DirectorInput } from './director';
import { parseManifest, pickFormat } from './manifest';
import { type SoundSettings, type VolumeKey, loadSoundSettings, saveMuted, saveVolume } from './settings';

export type { Vec3, Voice } from './engine';
export type { VolumeKey } from './settings';

const MANIFEST_PATH = 'world/audio/sound_manifest.json';

let engine: AudioEngine | null = null;
let director: MusicDirector | null = null;
let settings: SoundSettings = { volumes: { master: 0.8, music: 0.7, ambience: 0.8, sfx: 0.9, ui: 0.8 }, muted: false };
let manifestRequested = false;
const settingsListeners = new Set<() => void>();
const readyListeners = new Set<() => void>();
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

function guard<T>(fallback: T, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (dev) console.warn('audio:', error);
    return fallback;
  }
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
      });
      const unlock = (): void => audio.unlock();
      // Capture phase: runs before handlers that stop propagation (the login gate, the menu).
      window.addEventListener('pointerdown', unlock, { capture: true });
      window.addEventListener('keydown', unlock, { capture: true });
      window.addEventListener('touchend', unlock, { capture: true });
      document.addEventListener('visibilitychange', () => engine?.setHidden(document.visibilityState === 'hidden'));
      // bfcache: coming back from a game with the Back button restores this page; wake it up.
      window.addEventListener('pageshow', (event) => {
        if (event.persisted) {
          engine?.restoreAll(0.2);
          director?.resume();
        }
      });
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
          for (const listener of readyListeners) guard(undefined, listener);
          return e.loadScope('boot');
        })
        .then(() => e.loadScope('plaza'))
        .catch((error) => {
          if (dev) console.warn('audio: manifest unavailable', error);
        });
    });
  },

  /** Runs `fn` once the manifest has loaded (now, if it already has). */
  onReady(fn: () => void): void {
    if (engine?.ready) guard(undefined, fn);
    else readyListeners.add(fn);
  },

  unlock(): void {
    guard(undefined, () => engine?.unlock());
  },

  get unlocked(): boolean {
    return !!engine?.unlocked;
  },

  play(id: string, options?: PlayOptions): Voice | null {
    return guard(null, () => engine?.play(id, options) ?? null);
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

  duck(db: number, hold?: number): void {
    guard(undefined, () => engine?.duck('music', db, hold));
  },

  setListener(position: Vec3, forward: Vec3, up?: Vec3): void {
    guard(undefined, () => engine?.setListener(position, forward, up));
  },

  // ---- music director ----------------------------------------------------------------------

  startDirector(config: DirectorConfig): void {
    guard(undefined, () => {
      if (!engine || director) return;
      director = new MusicDirector(engine, config, dev ? (line) => console.debug('[audio]', line) : undefined);
    });
  },

  updateDirector(input: Omit<DirectorInput, 'unlocked'>): void {
    guard(undefined, () => director?.update({ ...input, unlocked: !!engine?.unlocked && !!engine.ready }));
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
