import { resolveHubEnv, type HubSdkEnv } from './env';
import { HubSdkError } from './errors';
import { sessionVarsFromToken, tokenExpiryMs, userIdFromToken, type CustomAuthResult, type NakamaClient } from './nakama';
import { BOARD_ORDER } from './registry.gen.js';
import { getOrCreateDeviceId } from './storage';
import { createLiveFeatures } from './liveFeatures';
import { EMPTY_SAVE, encodeSave, readSaveResult } from './save';
import { readTicketParam, stripTicketParam, withTicketParam } from './ticket';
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
import { beginHubVisit, goSignIn, isVerifiedVisit, visitEnvOf } from './visit';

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

/** What may wait for the player's next session. A purchase may not: it must not happen by itself days later. */
const REWARD_RPCS: ReadonlySet<string> = new Set<EconomyRpc>(['session.event', 'tickets.earn']);

/** Most Tickets one session can credit. A larger single reward never fits, in no session. */
const SESSION_TICKET_CAP = 200;

/** A waiting row is sent again in this visit only when the hub names a time within one session. */
const LONGEST_RETRY_MS = 6 * 3_600_000;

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
  /** The spent ticket that opened this session (0.16.0), so a stale URL that still carries it resumes the session. */
  ticket?: string;
}

/** Rows with no durable copy: there is no IndexedDB, or it refused this row (0.16.0). They last for the page. */
const memoryWrites = new Map<string, OutboxRecord>();

/** Where an SDK keeps its unsent rows. Every page of this origin shares the browser's; a mock hub brings its own. */
interface Outbox {
  memory: Map<string, OutboxRecord>;
  /** Also in IndexedDB. */
  durable: boolean;
}

const BROWSER_OUTBOX: Outbox = { memory: memoryWrites, durable: true };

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

/** Data that cannot be stored cannot be sent either, so this is a final refusal and nothing waits. */
function cloneBody(body: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  } catch {
    throw new HubSdkError('bad_event', 'The data must be plain JSON');
  }
}

/** How long an IndexedDB operation may stay silent before the page stops waiting for it (0.16.1). */
const STORAGE_SILENT_MS = 2000;
/** Operations past that limit and still unanswered. While there is one, rows are kept in memory. */
let silentOps = 0;
/** Ids of the rows that IndexedDB has, or may still get from a write past that limit. */
const inBrowser = new Set<string>();

/**
 * `work`, or a rejection once it has been silent for STORAGE_SILENT_MS: some browsers neither open
 * nor refuse the database, and a reward must not wait for them. IndexedDB is used again as soon as
 * the late answer arrives.
 */
function answered<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      silentOps += 1;
      reject(new Error('indexedDB did not answer'));
    }, STORAGE_SILENT_MS);
    const settle = (): void => {
      clearTimeout(timer);
      if (late) silentOps = Math.max(0, silentOps - 1);
    };
    work.then(
      (value) => {
        settle();
        resolve(value);
      },
      (error: unknown) => {
        settle();
        reject(error);
      },
    );
  });
}

function useIndexedDb(box: Outbox): boolean {
  if (!box.durable || silentOps > 0) return false;
  try {
    return typeof indexedDB !== 'undefined';
  } catch {
    // Some browsers throw on the bare global when site data is blocked.
    return false;
  }
}

let warnedStorage = false;

function warnStorage(error: unknown): void {
  if (warnedStorage) return;
  warnedStorage = true;
  console.warn('hub-sdk: IndexedDB is not usable; unsent rewards are kept in memory until this page closes', error);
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
  silentOps = 0;
  inBrowser.clear();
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

function withStore<T>(name: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T> | T): Promise<T> {
  return answered(storeOperation(name, mode, run));
}

async function storeOperation<T>(name: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T> | T): Promise<T> {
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
  // When a request in `run` fails, `run` has the error, and nobody waits for this one.
  done.catch(() => undefined);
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

async function readWrite(box: Outbox, id: string): Promise<OutboxRecord | null> {
  // Memory first: it only holds a row IndexedDB refused, and that copy is the newer one.
  const held = box.memory.get(id);
  if (held || !useIndexedDb(box)) return held ?? null;
  try {
    const row = (await withStore(HUB_OUTBOX_DB_SCOPED, 'readonly', (store) => requestDone<OutboxRecord | undefined>(store.get(id)))) ?? null;
    if (row) inBrowser.add(id);
    return row;
  } catch (error) {
    warnStorage(error);
    return null;
  }
}

/** Rejects when IndexedDB cannot be read; the caller then still has the rows in memory. */
async function listWrites(box: Outbox): Promise<OutboxRecord[]> {
  if (!useIndexedDb(box)) return [...box.memory.values()];
  const rows = await withStore(HUB_OUTBOX_DB_SCOPED, 'readonly', (store) => requestDone<OutboxRecord[]>(store.getAll()));
  return [...rows.filter((row) => !box.memory.has(row.id ?? rowId(row))), ...box.memory.values()];
}

/**
 * Store a row. When IndexedDB cannot open or refuses the write (blocked, full), the row is kept in
 * memory instead (0.16.0) and is still sent, under the same key: at worst IndexedDB kept a copy too,
 * and the server answers that one from its idempotency record.
 */
async function putWrite(box: Outbox, record: OutboxRecord): Promise<void> {
  const row = record.id ? record : { ...record, id: rowId(record) };
  if (useIndexedDb(box)) {
    try {
      await withStore(HUB_OUTBOX_DB_SCOPED, 'readwrite', (store) => {
        store.put(row);
      });
      inBrowser.add(row.id!);
      box.memory.delete(row.id!);
      return;
    } catch (error) {
      if (silentOps > 0) inBrowser.add(row.id!);
      warnStorage(error);
    }
  }
  box.memory.set(row.id!, row);
}

/**
 * Commit the record before any RPC. An existing row (same player, game and key) is left untouched;
 * `known` then says that an earlier send of it got no final answer.
 */
async function remember(box: Outbox, record: OutboxRecord): Promise<{ row: OutboxRecord; known: boolean }> {
  const id = rowId(record);
  const existing = await readWrite(box, id);
  if (existing) {
    // Held in memory only: try again to make it durable.
    if (box.memory.has(id)) await putWrite(box, existing);
    return { row: existing, known: true };
  }
  const stored = { ...record, id, body: cloneBody(record.body) };
  await putWrite(box, stored);
  return { row: stored, known: false };
}

/** Rewards of this session's player and game that are still on this device. */
async function waitingRewards(box: Outbox, session: Pick<LiveSession, 'token' | 'game'>): Promise<number> {
  const player = tokenUser(session.token);
  let rows: OutboxRecord[];
  try {
    rows = await listWrites(box);
  } catch {
    rows = [...box.memory.values()];
  }
  return rows.filter((row) => REWARD_RPCS.has(row.rpc) && row.gameId === session.game && tokenUser(row.token) === player).length;
}

/**
 * Move rows a 0.12.0 SDK left in `HUB_OUTBOX_DB` into the scoped outbox, then delete them there.
 * Each keeps its idempotency key, so a row an older game sends at the same time is applied once.
 */
async function adoptLegacyWrites(box: Outbox): Promise<void> {
  if (!useIndexedDb(box)) return;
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
      const moved = { rpc: row.rpc, body: row.body ?? {}, key: row.key, token: row.token, gameId: typeof row.gameId === 'string' ? row.gameId : '' };
      await remember(box, moved);
      // Only a memory copy was made: the old row is still the durable one.
      if (box.memory.has(rowId(moved))) continue;
      await withStore(HUB_OUTBOX_DB, 'readwrite', (store) => {
        store.delete(row.key);
      });
    } catch (error) {
      console.warn(`hub-sdk: could not move old outbox row ${row.key}; left queued`, error);
    }
  }
}

/**
 * An economy call's answer when its session is over. No queued RPC answers `session_superseded` today, and
 * none may start to: SDK 0.16.1 deletes the row on it. This SDK keeps it.
 */
const CLOSED_CODES = new Set(['session_closed', 'session_superseded']);

/**
 * The token's game session is gone: closed by a newer portal, by exit, or past its
 * lease. Nakama answers an expired JWT with HTTP 401.
 */
function deadSession(error: unknown): boolean {
  if (!(error instanceof HubSdkError)) return false;
  if (CLOSED_CODES.has(error.code) || error.code === 'unauthorized' || error.code === 'not_game_session') return true;
  return error.code === 'rpc_failed' && error.status === 401;
}

/** The hub answered that this game session is over, or the SDK's own refresh was refused. */
function saysOver(error: unknown): error is HubSdkError {
  return error instanceof HubSdkError && (CLOSED_CODES.has(error.code) || error.code === 'not_game_session');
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

/** No answer to a ticket redeem, or a temporary one: the ticket may still be good (0.16.0). */
function redeemUnanswered(error: unknown): boolean {
  return !(error instanceof HubSdkError) || error.retryable;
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

/**
 * For an error of `reportEvent` or `earnTickets` (0.17.0): true when the SDK keeps the reward on this device and sends
 * it later by itself. A lost connection is a plain `TypeError` without a code, and still true. For an exchange or a
 * purchase, false means that nothing was taken and nothing will be; true, that it is not decided.
 */
export function rewardWaits(error: unknown): boolean {
  const queued = error instanceof HubSdkError ? error.details?.queued : undefined;
  return typeof queued === 'boolean' ? queued : !finalRefusal(error);
}

/**
 * A waiting reward that only found this session's Ticket cap full: the player's next session has room
 * for it. Not for an event: the hub stores that refusal under the key, so asking again changes nothing.
 */
function fitsNextSession(row: OutboxRecord, error: unknown): boolean {
  if (row.rpc !== 'tickets.earn' || !(error instanceof HubSdkError) || error.code !== 'session_ticket_cap') return false;
  return typeof row.body.amount === 'number' && row.body.amount <= SESSION_TICKET_CAP;
}

/** False when the browser could not delete the row: it is sent again at the next `init`. */
async function forget(box: Outbox, row: OutboxRecord): Promise<boolean> {
  const id = row.id ?? rowId(row);
  box.memory.delete(id);
  if (!useIndexedDb(box)) return !inBrowser.has(id);
  try {
    await withStore(HUB_OUTBOX_DB_SCOPED, 'readwrite', (store) => {
      store.delete(id);
    });
    inBrowser.delete(id);
    return true;
  } catch (error) {
    // The server has answered. A copy left behind is sent again on the next init with the same key. A write
    // that was done gets its stored answer. A refused `tickets.earn` may be paid then, which is why a game
    // never moves Tickets it has sent to a new key (docs/contracts/sign-in-import.md §3.4). A refused purchase
    // may go through then, so its refusal says `details.queued: true`.
    warnStorage(error);
    return !inBrowser.has(id);
  }
}

/**
 * Milliseconds on a clock that nobody sets. The device's own can be wrong, and be put right in the middle of a visit.
 * Only the time between two readings means something.
 */
const steadyMs = (): number => (typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now());

/**
 * Hub SDK backed by Nakama. A `#t=` ticket is exchanged with `authenticateCustom`
 * (`t:` + ticket, create=false) and the server key only. Without a ticket or a
 * cached session every call no-ops so the game still runs standalone.
 */
export function createLiveHubSdk(env: HubSdkEnv, client: NakamaClient): HubSdk {
  const resolved = resolveHubEnv(env);
  const box: Outbox = client.outbox ? { memory: client.outbox as Map<string, OutboxRecord>, durable: false } : BROWSER_OUTBOX;
  let active: LiveSession | null = null;
  const live = createLiveFeatures({
    resolved,
    active: () => active !== null,
    lost: () => lost !== null,
    ended: () => (lost ?? ended) !== null,
    arriving,
    sid: () => active?.sid ?? null,
    wearer: () => active && { playerId: active.playerId, game: active.game },
    verified: () => active !== null && isVerifiedVisit(active.game, active.ticket, resolved.session),
    call(id, body) {
      const session = active;
      if (!session) return Promise.reject(lost ? sessionEnded() : new HubSdkError('no_session', 'There is no hub session'));
      return authed(session, (token) => client.rpc(id, body, { token }));
    },
    signedOut() {
      if (active) loseSession(active);
    },
    over: arrivingError,
  });

  function sessionKey(game: GameId): string {
    return `hub:${game}:session`;
  }

  /** The tab's storage did not take the session, so this page goes on from memory. */
  let unstored = false;

  function readCached(game: GameId): LiveSession | null {
    const raw = resolved.session.getItem(sessionKey(game));
    if (!raw) return unstored && active?.game === game ? active : null;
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
        otherRelics: otherRelicIds(parsed.otherRelics),
        ticket: typeof parsed.ticket === 'string' ? parsed.ticket : undefined,
        ticketsCapLeft: typeof parsed.ticketsCapLeft === 'number' ? parsed.ticketsCapLeft : 0,
      };
    } catch {
      resolved.session.removeItem(sessionKey(game));
      return null;
    }
  }

  /**
   * Is what this tab keeps this session, or nothing? After the browser's Back it can be a newer one, also another
   * player's: a game was opened here after this page. That page needs it for a reload.
   */
  function tabIsOf({ sid }: LiveSession): boolean {
    return GAME_IDS.every((game) => (readCached(game)?.sid ?? sid) === sid);
  }

  function forgetCached(session: LiveSession): void {
    if (tabIsOf(session)) resolved.session.removeItem(sessionKey(session.game));
  }

  /** The page goes on with this session. Another player's is on trial until `settle`: the owner's stays in `lost`. */
  function take(session: LiveSession): void {
    const before = lost ?? active;
    lost = before?.playerId === owner && session.playerId !== owner ? before : null;
    active = session;
    ended = null;
  }

  /** `opened`: the tab is this session's, whatever it had before. Otherwise only when it keeps no other one. */
  function writeCached(session: LiveSession, opened = false): void {
    take(session);
    if (opened || tabIsOf(session)) {
      for (const game of GAME_IDS) resolved.session.removeItem(sessionKey(game));
      try {
        resolved.session.setItem(sessionKey(session.game), JSON.stringify(session));
      } catch {
        // Full. A reload will not find the session, but the visit itself needs no storage.
      }
      unstored = resolved.session.getItem(sessionKey(session.game)) === null;
    }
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

  /** The item ids in an answer of the hub. */
  function itemIds(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id !== '' && !id.includes('/')) : [];
  }

  /** Copy items and gates. Drop any missing-item list a payload might carry. */
  function readInventory(profile: { items?: unknown; gates?: unknown }): void {
    shownItems = undefined;
    shownGates = undefined;
    if (Array.isArray(profile.items)) shownItems = itemIds(profile.items);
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
    clearResend();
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

  /** The refusal of a purchase that is still in the outbox (see `forget`). */
  function stillQueued(error: unknown): unknown {
    if (!(error instanceof HubSdkError)) return error;
    return new HubSdkError(error.code, error.message, error.status, error.capLeft, error.sessionCapLeft, error.dailyCapLeft, { ...error.details, queued: true });
  }

  /**
   * One attempt. A lost response rejects and leaves the queued record in place. A final
   * refusal from the server drops the record and still rejects, so the caller sees it.
   * `waited`: the row comes from the outbox and nobody sees the refusal (see `fitsNextSession`).
   */
  async function transmit(row: OutboxRecord, waited = false): Promise<unknown> {
    let response: unknown;
    try {
      response = await client.rpc(row.rpc, { ...row.body, key: row.key }, { token: row.token, needsAnswer: true });
    } catch (error) {
      if (finalRefusal(error) && !(waited && fitsNextSession(row, error)) && !(await forget(box, row)) && !REWARD_RPCS.has(row.rpc)) throw stillQueued(error);
      throw error;
    }
    await forget(box, row);
    // Only this player's own row: a drain also delivers rows another player left in this browser.
    if (active && row.gameId === active.game && row.rpc === 'session.event' && tokenUser(row.token) === tokenUser(active.token)) noteGrant(active, response);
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
    await putWrite(box, next);
    return next;
  }

  /**
   * Rejection of an economy call because the session is over (0.17.0). `details.queued`: it waits on this
   * device and is sent in the player's next session. `details.waiting`: how many rewards wait like that.
   */
  async function overError(session: LiveSession, reward: boolean, queued: boolean): Promise<HubSdkError> {
    const text = !queued
      ? 'The hub session has ended; nothing was sent'
      : reward
        ? 'The hub session has ended; the reward waits for the next one'
        : 'The hub session has ended; an earlier try had no answer and is checked in the next one';
    const details = reward ? { queued, waiting: await waitingRewards(box, session) } : { queued };
    return new HubSdkError('session_closed', text, undefined, undefined, undefined, undefined, details);
  }

  /** Sends one economy write under its key, on `session`: the live one, or the one that ended in this visit. */
  async function sendOnce(session: LiveSession, rpc: EconomyRpc, key: string, body: Record<string, unknown>): Promise<unknown> {
    const reward = REWARD_RPCS.has(rpc);
    const write: OutboxRecord = { rpc, body, key, token: session.token, gameId: session.game };
    const over = active !== session || live.isOver();
    if (over && !reward && !(await readWrite(box, rowId(write)))) throw await overError(session, false, inBrowser.has(rowId(write)));
    const { row, known } = await remember(box, write);
    // Only a key sent before is worth asking about: the hub looks the key up before the session.
    if (over && (!known || active !== session)) throw await overError(session, reward, true);
    try {
      // rebind inside: after a refresh the row moves onto the new token before the retry.
      return await withToken(session, async () => transmit(await rebind(row)));
    } catch (error) {
      if (active === session && saysOver(error)) void live.closed();
      if (!saysOver(error) && !(over && !finalRefusal(error))) throw error;
      const queued = reward || known || !(await forget(box, row));
      throw await overError(session, reward, queued);
    }
  }

  /** End the active session: closed by a newer portal or by exit, or past its lease. */
  function dropActive(): void {
    if (active) forgetCached(active);
    active = null;
    shownItems = undefined;
    shownGates = undefined;
    clearRenew();
    clearResend();
  }

  /**
   * The login behind `session` is over. Always before the game hears of it (`live.end`): what it does in its listener
   * already counts as after the end.
   */
  function loseSession(session: LiveSession): void {
    dropActive();
    ended = session;
    // Rewards are kept only for the player whose page it is. Otherwise it was over before this page had it: standalone.
    lost = session.playerId === owner ? session : null;
  }

  /** An `init` or a ticket is through with this player's session: from now on it is their page. */
  function settle(playerId: string): void {
    if (active?.playerId !== playerId) return;
    owner = playerId;
    lost = null;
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

  /** A session of the same player and game with another token than `staleToken`: someone already refreshed. */
  function newerSession({ game, playerId }: LiveSession, staleToken: string): LiveSession | null {
    return [active, readCached(game)].find((other) => other?.game === game && other.playerId === playerId && other.token !== staleToken) ?? null;
  }

  /**
   * The session whose login ended mid-visit (0.13.0): its refresh was refused, or the hub said the
   * player signed out (0.17.0). Saves then reject instead of resolving as a standalone no-op, so a
   * progress store does not report a write that never happened as synced. Rewards are still stored
   * under this player, for their next session. Beside `active` it is the player whose page it still is, while an
   * `init` with another player's session is on its way: so it goes first for what the game earns and saves.
   */
  let lost: LiveSession | null = null;
  /** Whose page it is: the player of the last session that an `init` or `redeemTicket` was through with. */
  let owner: string | null = null;
  /** The session that ended, also before this page loaded, until `exit()` has taken the player back to the hub. */
  let ended: LiveSession | null = null;
  const beforeExit = new Set<() => void>();
  /** Refresh this long before the access token expires, on any game RPC. */
  const REFRESH_AHEAD_MS = 300_000;
  /** The renewal timer fires this long before expiry, so a page-exit keepalive never carries a dead token. */
  const RENEW_TIMER_AHEAD_MS = 600_000;
  let renewTimer: ReturnType<typeof setTimeout> | null = null;
  let resendTimer: ReturnType<typeof setTimeout> | null = null;
  /** When that one is due, in `steadyMs`, and for which session. */
  let resendDue: { sid: string; at: number } | null = null;
  /** The hub's clock minus `steadyMs`, from the last answer that had it. Null: not known. */
  let hubAhead: number | null = null;

  /** Keeps the hub's time from an answer, and gives it back. */
  function hubClock(value: unknown): number {
    const serverTime = clockMs(value);
    if (serverTime) hubAhead = serverTime - steadyMs();
    return serverTime;
  }

  function clearRenew(): void {
    if (renewTimer !== null) clearTimeout(renewTimer);
    renewTimer = null;
  }

  function clearResend(): void {
    if (resendTimer !== null) clearTimeout(resendTimer);
    resendTimer = null;
    resendDue = null;
  }

  /** Stops that timer while an `init` is on its way. The returned function sets it again when the page still has the session. */
  function holdResend(): () => void {
    const due = resendDue;
    clearResend();
    return () => {
      if (due && !resendDue && active?.sid === due.sid) scheduleResend(active, due.at - steadyMs());
    };
  }

  /** `init` was too early for a waiting row: sends the waiting rows once more, `waitMs` from now. */
  function scheduleResend(session: LiveSession, waitMs: number): void {
    clearResend();
    if (waitMs > LONGEST_RETRY_MS || typeof setTimeout !== 'function') return;
    resendDue = { sid: session.sid, at: steadyMs() + waitMs };
    resendTimer = setTimeout(() => {
      clearResend();
      if (active === session && !live.isOver()) void drain(session.game, true).catch((error: unknown) => warnRow('waiting rewards were not sent', error));
    }, Math.max(0, waitMs) + 1000);
    (resendTimer as { unref?: () => void }).unref?.();
  }

  /**
   * The hub takes the waiting rows from `retryAt` on, which is a time on its clock. When no answer has said how late it
   * is there, that is asked first, beside the game: the device's own clock can be hours off, and is only the last resort.
   */
  async function resendAt(session: LiveSession, retryAt: number): Promise<void> {
    if (hubAhead === null) {
      const nth = inits;
      const profile = await withToken(session, (token) => client.rpc<{ serverTime?: unknown }>('profile.get', {}, { token })).catch(() => null);
      hubClock(profile?.serverTime);
      // A newer `init` sends them itself.
      if (nth !== inits || active !== session) return;
    }
    scheduleResend(session, retryAt - (hubAhead ?? resolved.now() - steadyMs()) - steadyMs());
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
   * - The refresh was refused, and this player has a newer session in the tab: use its token. Another player's
   *   token is never used: the call would act for them.
   * - The refresh was refused otherwise: when `expired`, the session has ended. It is dropped, and this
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
      const newer = newerSession(session, staleToken);
      if (newer) {
        session.token = newer.token;
        session.refreshToken = newer.refreshToken ?? session.refreshToken;
        if (active === session) writeCached(session);
        return true;
      }
      if (!expired) return false;
      if (active === session) {
        loseSession(session);
        live.end('signed_out', false);
      }
      throw sessionEnded();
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
  async function withToken<T>(session: LiveSession, run: (token: string) => Promise<T>): Promise<T> {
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

  /** `withToken`, and when the answer says the session may be over, the SDK asks the hub (0.17.0). */
  async function authed<T>(session: LiveSession, run: (token: string) => Promise<T>): Promise<T> {
    try {
      return await withToken(session, run);
    } catch (error) {
      if (active === session && saysOver(error)) live.look();
      throw error;
    }
  }

  /** What saves reject with once the login itself is over. */
  function sessionEnded(): HubSdkError {
    return new HubSdkError('session_closed', 'The hub session has ended; re-enter from the hub to keep saving');
  }

  /** The game's last chance to save on this session, before the page goes to the hub. */
  function runBeforeExit(): void {
    for (const callback of [...beforeExit]) {
      try {
        callback();
      } catch (error) {
        console.warn('hub-sdk: a before-exit callback failed', error);
      }
    }
  }

  /** Is another player's session on its way (see `take`)? What this page asks and sends is not for their account yet. */
  function arriving(): boolean {
    return lost !== null && active !== null;
  }

  /** `sessionEnded`, and `details.arriving`: as soon as the `init` is through, the page is the arriving player's. */
  function arrivingError(): HubSdkError {
    const { code, message } = sessionEnded();
    return new HubSdkError(code, message, undefined, undefined, undefined, undefined, { arriving: true });
  }

  /** The live session for a save call, or null standalone. A session that ended mid-visit throws. */
  function saveSession(): LiveSession | null {
    if (arriving()) throw arrivingError();
    if (lost) throw sessionEnded();
    return active;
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
   * A row on this session's own token that comes back dead means the session is over, and no more
   * rows go out on that token. A hub that can say why (0.17.0) is asked, and the session stays for
   * the cloud saves. An older one cannot: `init` drops the session (standalone, cache cleared).
   * `midVisit`, from the timer, the game is already playing on it, so it stays there too.
   *
   * Returns the latest `retryAt` of this session's rows that were too early (`too_soon`), or 0, and in `gave` the
   * items that the answers name. Null: no row gave this account anything. `silent`: the hub has stopped answering.
   */
  async function drain(game: GameId, midVisit = false): Promise<{ retryAt: number; gave: string[] | null; silent: boolean }> {
    let retryAt = 0;
    let gave: string[] | null = null;
    let gaveTo: string | null = null;
    /** The answer to a row, or the refusal of its Tickets, gave this account a Relic or an item. */
    const note = (row: OutboxRecord, answer: unknown): void => {
      const { granted, granted_items: items, relic_granted: relic } = (answer ?? {}) as Record<string, unknown>;
      const named = itemIds(items);
      const given = typeof granted === 'string' || relic === true || named.length > 0;
      const user = tokenUser(row.token);
      if (!given || !active || user !== tokenUser(active.token)) return;
      // Another player may have signed in between two rows.
      gave = [...(gaveTo === user ? (gave ?? []) : []), ...named];
      gaveTo = user;
    };
    await adoptLegacyWrites(box);
    let rows: OutboxRecord[];
    try {
      rows = await listWrites(box);
    } catch (error) {
      console.warn('hub-sdk: could not read the outbox; queued writes wait for the next init', error);
      rows = [...box.memory.values()];
    }
    let deadToken: string | null = null;
    let timedOut = false;
    for (const queued of rows) {
      // The server did not answer a row in time: it is unreachable or hung. The rest wait for the
      // next init instead of each holding init for another request timeout (0.12.0).
      if (timedOut) break;
      const own = typeof queued.gameId === 'string' && canonicalGameId(queued.gameId) === game;
      // The hub has said this session is over: its rows wait for the player's next one.
      const over = live.isOver() ? (active ?? ended) : null;
      if (own && over && tokenUser(queued.token) === tokenUser(over.token)) continue;
      if (!own) {
        // Another game's row on an expired token can only land through its own game's rebind.
        const expiresAt = tokenExpiryMs(queued.token);
        if (expiresAt && expiresAt <= resolved.now()) continue;
      }
      let row = queued;
      const session = active;
      /** Sent on this page's session. The login token may be renewed on the way, always when this device's clock is hours ahead. */
      let mine = false;
      try {
        if (own) row = await rebind(queued);
        if (deadToken !== null && row.token === deadToken) continue;
        mine = own && row.token === session?.token;
        if (own && session && row.token === session.token) note(row, await withToken(session, async () => transmit(await rebind(row), true)));
        else note(row, await transmit(row, true));
      } catch (error) {
        if (mine && session && deadSession(error)) {
          deadToken = session.token;
          if (active === session && !(await live.explain()) && active === session) {
            if (!midVisit) loseSession(session);
            live.end('closed', midVisit);
          }
          continue;
        }
        if (error instanceof HubSdkError) {
          note(row, error.details);
          if (error.code === 'timeout') timedOut = true;
          if (error.code === 'too_soon' && mine && active === session) retryAt = Math.max(retryAt, error.retryAt ?? 0);
        }
        warnRow(`outbox row ${queued.key} failed`, error);
      }
    }
    return { retryAt, gave: !active || gaveTo !== tokenUser(active.token) ? null : gave, silent: timedOut };
  }

  /**
   * A waiting row has just given something, so what the profile said at the start is out of date: items, what
   * comes with a Relic, gates. Without an answer the next `init` has the rest. A `silent` hub is not asked now.
   *
   * Returns the items that are news: the ones that an answer has `named`, and the ones that were not in the `first` look.
   * After a lost answer the first look has the item already, and no page has heard of it.
   */
  async function readAgain(named: string[], silent: boolean, first: string[] | undefined): Promise<string[]> {
    const session = active;
    if (!session) return [];
    const since = live.asking();
    const profile = silent
      ? null
      : await client.rpc<{ relics?: unknown; items?: unknown; gates?: unknown; serverTime?: unknown }>('profile.get', {}, { token: session.token }).catch(() => null);
    /** Empty lists are the hub's answer when it could not read them. */
    const news = (look: string[] | undefined): string[] =>
      look?.length ? look.filter((id) => named.includes(id) || (first?.length && !first.includes(id))) : [...new Set(named)];
    // A newer `init` has read this player's page again, and may be further on: nothing of it is changed.
    const moved = (): string[] => (active?.playerId === session.playerId && active.game === session.game ? news(itemIds(profile?.items)) : []);
    if (active !== session) return moved();
    const [items, gates] = [shownItems, shownGates];
    if (profile) {
      hubClock(profile.serverTime);
      // It may also say that the player has signed out meanwhile, or opened another game.
      live.read(profile, since);
      if (active !== session) return moved();
      // Added to what is known, never taken away: a game's own test hub may answer with its first profile again.
      session.relics = [...new Set([...session.relics, ...asRelics(profile.relics)])];
      session.otherRelics = [...new Set([...(session.otherRelics ?? []), ...otherRelicIds(profile.relics)])];
      readInventory(profile);
      if (!shownGates?.length) shownGates = gates;
      writeCached(session);
      if (shownItems?.length) return news(shownItems);
    }
    // The answers are all there is. Without a first look the list stays away: one item in it would say "and nothing else".
    shownItems = items?.length ? [...new Set([...items, ...named])] : items;
    return news(undefined);
  }

  /** Counts `init` calls, and the ones that are not through. */
  let inits = 0;
  const running = new Set<number>();
  /** What waiting rewards brought, by player: `now` no `init` has named yet, `told` one of the calls that still overlap has. */
  const brought = new Map<string, { now: Set<string>; told: Set<string> }>();

  /**
   * The items that this `init` names. Of calls that run at the same time, only the newest names any, also what another
   * one has found, and each item is named once. When that one is refused or brings another player, the items wait here
   * for the next `init` of theirs: an older call cannot know, and is not held up for it.
   */
  function newsFor(nth: number, playerId: string, found: string[]): string[] {
    const { now, told } = brought.get(playerId) ?? { now: new Set<string>(), told: new Set<string>() };
    brought.set(playerId, { now, told });
    for (const id of found) if (!told.has(id)) now.add(id);
    if ([...running].some((other) => other > nth)) return [];
    const mine = [...now];
    now.clear();
    for (const id of mine) told.add(id);
    return mine;
  }

  /** This `init` is through. When it was the last one, a later grant of the same item is news again. */
  function throughWith(nth: number): void {
    running.delete(nth);
    if (!running.size) for (const { told } of brought.values()) told.clear();
  }

  /** Counts the tickets that were sent, and the newest one that has opened a session. */
  let redeems = 0;
  let opened = 0;

  async function rememberAuth(game: GameId, auth: CustomAuthResult, ticket: string, nth: number): Promise<number> {
    const vars = sessionVarsFromToken(auth.token);
    let relics: RelicId[] = [];
    let otherRelics: string[] = [];
    let effects: Record<string, number | boolean | string> = {};
    let ticketsCapLeft = 0;
    let playerId = auth.userId;
    let ranked = vars.ranked === '1';
    let serverTime = 0;
    let seen: object | null = null;
    const since = live.asking();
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
      otherRelics = otherRelicIds(profile.relics);
      effects = flatEffects(profile.effects);
      seen = profile;
      if (typeof profile.ticketsCapLeft === 'number') ticketsCapLeft = profile.ticketsCapLeft;
      if (profile.playerId) playerId = profile.playerId;
      if (profile.ranked === true) ranked = true;
      serverTime = hubClock(profile.serverTime);
    } catch {
      // The session token is still valid. The next init can load the profile.
    }
    // A newer ticket was faster: the page is that player's.
    if (!vars.sid || nth < opened) return serverTime;
    opened = nth;
    live.forget();
    readInventory(seen ?? {});
    writeCached({
      game,
      playerId,
      ranked,
      sid: vars.sid,
      token: auth.token,
      refreshToken: auth.refreshToken || undefined,
      effects,
      relics,
      otherRelics,
      ticketsCapLeft,
      ticket,
    }, true);
    if (seen) live.read(seen, since);
    if (active) live.opened();
    return serverTime;
  }

  async function redeemCustom(game: GameId, ticket: string): Promise<RedeemedSession & { serverTime: number }> {
    const authenticateCustom = client.authenticateCustom;
    if (!authenticateCustom) throw new HubSdkError('auth_failed', 'Custom authentication is unavailable');
    const nth = (redeems += 1);
    let auth: CustomAuthResult;
    try {
      auth = await authenticateCustom(`t:${ticket}`, false, { game });
    } catch (error) {
      // The fragment was emptied before the request. Put an unanswered ticket back, so a retry or a reload can
      // redeem it. Only the newest one: after an older one the next page would be the player before's.
      if (redeemUnanswered(error) && nth === redeems && !readTicketParam(resolved.readHash())) {
        resolved.writeHash(withTicketParam(resolved.readHash(), ticket));
      }
      throw error;
    }
    const serverTime = await rememberAuth(game, auth, ticket, nth);
    return { token: auth.token, refreshToken: auth.refreshToken, serverTime };
  }

  /**
   * May a refused ticket resume the session this tab already holds (0.16.0)? `ticket_used` says so.
   * Nakama answers every refused ticket (used, expired, unknown) with the same 401, and an expired
   * ticket may be another player's, so that answer counts only for the ticket that opened the session.
   */
  function resumesSession(game: GameId, ticket: string, error: unknown): boolean {
    if (redeemUnanswered(error)) return false;
    const cached = readCached(game);
    if (!cached) return false;
    return (error as HubSdkError).code === 'ticket_used' || cached.ticket === ticket;
  }

  /**
   * Takes the ticket out of the address. Null when there is none, or when another site sent it: every
   * way to redeem a ticket asks `beginHubVisit` first, whether or not the game has.
   */
  function takeTicket(game: GameId): string | null {
    // Read first: a game's own `readHash` may give the ticket only until the first write (Sproto Coop Battle's).
    // The check below gets the same text, so no ticket is used that it has not seen.
    const arrived = resolved.readHash();
    const { kind } = beginHubVisit(game, visitEnvOf(env, { ...resolved, readHash: () => arrived }));
    const hash = resolved.readHash();
    const ticket = readTicketParam(arrived);
    if (ticket !== null) resolved.writeHash(stripTicketParam(hash));
    return kind === 'refused' ? null : ticket;
  }

  /** The work of `init`: takes the ticket or this tab's session, then sends what waits. */
  async function load(game: GameId, nth: number): Promise<InitResult> {
    const token = takeTicket(game);
    let serverTime = 0;
    shownItems = undefined;
    shownGates = undefined;
    // Until the hub has answered, rewards go on waiting for the player whose sign-out was noticed before this `init`.
    if (lost?.game !== game) lost = null;
    // And the way back to the hub stays open for a player whose login was over before this page had it.
    if (ended?.game !== game) ended = null;
    let refused: unknown = null;
    if (token) {
      try {
        serverTime = (await redeemCustom(game, token)).serverTime;
      } catch (error) {
        if (!resumesSession(game, token, error)) throw error;
        refused = error;
      }
      if (!refused && !active) throw new HubSdkError('ticket_invalid', 'Redeem did not return a session');
    }
    if (!token || refused) {
      const cached = readCached(game);
      if (!cached) {
        active = null;
        // The ending was noticed before this `init`. It is still that player's page.
        if (lost ?? ended) live.stillEnded();
      } else {
        type Profile = {
          playerId?: string;
          relics?: unknown;
          ticketsCapLeft?: number;
          serverTime?: number;
          items?: unknown;
          gates?: unknown;
        };
        let since = 0;
        const loadProfile = (sessionToken: string): Promise<Profile> => {
          since = live.asking();
          return client.rpc<Profile>('profile.get', {}, { token: sessionToken });
        };
        let profile: Profile | null = null;
        let dead = false;
        let current = cached;
        /** Another call was faster: a ticket opened a new session, or an `init` found this one gone. That counts. */
        const replaced = (): boolean => active !== current && readCached(game)?.sid !== current.sid;
        /**
         * Before the page goes on with this session. What it asked for on the way was answered for the one it had,
         * which can be another player's.
         */
        const leaveOther = (): void => {
          if (active?.sid !== current.sid) live.forget();
        };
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
              if (!replaced()) {
                current.token = fresh.token;
                current.refreshToken = fresh.refreshToken || current.refreshToken;
                leaveOther();
                writeCached(current);
                await retryProfile();
              }
            } catch (refreshError) {
              // Another path may already have rotated the token: keep that session.
              const newer = refreshRefused(refreshError) ? newerSession(current, staleToken) : null;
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
        if (replaced()) {
          // Nothing to do.
        } else if (dead) {
          // Run standalone until the hub sends a fresh ticket. Do not keep showing it as live.
          forgetCached(current);
          loseSession(current);
          live.end('signed_out', false);
        } else if (profile) {
          const loaded: Profile = profile;
          current.relics = asRelics(loaded.relics);
          current.otherRelics = otherRelicIds(loaded.relics);
          readInventory(loaded);
          if (loaded.playerId) current.playerId = loaded.playerId;
          if (typeof loaded.ticketsCapLeft === 'number') current.ticketsCapLeft = loaded.ticketsCapLeft;
          serverTime = hubClock(loaded.serverTime);
          leaveOther();
          writeCached(current);
          live.read(loaded, since);
        } else {
          // Offline or a server hiccup: the token may still be good. The next init retries.
          leaveOther();
          take(current);
          scheduleRenew(current);
        }
      }
    }
    // The session the refused ticket fell back on is gone too: answer as the refusal did.
    if (refused && !active) throw refused;
    if (active) live.opened();
    const first = shownItems;
    const { retryAt, gave, silent } = await drain(game);
    const found = gave ? await readAgain(gave, silent, first) : [];
    if (!active) return standalone(serverTime);
    if (retryAt) void resendAt(active, retryAt);
    const result = live.decorate(withInventory(profileOf(active, serverTime)));
    const waiting = await waitingRewards(box, active);
    // In one step with the end of this call: from here on no other one names them.
    const newItems = newsFor(nth, result.playerId, found);
    if (newItems.length) result.newItems = newItems;
    // Another call may have found some after this one had its list.
    const missing = result.items?.length ? newItems.filter((id) => !result.items!.includes(id)) : [];
    if (missing.length) result.items = [...result.items!, ...missing];
    if (waiting) result.waiting = waiting;
    return result;
  }

  return {
    async redeemTicket({ game: gameId }) {
      const game = canonicalGameId(gameId);
      if (!game) throw new HubSdkError('bad_game', `Unknown game "${gameId}"`);
      const ticket = takeTicket(game);
      if (!ticket) throw new HubSdkError('ticket_invalid', 'Missing ticket');
      const answer = await redeemCustom(game, ticket);
      if (active?.token === answer.token) settle(active.playerId);
      return answer;
    },

    async init(gameId) {
      const game = canonicalGameId(gameId);
      if (!game) throw new HubSdkError('bad_game', `Unknown game "${gameId}"`);
      const nth = (inits += 1);
      running.add(nth);
      const loaded = live.begin();
      const sendAgain = holdResend();
      try {
        const result = await load(game, nth);
        settle(result.playerId);
        return result;
      } finally {
        throughWith(nth);
        loaded();
        sendAgain();
      }
    },

    async reportEvent(eventId, data, key, opts) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HubSdkError('bad_event', 'Event data must be an object');
      }
      const session = lost ?? active;
      if (!session) return {};
      const body: Record<string, unknown> = { eventId, data };
      if (opts?.godMode === true) body.godMode = true;
      const result = await sendOnce(session, 'session.event', key, body);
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
      // The score is the page's player's, and would go to the arriving one's account.
      if (arriving()) throw arrivingError();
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
        const newer = active === session ? newerSession(session, staleToken) : active;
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
      if (!active) return { boardId, variant, order: BOARD_ORDER[boardId] === 'asc' ? 'asc' : 'desc', rows: [], me: null } satisfies LeaderboardTop;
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
      const session = lost ?? active;
      if (!session) return { ...NO_SESSION_EARN };
      const body: Record<string, unknown> = { amount: Math.floor(amount), reason };
      // Only a true flag is sent, so an ordinary earn has the same body as from an older SDK.
      if (opts?.godMode === true) body.godMode = true;
      return sendOnce(session, 'tickets.earn', key, body) as Promise<EarnResult>;
    },

    async exchange(tickets, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!Number.isFinite(tickets) || tickets <= 0) {
        throw new HubSdkError('bad_amount', 'Exchange amount must be positive');
      }
      const session = lost ?? active;
      if (!session) return { verse: 0, ticketsLeft: 0, balance: 0, receiptId: 'noop', verseCapLeft: 0 };
      return sendOnce(session, 'tickets.exchange', key, { tickets: Math.floor(tickets) }) as Promise<ExchangeResult>;
    },

    async spendTickets(shopId, itemId, packs, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!shopId || !itemId) throw new HubSdkError('unknown_item', 'Unknown item');
      if (!Number.isFinite(packs) || packs <= 0 || Math.floor(packs) !== packs) {
        throw new HubSdkError('bad_amount', 'Quantity must be a positive integer');
      }
      const packsOut = Math.floor(packs);
      const session = lost ?? active;
      if (!session) return { shop_id: shopId, item_id: itemId, packs: packsOut, units: packsOut, spent: 0, balance: 0 };
      return sendOnce(session, 'tickets.spend', key, {
        game: session.game,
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
      const session = lost ?? active;
      if (!session) return { shop_id: shopId, item_id: itemId, packs: packsOut, units: packsOut, credited: 0, balance: 0 };
      return sendOnce(session, 'tickets.sell', key, {
        game: session.game,
        shop_id: shopId,
        item_id: itemId,
        packs: packsOut,
      }) as Promise<SellResult>;
    },

    async getTicketBalance() {
      // 0 would read as "all Tickets spent". Without any session it stays 0, as before.
      if (lost) throw sessionEnded();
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

    ...live.members,

    signIn(gameId, opts) {
      const game = canonicalGameId(gameId);
      if (!game) throw new HubSdkError('bad_game', `Unknown game "${gameId}"`);
      if (active) runBeforeExit();
      resolved.clearBeforeUnload();
      resolved.releasePointer();
      // The session stays in this tab: a player who presses Back on the hub goes on with it.
      goSignIn(game, opts ?? {}, visitEnvOf(env, resolved), resolved.assign);
    },

    onBeforeExit(callback) {
      beforeExit.add(callback);
      return () => {
        beforeExit.delete(callback);
      };
    },

    exit(reason) {
      // A session that ended mid-visit has nothing to close, but the player still wants the hub.
      const game = (active ?? ended ?? lost)?.game;
      if (!game) return;
      if (active) {
        // The session is still open here, so a last save can go out on it.
        runBeforeExit();
      }
      const token = active?.token;
      // A session that has ended took its own along then.
      if (active) forgetCached(active);
      active = null;
      lost = null;
      ended = null;
      clearRenew();
      clearResend();
      live.stop();
      resolved.clearBeforeUnload();
      resolved.releasePointer();
      if (token) void client.rpc('session.close', { reason: reason ?? '' }, { token, keepalive: true }).catch(() => undefined);
      const base = resolved.hubUrl.replace(/\/$/, '');
      resolved.assign(`${base}/#from=${game}`);
    },
  };
}
