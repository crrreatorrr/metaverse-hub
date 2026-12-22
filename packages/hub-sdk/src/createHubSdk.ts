import { resolveHubEnv, type HubSdkEnv } from './env';
import { HubSdkError } from './errors';
import { relicForEvent } from './events';
import { pbShopRow } from './pbShop';
import { EMPTY_SAVE, encodeSave } from './save';
import { NO_SESSION_EARN, createLiveHubSdk } from './live';
import { createNakamaClient, LOCAL_NAKAMA } from './nakama';
import { getOrCreateDeviceId, readNumber, writeNumber } from './storage';
import { readTicketParam, stripTicketParam, verifyMockTicket, type TicketClaims } from './ticket';
import {
  GAME_IDS,
  MOCK_TICKET_EARN_CAP,
  NOBU_TRIAL_CEIL_MS,
  NOBU_TRIAL_FLOOR_MS,
  TICKETS_PER_VERSE,
  VERSE_DAILY_CAP,
  canonicalGameId,
  isBoardId,
  isRelicId,
  type BoardId,
  type ExchangeResult,
  type GameId,
  type HubSdk,
  type HubSessionInfo,
  type InitResult,
  type LeaderboardTop,
  type RelicId,
  type SaveResult,
  type ScoreResult,
  type SellResult,
  type SpendResult,
} from './types';

export type { HubSdkEnv };

interface MockSession {
  game: GameId;
  playerId: string;
  ranked: boolean;
  sid: string;
  ticketJti: string;
  effects: Record<string, number | boolean | string>;
}

const BOARD_MODE: Record<BoardId, 'asc-best' | 'desc-set' | 'desc-incr'> = {
  hpos10i_act_time: 'asc-best',
  nobu_trial_time: 'asc-best',
  pb_total_xp: 'desc-set',
  sproto_wins: 'desc-incr',
  meta: 'desc-set',
};

function isNobuVariant(value: string): value is keyof typeof NOBU_TRIAL_FLOOR_MS {
  return Object.prototype.hasOwnProperty.call(NOBU_TRIAL_FLOOR_MS, value);
}

/**
 * Reasons `tickets.earn` accepts and the most one earn may pay: the hub's `game.event_rule` rows with
 * a `max_amount` (server/modules/src/schema.ts 0007 and 0031, games/sproto_arcade.ts). 0 means the
 * reason exists but pays nothing: those wins are paid by story bosses or by the server.
 */
const MOCK_EARN_RULES: Partial<Record<GameId, Readonly<Record<string, number>>>> = {
  hpos10i: { level_end: 20 },
  nobu: { level_end: 20 },
  'peoples-bitcoin': { pb_bank: 200, pb_drop: 200, pb_lobby: 200, pb_sell: 200, pb_quest: 158 },
  sproto: { win: 0, duel_win: 0 },
  'sproto-fighter': { fighter_win: 0 },
  'sproto-arcade': { arcade_clear: 20 },
};

function dayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stable(item)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(obj[key])}`).join(',')}}`;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const bytes = new Uint8Array(digest);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

/**
 * Game-facing hub SDK. Pass `serverUrl` (or a `client`) to talk to Nakama.
 * Omit both and the in-memory mock stays in place for unit tests and for a
 * game that is running outside the hub. With no ticket and no session every
 * call no-ops, so the game still runs standalone.
 */
export function createHubSdk(env: HubSdkEnv = {}): HubSdk {
  if (!env.useMock && (env.client || env.serverUrl != null)) {
    const client =
      env.client ??
      createNakamaClient({
        serverUrl: env.serverUrl ?? '',
        serverKey: env.serverKey ?? LOCAL_NAKAMA.serverKey,
        requestTimeoutMs: env.requestTimeoutMs,
      });
    return createLiveHubSdk(env, client);
  }
  return createMockHubSdk(env);
}

function createMockHubSdk(env: HubSdkEnv): HubSdk {
  const resolved = resolveHubEnv(env);
  let active: MockSession | null = null;

  function sessionKey(game: GameId): string {
    return `hub:${game}:session`;
  }

  function spentKey(): string {
    return 'hub:spent-jti';
  }

  function spentSet(): Set<string> {
    const raw = resolved.session.getItem(spentKey());
    if (!raw) return new Set();
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return new Set();
      return new Set(parsed.filter((item) => typeof item === 'string'));
    } catch {
      return new Set();
    }
  }

  function markSpent(jti: string): void {
    const next = [...spentSet(), jti].slice(-64);
    resolved.session.setItem(spentKey(), JSON.stringify(next));
  }

  function readRelics(): RelicId[] {
    const raw = resolved.local.getItem('hub:relics');
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is RelicId => typeof item === 'string' && isRelicId(item));
    } catch {
      return [];
    }
  }

  function writeRelics(relics: RelicId[]): void {
    resolved.local.setItem('hub:relics', JSON.stringify(relics));
  }

  function ticketsKey(game: GameId): string {
    return `hub:tickets:${game}`;
  }

  function bucketNow(): number {
    return env.serverNow ? env.serverNow() : resolved.now();
  }

  function earnKey(game: GameId): string {
    return `hub:earn:${game}:${dayKey(bucketNow())}`;
  }

  function verseDayKey(game: GameId): string {
    return `hub:verseDay:${game}:${dayKey(bucketNow())}`;
  }

  function capLeft(game: GameId): number {
    return Math.max(0, MOCK_TICKET_EARN_CAP - readNumber(resolved.local, earnKey(game)));
  }

  function sessionCreditKey(sid: string): string {
    return `hub:sessionCredit:${sid}`;
  }

  /** Same 200 session cap and 1000 daily earn window the server uses for every game. */
  function creditRooms(session: MockSession): { sessionRoom: number; dailyRoom: number } {
    const sessionEarned = readNumber(resolved.session, sessionCreditKey(session.sid));
    return {
      sessionRoom: Math.max(0, 200 - sessionEarned),
      dailyRoom: capLeft(session.game),
    };
  }

  function rejectCap(code: 'session_ticket_cap' | 'daily_ticket_cap', left: number): never {
    throw new HubSdkError(code, code, undefined, left);
  }

  /** Pays all of `amount` or refuses it, as `game.take_ticket_credit` does. Returns the new balance. */
  function applyCredit(session: MockSession, amount: number): number {
    const rooms = creditRooms(session);
    if (amount > rooms.sessionRoom) rejectCap('session_ticket_cap', rooms.sessionRoom);
    if (amount > rooms.dailyRoom) rejectCap('daily_ticket_cap', rooms.dailyRoom);
    writeNumber(resolved.local, earnKey(session.game), readNumber(resolved.local, earnKey(session.game)) + amount);
    writeNumber(
      resolved.session,
      sessionCreditKey(session.sid),
      readNumber(resolved.session, sessionCreditKey(session.sid)) + amount,
    );
    const balance = readNumber(resolved.local, ticketsKey(session.game)) + amount;
    writeNumber(resolved.local, ticketsKey(session.game), balance);
    return balance;
  }

  /** The stored cloud save. A save from an older mock has no version; it reads as `mock-0`. */
  function readSave(session: MockSession): SaveResult {
    const raw = resolved.local.getItem(`hub:save:${session.playerId}:${session.game}`);
    if (raw === null) return { ...EMPTY_SAVE };
    try {
      const stored = JSON.parse(raw) as { data: Record<string, unknown>; updatedAt: number; version?: string };
      return { data: stored.data, updatedAt: stored.updatedAt, version: stored.version ?? 'mock-0' };
    } catch {
      return { ...EMPTY_SAVE };
    }
  }

  function profile(session: MockSession): InitResult {
    return {
      playerId: session.playerId,
      ranked: session.ranked,
      relics: readRelics(),
      effects: { ...session.effects },
      ticketsCapLeft: capLeft(session.game),
      serverTime: bucketNow(),
    };
  }

  function standaloneProfile(): InitResult {
    return {
      playerId: getOrCreateDeviceId(resolved.local),
      ranked: false,
      relics: [],
      effects: {},
      ticketsCapLeft: 0,
      serverTime: bucketNow(),
    };
  }

  function openSession(claims: TicketClaims): MockSession {
    for (const game of GAME_IDS) resolved.session.removeItem(sessionKey(game));
    const session: MockSession = {
      game: claims.game,
      playerId: claims.playerId,
      ranked: claims.ranked,
      sid: crypto.randomUUID(),
      ticketJti: claims.jti,
      effects: {},
    };
    resolved.session.setItem(sessionKey(claims.game), JSON.stringify(session));
    active = session;
    return session;
  }

  function mockSessionInfo(): HubSessionInfo | null {
    if (!active) return null;
    return {
      token: `mock.${active.playerId}`,
      playerId: active.playerId,
      game: active.game,
      ranked: active.ranked,
      expiresAt: resolved.now() + 7_200_000,
    };
  }

  async function withIdem<T>(playerId: string, key: string, rpc: string, body: string, run: () => T): Promise<T> {
    if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
    const hash = await sha256(`${rpc}:${body}`);
    const storageKey = `hub:idem:${playerId}:${key}`;
    const existing = resolved.local.getItem(storageKey);
    if (existing) {
      const rec = JSON.parse(existing) as { rpc: string; hash: string; response: T };
      if (rec.rpc !== rpc || rec.hash !== hash) {
        throw new HubSdkError('idempotency_mismatch', 'Idempotency key was reused with a different request');
      }
      return rec.response;
    }
    const response = run();
    resolved.local.setItem(storageKey, JSON.stringify({ rpc, hash, response }));
    return response;
  }

  const beforeExit = new Set<() => void>();

  async function redeem(game: GameId, token: string): Promise<MockSession> {
    const claims = await verifyMockTicket(token);
    if (!claims) throw new HubSdkError('ticket_invalid', 'Ticket signature or payload is not valid');
    if (claims.exp * 1000 <= resolved.now()) throw new HubSdkError('ticket_expired', 'Ticket expired');
    if (claims.game !== game) throw new HubSdkError('ticket_game', 'Ticket is for a different game');
    if (spentSet().has(claims.jti)) throw new HubSdkError('ticket_used', 'Ticket was already redeemed');
    markSpent(claims.jti);
    return openSession(claims);
  }

  return {
    async redeemTicket({ game: gameId }) {
      const game = canonicalGameId(gameId);
      if (!game) throw new HubSdkError('bad_game', `Unknown game "${gameId}"`);
      const token = readTicketParam(resolved.readHash());
      resolved.writeHash(stripTicketParam(resolved.readHash()));
      if (!token) throw new HubSdkError('ticket_invalid', 'Missing ticket');
      const session = await redeem(game, token);
      return { token: `mock.${session.playerId}`, refreshToken: `mock-refresh.${session.playerId}` };
    },

    async init(gameId) {
      const game = canonicalGameId(gameId);
      if (!game) throw new HubSdkError('bad_game', `Unknown game "${gameId}"`);
      const token = readTicketParam(resolved.readHash());
      let refused: unknown = null;
      if (token) {
        // Like the live SDK: the fragment is emptied whatever the answer is.
        resolved.writeHash(stripTicketParam(resolved.readHash()));
        try {
          return profile(await redeem(game, token));
        } catch (error) {
          // A used ticket resumes the session this tab already holds, as in the live SDK (0.16.0).
          if (!(error instanceof HubSdkError) || error.code !== 'ticket_used') throw error;
          refused = error;
        }
      }
      const saved = resolved.session.getItem(sessionKey(game));
      if (saved) {
        try {
          const session = JSON.parse(saved) as MockSession;
          if (session.game === game && session.playerId) {
            active = session;
            return profile(session);
          }
        } catch {
          resolved.session.removeItem(sessionKey(game));
        }
      }
      if (refused) throw refused;
      active = null;
      return standaloneProfile();
    },

    async reportEvent(eventId, data, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!data || typeof data !== 'object') throw new HubSdkError('bad_event', 'Event data must be an object');
      if (!active) return {};
      const session = active;
      return withIdem(session.playerId, key, 'session.event', stable({ eventId, data }), () => {
        const relic = relicForEvent(session.game, eventId, data);
        if (!relic) return {};
        const owned = readRelics();
        if (owned.includes(relic)) return {};
        writeRelics([...owned, relic]);
        return { granted: relic };
      });
    },

    async submitScore(boardId, value, meta): Promise<ScoreResult | void> {
      if (!isBoardId(boardId)) throw new HubSdkError('bad_board', `Unknown board "${boardId}"`);
      if (!Number.isFinite(value) || value < 0) throw new HubSdkError('bad_score', 'Score must be a non-negative number');
      if (!active) return;
      // Same rules as the server's HubBoards.submit (Contract C13).
      const metaObj = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>;
      if (boardId === 'meta' || boardId === 'sproto_wins') return { accepted: false, reason: 'server_board' };
      if (!active.ranked && (active.game === 'hpos10i' || active.game === 'sproto')) return { accepted: false, reason: 'unranked' };
      if (metaObj.godMode === true) return { accepted: false, reason: 'god_mode' };
      let variant = '';
      if (boardId === 'nobu_trial_time') {
        variant = String(metaObj.level ?? '');
        if (!isNobuVariant(variant)) throw new HubSdkError('bad_variant', 'Unknown level');
        const floor = NOBU_TRIAL_FLOOR_MS[variant];
        if (!Number.isInteger(value)) throw new HubSdkError('bad_score', 'Time must be integer milliseconds');
        if (value < floor || value > NOBU_TRIAL_CEIL_MS) throw new HubSdkError('implausible_score', 'Time is out of bounds');
      }
      const storageKey = `hub:score:${active.playerId}:${boardId}${variant ? `:${variant}` : ''}`;
      const previous = readNumber(resolved.local, storageKey);
      const hasPrevious = resolved.local.getItem(storageKey) !== null;
      const mode = BOARD_MODE[boardId];
      const whole = Math.round(value);
      let next = whole;
      if (mode === 'asc-best') next = hasPrevious ? Math.min(previous, whole) : whole;
      if (mode === 'desc-incr') next = previous + whole;
      const posted = !hasPrevious || next !== previous;
      writeNumber(resolved.local, storageKey, next);
      if (posted) resolved.local.setItem(`${storageKey}:meta`, stable(metaObj));
      return { accepted: true, posted, value: next, order: mode === 'asc-best' ? 'asc' : 'desc' };
    },

    getSession(): HubSessionInfo | null {
      return mockSessionInfo();
    },

    async refreshSession() {
      return mockSessionInfo();
    },


    async getLeaderboard(boardId, opts): Promise<LeaderboardTop> {
      if (!isBoardId(boardId)) throw new HubSdkError('bad_board', `Unknown board "${boardId}"`);
      const variant = opts?.variant ?? '';
      const order = BOARD_MODE[boardId] === 'asc-best' ? 'asc' : 'desc';
      if (!active) return { boardId, variant, order, rows: [], me: null };
      if (boardId === 'nobu_trial_time' && !isNobuVariant(variant)) throw new HubSdkError('bad_variant', 'Unknown level');
      const raw = resolved.local.getItem(`hub:score:${active.playerId}:${boardId}${variant ? `:${variant}` : ''}`);
      if (raw === null) return { boardId, variant, order, rows: [], me: null };
      const row = { userId: active.playerId, name: active.playerId, value: Number(raw), rank: 1 };
      return { boardId, variant, order, rows: [row], me: row };
    },

    async loadSave() {
      return active ? readSave(active) : { ...EMPTY_SAVE };
    },

    async writeSave(data, opts) {
      const text = encodeSave(data);
      if (!active) return { ...EMPTY_SAVE };
      const current = readSave(active);
      const version = current.version ?? '';
      // Compare-and-set, as save.put does it: the refusal carries the current copy.
      if (typeof opts?.ifVersion === 'string' && opts.ifVersion !== version) {
        throw new HubSdkError('save_conflict', 'The cloud save changed since it was read', undefined, undefined, undefined, undefined, { ...current, version });
      }
      const stored = { data: JSON.parse(text) as Record<string, unknown>, updatedAt: bucketNow(), version: `mock-${Number(version.slice(5)) + 1}` };
      resolved.local.setItem(`hub:save:${active.playerId}:${active.game}`, JSON.stringify(stored));
      return stored;
    },

    async feedbackAccess() {
      return active ? { ok: true, username: active.playerId } : { ok: false, reason: 'standalone' };
    },

    async submitFeedback(input) {
      if (!active) throw new HubSdkError('standalone', 'Feedback needs a hub session');
      if (!input.categories.length && !input.note.trim()) throw new HubSdkError('empty', 'Pick an option or write a note');
      const key = `hub:feedback:${active.game}`;
      const list = JSON.parse(resolved.local.getItem(key) ?? '[]') as unknown[];
      const id = `MOCK-${String(list.length + 1).padStart(4, '0')}`;
      // The mock keeps the note without its screenshot: localStorage is small.
      list.push({ id, username: active.playerId, ...input, image: input.image ? '(image)' : '' });
      resolved.local.setItem(key, JSON.stringify(list.slice(-50)));
      return { id };
    },

    async earnTickets(amount, reason, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!Number.isFinite(amount) || amount <= 0) throw new HubSdkError('bad_amount', 'Ticket amount must be positive');
      if (!reason) throw new HubSdkError('bad_reason', 'A reason is required');
      // Like the live SDK (0.12.0): no session sends nothing and says so. The mock pays a God Mode
      // earn, as the server does while trust_godmode_tickets is off (its default).
      if (!active) return { ...NO_SESSION_EARN };
      const session = active;
      const whole = Math.floor(amount);
      if (whole < 1 || whole > 1_000_000) throw new HubSdkError('bad_amount', 'Ticket amount must be a positive whole number');
      if (reason.startsWith('srv_')) throw new HubSdkError('server_reason', 'This reason is granted by the server');
      return withIdem(session.playerId, key, 'tickets.earn', stable({ amount: whole, reason }), () => {
        const rules = MOCK_EARN_RULES[session.game] ?? {};
        const most = Object.prototype.hasOwnProperty.call(rules, reason) ? rules[reason] : undefined;
        if (most === undefined) throw new HubSdkError('unknown_reason', `The hub has no Ticket rule for "${reason}"`);
        if (whole > most) throw new HubSdkError('amount_over_rule', `"${reason}" pays at most ${most} Tickets at once`);
        return { balance: applyCredit(session, whole), capped: false };
      });
    },

    async exchange(tickets, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!Number.isFinite(tickets) || tickets <= 0) {
        throw new HubSdkError('bad_amount', 'Exchange amount must be positive');
      }
      if (!active) return { verse: 0, ticketsLeft: 0, balance: 0, receiptId: 'noop', verseCapLeft: 0 };
      const session = active;
      const requested = Math.floor(tickets);
      return withIdem(session.playerId, key, 'tickets.exchange', stable({ tickets: requested }), (): ExchangeResult => {
        let verseOut = Math.floor(requested / TICKETS_PER_VERSE);
        if (verseOut <= 0) {
          throw new HubSdkError('below_rate', `Need at least ${TICKETS_PER_VERSE} Tickets to mint 1 Verse`);
        }
        const today = readNumber(resolved.local, verseDayKey(session.game));
        const room = VERSE_DAILY_CAP - today;
        if (room <= 0) throw new HubSdkError('verse_cap', 'Daily Verse cap reached for this game');
        verseOut = Math.min(verseOut, room);
        const debit = verseOut * TICKETS_PER_VERSE;
        const balance = readNumber(resolved.local, ticketsKey(session.game));
        if (balance < debit) throw new HubSdkError('insufficient_tickets', 'Not enough Tickets');
        const ticketsLeft = balance - debit;
        const verse = readNumber(resolved.local, 'hub:verse') + verseOut;
        writeNumber(resolved.local, ticketsKey(session.game), ticketsLeft);
        writeNumber(resolved.local, 'hub:verse', verse);
        writeNumber(resolved.local, verseDayKey(session.game), today + verseOut);
        return { verse, ticketsLeft, balance: ticketsLeft, receiptId: crypto.randomUUID(), verseCapLeft: VERSE_DAILY_CAP - (today + verseOut) };
      });
    },

    async spendTickets(shopId, itemId, packs, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!shopId || !itemId) throw new HubSdkError('unknown_item', 'Unknown item');
      if (!Number.isFinite(packs) || packs <= 0 || Math.floor(packs) !== packs) {
        throw new HubSdkError('bad_amount', 'Quantity must be a positive integer');
      }
      const whole = Math.floor(packs);
      if (!active) return { shop_id: shopId, item_id: itemId, packs: whole, units: whole, spent: 0, balance: 0 };
      const session = active;
      return withIdem(session.playerId, key, 'tickets.spend', stable({ shopId, itemId, packs: whole }), (): SpendResult => {
        const row = session.game === 'peoples-bitcoin' ? pbShopRow(shopId, itemId) : undefined;
        if (!row) throw new HubSdkError('unknown_item', 'Unknown item');
        const spent = row.price * whole;
        const balance = readNumber(resolved.local, ticketsKey(session.game));
        if (balance < spent) throw new HubSdkError('insufficient_tickets', 'Not enough Tickets');
        const next = balance - spent;
        writeNumber(resolved.local, ticketsKey(session.game), next);
        return { shop_id: shopId, item_id: itemId, packs: whole, units: row.packSize * whole, spent, balance: next };
      });
    },

    async sellItem(shopId, itemId, packs, key) {
      if (!key) throw new HubSdkError('bad_key', 'Idempotency key is required');
      if (!shopId || !itemId) throw new HubSdkError('unknown_item', 'Unknown item');
      if (!Number.isFinite(packs) || packs <= 0 || Math.floor(packs) !== packs) {
        throw new HubSdkError('bad_amount', 'Quantity must be a positive integer');
      }
      const whole = Math.floor(packs);
      if (!active) return { shop_id: shopId, item_id: itemId, packs: whole, units: whole, credited: 0, balance: 0 };
      const session = active;
      return withIdem(session.playerId, key, 'tickets.sell', stable({ shopId, itemId, packs: whole }), (): SellResult => {
        const row = session.game === 'peoples-bitcoin' ? pbShopRow(shopId, itemId) : undefined;
        if (!row) throw new HubSdkError('unknown_item', 'Unknown item');
        const credited = row.sellPrice * whole;
        if (credited <= 0) throw new HubSdkError('zero_value', 'This item cannot be sold');
        const balance = applyCredit(session, credited);
        return { shop_id: shopId, item_id: itemId, packs: whole, units: row.packSize * whole, credited, balance };
      });
    },

    async getTicketBalance() {
      const serverTime = bucketNow();
      if (!active) return { balance: 0, sessionCapLeft: 0, dailyCapLeft: 0, serverTime };
      const rooms = creditRooms(active);
      return {
        balance: readNumber(resolved.local, ticketsKey(active.game)),
        sessionCapLeft: rooms.sessionRoom,
        dailyCapLeft: rooms.dailyRoom,
        serverTime,
      };
    },

    onBeforeExit(callback) {
      beforeExit.add(callback);
      return () => {
        beforeExit.delete(callback);
      };
    },

    exit(_reason) {
      if (!active) return;
      const game = active.game;
      for (const callback of [...beforeExit]) {
        try {
          callback();
        } catch (error) {
          console.warn('hub-sdk: a before-exit callback failed', error);
        }
      }
      resolved.session.removeItem(sessionKey(game));
      active = null;
      resolved.clearBeforeUnload();
      resolved.releasePointer();
      const base = resolved.hubUrl.replace(/\/$/, '');
      resolved.assign(`${base}/#from=${game}`);
    },
  };
}

/** Puts the SDK on `window.hubSdk` for the Godot JavaScriptBridge and plain script tags. */
export function installHubSdk(sdk: HubSdk = createHubSdk()): HubSdk {
  if (typeof window !== 'undefined') window.hubSdk = sdk;
  return sdk;
}
