import { resolveHubEnv, type HubSdkEnv } from './env';
import { HubSdkError } from './errors';
import { sessionVarsFromToken, tokenExpiryMs, userIdFromToken, type CustomAuthResult, type NakamaClient } from './nakama';
import { getOrCreateDeviceId } from './storage';
import { EMPTY_SAVE, encodeSave, readSaveResult } from './save';
import { readTicketParam, stripTicketParam } from './ticket';
import {
  GAME_IDS,
  canonicalGameId,
  isBoardId,
  isRelicId,
  type EarnResult,
  type EventResult,
  type ExchangeResult,
  type GameId,
  type HubSdk,
  type HubSessionInfo,
  type HubGateView,
  type InitResult,
  type LeaderboardTop,
  type ScoreResult,
  type RedeemedSession,
  type RelicId,
  type SellResult,
  type SpendResult,
  type TicketBalanceResult,
} from './types';

/**
 * IndexedDB database of SDK 0.12.0 and older for earn, event, and exchange writes that have not
 * been acked. Its rows are keyed by idempotency key alone, so two players or two games on one
 * origin could share a row (HUB-003). From 0.13.0 the SDK only drains it: each row moves to
 * `HUB_OUTBOX_DB_SCOPED` under its owner and is deleted here. Games still on an older SDK keep
 * using it, which is why its name, version and key path stay as they were.
 */
export const HUB_OUTBOX_DB = 'hub-outbox';
/** 0.13.0: unacked writes, one row per (player, game, idempotency key). */
export const HUB_OUTBOX_DB_SCOPED = 'hub-outbox-scoped';
const OUTBOX_STORE = 'writes';

type EconomyRpc = 'session.event' | 'tickets.earn' | 'tickets.exchange' | 'tickets.spend' | 'tickets.sell';

interface OutboxRecord {
  /** Row id in `HUB_OUTBOX_DB_SCOPED`: player, game and key (`rowId`). Absent on rows from 0.12.0. */
  id?: string;
  rpc: EconomyRpc;
  body: Record<string, unknown>;
  /** The idempotency key sent to the server. */
  key: string;
  token: string;
  gameId: string;
}

interface LiveSession {
  game: GameId;
  playerId: string;
  ranked: boolean;
  sid: string;
  token: string;
  /** Kept so realtime can refresh a long session. Older caches have none. */
  refreshToken?: string;
  effects: Record<string, number | boolean | string>;
  relics: RelicId[];
  /** Relic ids from the server that this SDK version does not know. Older caches have none. */
  otherRelics?: string[];
  ticketsCapLeft: number;
}

const memoryWrites = new Map<string, OutboxRecord>();

/** `earnTickets` answer when there is no live session: nothing was sent (0.12.0). */
export const NO_SESSION_EARN: Readonly<EarnResult> = Object.freeze({ balance: 0, capped: false, ok: false, reason: 'no_session' });

function flatEffects(value: unknown): Record<string, number | boolean | string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, number | boolean | string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'number' || typeof item === 'boolean' || typeof item === 'string') out[key] = item;
  }
  return out;
}

function asRelics(value: unknown): RelicId[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is RelicId => typeof item === 'string' && isRelicId(item));
}

/** Shape of a server Relic id. Anything else from the wire is noise and is dropped. */
const RELIC_ID_SHAPE = /^[a-z0-9_]{1,48}$/;
const warnedRelics = new Set<string>();

/**
 * Relic ids the server sent that this SDK version does not know, for example a Relic added in a
 * hub release the game has not re-vendored yet. They are kept apart (`InitResult.otherRelics`)
 * instead of being dropped, so `relics` stays the typed canonical list.
 */
function otherRelicIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || isRelicId(item) || !RELIC_ID_SHAPE.test(item) || out.includes(item)) continue;
    out.push(item);
    noteUnknownRelic(item);
  }
  return out;
}

function noteUnknownRelic(id: string): void {
  if (warnedRelics.has(id)) return;
  warnedRelics.add(id);
  if (typeof console !== 'undefined') console.warn(`[hub-sdk] Relic "${id}" is newer than this SDK; re-vendor @metaverse/hub-sdk to type it.`);
}

function clockMs(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function cloneBody(body: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
}

function useIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

/**
 * One open handle per database per page, shared by every read and write. It is dropped (and the
 * next call reopens) when the open fails, the browser closes it, or another tab upgrades the database.
 */
const outboxDbs = new Map<string, Promise<IDBDatabase>>();

function openOutbox(name: string): Promise<IDBDatabase> {
  const open = outboxDbs.get(name);
  if (open) return open;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const keyPath = name === HUB_OUTBOX_DB ? 'key' : 'id';
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath });
    };
    request.onsuccess = () => {
      const db = request.result;
      const forget = (): void => {
        if (outboxDbs.get(name) === opening) outboxDbs.delete(name);
      };
      db.onversionchange = () => {
        forget();
        db.close();
      };
      db.onclose = forget;
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('indexedDB open failed'));
  });
  outboxDbs.set(name, opening);
  opening.catch(() => {
    if (outboxDbs.get(name) === opening) outboxDbs.delete(name);
  });
  return opening;
}

/** Test hook: close and forget the shared handles (fake-indexeddb resets between cases). */
export function resetOutboxHandle(): void {
  const dbs = [...outboxDbs.values()];
  outboxDbs.clear();
  for (const db of dbs) void db.then((d) => d.close()).catch(() => undefined);
}

function requestDone<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('indexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('indexedDB transaction aborted'));
  });
}

async function withStore<T>(name: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T> | T): Promise<T> {
  let db = await openOutbox(name);
  let tx: IDBTransaction;
  try {
    tx = db.transaction(OUTBOX_STORE, mode);
  } catch (error) {
    // Only a handle closed under us (InvalidStateError) is retried, once, with a fresh one.
    if ((error as { name?: unknown } | null)?.name !== 'InvalidStateError') throw error;
    outboxDbs.delete(name);
    try {
      db.close();
    } catch {
      // Already closed.
    }
    db = await openOutbox(name);
    tx = db.transaction(OUTBOX_STORE, mode);
  }
  const done = transactionDone(tx);
  const result = await run(tx.objectStore(OUTBOX_STORE));
  await done;
  return result;
}

function tokenUser(token: string): string | null {
  try {
    return userIdFromToken(token);
  } catch {
    return null;
  }
}

/**
 * A row's id: the player (from its token), the game and the idempotency key. The server keys
 * idempotency by (player, key), so the same key from two players, or from two games, is two writes.
 */
function rowId(record: Pick<OutboxRecord, 'token' | 'gameId' | 'key'>): string {
  return JSON.stringify([tokenUser(record.token) ?? '', record.gameId, record.key]);
}

async function readWrite(id: string): Promise<OutboxRecord | null> {
  if (!useIndexedDb()) return memoryWrites.get(id) ?? null;
  return withStore(HUB_OUTBOX_DB_SCOPED, 'readonly', (store) => requestDone<OutboxRecord | undefined>(store.get(id))).then((row) => row ?? null);
}

async function listWrites(): Promise<OutboxRecord[]> {
  if (!useIndexedDb()) return [...memoryWrites.values()];
  return withStore(HUB_OUTBOX_DB_SCOPED, 'readonly', (store) => requestDone<OutboxRecord[]>(store.getAll()));
}

async function putWrite(record: OutboxRecord): Promise<void> {
  const row = record.id ? record : { ...record, id: rowId(record) };
  if (!useIndexedDb()) {
    memoryWrites.set(row.id!, row);
    return;
  }
  await withStore(HUB_OUTBOX_DB_SCOPED, 'readwrite', (store) => {
    store.put(row);
  });
}

/** Commit the record before any RPC. An existing row (same player, game and key) is left untouched. */
async function remember(record: OutboxRecord): Promise<OutboxRecord> {
  const id = rowId(record);
  const existing = await readWrite(id);
  if (existing) return existing;
  const stored = { ...record, id, body: cloneBody(record.body) };
  await putWrite(stored);
  return stored;
}

/**
 * Move rows a 0.12.0 SDK left in `HUB_OUTBOX_DB` into the scoped outbox, then delete them there.
 * Each keeps its idempotency key, so a row an older game sends at the same time is applied once.
 */
async function adoptLegacyWrites(): Promise<void> {
  if (!useIndexedDb()) return;
  let rows: OutboxRecord[];
  try {
    rows = await withStore(HUB_OUTBOX_DB, 'readonly', (store) => requestDone<OutboxRecord[]>(store.getAll()));
  } catch (error) {
    console.warn('hub-sdk: could not read the old outbox; its writes wait for the next init', error);
    return;
  }
  for (const row of rows) {
    if (!row || typeof row.key !== 'string' || typeof row.token !== 'string' || typeof row.rpc !== 'string') continue;
    try {
      await remember({ rpc: row.rpc, body: row.body ?? {}, key: row.key, token: row.token, gameId: typeof row.gameId === 'string' ? row.gameId : '' });
      await withStore(HUB_OUTBOX_DB, 'readwrite', (store) => {
        store.delete(row.key);
      });
    } catch (error) {
      console.warn(`hub-sdk: could not move old outbox row ${row.key}; left queued`, error);
    }
  }
}

/**
 * The token's game session is gone: closed by a newer portal, by exit, or past its
 * lease. Nakama answers an expired JWT with HTTP 401.
 */
function deadSession(error: unknown): boolean {
  if (!(error instanceof HubSdkError)) return false;
  if (error.code === 'session_closed' || error.code === 'unauthorized' || error.code === 'not_game_session') return true;
  return error.code === 'rpc_failed' && error.status === 401;
}

/** The access token itself was refused (an expired 2 h JWT). A refresh can cure it. */
function expiredToken(error: unknown): boolean {
  if (!(error instanceof HubSdkError)) return false;
  return error.code === 'unauthorized' || (error.code === 'rpc_failed' && error.status === 401);
}

/**
 * The refresh itself was refused: the refresh token is expired or revoked, or the answer
 * had no token. A network failure, a 5xx, a 408 or a 429 is not a refusal.
 */
function refreshRefused(error: unknown): boolean {
  if (!(error instanceof HubSdkError)) return false;
  // 408 (timeout) and 429 (throttled) say "try again later", not "this token is no good".
  if (error.status === 408 || error.status === 429) return false;
  if (error.status !== undefined) return error.status >= 400 && error.status < 500;
  return error.code === 'auth_failed' || error.code === 'bad_token' || error.code === 'unauthorized';
}

/**
 * Codes a later attempt of the same write can still pass: a 2xx `{error}` body such as
 * `rate_limited` or `too_soon` (the session is younger than the server's minimum, 0.12.0), and the
 * SDK's own request `timeout` (0.12.0; the server may or may not have applied it, and the same key
 * replays the stored answer).
 */
const RETRY_CODES = new Set(['rate_limited', 'too_soon', 'timeout', 'maintenance', 'missing_ticket_key', 'missing_recovery_pepper']);

/**
 * The server answered this write with a final refusal in a 2xx `{error}` body:
 * amount_over_rule, a Ticket cap, idempotency_mismatch, unknown_reason, bad_amount and
 * the like. Resending the same body and key gets the same answer, so the outbox drops
 * the row. A network failure, any HTTP error status (5xx, or 401 for an expired token),
 * anything `HubSdkError.retryable` (`maintenance` included, 0.13.0) and a session problem
 * (deadSession) are not final and stay queued.
 */
function finalRefusal(error: unknown): boolean {
  if (!(error instanceof HubSdkError)) return false;
  if (error.status !== undefined || error.code === 'rpc_failed' || error.retryable) return false;
  return !deadSession(error) && !RETRY_CODES.has(error.code);
}

async function forget(row: OutboxRecord): Promise<void> {
  const id = row.id ?? rowId(row);
  if (!useIndexedDb()) {
    memoryWrites.delete(id);
    return;
  }
  await withStore(HUB_OUTBOX_DB_SCOPED, 'readwrite', (store) => {
    store.delete(id);
  });
}

/**
 * Hub SDK backed by Nakama. A `#t=` ticket is exchanged with `authenticateCustom`
 * (`t:` + ticket, create=false) and the server key only. Without a ticket or a
 * cached session every call no-ops so the game still runs standalone.
 */
export function createLiveHubSdk(env: HubSdkEnv, client: NakamaClient): HubSdk {
  const resolved = resolveHubEnv(env);
  let active: LiveSession | null = null;

  function sessionKey(game: GameId): string {
    return `hub:${game}:session`;
  }

  function readCached(game: GameId): LiveSession | null {
    const raw = resolved.session.getItem(sessionKey(game));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<LiveSession>;
      if (parsed.game !== game || !parsed.token || !parsed.playerId || !parsed.sid) return null;
      if (typeof parsed.ranked !== 'boolean') return null;
      return {
        game,
        playerId: parsed.playerId,
        ranked: parsed.ranked,
        sid: parsed.sid,
        token: parsed.token,
        refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
        effects: flatEffects(parsed.effects),
        relics: asRelics(parsed.relics),
        ticketsCapLeft: typeof parsed.ticketsCapLeft === 'number' ? parsed.ticketsCapLeft : 0,
      };
    } catch {
      resolved.session.removeItem(sessionKey(game));
      return null;
    }
  }

  function writeCached(session: LiveSession): void {
    for (const game of GAME_IDS) resolved.session.removeItem(sessionKey(game));
    resolved.session.setItem(sessionKey(session.game), JSON.stringify(session));
    active = session;
    ended = null;
    scheduleRenew(session);
  }

  function sessionInfo(session: LiveSession): HubSessionInfo {
    return {
      token: session.token,
      playerId: session.playerId,
      game: session.game,
      ranked: session.ranked,
      expiresAt: tokenExpiryMs(session.token),
    };
  }

  let shownItems: string[] | undefined;
  let shownGates: HubGateView[] | undefined;

  /** Copy items and gates. Drop any missing-item list a payload might carry. */
  function readInventory(profile: { items?: unknown; gates?: unknown }): void {
    shownItems = undefined;
    shownGates = undefined;
    if (Array.isArray(profile.items)) {
      const items: string[] = [];
      for (const id of profile.items) {
        if (typeof id === 'string' && id && !id.includes('://') && !id.includes('/')) items.push(id);
      }
      shownItems = items;
    }
    if (!Array.isArray(profile.gates)) return;
    const gates: HubGateView[] = [];
    for (const row of profile.gates) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const gate = row as Record<string, unknown>;
      if (typeof gate.gateId !== 'string' || !gate.gateId) continue;
      const target = typeof gate.target === 'string' ? gate.target : null;
      gates.push({
        gateId: gate.gateId,
        unlocked: gate.unlocked === true,
        actionType: typeof gate.actionType === 'string' ? gate.actionType : '',
        target: target && !target.includes('://') && !target.includes('/') ? target : null,
        lockedHintPool: typeof gate.lockedHintPool === 'string' && gate.lockedHintPool ? gate.lockedHintPool : null,
      });
    }
    shownGates = gates;
  }

  function withInventory(result: InitResult): InitResult {
    if (shownItems) result.items = shownItems;
    if (shownGates) result.gates = shownGates;
    return result;
  }

  function profileOf(session: LiveSession, serverTime: number): InitResult {
    return {
      playerId: session.playerId,
      ranked: session.ranked,
      relics: [...session.relics],
      ...(session.otherRelics?.length ? { otherRelics: [...session.otherRelics] } : {}),
      effects: { ...session.effects },
      ticketsCapLeft: session.ticketsCapLeft,
      serverTime,
    };
  }

  function standalone(serverTime: number): InitResult {
    active = null;
    clearRenew();
    return {
      playerId: getOrCreateDeviceId(resolved.local),
      ranked: false,
      relics: [],
      effects: {},
      ticketsCapLeft: 0,
      serverTime,
    };
  }

  function noteGrant(session: LiveSession, response: unknown): void {
    if (!response || typeof response !== 'object') return;
    const granted = (response as { granted?: unknown }).granted;
    if (typeof granted !== 'string') return;
    if (!isRelicId(granted)) {
      const other = otherRelicIds([granted]);
      if (!other.length || session.otherRelics?.includes(granted)) return;
      session.otherRelics = [...(session.otherRelics ?? []), granted];
      writeCached(session);
      return;
    }
    if (session.relics.includes(granted)) return;
    session.relics.push(granted);
    writeCached(session);
  }

  /**
   * One attempt. A lost response rejects and leaves the queued record in place. A final
   * refusal from the server drops the record and still rejects, so the caller sees it.
   */
  async function transmit(row: OutboxRecord): Promise<unknown> {
    let response: unknown;
    try {
      response = await client.rpc(row.rpc, { ...row.body, key: row.key }, { token: row.token });
    } catch (error) {
      if (finalRefusal(error)) await forget(row).catch(() => undefined);
      throw error;
    }
    await forget(row);
    if (active && row.gameId === active.game && row.rpc === 'session.event') noteGrant(active, response);
    return response;
  }

  /**
   * A queued row keeps the token it was first sent with. When that session has since
   * closed, the same player's live session for the same game carries it instead.
   * The server keys idempotency by (user, key) and checks it before the session, so
   * a row the old session already applied returns its saved response, not a second
   * credit. Another player's or another game's row is never re-pointed.
   */
  async function rebind(row: OutboxRecord): Promise<OutboxRecord> {
    if (!active || row.gameId !== active.game || row.token === active.token) return row;
    const owner = tokenUser(row.token);
    if (!owner || owner !== tokenUser(active.token)) return row;
    const next = { ...row, token: active.token };
    await putWrite(next);
    return next;
  }

  async function sendOnce(session: LiveSession, rpc: EconomyRpc, key: string, body: Record<string, unknown>): Promise<unknown> {
    const row = await remember({ rpc, body, key, token: session.token, gameId: session.game });
    // rebind inside: after a refresh the row moves onto the new token before the retry.
    return authed(session, async () => transmit(await rebind(row)));
  }

  /** End the active session: closed by a newer portal or by exit, or past its lease. */
  function dropActive(): void {
    if (active) resolved.session.removeItem(sessionKey(active.game));
    active = null;
    shownItems = undefined;
    shownGates = undefined;
    clearRenew();
  }

  /**
   * One refresh in flight per refresh token, shared by init(), refreshSession() and the
   * realtime getToken path (which calls refreshSession). Nakama may rotate refresh tokens,
   * so sending the same one twice can get the second call refused.
   */
  let refreshing: { refreshToken: string; promise: Promise<{ token: string; refreshToken: string }> } | null = null;

  function refreshShared(refreshToken: string): Promise<{ token: string; refreshToken: string }> {
    if (refreshing && refreshing.refreshToken === refreshToken) return refreshing.promise;
    if (!client.sessionRefresh) return Promise.reject(new HubSdkError('auth_failed', 'Session refresh is unavailable'));
    const promise = client.sessionRefresh(refreshToken).finally(() => {
      if (refreshing && refreshing.promise === promise) refreshing = null;
    });
    refreshing = { refreshToken, promise };
    return promise;
  }

  /** A session for this game holding a different token than `staleToken`: someone already refreshed. */
  function newerSession(game: GameId, staleToken: string): LiveSession | null {
    if (active && active.game === game && active.token !== staleToken) return active;
    const cached = readCached(game);
    return cached && cached.token !== staleToken ? cached : null;
  }

  /**
   * Set when a refresh was refused for a session that had already expired (0.13.0): the session
   * ended mid-visit. Saves then reject with it instead of resolving as a standalone no-op, so a
   * progress store does not report a write that never happened as synced.
   */
  let ended: HubSdkError | null = null;
  /** Refresh this long before the access token expires, on any game RPC. */
  const REFRESH_AHEAD_MS = 300_000;
  /** The renewal timer fires this long before expiry, so a page-exit keepalive never carries a dead token. */
  const RENEW_TIMER_AHEAD_MS = 600_000;
  let renewTimer: ReturnType<typeof setTimeout> | null = null;

  function clearRenew(): void {
    if (renewTimer !== null) clearTimeout(renewTimer);
    renewTimer = null;
  }

  /**
   * A keepalive `save.put` on page exit cannot wait for a refresh, so the access token is renewed
   * on a timer RENEW_TIMER_AHEAD_MS before it expires (HUB-001). A token that already has less
   * time left is renewed by the next RPC instead.
   */
  function scheduleRenew(session: LiveSession): void {
    clearRenew();
    const expiresAt = tokenExpiryMs(session.token);
    if (!expiresAt || !session.refreshToken || !client.sessionRefresh || typeof setTimeout !== 'function') return;
    const delay = expiresAt - RENEW_TIMER_AHEAD_MS - resolved.now();
    if (delay < 0) return;
    renewTimer = setTimeout(() => {
      renewTimer = null;
      if (active === session) void renew(session, session.token, false).catch(() => undefined);
    }, delay);
    // Do not hold a Node test process (or a worker) open for a timer two hours away.
    (renewTimer as { unref?: () => void }).unref?.();
  }

  /**
   * Refresh `session`, whose access token is `staleToken`, through the shared single-flight
   * refresh. True when the session now holds a newer token.
   *
   * - Someone already refreshed it (this or another SDK in the tab): use that token.
   * - The refresh failed for a network reason (offline, 5xx, 408, 429): false, keep the token.
   * - The refresh was refused: when `expired`, the session has ended. It is dropped, and this
   *   rejects with `session_closed` (later saves reject the same way). Otherwise false: the
   *   token still works for now.
   */
  async function renew(session: LiveSession, staleToken: string, expired: boolean): Promise<boolean> {
    if (session.token !== staleToken) return true;
    if (!session.refreshToken || !client.sessionRefresh) return false;
    let fresh: { token: string; refreshToken: string };
    try {
      fresh = await refreshShared(session.refreshToken);
    } catch (error) {
      if (session.token !== staleToken) return true;
      if (!refreshRefused(error)) return false;
      const newer = newerSession(session.game, staleToken);
      if (newer && newer !== session) {
        session.token = newer.token;
        session.refreshToken = newer.refreshToken ?? session.refreshToken;
        if (active === session) writeCached(session);
        return true;
      }
      if (!expired) return false;
      const closed = new HubSdkError('session_closed', 'The hub session has ended; re-enter from the hub to keep saving');
      if (active === session) {
        dropActive();
        ended = closed;
      }
      throw closed;
    }
    if (session.token === staleToken) {
      session.token = fresh.token;
      session.refreshToken = fresh.refreshToken || session.refreshToken;
      if (active === session) writeCached(session);
    }
    return true;
  }

  /**
   * Run one game RPC on `session` with a live token (HUB-001): refresh first when the token
   * expires within REFRESH_AHEAD_MS, and on a 401 refresh once and retry once. `run` gets the
   * token to send.
   */
  async function authed<T>(session: LiveSession, run: (token: string) => Promise<T>): Promise<T> {
    const expiresAt = tokenExpiryMs(session.token);
    if (expiresAt && expiresAt - resolved.now() <= REFRESH_AHEAD_MS) {
      await renew(session, session.token, expiresAt <= resolved.now());
    }
    const token = session.token;
    try {
      return await run(token);
    } catch (error) {
      if (!expiredToken(error)) throw error;
      if (!(await renew(session, token, true))) throw error;
      return run(session.token);
    }
  }

  /** The live session for a save call, or null standalone. A session that ended mid-visit throws. */
  function saveSession(): LiveSession | null {
    if (active) return active;
    if (ended) throw ended;
    return null;
  }

  function warnRow(what: string, error: unknown): void {
    // A HubSdkError is a server or session answer and is expected here. Anything else may be
    // a bug, so say so instead of hiding it.
    if (error instanceof HubSdkError) return;
    console.warn(`hub-sdk: ${what}; left queued`, error);
  }

  /**
   * Send the queued rows. Every game shares the `hub-outbox` database on one origin.
   *
   * - This game's rows may move onto this session's token (rebind).
   * - Another game's row (or one with no game) goes out on its own stored token only, so a
   *   game the player never relaunches still gets its writes delivered. It is never
   *   re-pointed, it is dropped only on its own final refusal, and its failure never
   *   affects this game.
   *
   * No single row fails init:
   * - a final refusal is dropped by transmit (the write that queued it already got that error);
   * - a row on a dead session this session cannot carry waits for its own player's next session;
   * - a network failure, an HTTP error or a storage error leaves the row queued for the
   *   next init, and the rows after it are still sent.
   *
   * profile.get does not report a closed session today, so a row on this session's own token
   * that comes back dead is the signal: the session ends (standalone, cache cleared) and no
   * more rows go out on that token.
   */
  async function drain(game: GameId): Promise<void> {
    await adoptLegacyWrites();
    let rows: OutboxRecord[];
    try {
      rows = await listWrites();
    } catch (error) {
      console.warn('hub-sdk: could not read the outbox; queued writes wait for the next init', error);
      return;
    }
    let deadToken: string | null = null;
    let timedOut = false;
    for (const queued of rows) {
      // The server did not answer a row in time: it is unreachable or hung. The rest wait for the
      // next init instead of each holding init for another request timeout (0.12.0).
      if (timedOut) break;
      const own = typeof queued.gameId === 'string' && canonicalGameId(queued.gameId) === game;
      if (!own) {
        // Another game's row on an expired token can only land through its own game's rebind.
        const expiresAt = tokenExpiryMs(queued.token);
        if (expiresAt && expiresAt <= resolved.now()) continue;
      }
      let row = queued;
      const session = active;
      try {
        if (own) row = await rebind(queued);
        if (deadToken !== null && row.token === deadToken) continue;
        if (own && session && row.token === session.token) await authed(session, async () => transmit(await rebind(row)));
        else await transmit(row);
      } catch (error) {
        if (own && session && row.token === session.token && deadSession(error)) {
          deadToken = session.token;
          if (active === session) dropActive();
          continue;
        }
        if (error instanceof HubSdkError && error.code === 'timeout') timedOut = true;
        warnRow(`outbox row ${queued.key} failed`, error);
      }
    }
  }

  async function rememberAuth(game: GameId, auth: CustomAuthResult): Promise<number> {
    const vars = sessionVarsFromToken(auth.token);
    let relics: RelicId[] = [];
    let effects: Record<string, number | boolean | string> = {};
    let ticketsCapLeft = 0;
    let playerId = auth.userId;
    let ranked = vars.ranked === '1';
    let serverTime = 0;
    try {
      const profile = await client.rpc<{
        playerId?: string;
        relics?: unknown;
        ticketsCapLeft?: number;
        effects?: unknown;
        ranked?: boolean;
        serverTime?: number;
        items?: unknown;
        gates?: unknown;
      }>('profile.get', {}, { token: auth.token });
      relics = asRelics(profile.relics);
      effects = flatEffects(profile.effects);
      readInventory(profile);
      if (typeof profile.ticketsCapLeft === 'number') ticketsCapLeft = profile.ticketsCapLeft;
      if (profile.playerId) playerId = profile.playerId;
      if (profile.ranked === true) ranked = true;
      serverTime = clockMs(profile.serverTime);
    } catch {
      // The session token is still valid. The next init can load the profile.
    }
    if (!vars.sid) return serverTime;
    writeCached({
      game,
      playerId,
      ranked,
      sid: vars.sid,
      token: auth.token,
      refreshToken: auth.refreshToken || undefined,
      effects,
      relics,
      ticketsCapLeft,
    });
    return serverTime;
  }

  async function redeemCustom(game: GameId, ticket: string): Promise<RedeemedSession & { serverTime: number }> {
    const authenticateCustom = client.authenticateCustom;
    if (!authenticateCustom) throw new HubSdkError('auth_failed', 'Custom authentication is unavailable');
    const auth = await authenticateCustom(`t:${ticket}`, false, { game });
    const serverTime = await rememberAuth(game, auth);
    return { token: auth.token, refreshToken: auth.refreshToken, serverTime };
  }

  return {
    async redeemTicket({ game: gameId }) {
      const game = canonicalGameId(gameId);
      if (!game) throw new HubSdkError('bad_game', `Unknown game "${gameId}"`);
      const ticket = readTicketParam(resolved.readHash());
      resolved.writeHash(stripTicketParam(resolved.readHash()));
      if (!ticket) throw new HubSdkError('ticket_invalid', 'Missing ticket');
      return redeemCustom(game, ticket);
    },

    async init(gameId) {
      const game = canonicalGameId(gameId);
      if (!game) throw new HubSdkError('bad_game', `Unknown game "${gameId}"`);
      const token = readTicketParam(resolved.readHash());
      let serverTime = 0;
      shownItems = undefined;
      shownGates = undefined;
      ended = null;
      if (token) {
        resolved.writeHash(stripTicketParam(resolved.readHash()));
        const redeemed = await redeemCustom(game, token);
        serverTime = redeemed.serverTime;
        if (!active) throw new HubSdkError('ticket_invalid', 'Redeem did not return a session');
      } else {
        const cached = readCached(game);
        if (!cached) {
          active = null;
        } else {
          type Profile = {
            playerId?: string;
            relics?: unknown;
            ticketsCapLeft?: number;
            serverTime?: number;
            items?: unknown;
            gates?: unknown;
          };
          const loadProfile = (sessionToken: string) => client.rpc<Profile>('profile.get', {}, { token: sessionToken });
          let profile: Profile | null = null;
          let dead = false;
          let current = cached;
          const retryProfile = async (): Promise<void> => {
            try {
              profile = await loadProfile(current.token);
            } catch (retryError) {
              dead = deadSession(retryError);
            }
          };
          try {
            profile = await loadProfile(current.token);
          } catch (error) {
            if (expiredToken(error) && current.refreshToken && client.sessionRefresh) {
              // The 2 h access token lapsed (a tab restored after sleep) while the refresh
              // token and the lease may still hold: refresh, keep it, and retry once.
              const staleToken = current.token;
              try {
                const fresh = await refreshShared(current.refreshToken);
                current.token = fresh.token;
                current.refreshToken = fresh.refreshToken || current.refreshToken;
                writeCached(current);
                await retryProfile();
              } catch (refreshError) {
                // Another path may already have rotated the token: keep that session.
                const newer = refreshRefused(refreshError) ? newerSession(game, staleToken) : null;
                if (newer) {
                  current = newer;
                  await retryProfile();
                } else {
                  dead = refreshRefused(refreshError);
                }
              }
            } else {
              dead = deadSession(error);
            }
          }
          if (dead) {
            // Run standalone until the hub sends a fresh ticket. Do not keep showing it as live.
            resolved.session.removeItem(sessionKey(game));
            active = null;
            clearRenew();
          } else if (profile) {
            const loaded: Profile = profile;
            current.relics = asRelics(loaded.relics);
            current.otherRelics = otherRelicIds(loaded.relics);
            readInventory(loaded);
            if (loaded.playerId) current.playerId = loaded.playerId;
            if (typeof loaded.ticketsCapLeft === 'number') current.ticketsCapLeft = loaded.ticketsCapLeft;
            serverTime = clockMs(loaded.serverTime);
            writeCached(current);
          } else {
            // Offline or a server hiccup: the token may still be good. The next init retries.
            active = current;
          }
        }
      }
      await drain(game);
      return withInventory(active ? profileOf(active, serverTime) : standalone(serverTime));
    },

    async reportEvent(eventId, data, key, opts) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HubSdkError('bad_event', 'Event data must be an object');
      }
      if (!active) return {};
      const body: Record<string, unknown> = { eventId, data };
      if (opts?.godMode === true) body.godMode = true;
      const result = await sendOnce(active, 'session.event', key, body);
      const answer =
        result && typeof result === 'object' ? (result as { granted?: unknown; tickets?: unknown; granted_items?: unknown }) : {};
      const out: EventResult = {};
      if (typeof answer.granted === 'string') {
        if (isRelicId(answer.granted)) out.granted = answer.granted;
        else {
          const [other] = otherRelicIds([answer.granted]);
          if (other) out.grantedOther = other;
        }
      }
      // The server names `tickets` only when this event credited some (a story boss, 0.7.1).
      if (typeof answer.tickets === 'number' && Number.isSafeInteger(answer.tickets) && answer.tickets >= 0) out.tickets = answer.tickets;
      // Pets and other items from `game.item_rule` (migration 0030). Absent from older servers.
      if (Array.isArray(answer.granted_items)) {
        out.granted_items = answer.granted_items.filter((item): item is string => typeof item === 'string' && item.length > 0);
      }
      return out;
    },

    async submitScore(boardId, value, meta) {
      if (!isBoardId(boardId)) throw new HubSdkError('bad_board', `Unknown board "${boardId}"`);
      if (!Number.isFinite(value) || value < 0) throw new HubSdkError('bad_score', 'Score must be a non-negative number');
      // The server owns eligibility (ranked gate, god mode, bounds), so unranked sessions post too.
      if (!active) return;
      const godMode = (meta as { godMode?: unknown } | undefined)?.godMode === true;
      return authed(active, (token) => client.rpc<ScoreResult>('score.submit', { boardId, value, meta: meta ?? {}, godMode }, { token }));
    },

    getSession() {
      return active ? sessionInfo(active) : null;
    },

    async refreshSession() {
      if (!active) return null;
      const session = active;
      const expiresAt = tokenExpiryMs(session.token);
      if (!expiresAt || expiresAt - resolved.now() > 300_000) return sessionInfo(session);
      if (!client.sessionRefresh || !session.refreshToken) return sessionInfo(session);
      const staleToken = session.token;
      let fresh: { token: string; refreshToken: string };
      try {
        fresh = await refreshShared(session.refreshToken);
      } catch (error) {
        // init() or another instance already rotated the token: use that session.
        const newer = active ? newerSession(active.game, staleToken) : null;
        if (newer) return sessionInfo(newer);
        throw error;
      }
      if (active !== session) return active ? sessionInfo(active) : null;
      if (session.token !== staleToken) return sessionInfo(session);
      session.token = fresh.token;
      session.refreshToken = fresh.refreshToken;
      writeCached(session);
      return sessionInfo(session);
    },

    async getLeaderboard(boardId, opts) {
      if (!isBoardId(boardId)) throw new HubSdkError('bad_board', `Unknown board "${boardId}"`);
      const variant = opts?.variant ?? '';
      if (!active) return { boardId, variant, order: boardId === 'hpos10i_act_time' || boardId === 'nobu_trial_time' ? 'asc' : 'desc', rows: [], me: null } satisfies LeaderboardTop;
      const body: Record<string, unknown> = { boardId };
      if (opts?.variant !== undefined) body.variant = opts.variant;
      if (opts?.limit !== undefined) body.limit = opts.limit;
      return authed(active, (token) => client.rpc<LeaderboardTop>('leaderboard.top', body, { token }));
    },

    async loadSave() {
      const session = saveSession();
      if (!session) return { ...EMPTY_SAVE };
      return readSaveResult(await authed(session, (token) => client.rpc('save.get', {}, { token })));
    },

    async writeSave(data, opts) {
      encodeSave(data);
      const session = saveSession();
      if (!session) return { ...EMPTY_SAVE };
      // Only a given ifVersion goes in the body (0.13.0), so a plain write is the same as from 0.12.0.
      const body: Record<string, unknown> = typeof opts?.ifVersion === 'string' ? { data, ifVersion: opts.ifVersion } : { data };
      // keepalive lets the request outlive the page (exitToHub); saves are at most 16 KB, under the 64 KB keepalive budget.
      return readSaveResult(await authed(session, (token) => client.rpc('save.put', body, opts?.keepalive ? { token, keepalive: true } : { token })));
    },

    async feedbackAccess() {
      if (!active) return { ok: false, reason: 'standalone' };
      try {
        const result = await authed(active, (token) => client.rpc<{ username?: string }>('feedback.can', {}, { token }));
        return { ok: true, username: result.username };
      } catch (error) {
        if (error instanceof HubSdkError && error.code !== 'rpc_failed') return { ok: false, reason: error.code };
        return { ok: false, reason: 'offline' };
      }
    },

    async submitFeedback(input) {
      if (!active) throw new HubSdkError('standalone', 'Feedback needs a hub session');
      // Screenshots can be large on a slow link: the upload never times out (0.12.0).
      const result = await authed(active, (token) => client.rpc<{ id: string }>('feedback.submit', input, { token, timeoutMs: 0 }));
      return { id: result.id };
    },

    async earnTickets(amount, reason, key, opts) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!Number.isFinite(amount) || amount <= 0) throw new HubSdkError('bad_amount', 'Ticket amount must be positive');
      if (!reason) throw new HubSdkError('bad_reason', 'A reason is required');
      if (!active) return { ...NO_SESSION_EARN };
      const body: Record<string, unknown> = { amount: Math.floor(amount), reason };
      // Only a true flag is sent, so an ordinary earn has the same body as from an older SDK.
      if (opts?.godMode === true) body.godMode = true;
      return sendOnce(active, 'tickets.earn', key, body) as Promise<EarnResult>;
    },

    async exchange(tickets, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!Number.isFinite(tickets) || tickets <= 0) {
        throw new HubSdkError('bad_amount', 'Exchange amount must be positive');
      }
      if (!active) return { verse: 0, ticketsLeft: 0, balance: 0, receiptId: 'noop', verseCapLeft: 0 };
      return sendOnce(active, 'tickets.exchange', key, { tickets: Math.floor(tickets) }) as Promise<ExchangeResult>;
    },

    async spendTickets(shopId, itemId, packs, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!shopId || !itemId) throw new HubSdkError('unknown_item', 'Unknown item');
      if (!Number.isFinite(packs) || packs <= 0 || Math.floor(packs) !== packs) {
        throw new HubSdkError('bad_amount', 'Quantity must be a positive integer');
      }
      const packsOut = Math.floor(packs);
      if (!active) return { shop_id: shopId, item_id: itemId, packs: packsOut, units: packsOut, spent: 0, balance: 0 };
      return sendOnce(active, 'tickets.spend', key, {
        game: active.game,
        shop_id: shopId,
        item_id: itemId,
        packs: packsOut,
      }) as Promise<SpendResult>;
    },

    async sellItem(shopId, itemId, packs, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!shopId || !itemId) throw new HubSdkError('unknown_item', 'Unknown item');
      if (!Number.isFinite(packs) || packs <= 0 || Math.floor(packs) !== packs) {
        throw new HubSdkError('bad_amount', 'Quantity must be a positive integer');
      }
      const packsOut = Math.floor(packs);
      if (!active) return { shop_id: shopId, item_id: itemId, packs: packsOut, units: packsOut, credited: 0, balance: 0 };
      return sendOnce(active, 'tickets.sell', key, {
        game: active.game,
        shop_id: shopId,
        item_id: itemId,
        packs: packsOut,
      }) as Promise<SellResult>;
    },

    async getTicketBalance() {
      if (!active) return { balance: 0, sessionCapLeft: 0, dailyCapLeft: 0, serverTime: 0 };
      const session = active;
      const body = await authed(session, (token) => client.rpc<TicketBalanceResult>('tickets.balance', { game: session.game }, { token }));
      return {
        balance: typeof body.balance === 'number' ? body.balance : 0,
        sessionCapLeft: typeof body.sessionCapLeft === 'number' ? body.sessionCapLeft : 0,
        dailyCapLeft: typeof body.dailyCapLeft === 'number' ? body.dailyCapLeft : 0,
        serverTime: clockMs(body.serverTime),
      };
    },

    exit(reason) {
      if (!active) return;
      const game = active.game;
      const token = active.token;
      resolved.session.removeItem(sessionKey(game));
      active = null;
      clearRenew();
      resolved.clearBeforeUnload();
      resolved.releasePointer();
      void client.rpc('session.close', { reason: reason ?? '' }, { token, keepalive: true }).catch(() => undefined);
      const base = resolved.hubUrl.replace(/\/$/, '');
      resolved.assign(`${base}/#from=${game}`);
    },
  };
}
