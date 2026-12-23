import type { GameId } from './types';

/**
 * Reasons `tickets.earn` accepts and the most one earn may pay: the hub's `game.event_rule` rows with
 * a `max_amount` (server/modules/src/schema.ts 0007 and 0031, games/sproto_arcade.ts). 0 means the
 * reason exists but pays nothing: those wins are paid by story bosses or by the server.
 *
 * SERVER_ONLY_GAME has no row, and none may be added: its Tickets come only from the hub's own server.
 */
export const MOCK_EARN_RULES: Partial<Record<GameId, Readonly<Record<string, number>>>> = {
  hpos10i: { level_end: 20 },
  nobu: { level_end: 20 },
  sproto: { win: 0, duel_win: 0 },
  'sproto-fighter': { fighter_win: 0 },
  'sproto-arcade': { arcade_clear: 20 },
};

/** The game whose Tickets and events a browser can never make: the hub refuses all four calls. */
export const SERVER_ONLY_GAME: GameId = 'peoples-bitcoin';

/** Most Tickets one session can credit. */
export const MOCK_SESSION_CAP = 200;
