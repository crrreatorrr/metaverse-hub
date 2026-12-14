/** Variation helpers (AUDIO_SPEC §4): round-robin without immediate repeats, pitch and gain jitter. */

export type Random = () => number;

/** Gain spread of every varied one-shot (AUDIO_SPEC §4). Pitch spread is per sound: manifest `pitchJitter`. */
export const GAIN_JITTER_DB = 1.5;

/** Picks the next variant index; never the same one twice in a row when there is a choice. */
export function nextVariant(count: number, last: number, random: Random = Math.random): number {
  if (count <= 1) return 0;
  if (last < 0 || last >= count) return Math.floor(random() * count) % count;
  const pick = Math.floor(random() * (count - 1)) % (count - 1);
  return pick >= last ? pick + 1 : pick;
}

/** Playback rate for a ±jitter pitch spread (0.03 = ±3%). */
export function jitterRate(jitter: number, random: Random = Math.random): number {
  if (!(jitter > 0)) return 1;
  return 1 + (random() * 2 - 1) * jitter;
}

/** Gain jitter in dB (±GAIN_JITTER_DB by default) on top of a base, as a linear gain. */
export function jitterGain(baseDb: number, spreadDb = GAIN_JITTER_DB, random: Random = Math.random): number {
  return dbToGain(baseDb + (random() * 2 - 1) * spreadDb);
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}
