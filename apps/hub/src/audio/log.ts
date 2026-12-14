/**
 * The `?audiolog=1` debug log (AUDIO_SPEC §9): `window.__audioLog` holds `{ t, from, to, reason }`
 * entries (director states, context and page transitions). Off, nothing is created or recorded.
 */

export interface AudioLogEntry {
  /** Milliseconds since page load (performance.now). */
  t: number;
  from: string;
  to: string;
  reason: string;
}

/** Oldest entries are dropped past this. */
export const AUDIO_LOG_LIMIT = 500;

/** True when the page URL's query has `audiolog=1`. */
export function audioLogRequested(search: string): boolean {
  try {
    return new URLSearchParams(search).get('audiolog') === '1';
  } catch {
    return false;
  }
}

export function appendAudioLog(log: AudioLogEntry[], entry: AudioLogEntry): void {
  log.push(entry);
  if (log.length > AUDIO_LOG_LIMIT) log.splice(0, log.length - AUDIO_LOG_LIMIT);
}
