// Items for a test account, as a finished grant would leave them, so server/test/dup/audit.sql still balances.
import { uuid, type Pg } from './rig';

export const RELICS = ['hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown', 'tidebreaker_belt', 'breakwater_coin', 'marina_anchor', 'dragon_scale'];

export function giveRelic(pg: Pg, userId: string, relic: string): void {
  pg.run(
    `WITH c AS (
       INSERT INTO game.relic_claim (user_id, relic_id, session_id, event_id) VALUES ($1::uuid, $2, $3::uuid, gen_random_uuid()) RETURNING event_id
     )
     INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id) SELECT event_id, $1::uuid, 'grant_relic', $2, 'event', $3::uuid FROM c`,
    [userId, relic, uuid(4)],
  );
}

export function giveItem(pg: Pg, userId: string, item: string): void {
  const ref = uuid(5);
  pg.run("INSERT INTO game.item_owned (user_id, item_id, source, ref_id) VALUES ($1::uuid, $2, 'event', $3::uuid)", [userId, item, ref]);
  pg.run("INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id) VALUES ($1::uuid, $2::uuid, 'grant_item', $3, 'event', $1::uuid)", [ref, userId, item]);
}

export function give(pg: Pg, userId: string, ids: readonly string[]): void {
  for (const id of ids) (RELICS.includes(id) ? giveRelic : giveItem)(pg, userId, id);
}

/** The account's yes to 18+. The table is migration 0091's (hub-identity). Without it, this is a stand-in with the one column that is read. */
export function sayMatureOk(pg: Pg, userId: string): void {
  pg.run('CREATE TABLE IF NOT EXISTS game.account_identity (user_id uuid PRIMARY KEY, mature_ok_at timestamptz)');
  pg.run('INSERT INTO game.account_identity (user_id, mature_ok_at) VALUES ($1::uuid, now()) ON CONFLICT (user_id) DO UPDATE SET mature_ok_at = now()', [userId]);
}
