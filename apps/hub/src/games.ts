// The server's tests import this file too, and their settings do not know `import.meta.env`.
/// <reference types="vite/client" />
import type { GameId } from '@metaverse/hub-sdk';
import { LIVE_GAMES, type LiveGame } from './registry.gen';

/**
 * One map from portal to page.
 *
 * Order, first match wins:
 * 1. `VITE_GAME_URL_*` when that variable is set. Empty means the portal is unset.
 * 2. Production `https://play.<domain>/<slug>/` when the apex domain is known.
 * 3. Dev `/play/<slug>/`, same origin as the plaza.
 * 4. Unset. The plaza shows "Coming soon" and does not navigate.
 *
 * There is no public fallback page: a portal never leaves for another site (and takes a live ticket
 * with it) unless its `VITE_GAME_URL_*` says so.
 *
 * Sproto Duel's public slug is `sproto-duel`. Nakama's game id stays `sproto`.
 * The dev server rewrites `/play/sproto-duel/` onto the in-repo mock at
 * `/play/sproto/`, which already redeems `#t=` and returns to `/hub/#from=sproto`.
 */
export type GameUrlEntry = Pick<LiveGame, 'id' | 'slug' | 'env' | 'entry'>;

/** Registry order. */
export const GAME_URLS: readonly GameUrlEntry[] = LIVE_GAMES.map(({ id, slug, env, entry }) => ({ id, slug, env, entry }));

export interface GameUrlContext {
  /** Vite dev server. Production builds pass false. */
  dev: boolean;
  /** Apex hostname, no scheme. Production uses `https://play.<domain>/<slug>/`. */
  playDomain?: string;
  /** Per-game override (`gameUrlEnv()` in the shell). A string, including `''`, replaces the default. */
  overrides?: Partial<Record<GameId, string | undefined>>;
}

export function gameById(id: GameId): GameUrlEntry | undefined {
  return GAME_URLS.find((game) => game.id === id);
}

/** `https://play.<domain>` or null when `domain` is not an apex hostname. */
export function playOrigin(domain: string | undefined): string | null {
  if (!domain) return null;
  let host = domain.trim().toLowerCase();
  host = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (host.startsWith('www.')) host = host.slice(4);
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null;
  return `https://play.${host}`;
}

/** The apex domain this page was served from, for `GameUrlContext`. Undefined on a developer's machine. */
export function playDomain(): string | undefined {
  const configured = import.meta.env.VITE_PLAY_DOMAIN?.trim();
  if (configured) return configured;
  if (import.meta.env.DEV) return undefined;
  const host = window.location.hostname;
  if (!host || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) return undefined;
  return host;
}

/** Hub page for this game, or null when the portal should say Coming soon. */
export function gameUrl(id: GameId, ctx: GameUrlContext): string | null {
  const entry = gameById(id);
  if (!entry) return null;
  const override = ctx.overrides?.[id];
  if (typeof override === 'string') return acceptPage(override);
  if (!ctx.dev) {
    const origin = playOrigin(ctx.playDomain);
    if (origin) return `${origin}/${entry.slug}/`;
    return null;
  }
  return `/play/${entry.slug}/`;
}

function acceptPage(value: string): string | null {
  const page = value.trim();
  if (!page) return null;
  if (page.startsWith('/') && !page.startsWith('//')) return page;
  try {
    const url = new URL(page);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return page;
  } catch {
    return null;
  }
}
