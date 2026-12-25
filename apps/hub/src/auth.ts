import { HubSdkError, createNakamaClient, getOrCreateDeviceId, userIdFromToken, type HubAccountView, type NakamaClient } from '@metaverse/hub-sdk';
import { serverSilent, withTimeout } from './core/launch-errors';

/**
 * Username and password accounts on Nakama's email auth. The username logs in; the
 * email is where a password reset goes (reset.ts). Sign-up turns this device's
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
/** Nakama hashes no more than this many bytes. With a longer password it stores none, and nobody can log in again. */
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_TEXT = 'Passwords are 8 to 72 characters. Accents and emoji count as more than one.';

/** The server's rule for a new password. Logging in has no upper limit: an old account may have a longer one. */
export function passwordFits(password: string): boolean {
  return password.length >= PASSWORD_MIN && new TextEncoder().encode(password).length <= PASSWORD_MAX_BYTES;
}

const STORE_KEY = 'hub:account';
const GUEST_KEY = 'hub:guest';
/** The value of `GUEST_KEY` between "Sign up or log in" and the next player. */
const ASKED = 'asked';
const REFRESH_MARGIN_S = 300;
/** A sign-in, sign-up or refresh request with no answer by then counts as offline. */
export const AUTH_TIMEOUT_MS = 12_000;
/**
 * The same for the log-in into an account that this page has just made. The plaza's files are on their way by
 * then, and on a slow line the answer waits behind them. Giving up early says that the log-in failed when it
 * is only late: at 2 Mbit/s up to 7 MB go first, which is 29 s. It makes no account, so waiting can do no harm.
 */
export const NEW_ACCOUNT_LOGIN_MS = 60_000;
/** A returning player whose stored token still has time left waits no longer than this for the hub. */
export const REOPEN_WAIT_MS = 4_000;

interface Stored {
  token: string;
  refreshToken: string;
  username: string;
}

interface NakamaSession {
  token?: string;
  refresh_token?: string;
}

interface NakamaRefusal {
  message?: unknown;
  code?: unknown;
}

export class AuthError extends Error {
  constructor(
    readonly field: 'username' | 'email' | 'password' | 'form',
    message: string,
    /** HTTP status of the hub's answer, when there was one. A proxy's page is not one. */
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Nakama 3.41 on a refresh: 400 and 401 for the token, 403 for a banned account, 404 for one that is gone. */
const REFUSED = [400, 401, 403, 404];

/** The hub refused the refresh token itself. Anything else (offline, throttled, a proxy, a 5xx) says nothing about it. */
export function refreshRefused(error: unknown): boolean {
  if (!(error instanceof AuthError) || error.status === undefined) return false;
  return REFUSED.includes(error.status);
}

export const RETRY_LATER = 'The hub server is busy. Try again in a moment.';

export const OFFLINE = "Can't reach the hub server. Try again, or continue as a guest.";

/** Instead of `OFFLINE` once the account is there: a guest would be a new, empty one. By now the fields may hold other words. */
export const ACCOUNT_MADE = {
  long: 'Your account was created, but the log-in did not go through. Try again. It opens with the username and password you signed up with.',
  /** For short screens. */
  short: 'Account created. Use the password you signed up with.',
};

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

async function nakamaPost(path: string, body: object, authorization: string, left?: AbortSignal, limitMs = AUTH_TIMEOUT_MS): Promise<NakamaSession> {
  let response: Response;
  let text: string;
  const abort = new AbortController();
  left?.addEventListener('abort', () => abort.abort(), { once: true });
  try {
    ({ response, text } = await withTimeout((async () => {
      const answer = await fetch(path, {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      return { response: answer, text: await answer.text() };
    })(), limitMs));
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
  let answer: NakamaRefusal | null = null;
  try {
    answer = JSON.parse(text) as NakamaRefusal | null;
  } catch {
    // Not JSON, so not Nakama.
  }
  const { status } = response;
  const message = String(answer?.message ?? '');
  if (status >= 500 && !message) throw new AuthError('form', OFFLINE, status);
  // Nakama's refusals carry a number as `code`. Without one a proxy or a firewall answered, and the hub has said nothing.
  if (status < 500 && status !== 408 && status !== 429 && typeof answer?.code !== 'number') throw new AuthError('form', OFFLINE);
  throw nakamaError(status, message);
}

function nakamaError(status: number, message: string): AuthError {
  if (/username is already in use/i.test(message)) return new AuthError('username', 'That username is taken.');
  if (/email is already in use/i.test(message)) return new AuthError('email', 'That email already has an account.');
  if (/bad_password|passwords are|password must be/i.test(message)) return new AuthError('password', PASSWORD_TEXT);
  if (status === 401 || status === 404 || /invalid credentials|not found/i.test(message)) {
    return new AuthError('form', 'Wrong username or password.', status);
  }
  if (status >= 500) return new AuthError('form', OFFLINE, status);
  if (status === 408 || status === 429) return new AuthError('form', RETRY_LATER, status);
  return new AuthError('form', message || 'Something went wrong. Try again.', status);
}

/** What a log-in needs to know besides the name and the password. */
export interface LogInOptions {
  /** Aborted when the player goes back to the game: whatever the hub still answers, this browser stays as it is. */
  left?: AbortSignal;
}

/** The account that this page's guest has become (`account.claim`), until a log-in works. The one after the claim may fail. */
let claimedHere = '';

/** That account, or '': it exists, and this browser has no login for it. */
export function unopenedAccount(): string {
  return claimedHere;
}

function stopIfLeft(left?: AbortSignal): void {
  if (left?.aborted) throw new AuthError('form', 'Cancelled.');
}

function toStored(session: NakamaSession, username: string): Stored {
  if (!session.token || !session.refresh_token) throw new AuthError('form', 'The server did not return a session.');
  return { token: session.token, refreshToken: session.refresh_token, username };
}

function signedIn(session: NakamaSession, username: string, { left }: LogInOptions): SignedIn {
  stopIfLeft(left);
  const stored = toStored(session, username);
  const account = asSignedIn(stored);
  playAs(account.userId, { wasGuest: username === claimedHere });
  claimedHere = '';
  writeStored(stored);
  return account;
}

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export async function logIn(rawUsername: string, password: string, options: LogInOptions = {}): Promise<SignedIn> {
  const username = normalizeUsername(rawUsername);
  const query = new URLSearchParams({ create: 'false', username });
  const limitMs = username === claimedHere ? NEW_ACCOUNT_LOGIN_MS : AUTH_TIMEOUT_MS;
  const session = await nakamaPost(`/v2/account/authenticate/email?${query}`, { email: '', password }, basicAuth(), options.left, limitMs);
  return signedIn(session, username, options);
}

/**
 * Logs in when the name and password already open an account; null when they do not (wrong
 * password or no such user). Anything else (offline, throttled) is thrown as it is.
 */
async function logInIfOwned(username: string, password: string, options: LogInOptions): Promise<SignedIn | null> {
  try {
    return await logIn(username, password, options);
  } catch (error) {
    if (error instanceof AuthError && (error.status === 401 || error.status === 404)) return null;
    throw error;
  }
}

/** For calls made before the plaza has loaded. */
export function hubClient(): NakamaClient {
  return createNakamaClient({ serverUrl: '', serverKey: __NAKAMA_SERVER_KEY__, requestTimeoutMs: AUTH_TIMEOUT_MS });
}

export interface DeviceGuest {
  client: NakamaClient;
  token: string;
}

let guestLogin: Promise<DeviceGuest> | null = null;

/** This device's guest, for sign-up and password reset. Two calls at once share one login, so a new device gets one guest. */
export function deviceGuest(): Promise<DeviceGuest> {
  guestLogin ??= (async () => {
    const client = hubClient();
    try {
      return { client, token: (await client.authenticateDevice(getOrCreateDeviceId())).token };
    } catch {
      throw new AuthError('form', OFFLINE);
    }
  })().finally(() => {
    guestLogin = null;
  });
  return guestLogin;
}

let claiming: Promise<unknown> | null = null;

/**
 * A sign-up that the hub may have in hand. It turns this device's guest into the account and cannot be taken
 * back, so a page that leaves waits until this browser has the login. Settles without an error. Null: none.
 */
export function claimUnderWay(): Promise<unknown> | null {
  return claiming;
}

export async function signUp(rawUsername: string, password: string, rawEmail: string, options: LogInOptions = {}): Promise<SignedIn> {
  const guest = await deviceGuest();
  stopIfLeft(options.left);
  const account = claim(guest, normalizeUsername(rawUsername), password, rawEmail.trim().toLowerCase(), options);
  const done = () => { claiming = null; };
  claiming = account.then(done, done);
  return account;
}

/** Going back to the game does not stop this once the guest has become the account: the guest's Relics are there now. */
async function claim({ client, token: guestToken }: DeviceGuest, username: string, password: string, email: string, options: LogInOptions): Promise<SignedIn> {
  let claimed = false;
  try {
    await client.rpc('account.claim', { username, email, password }, { token: guestToken });
    claimed = true;
    claimedHere = username;
  } catch (error) {
    if (!(error instanceof HubSdkError)) throw new AuthError('form', OFFLINE);
    const { code, message } = error;
    if (code === 'username_taken') {
      // A retry after a claim whose log-in failed: the claim unlinked this device, so this is a
      // fresh guest and the name is the player's own account. The typed password opens it.
      const own = await logInIfOwned(username, password, username === claimedHere ? {} : options);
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
    stopIfLeft(options.left);
    // This device's guest already has a password. The typed name and password may be that account
    // (or another the player owns); otherwise make a fresh account.
    const own = await logInIfOwned(username, password, options);
    if (own) return own;
    stopIfLeft(options.left);
    const query = new URLSearchParams({ create: 'true', username });
    const session = await nakamaPost(`/v2/account/authenticate/email?${query}`, { email, password }, basicAuth(), options.left);
    return signedIn(session, username, options);
  }
  return logIn(username, password);
}

/** Enough time left that nothing has to be renewed for a while. */
function lasts(token: string): boolean {
  return tokenExp(token) - Date.now() / 1000 > REFRESH_MARGIN_S;
}

function asSignedIn({ token, username }: Stored): SignedIn {
  return { kind: 'account', token, userId: userIdFromToken(token), username };
}

/**
 * A remembered account, refreshed if its token is close to expiry. Null means show the form.
 *
 * Every tab shares the remembered account, so another tab may have switched it. A page that is already
 * signed in passes its `userId`: another player's account is returned as it is, without a request,
 * and the caller must compare `userId` before using the token.
 *
 * `refused` is a token the hub has just turned down. A password reset ends a login long before it runs
 * out, so that one is renewed whatever time it has left.
 */
export async function resume(userId?: string, refused?: string): Promise<SignedIn | null> {
  const stored = readStored();
  if (!stored) return null;
  const other = userId !== undefined && ownerOf(stored.token) !== userId;
  if (other || (stored.token !== refused && lasts(stored.token))) return asSignedIn(stored);
  if (tokenExp(stored.refreshToken) <= Date.now() / 1000) {
    forgetAccount();
    return null;
  }
  try {
    const session = await nakamaPost('/v2/account/session/refresh', { token: stored.refreshToken }, basicAuth());
    // Signed out, signed in anew or switched, here or in another tab, meanwhile: that choice stands.
    const latest = readStored();
    if (!latest) return null;
    if (latest.refreshToken !== stored.refreshToken) return await resume(userId);
    const renewed = toStored(session, stored.username);
    writeStored(renewed);
    return asSignedIn(renewed);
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

/**
 * The plaza opens with a remembered account. The time left in its token says nothing: a password reset or
 * a deletion on another device ends the login long before that, and only the hub knows. So the login is
 * renewed once. Refused is null: log in again. No answer within 4 s: the plaza goes on with the token it
 * has, if that lasts, and does not ask a second time. `resume` still takes an answer that comes later.
 */
export async function reopen(): Promise<SignedIn | null> {
  const before = readStored();
  const renewal = resume(undefined, before?.token);
  let account: SignedIn | null;
  try {
    account = await (before && lasts(before.token) ? withTimeout(renewal, REOPEN_WAIT_MS) : renewal);
  } catch (error) {
    const stored = readStored();
    // Signed out in another tab.
    if (!stored) return null;
    if (!lasts(stored.token)) throw error instanceof AuthError ? error : new AuthError('form', OFFLINE);
    account = asSignedIn(stored);
  }
  if (account) playAs(account.userId);
  return account;
}

/** The ticket of "Continue to <game> as kenji" is here: from now on this tab is kenji's, whoever played in it before. */
export function continueAs({ userId }: SignedIn): void {
  const stored = readStored();
  // Another tab may have switched since the tap. The look is that account's then.
  playAs(userId, { tabOnly: !stored || ownerOf(stored.token) !== userId });
}

export function rememberedUsername(): string {
  return readStored()?.username ?? '';
}

/** The hub turned the login itself down: it ran out, or it is from before a password reset. */
export function loginRefused(error: unknown): boolean {
  return error instanceof HubSdkError && (error.code === 'unauthorized' || error.status === 401);
}

/** This account's password was reset: its remembered login is dead, though the token still has time left. */
export function forgetResetLogin(username: string): void {
  if (rememberedUsername() !== normalizeUsername(username)) return;
  forgetAccount();
  forgetTabSessions();
}

/** A reset may have gone through without an answer. Asks the hub whether the remembered login still works, and drops it if not. */
export async function recheckLogin(): Promise<void> {
  await resume(undefined, readStored()?.token).catch(() => undefined);
}

/** Has the account said it is 18 or older? False too when the hub could not read it: then the player is asked. */
export function saidMature(profile: object): boolean {
  return (profile as { account?: HubAccountView }).account?.matureOk === true;
}

/**
 * Stores the player's yes on the account, before the ticket: `portal.enter` refuses a mature game
 * without it. A hub that cannot store it does not ask for it either, so only silence stops the launch.
 */
export async function storeMatureYes(client: Pick<NakamaClient, 'rpc'>, token: string): Promise<void> {
  try {
    await client.rpc('account.mature_set', { ok: true }, { token });
  } catch (error) {
    if (serverSilent(error) || loginRefused(error)) throw error;
  }
}

/**
 * With a `userId`, only while that account is the remembered one: another tab may have logged in as
 * somebody else since. False when it was left alone. The player's look and trip stay for the next log-in,
 * which must know whose they are.
 */
export function forgetAccount(userId?: string): boolean {
  const stored = readStored();
  if (userId !== undefined && stored && ownerOf(stored.token) !== userId) return false;
  setOwners(owners());
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    // Nothing stored.
  }
  return true;
}

/** Guest is remembered for this tab only, so a game round trip does not ask again. */
export function chooseGuest(): Guest {
  const { tab } = owners();
  if (tab && tab !== GUEST) forgetTabSessions();
  // The look stays with its owner: this browser has the only copy.
  setOwners({ look: '', tab: GUEST });
  try {
    sessionStorage.setItem(GUEST_KEY, '1');
    if (localStorage.getItem(LOOK_FOUND_KEY) === null) localStorage.setItem(LOOK_FOUND_KEY, localStorage.getItem(LOOK_KEY) ?? '{}');
  } catch {
    // Still a guest for this page load.
  }
  return { kind: 'guest' };
}

/** `GUEST_KEY` holds the guest's user id once the hub has said it, and '1' until then. */
function guestMark(): string {
  try {
    return sessionStorage.getItem(GUEST_KEY) ?? '';
  } catch {
    return '';
  }
}

export function guestThisTab(): boolean {
  const mark = guestMark();
  return mark !== '' && mark !== ASKED;
}

/** The hub has said which guest this tab plays as. */
export function rememberGuest(userId: string): void {
  if (!guestThisTab()) return;
  try {
    sessionStorage.setItem(GUEST_KEY, userId);
  } catch {
    // Still a guest for this page load.
  }
}

/**
 * Another tab has made an account of this tab's guest, and this browser remembers it: the tab goes on as
 * that account, with the guest's trip. A new log-in of the device would be a new, empty guest.
 */
export function guestHasAccount(userId = guestMark()): boolean {
  const stored = readStored();
  if (!stored || !userId || ownerOf(stored.token) !== userId) return false;
  forgetGuest();
  setOwners({ look: '', tab: userId });
  return true;
}

/**
 * "Sign up or log in" of the guest `userId`. Signing up turns this guest into the account: same player, same
 * look. The page that loads next asks, also when the browser remembers somebody else.
 */
export function leaveGuest(userId: string): void {
  if (guestHasAccount(userId)) return;
  signOut(true, userId);
  try {
    sessionStorage.setItem(GUEST_KEY, ASKED);
  } catch {
    // Storage is blocked: nobody is remembered either, so the page asks anyway.
  }
}

/** The player has pressed "Sign up or log in" in this tab, and nobody has entered since. */
export function askedThisTab(): boolean {
  return guestMark() === ASKED;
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
    const keys: string[] = [TAB_OWNER_KEY];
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
const LOOK_KEY = 'hub.look.v1';
const PLAYER_KEYS = [LOOK_KEY, 'hub:relics:hidden', 'hub:pet', 'hub:last-game'];
/** The look as a guest found it. One that differs by the time they log in is their own work. */
const LOOK_FOUND_KEY = 'hub:look-found';

function forgetPlayer(): void {
  try {
    for (const key of [...PLAYER_KEYS, LOOK_OWNER_KEY, LOOK_FOUND_KEY]) localStorage.removeItem(key);
  } catch {
    // Nothing stored.
  }
}

/** The account whose `PLAYER_KEYS` this browser holds. */
const LOOK_OWNER_KEY = 'hub:look-owner';
/** The player whose trip, match and game sessions this tab holds: an account's user id, or `GUEST`. */
const TAB_OWNER_KEY = 'hub:tab-owner';
const GUEST = 'guest';

interface Owners {
  look: string;
  tab: string;
}

/** '' when nobody knows. Players from before the two keys: the remembered login says it, as it did then. */
function owners(): Owners {
  const stored = readStored();
  const remembered = stored ? ownerOf(stored.token) : '';
  const tab = guestThisTab() ? GUEST : remembered;
  try {
    return { look: localStorage.getItem(LOOK_OWNER_KEY) ?? remembered, tab: sessionStorage.getItem(TAB_OWNER_KEY) ?? tab };
  } catch {
    return { look: remembered, tab };
  }
}

function setOwners({ look, tab }: Owners): void {
  try {
    if (tab) sessionStorage.setItem(TAB_OWNER_KEY, tab);
    if (look) localStorage.setItem(LOOK_OWNER_KEY, look);
  } catch {
    // Private mode: nothing of the player is stored either.
  }
}

/** Whose name and look a plaza reads that loads with this page. */
export const lookReadFrom = owners().look;

/** What a guest has changed of the look they found, or null. The rest is still the last player's: the name, the character. */
function guestsLook(): string | null {
  try {
    const found = localStorage.getItem(LOOK_FOUND_KEY);
    const now = localStorage.getItem(LOOK_KEY);
    if (found === null || now === null || now === found) return null;
    const before = JSON.parse(found) as Record<string, unknown>;
    const changed = Object.entries(JSON.parse(now) as Record<string, unknown>).filter(([field, value]) => value !== before[field]);
    return JSON.stringify(Object.fromEntries(changed));
  } catch {
    return null;
  }
}

/**
 * Every way into an account comes through here: log-in, sign-up, the plaza that opens again and "Continue
 * to <game> as kenji". What the browser and the tab hold of somebody else goes; the look a guest made here
 * does not. `wasGuest`: a claim has turned this tab's guest into the account, so the guest's trip is its own.
 */
function playAs(userId: string, { wasGuest = false, tabOnly = false }: { wasGuest?: boolean; tabOnly?: boolean } = {}): void {
  const { look, tab } = owners();
  if (tab !== userId && !(wasGuest && (!tab || tab === GUEST))) forgetTabSessions();
  forgetGuest();
  setOwners({ look: '', tab: userId });
  if (tabOnly) return;
  try {
    // A look without an owner is a guest's, and stays.
    if (look !== '' && look !== userId) {
      const made = guestsLook();
      forgetPlayer();
      if (made) localStorage.setItem(LOOK_KEY, made);
    }
    localStorage.removeItem(LOOK_FOUND_KEY);
  } catch {
    // Private mode: nothing of the player is stored.
  }
  setOwners({ look: userId, tab: userId });
}

/**
 * `keepPlayer`: a guest on the way to signing up is the same player, and keeps their name and look.
 * `userId`: who this tab plays as. An account that another tab has switched to stays, with its look.
 */
export function signOut(keepPlayer = false, userId?: string): void {
  if (forgetAccount(userId) && !keepPlayer) forgetPlayer();
  forgetGuest();
  forgetTabSessions();
}

/** The hub gets this long to end the player's game sessions. */
export const SIGN_OUT_WAIT_MS = 3_000;
export const SIGNED_OUT_HERE = 'You are signed out here. Close any open game tabs on this computer.';
const SIGNED_OUT_HERE_KEY = 'hub:signed-out-here';

/**
 * Sign-out of an account. `endGames` calls `account.sign_out`, so a game opened next in this browser does
 * not go on as this player. This browser forgets the account whether or not that worked; if it did not,
 * the page that loads next says so.
 */
export async function leaveAccount(endGames: () => Promise<unknown>, userId?: string): Promise<void> {
  const ended = await withTimeout(endGames(), SIGN_OUT_WAIT_MS).then(() => true, () => false);
  signOut(false, userId);
  if (ended) return;
  try {
    sessionStorage.setItem(SIGNED_OUT_HERE_KEY, '1');
  } catch {
    // Storage is blocked: the account was not remembered either.
  }
}

export const SESSION_ENDED = 'Your session ended. Log in again.';
/** The player whose login ended in the open plaza, for the page that loads next. */
const SESSION_ENDED_KEY = 'hub:session-ended';

/**
 * The open plaza cannot go on as `player`, and its page loads again. `now` is the account that another tab
 * has switched to; null when nothing is left of the login. Leaves the next page what it needs.
 */
export function handOver({ userId, username }: { userId: string; username: string }, now: { userId: string } | null): void {
  if (now) {
    // The last player's look goes now. The next page would find it and load once more.
    playAs(now.userId);
    return;
  }
  try {
    sessionStorage.setItem(SESSION_ENDED_KEY, JSON.stringify({ userId, username }));
  } catch {
    // Storage is blocked: the next page knows nobody and shows the form to sign up, without a word.
  }
}

/**
 * The hub turned something down in the open plaza. When it was the login of an account, that was ended on
 * another device (a password reset, a deletion), whatever time the token has left. `came` is how the player
 * entered. The hub gets 4 s to say what is left of the login.
 *
 * True when the login is renewed: `came` and `session` have the new token. Otherwise the page loads again,
 * because the login is over or another tab has switched the account, or nothing is known and nothing changes.
 */
export async function afterRefusal(error: unknown, came: Promise<HubEntry>, session: { token: string } | undefined, loadAgain: () => void): Promise<boolean> {
  if (!loginRefused(error)) return false;
  const entry = await came;
  if (entry.kind !== 'account') return false;
  const { userId } = entry;
  // The stored login is asked about, also when it is newer than the refused one: another tab of this player
  // may have renewed it before it ended. One request for each refusal, and a renewal leaves other tabs' tokens good.
  const renewal = resume(userId, readStored()?.token).then((account) => {
    // A login that is renewed after the 4 s still counts, for the next try.
    if (account?.userId === userId) for (const holder of [entry, session]) if (holder) holder.token = account.token;
    return account;
  });
  let account: SignedIn | null;
  try {
    account = await withTimeout(renewal, REOPEN_WAIT_MS);
  } catch {
    // Offline, silent or throttled: the login may still be good. When it turns out to be over after the 4 s,
    // the page stays, and the one that the player loads next says so.
    void renewal.then((late) => { if (!late) handOver(entry, null); }, () => undefined);
    return false;
  }
  if (account?.userId === userId) return true;
  handOver(entry, account);
  loadAgain();
  return false;
}

/**
 * The name of the player whose login ended before this page loaded, once. '' when they have signed out in
 * this browser since, or before in another tab: then the name must not come back. Only a sign-out or the
 * next player takes away whose look the browser holds; a login that ends leaves it.
 */
export function takeEndedLogin(): string {
  try {
    const note = sessionStorage.getItem(SESSION_ENDED_KEY);
    sessionStorage.removeItem(SESSION_ENDED_KEY);
    const { userId, username } = JSON.parse(note ?? '{}') as { userId?: string; username?: string };
    return userId && username && owners().look === userId ? username : '';
  } catch {
    return '';
  }
}

/** The sentence for a sign-out the hub did not confirm, once. */
export function takeSignedOutNotice(): string {
  try {
    if (sessionStorage.getItem(SIGNED_OUT_HERE_KEY) === null) return '';
    sessionStorage.removeItem(SIGNED_OUT_HERE_KEY);
    return SIGNED_OUT_HERE;
  } catch {
    return '';
  }
}
