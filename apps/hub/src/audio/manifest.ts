/**
 * The hub's sound manifest (AUDIO_SPEC §7), served at `world/audio/sound_manifest.json`.
 *
 * Pure: parsing and file choice only, so tests can load the real manifest from disk.
 */

export type Bus = 'music' | 'ambience' | 'sfx' | 'ui';
export const BUSES: readonly Bus[] = ['music', 'ambience', 'sfx', 'ui'];

/** Panner distances for a `spatial: '3d'` entry (AUDIO_SPEC §4). */
export interface Distance {
  refDistance: number;
  maxDistance: number;
  rolloff: number;
}

/** Tempo data for a music loop (AUDIO_SPEC §9): `loopSeconds` = bars × beatsPerBar × 60 / bpm. */
export interface MusicTiming {
  bpm: number;
  beatsPerBar: number;
  bars: number;
  loopSeconds?: number;
}

export interface SoundEntry {
  id: string;
  bus: Bus;
  group: string;
  /** Paths relative to the manifest `base`, as ogg/m4a pairs in variant order. */
  files: string[];
  variants: number;
  loop: boolean;
  priority: number;
  maxInstances: number;
  gainDb: number;
  pitchJitter: number;
  scope: string;
  /** `'3d'`: positioned through a panner when played with a position; `false`/`'2d'`: never panned. */
  spatial?: false | '2d' | '3d';
  distance?: Distance;
  triggers?: string[];
  /** `pending`: listed and wired, but no file generated yet: the engine treats it as silent. */
  status: 'existing' | 'new' | 'synth' | 'pending';
  music?: MusicTiming;
  /** One-shots: milliseconds within which a same-id start at no higher priority is dropped (engine default 25). */
  minGapMs?: number;
}

export interface Manifest {
  version: number;
  base: string;
  sounds: SoundEntry[];
}

export type Format = 'ogg' | 'm4a';

export function parseManifest(raw: unknown): Manifest {
  const m = raw as Partial<Manifest> | null;
  if (!m || typeof m !== 'object' || !Array.isArray(m.sounds)) throw new Error('sound manifest: no sounds');
  const sounds: SoundEntry[] = [];
  const seen = new Set<string>();
  for (const s of m.sounds) {
    if (!s || typeof s.id !== 'string' || seen.has(s.id)) continue;
    if (!BUSES.includes(s.bus) || !Array.isArray(s.files) || s.files.length === 0) continue;
    seen.add(s.id);
    sounds.push({
      ...s,
      variants: Math.max(1, s.variants | 0 || 1),
      loop: !!s.loop,
      priority: Number.isFinite(s.priority) ? s.priority : 50,
      maxInstances: Math.max(1, s.maxInstances | 0 || 4),
      gainDb: Number.isFinite(s.gainDb) ? s.gainDb : 0,
      pitchJitter: Number.isFinite(s.pitchJitter) ? s.pitchJitter : 0.03,
      scope: typeof s.scope === 'string' ? s.scope : 'boot',
      minGapMs: typeof s.minGapMs === 'number' && s.minGapMs >= 0 ? s.minGapMs : undefined,
    });
  }
  return { version: m.version ?? 1, base: typeof m.base === 'string' ? m.base : 'world/audio/', sounds };
}

/** One file per variant in the chosen format; falls back to the other format for a variant that lacks it. */
export function variantFiles(entry: SoundEntry, format: Format): string[] {
  const byStem = new Map<string, string[]>();
  for (const f of entry.files) {
    const stem = f.replace(/\.(ogg|m4a)$/i, '');
    const list = byStem.get(stem) ?? [];
    list.push(f);
    byStem.set(stem, list);
  }
  const out: string[] = [];
  for (const files of byStem.values()) {
    out.push(files.find((f) => f.toLowerCase().endsWith('.' + format)) ?? files[0]!);
  }
  return out;
}

/** Opus in Ogg where the browser decodes it (Chrome, Firefox, Safari 18.4+), AAC elsewhere. */
export function pickFormat(canPlay: (type: string) => string): Format {
  try {
    return canPlay('audio/ogg; codecs="opus"') ? 'ogg' : 'm4a';
  } catch {
    return 'm4a';
  }
}

export function scopesOf(manifest: Manifest): string[] {
  return [...new Set(manifest.sounds.map((s) => s.scope))];
}
