import { REALM_IDS, type RealmId } from './core/realm-id';
import { canonicalGameId, type GameId } from '@metaverse/hub-sdk';
import { type PortalConfig } from './config';
import { portalPosition } from './layout';

/** Seconds inside the entrance before the hub opens the game. A shorter visit does not enter. */
export const PORTAL_ENTER_DWELL = 1;

export interface PortalDwell {
  id: GameId | null;
  /** Seconds spent continuously inside `id`. */
  elapsed: number;
  /** Stays set after a finished dwell until the player leaves that entrance. */
  held: boolean;
}

export function initialDwell(): PortalDwell {
  return { id: null, elapsed: 0, held: false };
}

/**
 * A dwell already spent in `id`: the player stays in that entrance without entering it again
 * until they step out. Used when the plaza comes back from the page cache with the player still
 * standing in the ring they left through.
 */
export function heldDwell(id: GameId | null): PortalDwell {
  return id ? { id, elapsed: PORTAL_ENTER_DWELL, held: true } : initialDwell();
}

/**
 * One step of the portal dwell. `ready` is true on the single frame the wait finishes.
 * Leaving the entrance clears it. The plaza resets the dwell while a text field is focused.
 */
export function stepPortalDwell(state: PortalDwell, id: GameId | null, dt: number): { state: PortalDwell; ready: boolean } {
  if (!id) return { state: initialDwell(), ready: false };
  if (state.held && state.id === id) return { state, ready: false };
  const elapsed = (state.id === id ? state.elapsed : 0) + Math.max(0, dt);
  const ready = elapsed >= PORTAL_ENTER_DWELL;
  return { state: { id, elapsed, held: ready }, ready };
}

/**
 * Page slugs that differ from their game id (`GAME_URLS` in games.ts; game-entry.test.ts checks
 * every slug). Kept here so the scripts and server tests that import this file need no Vite env.
 */
const RETURN_SLUGS: Readonly<Record<string, GameId>> = { 'sproto-duel': 'sproto' };

/**
 * The game a `#from=` return came from. Accepts a game id or its page slug: Sproto Duel's Return to
 * Hub sends its slug `sproto-duel`, while its game id (and the in-repo mock) is `sproto`.
 */
export function parseReturnGame(hash: string): GameId | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;
  const from = new URLSearchParams(raw).get('from');
  if (!from) return null;
  return canonicalGameId(from) ?? (Object.hasOwn(RETURN_SLUGS, from) ? RETURN_SLUGS[from]! : null);
}

/**
 * A game page's address with the ticket as `#t=`, keeping an existing query string. A plaza in Low
 * adds `g=low`: games live on another origin and cannot read its setting (`graphicsHint` in the SDK).
 */
export function portalUrl(page: string, ticket: string, graphics: 'high' | 'low' = 'high'): string {
  const absolute = page.startsWith('http://') || page.startsWith('https://');
  const url = new URL(page, 'http://hub.local');
  url.hash = graphics === 'low' ? `t=${ticket}&g=low` : `t=${ticket}`;
  if (absolute) return url.toString();
  return `${url.pathname}${url.search}${url.hash}`;
}

export function portalContaining(portals: readonly PortalConfig[], x: number, z: number): PortalConfig | null {
  for (const portal of portals) {
    const at = portalPosition(portal.angle, portal.distance);
    if (Math.hypot(x - at.x, z - at.z) <= portal.triggerRadius) return portal;
  }
  return null;
}

/** Realm crossings have their own hash; game returns always take precedence in the plaza. */
export function parseRealmArrival(hash: string): RealmId | null {
  const id = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get('realm');
  return REALM_IDS.find(realm => realm === id) ?? null;
}

/** A renewed sign-in returns to this exact page, preserving its query and arrival hash. */
export function loginReturnPath(location: { pathname: string; search: string; hash: string }): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

/**
 * Loads this page again so the login gate can ask who is playing. Assigning an address that has a hash
 * and is otherwise the same only jumps within the page (HUB-17), so that case reloads. Both keep the hash.
 */
export function reopenPage(location: Pick<Location, 'pathname' | 'search' | 'hash' | 'assign' | 'reload'>): void {
  if (location.hash) location.reload();
  else location.assign(loginReturnPath(location));
}
