import { MOCK_EARN_RULES, MOCK_SESSION_CAP, SERVER_ONLY_GAME } from '../earnRules';
import { relicForEvent } from '../events';
import { encodeSave } from '../save';
import {
  MOCK_TICKET_EARN_CAP,
  NOBU_TRIAL_CEIL_MS,
  NOBU_TRIAL_FLOOR_MS,
  TICKETS_PER_VERSE,
  VERSE_DAILY_CAP,
  canonicalGameId,
  isBoardId,
  type GameId,
} from '../types';
import { gates } from './items';
import { refuse, stable, text } from './refuse';
import type { MockCtx, MockEvent, MockPortalRequest, MockRpc, MockSession } from './types';

/** What the RPCs of today's hub need from the mock hub, next to `MockHubCore`. */
export interface CoreHost {
  openPortal(ctx: MockCtx, request: MockPortalRequest): MockSession;
  profile(ctx: MockCtx): Record<string, unknown>;
  event(ctx: MockCtx, event: MockEvent): { items: string[]; tickets: number };
}

interface CoreState {
  /** `user\nkey` to the first answer. A refusal is kept only when the hub keeps it. */
  keys: Map<string, { request: string; answer?: unknown; refusal?: unknown }>;
  earnedToday: Map<string, number>;
  verseToday: Map<string, number>;
  scores: Map<string, number>;
  notes: number;
}

const ASCENDING = new Set(['hpos10i_act_time', 'nobu_trial_time']);

function state(ctx: MockCtx): CoreState {
  return ctx.hub.state('core', () => ({ keys: new Map(), earnedToday: new Map(), verseToday: new Map(), scores: new Map(), notes: 0 }));
}

export function requireHub(ctx: MockCtx): void {
  if (ctx.scope !== 'hub') throw refuse('not_hub_session');
}

export function requireGame(ctx: MockCtx): { game: GameId; session: MockSession } {
  if (ctx.scope !== 'game' || !ctx.game || !ctx.session) throw refuse('not_game_session');
  return { game: ctx.game, session: ctx.session };
}

/** Open and inside its 6 hours: the session may still earn. */
export function sessionIsOpen(session: MockSession, now: number): boolean {
  return session.closedAt === null && now < session.leaseUntil;
}

function day(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The first answer for (player, key) is the only one. The key is looked up before the session, as the hub does. */
function once<T>(ctx: MockCtx, rpc: string, body: Record<string, unknown>, request: unknown, run: () => T): T {
  const key = text(body, 'key');
  if (!key || key.length > 80) throw refuse('bad_key', 'Idempotency key is required');
  const { keys } = state(ctx);
  const id = `${ctx.player.id}\n${key}`;
  const asked = `${rpc}\n${stable(request)}`;
  const known = keys.get(id);
  if (known) {
    if (known.request !== asked) throw refuse('idempotency_mismatch', 'Idempotency key was reused with a different request');
    if (known.refusal) throw known.refusal;
    return known.answer as T;
  }
  if (!sessionIsOpen(requireGame(ctx).session, ctx.now)) throw refuse('session_closed');
  const answer = run();
  keys.set(id, { request: asked, answer });
  return answer;
}

function rooms(ctx: MockCtx): { sessionCapLeft: number; dailyCapLeft: number } {
  const { game, session } = requireGame(ctx);
  const today = state(ctx).earnedToday.get(`${ctx.player.id}:${game}:${day(ctx.now)}`) ?? 0;
  return { sessionCapLeft: Math.max(0, MOCK_SESSION_CAP - session.credited), dailyCapLeft: Math.max(0, MOCK_TICKET_EARN_CAP - today) };
}

/** Pays all of `amount` or refuses it. */
function credit(ctx: MockCtx, amount: number, extra: Record<string, unknown> = {}): number {
  const { game, session } = requireGame(ctx);
  // The last guard on this path: no browser call can make a Ticket of that game, whatever led here.
  if (game === SERVER_ONLY_GAME) throw refuse('server_reason', "This game's Tickets are granted by its server");
  const room = rooms(ctx);
  if (amount > room.sessionCapLeft) throw refuse('session_ticket_cap', 'session_ticket_cap', { capLeft: room.sessionCapLeft, ...room, ...extra });
  if (amount > room.dailyCapLeft) throw refuse('daily_ticket_cap', 'daily_ticket_cap', { capLeft: room.dailyCapLeft, ...room, ...extra });
  const dayKey = `${ctx.player.id}:${game}:${day(ctx.now)}`;
  const today = state(ctx).earnedToday;
  today.set(dayKey, (today.get(dayKey) ?? 0) + amount);
  session.credited += amount;
  ctx.player.tickets[game] = (ctx.player.tickets[game] ?? 0) + amount;
  return ctx.player.tickets[game]!;
}

export function coreRpcs(host: CoreHost): Record<string, MockRpc> {
  return {
    'portal.enter': (ctx, body) => {
      requireHub(ctx);
      const game = canonicalGameId(text(body, 'game'));
      if (!game) throw refuse('bad_game', 'Unknown game');
      if (body.ranked !== undefined && typeof body.ranked !== 'boolean') throw refuse('bad_json', 'ranked must be boolean');
      const request: MockPortalRequest = { game, ranked: body.ranked === true, confirm: body.confirm === true };
      // A hub without parties ignores a field it does not know.
      if (body.travel !== undefined && ctx.hub.has('party.v1')) {
        if (typeof body.travel !== 'string' || !body.travel || request.ranked) throw refuse('bad_json', 'travel is not valid here');
        request.travel = body.travel;
      }
      const session = host.openPortal(ctx, request);
      return { ticket: session.ticket, sessionId: session.sid, expiresAt: Math.floor(session.ticketUntil / 1000), serverTime: ctx.now };
    },

    'profile.get': (ctx) => ({
      playerId: ctx.player.id,
      relics: [...ctx.player.relics],
      gameBeaten: [],
      scope: ctx.scope,
      verse: ctx.player.verse,
      verseEarned: [],
      ...(ctx.scope === 'game' ? { ticketsCapLeft: rooms(ctx).dailyCapLeft, effects: {}, ranked: ctx.session!.ranked } : {}),
      serverTime: ctx.now,
      items: [...ctx.player.items],
      gates: gates(ctx.hub.owned(ctx.player.id)),
      ...host.profile(ctx),
    }),

    'session.close': (ctx) => {
      const { session } = requireGame(ctx);
      if (session.closedAt === null) ctx.hub.closeSession(session);
      return { ok: true };
    },

    'session.event': (ctx, body) => {
      const { game } = requireGame(ctx);
      const eventId = text(body, 'eventId');
      const data = body.data;
      if (!eventId || eventId.length > 80) throw refuse('bad_event', 'Event id is required');
      if (eventId.startsWith('srv.') || eventId === 'coop.boss_clear') throw refuse('server_reason', 'This event is granted by the server');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw refuse('bad_event', 'Event data must be an object');
      if (game === SERVER_ONLY_GAME) throw refuse('server_reason', "This game's events are granted by its server");
      const fields = data as Record<string, unknown>;
      return once(ctx, 'session.event', body, { eventId, data }, () => {
        const relic = relicForEvent(game, eventId, fields);
        const granted = relic && !ctx.player.relics.includes(relic) ? relic : null;
        if (granted) ctx.player.give(granted);
        const got = host.event(ctx, { eventId, data: fields, godMode: body.godMode === true || fields.godMode === true, trust: 'reported' });
        const answer: Record<string, unknown> = { granted, granted_items: got.items };
        if (got.tickets > 0) {
          try {
            credit(ctx, got.tickets, { granted_items: got.items, relic_granted: granted !== null });
          } catch (refusal) {
            // The hub keeps this refusal under the key: the Relic and the items were granted, the Tickets were not.
            state(ctx).keys.set(`${ctx.player.id}\n${text(body, 'key')}`, { request: `session.event\n${stable({ eventId, data })}`, refusal });
            throw refusal;
          }
          answer.tickets = got.tickets;
        }
        return answer;
      });
    },

    'tickets.earn': (ctx, body) => {
      const { game } = requireGame(ctx);
      const reason = text(body, 'reason');
      const amount = typeof body.amount === 'number' && Number.isFinite(body.amount) ? Math.floor(body.amount) : 0;
      if (amount < 1 || amount > 1_000_000) throw refuse('bad_amount', 'Ticket amount must be a positive whole number');
      if (!reason || reason.length > 64) throw refuse('bad_reason', 'Reason must be 1 to 64 characters');
      if (reason.startsWith('srv_')) throw refuse('server_reason', 'This reason is granted by the server');
      if (game === SERVER_ONLY_GAME) throw refuse('server_reason', "This game's Tickets are granted by its server");
      return once(ctx, 'tickets.earn', body, { amount, reason }, () => {
        const rules = MOCK_EARN_RULES[game] ?? {};
        const most = Object.prototype.hasOwnProperty.call(rules, reason) ? rules[reason] : undefined;
        if (most === undefined) throw refuse('unknown_reason', `The hub has no Ticket rule for "${reason}"`);
        if (amount > most) throw refuse('amount_over_rule', `"${reason}" pays at most ${most} Tickets at once`);
        return { balance: credit(ctx, amount), capped: false };
      });
    },

    'tickets.exchange': (ctx, body) => {
      const { game } = requireGame(ctx);
      const tickets = typeof body.tickets === 'number' && Number.isFinite(body.tickets) ? Math.floor(body.tickets) : 0;
      if (tickets < 1 || tickets > 1_000_000) throw refuse('bad_amount', 'Exchange amount must be a positive whole number');
      return once(ctx, 'tickets.exchange', body, { tickets }, () => {
        const wanted = Math.floor(tickets / TICKETS_PER_VERSE);
        if (wanted < 1) throw refuse('below_rate', `Need at least ${TICKETS_PER_VERSE} Tickets to mint 1 Verse`);
        const dayKey = `${ctx.player.id}:${game}:${day(ctx.now)}`;
        const today = state(ctx).verseToday;
        const room = VERSE_DAILY_CAP - (today.get(dayKey) ?? 0);
        if (room <= 0) throw refuse('verse_cap', 'Daily Verse cap reached for this game', { verseCapLeft: 0 });
        const verse = Math.min(wanted, room);
        const cost = verse * TICKETS_PER_VERSE;
        const balance = ctx.player.tickets[game] ?? 0;
        if (balance < cost) throw refuse('insufficient_tickets', 'Not enough Tickets');
        ctx.player.tickets[game] = balance - cost;
        ctx.player.verse += verse;
        today.set(dayKey, (today.get(dayKey) ?? 0) + verse);
        return { verse: ctx.player.verse, ticketsLeft: balance - cost, balance: balance - cost, receiptId: ctx.hub.nextId('receipt'), verseCapLeft: room - verse };
      });
    },

    // Only that game has a Ticket shop, and only its server may buy or sell there.
    'tickets.spend': (ctx) => {
      if (requireGame(ctx).game === SERVER_ONLY_GAME) throw refuse('server_only', "This shop is run by the game's server");
      throw refuse('unknown_item', 'Unknown item');
    },
    'tickets.sell': (ctx) => {
      if (requireGame(ctx).game === SERVER_ONLY_GAME) throw refuse('server_only', "This shop is run by the game's server");
      throw refuse('unknown_item', 'Unknown item');
    },

    'tickets.balance': (ctx, body) => {
      const { game } = requireGame(ctx);
      if (text(body, 'game') !== game) throw refuse('bad_game', 'Unknown game');
      return { balance: ctx.player.tickets[game] ?? 0, ...rooms(ctx), serverTime: ctx.now };
    },

    'save.get': (ctx) => ctx.player.save(requireGame(ctx).game),

    'save.put': (ctx, body) => {
      const { game } = requireGame(ctx);
      const data = body.data;
      encodeSave(data);
      const current = ctx.player.save(game);
      if (body.ifVersion !== undefined && body.ifVersion !== (current.version ?? '')) {
        throw refuse('save_conflict', 'The cloud save changed since it was read', { ...current, version: current.version ?? '' });
      }
      return ctx.player.save(game, data as Record<string, unknown>);
    },

    'score.submit': (ctx, body) => {
      const { game, session } = requireGame(ctx);
      const boardId = text(body, 'boardId');
      const value = body.value;
      const meta = (body.meta && typeof body.meta === 'object' ? body.meta : {}) as Record<string, unknown>;
      if (!isBoardId(boardId)) throw refuse('bad_board', 'Unknown board');
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw refuse('bad_score', 'Score must be a non-negative number');
      if (boardId === 'meta' || boardId === 'sproto_wins') return { accepted: false, reason: 'server_board' };
      if (!session.ranked && (game === 'hpos10i' || game === 'sproto')) return { accepted: false, reason: 'unranked' };
      if (body.godMode === true || meta.godMode === true) return { accepted: false, reason: 'god_mode' };
      const variant = boardId === 'nobu_trial_time' ? String(meta.level ?? '') : '';
      if (boardId === 'nobu_trial_time') {
        const floor = (NOBU_TRIAL_FLOOR_MS as Record<string, number>)[variant];
        if (!floor) throw refuse('bad_variant', 'Unknown level');
        if (!Number.isInteger(value) || value < floor || value > NOBU_TRIAL_CEIL_MS) throw refuse('implausible_score', 'Time is out of bounds');
      }
      const { scores } = state(ctx);
      const key = `${boardId}:${variant}:${ctx.player.id}`;
      const before = scores.get(key);
      const whole = Math.round(value);
      const next = ASCENDING.has(boardId) && before !== undefined ? Math.min(before, whole) : whole;
      scores.set(key, next);
      return { accepted: true, posted: next !== before, value: next, order: ASCENDING.has(boardId) ? 'asc' : 'desc' };
    },

    'leaderboard.top': (ctx, body) => {
      const boardId = text(body, 'boardId');
      if (!isBoardId(boardId)) throw refuse('bad_board', 'Unknown board');
      const variant = text(body, 'variant');
      const order = ASCENDING.has(boardId) ? 'asc' : 'desc';
      const prefix = `${boardId}:${variant}:`;
      const rows = [...state(ctx).scores]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ userId: key.slice(prefix.length), name: ctx.hub.find(key.slice(prefix.length))?.name ?? '', value, rank: 0 }))
        .sort((a, b) => (order === 'asc' ? a.value - b.value : b.value - a.value));
      rows.forEach((row, i) => {
        row.rank = i + 1;
      });
      const limit = typeof body.limit === 'number' ? body.limit : 10;
      return { boardId, variant, order, rows: rows.slice(0, limit), me: rows.find((row) => row.userId === ctx.player.id) ?? null };
    },

    'feedback.can': (ctx) => {
      if (ctx.player.guest) throw refuse('sign_in_required', 'Sign in to a hub account to send feedback');
      return { ok: true, username: ctx.player.name };
    },
    'feedback.submit': (ctx) => {
      if (ctx.player.guest) throw refuse('sign_in_required', 'Sign in to a hub account to send feedback');
      state(ctx).notes += 1;
      return { id: `MOCK-${String(state(ctx).notes).padStart(4, '0')}` };
    },
  };
}
