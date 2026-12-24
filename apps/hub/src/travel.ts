import { REALM_IDS, type RealmId } from './core/realm-id';
import { canonicalGameId, type GameId } from '@metaverse/hub-sdk';
import { type PortalConfig } from './config';
import { portalPosition } from './layout';
// Not games.ts or game-url-env.gen.ts: scripts and server tests import this file without Vite's env types.
import { needsMatureConfirm } from './game-list';
import { LIVE_GAMES } from './registry.gen';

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
 * The game a `#from=` return came from. Accepts a game id or its page slug: Sproto Duel's Return to
 * Hub sends its slug `sproto-duel`, while its game id (and the in-repo mock) is `sproto`.
 */
export function parseReturnGame(hash: string): GameId | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;
  const from = new URLSearchParams(raw).get('from');
  if (!from) return null;
  return canonicalGameId(from) ?? LIVE_GAMES.find((game) => game.slug === from)?.id ?? null;
}

/**
 * The 18+ question for a launch from the plaza. `ask`: put it to the player first, then come back with the
 * answer. `stay`: the answer was no. `store`: it was yes, and goes on the account before the ticket.
 */
export type MatureStep = 'go' | 'ask' | 'store' | 'stay';

/** `said`: the account has said yes before. `answer`: what the player has pressed just now, if anything. */
export function matureStep(game: { mature?: boolean }, said: boolean, answer?: boolean): MatureStep {
  if (answer !== undefined) return answer ? 'store' : 'stay';
  return needsMatureConfirm(game, said ? '1' : null) ? 'ask' : 'go';
}

/** `page` with this fragment, keeping an existing query string. */
function pageWithHash(page: string, hash: string): string {
  const absolute = page.startsWith('http://') || page.startsWith('https://');
  const url = new URL(page, 'http://hub.local');
  url.hash = hash;
  if (absolute) return url.toString();
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Games live on another origin and cannot read the plaza's graphics setting (`graphicsHint` in the SDK). */
const lowHint = (graphics: 'high' | 'low'): string => (graphics === 'low' ? '&g=low' : '');

/**
 * A game page's address with the ticket as `#t=`, keeping an existing query string. A plaza in Low
 * adds `g=low`.
 */
export function portalUrl(page: string, ticket: string, graphics: 'high' | 'low' = 'high'): string {
  return pageWithHash(page, `t=${ticket}${lowHint(graphics)}`);
}

/** A game's Sign in button: `#signin=<game id>&state=<43 characters>`. The hub only echoes the state. */
export interface SignInRequest {
  game: GameId;
  state: string;
}

const SIGN_IN_STATE = /^[A-Za-z0-9_-]{43}$/;

/** Null for anything but a live game's id with a proper state: the plaza opens as usual. */
export function parseSignIn(hash: string): SignInRequest | null {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const id = params.get('signin');
  const state = params.get('state') ?? '';
  const game = LIVE_GAMES.find((live) => live.id === id)?.id;
  return game && SIGN_IN_STATE.test(state) ? { game, state } : null;
}

/**
 * The way back to the game that asked: with a ticket, or `null` for "did not sign in". The ticket comes
 * first, because Arcade's page looks for it at the start or after `&`.
 */
export function signInReturnUrl(page: string, state: string, ticket: string | null, graphics: 'high' | 'low'): string {
  return pageWithHash(page, `${ticket === null ? 'signin=cancelled' : `t=${ticket}`}&state=${state}${lowHint(graphics)}`);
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
