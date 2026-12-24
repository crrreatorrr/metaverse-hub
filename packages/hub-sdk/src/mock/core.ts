import { MOCK_EARN_RULES, MOCK_SESSION_CAP, SERVER_ONLY_GAME } from '../earnRules';
import { HubEvent, relicForEvent } from '../events';
import { encodeSave } from '../save';
import {
  HPOS_ACT_TIME,
  MOCK_TICKET_EARN_CAP,
  NOBU_TRIAL_CEIL_MS,
  NOBU_TRIAL_FLOOR_MS,
  TICKETS_PER_VERSE,
  RELIC_BY_GAME,
  VERSE_DAILY_CAP,
  canonicalGameId,
  isBoardId,
  isRelicId,
  type GameId,
} from '../types';
import { bossPaid, bossTickets, gates, pets, setHubPet } from './items';
import { refuse, sized, stable, text } from './refuse';
import type { MockCtx, MockEvent, MockPortalRequest, MockRpc, MockSession } from './types';

/** What the RPCs of today's hub need from the mock hub, next to `MockHubCore`. */
export interface CoreHost {
  openPortal(ctx: MockCtx, request: MockPortalRequest): MockSession;
  profile(ctx: MockCtx): Record<string, unknown>;
  /** Grants the items of an event and returns their ids. */
  grant(ctx: MockCtx, event: MockEvent): string[];
}

interface CoreState {
  /** `user\nkey` to the first answer. A refusal is kept only when the hub keeps it. */
  keys: Map<string, { request: string; answer?: unknown; refusal?: unknown }>;
  earnedToday: Map<string, number>;
  verseToday: Map<string, number>;
  /** `user` to the Verse each game has given them, ever. */
  verseEarned: Map<string, Map<GameId, number>>;
  scores: Map<string, number>;
  /** `user`, list and variant to the time of the last post. */
  posts: Map<string, number>;
  notes: number;
}

const ASCENDING = new Set(['hpos10i_act_time', 'nobu_trial_time']);
/** The boards a page may post to, each from its own game. */
const BOARD_GAME: Partial<Record<string, GameId>> = { hpos10i_act_time: 'hpos10i', nobu_trial_time: 'nobu', pb_total_xp: SERVER_ONLY_GAME };
/** A Duel boss win shorter than this many seconds does not count: `server/modules/src/games/sproto_boss_claim.ts`. */
const SHORTEST_BOSS_FIGHT = 15;
/** The most characters of JSON the hub reads. Every other body: the default of `sized`. */
const EVENT_MAX = 65_536;
const FEEDBACK_MAX = 240_000;
const SCORE_META_MAX = 512;
/** One score per list and variant in this many milliseconds, also when it did not count. */
const SCORE_EVERY_MS = 5000;

function state(ctx: MockCtx): CoreState {
  return ctx.hub.state('core', () => ({ keys: new Map(), earnedToday: new Map(), verseToday: new Map(), verseEarned: new Map(), scores: new Map(), posts: new Map(), notes: 0 }));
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

/** The hub checks the key before the rest of the body. */
function keyOf(body: Record<string, unknown>): string {
  const key = text(body, 'key');
  if (!key || key.length > 80) throw refuse('bad_key', 'Idempotency key is required');
  return key;
}

/** The first answer for (player, key) is the only one. The key is looked up before the session, as the hub does. */
function once<T>(ctx: MockCtx, rpc: string, body: Record<string, unknown>, request: unknown, run: () => T): T {
  const { keys } = state(ctx);
  const id = `${ctx.player.id}\n${keyOf(body)}`;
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

/** The Ticket cap that `amount` does not fit under, or null. The answer names only the cap that was hit. */
function capHit(ctx: MockCtx, amount: number): { code: string; left: Record<string, number> } | null {
  const { sessionCapLeft, dailyCapLeft } = rooms(ctx);
  if (amount > sessionCapLeft) return { code: 'session_ticket_cap', left: { capLeft: sessionCapLeft, sessionCapLeft } };
  if (amount > dailyCapLeft) return { code: 'daily_ticket_cap', left: { capLeft: dailyCapLeft, dailyCapLeft } };
  return null;
}

/** Pays all of `amount` or refuses it. */
function credit(ctx: MockCtx, amount: number): number {
  const { game, session } = requireGame(ctx);
  // The last guard on this path: no browser call can make a Ticket of that game, whatever led here.
  if (game === SERVER_ONLY_GAME) throw refuse('server_reason', "This game's Tickets are granted by its server");
  const cap = capHit(ctx, amount);
  if (cap) throw refuse(cap.code, cap.code, cap.left);
  const dayKey = `${ctx.player.id}:${game}:${day(ctx.now)}`;
  const today = state(ctx).earnedToday;
  today.set(dayKey, (today.get(dayKey) ?? 0) + amount);
  session.credited += amount;
  ctx.player.tickets[game] = (ctx.player.tickets[game] ?? 0) + amount;
  return ctx.player.tickets[game]!;
}

/** A purchase or a sale. The mock has no prices, so one that passes every check is `unknown_item`. */
function shop(ctx: MockCtx, body: Record<string, unknown>): never {
  const { game, session } = requireGame(ctx);
  sized(body);
  keyOf(body);
  if (text(body, 'game') !== game) throw refuse('bad_game', 'Unknown game');
  const names = [text(body, 'shop_id'), text(body, 'item_id')];
  if (names.some((name) => !name || name.length > 64)) throw refuse('unknown_item', 'Unknown item');
  const { packs } = body;
  if (typeof packs !== 'number' || !Number.isInteger(packs) || packs < 1 || packs > 1_000_000) throw refuse('bad_amount', 'Quantity must be a positive integer');
  if (game === SERVER_ONLY_GAME) throw refuse('server_only', "This shop is run by the game's server");
  if (!sessionIsOpen(session, ctx.now)) throw refuse('session_closed');
  throw refuse('unknown_item', 'Unknown item');
}

/** Which list of a board the caller asks for. */
function variantOf(boardId: string, asked: unknown): string {
  if (boardId === 'nobu_trial_time') {
    const level = typeof asked === 'number' ? String(asked) : asked;
    if (typeof level === 'string' && Object.prototype.hasOwnProperty.call(NOBU_TRIAL_FLOOR_MS, level)) return level;
    throw refuse('bad_variant', 'Unknown level');
  }
  if (boardId !== 'hpos10i_act_time' || asked === undefined || asked === '') return '';
  if (asked === 'open') return 'open';
  throw refuse('bad_variant', 'Unknown list');
}

export function coreRpcs(host: CoreHost): Record<string, MockRpc> {
  return {
    'portal.enter': (ctx, body) => {
      requireHub(ctx);
      sized(body);
      const game = canonicalGameId(text(body, 'game'));
      if (!game) throw refuse('bad_game', 'Unknown game');
      if (body.ranked !== undefined && typeof body.ranked !== 'boolean') throw refuse('bad_json', 'ranked must be boolean');
      const request: MockPortalRequest = { game, ranked: body.ranked === true, confirm: body.confirm === true };
      // A hub without parties ignores a field it does not know.
      if (body.travel !== undefined && (ctx.hub.has('party.v1') || ctx.hub.isOff('party.v1'))) {
        if (typeof body.travel !== 'string' || !body.travel || request.ranked) throw refuse('bad_json', 'travel is not valid here');
        if (body.confirm !== undefined && typeof body.confirm !== 'boolean') throw refuse('bad_json', 'confirm must be boolean');
        if (ctx.hub.isOff('party.v1')) throw refuse('unsupported', 'Parties are switched off');
        request.travel = body.travel;
      }
      const session = host.openPortal(ctx, request);
      return { ticket: session.ticket, sessionId: session.sid, expiresAt: Math.floor(session.ticketUntil / 1000), serverTime: ctx.now };
    },

    'profile.get': (ctx) => ({
      playerId: ctx.player.id,
      relics: [...ctx.player.relics],
      gameBeaten: (Object.entries(RELIC_BY_GAME) as [GameId, string][]).filter(([, relic]) => (ctx.player.relics as string[]).includes(relic)).map(([game]) => game).sort(),
      scope: ctx.scope,
      verse: ctx.player.verse,
      verseEarned: [...(state(ctx).verseEarned.get(ctx.player.id) ?? [])].map(([gameId, lifetime]) => ({ gameId, lifetime })).sort((a, b) => (a.gameId < b.gameId ? -1 : 1)),
      ...(ctx.scope === 'game' ? { ticketsCapLeft: rooms(ctx).dailyCapLeft, effects: {}, ranked: ctx.session!.ranked } : {}),
      serverTime: ctx.now,
      pets: pets(ctx),
      // Relics have their own list. The hub never puts them in this one.
      items: ctx.player.items.filter((id) => !isRelicId(id)),
      gates: gates(ctx.hub.owned(ctx.player.id), ctx.player.guest),
      ...host.profile(ctx),
    }),

    'session.close': (ctx) => {
      const { session } = requireGame(ctx);
      if (session.closedAt === null) ctx.hub.closeSession(session);
      return { ok: true };
    },

    'session.event': (ctx, body) => {
      const { game } = requireGame(ctx);
      sized(body, EVENT_MAX);
      const eventId = text(body, 'eventId');
      const data = body.data;
      if (!eventId || eventId.length > 80) throw refuse('bad_event', 'Event id is required');
      if (eventId.startsWith('srv.') || eventId === 'coop.boss_clear') throw refuse('server_reason', 'This event is granted by the server');
      keyOf(body);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw refuse('bad_event', 'Event data must be an object');
      if (game === SERVER_ONLY_GAME) throw refuse('server_reason', "This game's events are granted by its server");
      const fields = data as Record<string, unknown>;
      if (game === 'sproto' && eventId === HubEvent.SprotoBossDefeated && !(typeof fields.elapsed === 'number' && fields.elapsed >= SHORTEST_BOSS_FIGHT)) {
        throw refuse('implausible', 'This boss fight is too short to count');
      }
      return once(ctx, 'session.event', body, { eventId, data }, () => {
        const relic = relicForEvent(game, eventId, fields);
        const granted = relic && !ctx.player.relics.includes(relic) ? relic : null;
        if (granted) ctx.player.give(granted);
        const event: MockEvent = { eventId, data: fields, godMode: body.godMode === true || fields.godMode === true, trust: 'reported' };
        const tickets = bossTickets(ctx, event);
        const cap = tickets ? capHit(ctx, tickets) : null;
        // Without `rewards.v1` the hub stops at a Ticket cap: the item is lost, and the answer has no `granted_items`.
        const items = cap && !ctx.hub.has('rewards.v1') ? {} : { granted_items: host.grant(ctx, event) };
        if (cap) {
          const refusal = refuse(cap.code, cap.code, { ...cap.left, relic_granted: granted !== null, tickets: 0, ...items });
          // The hub keeps this refusal under the key. The boss has not paid, so it can still pay today.
          state(ctx).keys.set(`${ctx.player.id}\n${text(body, 'key')}`, { request: `session.event\n${stable({ eventId, data })}`, refusal });
          throw refusal;
        }
        if (tickets) {
          credit(ctx, tickets);
          bossPaid(ctx, event);
        }
        // A boss that has already paid today answers `tickets: 0`. An event with no Ticket rule names no Tickets.
        return { granted, ...items, ...(tickets === null ? {} : { tickets }) };
      });
    },

    'tickets.earn': (ctx, body) => {
      const { game } = requireGame(ctx);
      sized(body);
      keyOf(body);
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
      if (game === 'hpos10i') throw refuse('exchange_not_allowed', 'Exchange is not available for this game');
      sized(body);
      keyOf(body);
      const asked = body.tickets;
      if (typeof asked !== 'number' || !Number.isFinite(asked) || asked <= 0 || asked > 1_000_000) throw refuse('bad_amount', 'Exchange amount must be positive');
      const tickets = Math.floor(asked);
      return once(ctx, 'tickets.exchange', body, { tickets }, () => {
        const wanted = Math.floor(tickets / TICKETS_PER_VERSE);
        if (wanted < 1) throw refuse('below_rate', `Need at least ${TICKETS_PER_VERSE} Tickets to mint 1 Verse`);
        const dayKey = `${ctx.player.id}:${game}:${day(ctx.now)}`;
        const today = state(ctx).verseToday;
        const room = VERSE_DAILY_CAP - (today.get(dayKey) ?? 0);
        // All or nothing: the hub never exchanges only the part that fits.
        if (wanted > room) throw refuse('verse_cap', 'Daily Verse cap reached for this game', { verseCapLeft: room });
        const cost = wanted * TICKETS_PER_VERSE;
        const balance = ctx.player.tickets[game] ?? 0;
        if (balance < cost) throw refuse('insufficient_tickets', 'Not enough Tickets');
        ctx.player.tickets[game] = balance - cost;
        ctx.player.verse += wanted;
        today.set(dayKey, (today.get(dayKey) ?? 0) + wanted);
        const { verseEarned } = state(ctx);
        const earned = verseEarned.get(ctx.player.id) ?? new Map<GameId, number>();
        verseEarned.set(ctx.player.id, earned.set(game, (earned.get(game) ?? 0) + wanted));
        return { verse: ctx.player.verse, ticketsLeft: balance - cost, balance: balance - cost, receiptId: ctx.hub.nextId('receipt'), verseCapLeft: room - wanted };
      });
    },

    // Only that game has a Ticket shop, and only its server may buy or sell there.
    'tickets.spend': shop,
    'tickets.sell': shop,

    'tickets.balance': (ctx, body) => {
      const { game } = requireGame(ctx);
      sized(body);
      if (text(body, 'game') !== game) throw refuse('bad_game', 'Unknown game');
      return { balance: ctx.player.tickets[game] ?? 0, ...rooms(ctx), serverTime: ctx.now };
    },

    'save.get': (ctx) => ctx.player.save(requireGame(ctx).game),

    'save.put': (ctx, body) => {
      const { game } = requireGame(ctx);
      const data = body.data;
      encodeSave(data);
      const { ifVersion } = body;
      const any = ifVersion === undefined || ifVersion === null;
      if (!any && (typeof ifVersion !== 'string' || ifVersion.length > 128)) throw refuse('bad_save', 'ifVersion must be a save version string');
      const current = ctx.player.save(game);
      if (!any && ifVersion !== (current.version ?? '')) {
        throw refuse('save_conflict', 'The cloud save changed since it was read', { ...current, version: current.version ?? '' });
      }
      return ctx.player.save(game, data as Record<string, unknown>);
    },

    // The checks and their order are those of `submit` in server/modules/src/leaderboard.ts.
    'score.submit': (ctx, body) => {
      const { game, session } = requireGame(ctx);
      sized(body);
      const boardId = text(body, 'boardId');
      if (boardId === 'meta' || boardId === 'sproto_wins') return { accepted: false, reason: 'server_board' };
      if (!isBoardId(boardId)) throw refuse('bad_board', 'Unknown board');
      const value = body.value;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw refuse('bad_score', 'Score must be a non-negative number');
      const meta = (body.meta ?? {}) as Record<string, unknown>;
      if (typeof meta !== 'object' || Array.isArray(meta)) throw refuse('bad_json', 'meta must be an object');
      const { godMode: _godMode, god: _god, god_mode: _god_mode, ...stored } = meta;
      sized(stored, SCORE_META_MAX);
      let variant = '';
      if (boardId === 'nobu_trial_time') {
        variant = typeof meta.level === 'number' ? String(meta.level) : text(meta, 'level');
        if (!Object.prototype.hasOwnProperty.call(NOBU_TRIAL_FLOOR_MS, variant)) throw refuse('bad_variant', 'Unknown level');
        if (!Number.isInteger(value)) throw refuse('bad_score', 'Time must be whole milliseconds');
        if (value < (NOBU_TRIAL_FLOOR_MS as Record<string, number>)[variant]! || value > NOBU_TRIAL_CEIL_MS) throw refuse('implausible_score', 'Time is out of bounds');
      } else if (boardId === 'hpos10i_act_time') {
        if (meta.zone !== HPOS_ACT_TIME.zone || meta.act !== HPOS_ACT_TIME.act) throw refuse('bad_variant', 'Unknown act');
        if (value < HPOS_ACT_TIME.least || value > HPOS_ACT_TIME.most) throw refuse('implausible_score', 'Time is out of bounds');
        // From the plaza the time goes on the open list, and only for an account.
        if (!session.ranked && ctx.player.guest) return { accepted: false, reason: 'guest' };
        if (!session.ranked) variant = 'open';
      }
      const { scores, posts } = state(ctx);
      const key = `${boardId}:${variant}:${ctx.player.id}`;
      // The hub counts the open list and the ranked one together.
      const list = `${boardId}:${variant === 'open' ? '' : variant}:${ctx.player.id}`;
      if (ctx.now - (posts.get(list) ?? -Infinity) < SCORE_EVERY_MS) throw refuse('rate_limited');
      posts.set(list, ctx.now);
      if (!sessionIsOpen(session, ctx.now)) throw refuse('session_closed');
      if (!session.ranked && game === 'sproto') return { accepted: false, reason: 'unranked' };
      if ([body.godMode, body.god_mode, meta.godMode, meta.god, meta.god_mode].includes(true)) return { accepted: false, reason: 'god_mode' };
      if (BOARD_GAME[boardId] !== game) throw refuse('bad_board', "This is another game's board");
      const before = scores.get(key);
      const ascending = ASCENDING.has(boardId);
      const whole = Math.round(value);
      const best = before === undefined ? whole : ascending ? Math.min(before, whole) : Math.max(before, whole);
      scores.set(key, best);
      return { accepted: true, posted: best !== before, value: best, order: ascending ? 'asc' : 'desc' };
    },

    'leaderboard.top': (ctx, body) => {
      sized(body);
      const boardId = text(body, 'boardId');
      if (!isBoardId(boardId)) throw refuse('bad_board', 'Unknown board');
      const variant = variantOf(boardId, body.variant);
      const order = ASCENDING.has(boardId) ? 'asc' : 'desc';
      const prefix = `${boardId}:${variant}:`;
      const rows = [...state(ctx).scores]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ userId: key.slice(prefix.length), name: ctx.hub.find(key.slice(prefix.length))?.name ?? '', value, rank: 0 }))
        .sort((a, b) => (order === 'asc' ? a.value - b.value : b.value - a.value) || (a.userId < b.userId ? -1 : 1));
      // Equal scores share a rank, and the next one skips as many.
      rows.forEach((row, i) => {
        row.rank = i > 0 && rows[i - 1]!.value === row.value ? rows[i - 1]!.rank : i + 1;
      });
      const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) ? Math.min(50, Math.max(1, Math.floor(body.limit))) : 10;
      return { boardId, variant, order, rows: rows.slice(0, limit), me: rows.find((row) => row.userId === ctx.player.id) ?? null };
    },

    'loadout.set_hub': setHubPet,

    'feedback.can': (ctx) => {
      if (ctx.player.guest) throw refuse('sign_in_required', 'Sign in to a hub account to send feedback');
      return { ok: true, game: ctx.game ?? 'hub', username: ctx.player.name };
    },
    'feedback.submit': (ctx, body) => {
      sized(body, FEEDBACK_MAX);
      if (ctx.player.guest) throw refuse('sign_in_required', 'Sign in to a hub account to send feedback');
      state(ctx).notes += 1;
      return { id: `MOCK-${String(state(ctx).notes).padStart(4, '0')}` };
    },
  };
}
