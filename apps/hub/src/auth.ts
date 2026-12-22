import { HubSdkError, createNakamaClient, getOrCreateDeviceId, userIdFromToken } from '@metaverse/hub-sdk';
import { withTimeout } from './core/launch-errors';

/**
 * Username and password accounts on Nakama's email auth. The username logs in; the
 * email is a backup address that nobody verifies yet. Sign-up turns this device's
 * guest into the account (Relics and Verse stay), then logs in by username. A sign-up whose name
 * is taken first tries the typed password, so a retry after a failed log-in finishes the job.
 */

export interface SignedIn {
  kind: 'account';
  token: string;
  userId: string;
  username: string;
}

export interface Guest {
  kind: 'guest';
}

export type HubEntry = SignedIn | Guest;

export const USERNAME_RULE = /^[a-z0-9_-]{3,20}$/;
export const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PASSWORD_MIN = 8;

const STORE_KEY = 'hub:account';
const GUEST_KEY = 'hub:guest';
const REFRESH_MARGIN_S = 300;
/** A sign-in, sign-up or refresh request with no answer by then counts as offline. */
export const AUTH_TIMEOUT_MS = 12_000;

interface Stored {
  token: string;
  refreshToken: string;
  username: string;
}

interface NakamaSession {
  token?: string;
  refresh_token?: string;
}

export class AuthError extends Error {
  constructor(
    readonly field: 'username' | 'email' | 'password' | 'form',
    message: string,
    /** HTTP status of the answer, when there was one. */
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * The server refused the refresh token itself (expired, revoked, unknown account): a 4xx other
 * than 408 or 429. Anything else (offline, throttled, a 5xx) says nothing about the token.
 */
export function refreshRefused(error: unknown): boolean {
  if (!(error instanceof AuthError) || error.status === undefined) return false;
  return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

export const RETRY_LATER = 'The hub server is busy. Try again in a moment.';

const OFFLINE = "Can't reach the hub server. Try again, or continue as a guest.";

/** The account a token belongs to; '' when it cannot be read. */
function ownerOf(token: string): string {
  try {
    return userIdFromToken(token);
  } catch {
    return '';
  }
}

function basicAuth(): string {
  return `Basic ${btoa(`${__NAKAMA_SERVER_KEY__}:`)}`;
}

function readStored(): Stored | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Stored>;
    if (!value.token || !value.refreshToken || !value.username) return null;
    return { token: value.token, refreshToken: value.refreshToken, username: value.username };
  } catch {
    return null;
  }
}

function writeStored(value: Stored): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(value));
  } catch {
    // Private mode: the account still works for this page load.
  }
}

function tokenExp(token: string): number {
  try {
    const part = token.split('.')[1] ?? '';
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return typeof json.exp === 'number' ? json.exp : 0;
  } catch {
    return 0;
  }
}

async function nakamaPost(path: string, body: object, authorization: string): Promise<NakamaSession> {
  let response: Response;
  let text: string;
  const abort = new AbortController();
  try {
    ({ response, text } = await withTimeout((async () => {
      const answer = await fetch(path, {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      return { response: answer, text: await answer.text() };
    })(), AUTH_TIMEOUT_MS));
  } catch {
    // Offline or silent. The caller never sees an answer that arrives after this.
    abort.abort();
    throw new AuthError('form', OFFLINE);
  }
  if (response.ok) {
    try {
      return (text ? JSON.parse(text) : {}) as NakamaSession;
    } catch {
      // A proxy answered with a page of its own.
      throw new AuthError('form', OFFLINE);
    }
  }
  let message = '';
  try {
    message = String((JSON.parse(text) as { message?: string }).message ?? '');
  } catch {
    message = '';
  }
  if (response.status >= 500 && !message) throw new AuthError('form', OFFLINE, response.status);
  throw nakamaError(response.status, message);
}

function nakamaError(status: number, message: string): AuthError {
  if (/username is already in use/i.test(message)) return new AuthError('username', 'That username is taken.');
  if (/email is already in use/i.test(message)) return new AuthError('email', 'That email already has an account.');
  if (/password must be/i.test(message)) return new AuthError('password', `Use at least ${PASSWORD_MIN} characters.`);
  if (status === 401 || status === 404 || /invalid credentials|not found/i.test(message)) {
    return new AuthError('form', 'Wrong username or password.', status);
  }
  if (status >= 500) return new AuthError('form', OFFLINE, status);
  if (status === 408 || status === 429) return new AuthError('form', RETRY_LATER, status);
  return new AuthError('form', message || 'Something went wrong. Try again.', status);
}

function signedIn(session: NakamaSession, username: string): SignedIn {
  if (!session.token || !session.refresh_token) throw new AuthError('form', 'The server did not return a session.');
  writeStored({ token: session.token, refreshToken: session.refresh_token, username });
  forgetGuest();
  return { kind: 'account', token: session.token, userId: userIdFromToken(session.token), username };
}

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export async function logIn(rawUsername: string, password: string): Promise<SignedIn> {
  const username = normalizeUsername(rawUsername);
  const query = new URLSearchParams({ create: 'false', username });
  const session = await nakamaPost(`/v2/account/authenticate/email?${query}`, { email: '', password }, basicAuth());
  return signedIn(session, username);
}

/**
 * Logs in when the name and password already open an account; null when they do not (wrong
 * password or no such user). Anything else (offline, throttled) is thrown as it is.
 */
async function logInIfOwned(username: string, password: string): Promise<SignedIn | null> {
  try {
    return await logIn(username, password);
  } catch (error) {
    if (error instanceof AuthError && (error.status === 401 || error.status === 404)) return null;
    throw error;
  }
}

export async function signUp(rawUsername: string, password: string, rawEmail: string): Promise<SignedIn> {
  const username = normalizeUsername(rawUsername);
  const email = rawEmail.trim().toLowerCase();
  const client = createNakamaClient({ serverUrl: '', serverKey: __NAKAMA_SERVER_KEY__, requestTimeoutMs: AUTH_TIMEOUT_MS });

  let guestToken: string;
  try {
    guestToken = (await client.authenticateDevice(getOrCreateDeviceId())).token;
  } catch {
    throw new AuthError('form', OFFLINE);
  }

  let claimed = false;
  try {
    await client.rpc('account.claim', { username, email, password }, { token: guestToken });
    claimed = true;
  } catch (error) {
    if (!(error instanceof HubSdkError)) throw new AuthError('form', OFFLINE);
    const { code, message } = error;
    if (code === 'username_taken') {
      // A retry after a claim whose log-in failed: the claim unlinked this device, so this is a
      // fresh guest and the name is the player's own account. The typed password opens it.
      const own = await logInIfOwned(username, password);
      if (own) return own;
      throw new AuthError('username', 'That username is taken.');
    }
    if (code === 'email_taken') throw new AuthError('email', 'That email already has an account.');
    if (code === 'bad_username') throw new AuthError('username', message);
    if (code === 'bad_email') throw new AuthError('email', message);
    if (code === 'bad_password') throw new AuthError('password', message);
    if (code === 'timeout') throw new AuthError('form', OFFLINE);
    if (code === 'rpc_failed' && (error.status ?? 500) >= 500) throw new AuthError('form', OFFLINE);
    if (code !== 'account_claimed') throw new AuthError('form', 'Could not create the account. Try again.');
  }

  if (!claimed) {
    // This device's guest already has a password. The typed name and password may be that account
    // (or another the player owns); otherwise make a fresh account.
    const own = await logInIfOwned(username, password);
    if (own) return own;
    const query = new URLSearchParams({ create: 'true', username });
    const session = await nakamaPost(`/v2/account/authenticate/email?${query}`, { email, password }, basicAuth());
    return signedIn(session, username);
  }
  return logIn(username, password);
}

/**
 * A remembered account, refreshed if its token is close to expiry. Null means show the form.
 *
 * Every tab shares the remembered account, so another tab may have switched it. A page that is already
 * signed in passes its `userId`: another player's account is returned as it is, without a request,
 * and the caller must compare `userId` before using the token.
 */
export async function resume(userId?: string): Promise<SignedIn | null> {
  const stored = readStored();
  if (!stored) return null;
  const now = Date.now() / 1000;
  const other = userId !== undefined && ownerOf(stored.token) !== userId;
  if (other || tokenExp(stored.token) - now > REFRESH_MARGIN_S) {
    return { kind: 'account', token: stored.token, userId: userIdFromToken(stored.token), username: stored.username };
  }
  if (tokenExp(stored.refreshToken) <= now) {
    forgetAccount();
    return null;
  }
  try {
    const session = await nakamaPost('/v2/account/session/refresh', { token: stored.refreshToken }, basicAuth());
    // Signed out, or signed in as someone else, in another tab meanwhile: that choice stands.
    const latest = readStored();
    if (!latest) return null;
    if (ownerOf(latest.token) !== ownerOf(stored.token)) return await resume(userId);
    return signedIn(session, stored.username);
  } catch (error) {
    // Only a refused refresh token ends the remembered account. A 429, a 408 or a 5xx used to log
    // the player out too; now the account stays and the next try refreshes it.
    if (!refreshRefused(error)) {
      throw error instanceof AuthError ? error : new AuthError('form', OFFLINE);
    }
    // Another tab renewed or switched the account while this was refused: use that one.
    const latest = readStored();
    if (latest && latest.refreshToken !== stored.refreshToken) return resume(userId);
    forgetAccount();
    return null;
  }
}

export function rememberedUsername(): string {
  return readStored()?.username ?? '';
}

export function forgetAccount(): void {
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    // Nothing stored.
  }
}

/** Guest is remembered for this tab only, so a game round trip does not ask again. */
export function chooseGuest(): Guest {
  try {
    sessionStorage.setItem(GUEST_KEY, '1');
  } catch {
    // Still a guest for this page load.
  }
  return { kind: 'guest' };
}

export function guestThisTab(): boolean {
  try {
    return sessionStorage.getItem(GUEST_KEY) === '1';
  } catch {
    return false;
  }
}

function forgetGuest(): void {
  try {
    sessionStorage.removeItem(GUEST_KEY);
  } catch {
    // Nothing stored.
  }
}

/**
 * This tab's per-account state: the SDK's game sessions (`hub:<game>:session`, which a game opened
 * next would resume as the old account), the plaza match (`hub:plaza:match[:realm]`) and the trip
 * snapshot (`hub:trip`, the old account's Relics and Verse).
 */
const TAB_ACCOUNT_KEY = /^hub:(?:[a-z0-9-]+:session|plaza:match(?::.*)?|trip)$/;

function forgetTabSessions(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && TAB_ACCOUNT_KEY.test(key)) keys.push(key);
    }
    for (const key of keys) sessionStorage.removeItem(key);
  } catch {
    // Nothing stored.
  }
}

/**
 * What this browser keeps about the player rather than the device: the look (`look.ts`, with the
 * display name), the Relics switched off, the deployed pet and the last game. Device settings (sound,
 * controller, camera) stay.
 */
const PLAYER_KEYS = ['hub.look.v1', 'hub:relics:hidden', 'hub:pet', 'hub:last-game'];

function forgetPlayer(): void {
  try {
    for (const key of PLAYER_KEYS) localStorage.removeItem(key);
  } catch {
    // Nothing stored.
  }
}

/** `keepPlayer`: a guest on the way to signing up is the same player, and keeps their name and look. */
export function signOut(keepPlayer = false): void {
  if (!keepPlayer) forgetPlayer();
  forgetAccount();
  forgetGuest();
  forgetTabSessions();
}
