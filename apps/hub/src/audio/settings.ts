/**
 * Sound settings kept per browser, like core/look-settings.ts: one volume per bus plus mute.
 */
import type { Bus } from './manifest';

export type VolumeKey = 'master' | Bus;
export const VOLUME_KEYS: readonly VolumeKey[] = ['master', 'music', 'ambience', 'sfx', 'ui'];

export interface SoundSettings {
  volumes: Record<VolumeKey, number>;
  muted: boolean;
}

export const DEFAULT_VOLUMES: Record<VolumeKey, number> = { master: 0.8, music: 0.7, ambience: 0.8, sfx: 0.9, ui: 0.8 };
const PREFIX = 'hub:audio:';
export const MUTE_KEY = PREFIX + 'muted';

export function parseVolume(stored: string | null, fallback: number): number {
  if (stored === null || stored.trim() === '') return fallback;
  const n = Number(stored);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

export function loadSoundSettings(storage: Pick<Storage, 'getItem'> | null = safeStorage()): SoundSettings {
  const volumes = { ...DEFAULT_VOLUMES };
  let muted = false;
  try {
    for (const key of VOLUME_KEYS) volumes[key] = parseVolume(storage?.getItem(PREFIX + key) ?? null, DEFAULT_VOLUMES[key]);
    muted = storage?.getItem(MUTE_KEY) === '1';
  } catch {
    // Storage may be off (private window): defaults apply for this visit.
  }
  return { volumes, muted };
}

export function saveVolume(key: VolumeKey, value: number, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(PREFIX + key, String(Math.round(Math.min(1, Math.max(0, value)) * 100) / 100));
  } catch {
    // Not saved; the slider still applies for this visit.
  }
}

export function saveMuted(muted: boolean, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // Not saved; mute still applies for this visit.
  }
}

/** Slider position (0..1) to linear gain: squared, so the slider feels even across its travel. */
export function sliderGain(value: number): number {
  const v = Math.min(1, Math.max(0, value));
  return v * v;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
