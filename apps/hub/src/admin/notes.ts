// Pure helpers of the feedback admin panel (main.ts), kept apart so tests can run them without a page.
import { LIVE_GAMES } from '../registry.gen';

/** Tab and row names of the games that send notes, the hub first. */
export const GAME_LABEL: Record<string, string> = { hub: 'Hub', ...Object.fromEntries(LIVE_GAMES.map((game) => [game.id, game.shortName])) };

/** sessionStorage that never throws: with storage blocked the login lasts until the page closes. */
export function readSession(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function writeSession(key: string, value: string): void {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // Not remembered, that is all.
  }
}

/** Marks each request; only the newest one may paint. A slow reply to an older filter is dropped. */
export function newestOnly(): () => () => boolean {
  let latest = 0;
  return () => {
    const mine = ++latest;
    return () => mine === latest;
  };
}

/** feedback.admin.list answers at most this many notes at a time. */
export const EXPORT_PAGE = 500;

/**
 * Every note behind a filter, page by page. A note that arrives meanwhile shifts the pages, so a
 * note already read is skipped instead of listed twice.
 */
export async function fetchAllNotes<T extends { id: string }>(
  page: (limit: number, offset: number) => Promise<{ items: T[]; total: number }>,
): Promise<T[]> {
  const notes = new Map<string, T>();
  for (let offset = 0; ; offset += EXPORT_PAGE) {
    const { items, total } = await page(EXPORT_PAGE, offset);
    for (const note of items) if (!notes.has(note.id)) notes.set(note.id, note);
    if (!items.length || offset + items.length >= total) return [...notes.values()];
  }
}
