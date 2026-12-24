// Items for a test account, as a finished grant would leave them, so server/test/dup/audit.sql still balances.
import { gameCtx, openGameSession, uuid, type Pg, type Transform } from './rig';
import type { LoadedModule } from '../unit/harness';

export const RELICS = ['hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown', 'tidebreaker_belt', 'breakwater_coin', 'marina_anchor', 'dragon_scale'];

/** Relics and items, in one statement batch. */
export function give(pg: Pg, userId: string, ids: readonly string[]): void {
  if (!ids.length) return;
  const statements = ids.map((id) => {
    const ref = `'${uuid(5)}'::uuid`;
    const who = `'${userId}'::uuid`;
    if (!/^[a-z][a-z0-9_]*$/.test(id)) throw new Error(`bad item id ${id}`);
    const relic = RELICS.includes(id);
    return `${relic
      ? `INSERT INTO game.relic_claim (user_id, relic_id, session_id, event_id) VALUES (${who}, '${id}', ${ref}, ${ref})`
      : `INSERT INTO game.item_owned (user_id, item_id, source, ref_id) VALUES (${who}, '${id}', 'event', ${ref})`};
    INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id) VALUES (${ref}, ${who}, '${relic ? 'grant_relic' : 'grant_item'}', '${id}', 'event', ${ref})`;
  });
  pg.run(`BEGIN; ${statements.join('; ')}; COMMIT`);
}

/** The account's yes to 18+. The table is migration 0091's (hub-identity). Without it, this is a stand-in with the one column that is read. */
export function sayMatureOk(pg: Pg, userId: string): void {
  pg.run('CREATE TABLE IF NOT EXISTS game.account_identity (user_id uuid PRIMARY KEY, mature_ok_at timestamptz)');
  pg.run('INSERT INTO game.account_identity (user_id, mature_ok_at) VALUES ($1::uuid, now()) ON CONFLICT (user_id) DO UPDATE SET mature_ok_at = now()', [userId]);
}

function swap(source: string, from: string, to: string, least = 1): string {
  const parts = source.split(from);
  if (parts.length - 1 < least) throw new Error(`the built module no longer has: ${from}`);
  return parts.join(to);
}

/**
 * The module as it was before 0092: that migration and every later one are not in it, no catalog is written at
 * boot, and server code grants through apply_event. For a database with players from before, and for a rollback.
 */
export const before0092: Transform = (source) => {
  let out = swap(source, 'function register(m) {', 'function register(m) { if (String(m && m.id) >= "0092") return;');
  out = swap(out, 'HubInventory.sync(nk, logger);', '');
  out = swap(out, 'SocialPresence.booted(nk);', '');
  out = swap(out, 'HubInventory.erase(nk, userId);', '');
  out = swap(out, 'game.apply_server_event(', 'game.apply_event(');
  return swap(out, 'game.claim_server_relic(', 'game.claim_event_relic(', 0);
};

export interface EventAnswer { error?: string; granted?: string; granted_items?: string[]; tickets?: number; capLeft?: number; dailyCapLeft?: number; relic_granted?: boolean }

/**
 * One finished goal, in a session that opened this moment, the way that game reports it: a browser through
 * session.event, and the People's Bitcoin world through HubRpc.grantEvent. `sid` goes on in an open session.
 */
export function report(pg: Pg, mod: LoadedModule, userId: string, game: string, eventId: string, data: object, key: string, sid = openGameSession(pg, userId, game)): EventAnswer {
  if (game !== 'peoples-bitcoin') return JSON.parse(JSON.stringify(mod.call('session.event', gameCtx(userId, game, sid), { eventId, data, key }))) as EventAnswer;
  const { grantEvent } = mod.global.HubRpc as { grantEvent(...args: unknown[]): EventAnswer };
  return JSON.parse(JSON.stringify(grantEvent(mod.nk, mod.logger, { userId, sid, game }, eventId, data, key))) as EventAnswer;
}
