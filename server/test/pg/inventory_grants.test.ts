// Reward rules on a real Postgres (docs/contracts/items-rewards.md sections 3.3, 4 and 5): who may be believed,
// what a repeat gives, and what a Ticket cap or an operator's revoke does to an item.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addUser, count, freshPg, openGameSession, tickets } from './rig';
import { give, report, type EventAnswer } from './items_seed';

interface Rule { item: string; game: string; event: string; match: Record<string, unknown>; trust: 'reported' | 'verified'; requires?: string[]; held?: boolean }
const { rules } = JSON.parse(readFileSync(new URL('../../data/items.json', import.meta.url), 'utf8')) as { rules: Rule[] };
const rule = (item: string): Rule => rules.find((one) => one.item === item)!;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const pg = freshPg('inventory_grants');
const { mod } = pg;
const Inventory = mod.global.HubInventory as { award(...args: unknown[]): { granted_items?: string[]; error?: string } };
const award = (userId: string, one: Rule, key: string) => plain(Inventory.award(mod.nk, mod.logger, { userId, game: one.game }, one.event, one.match, key));
const send = (userId: string, one: Rule, key: string, sid?: string) => report(pg, mod, userId, one.game, one.event, one.match, key, sid);
/** Everything the database holds about one item of one account. */
const rows = (userId: string, item: string) => plain(pg.run(`SELECT
  (SELECT count(*) FROM game.item_owned WHERE user_id = $1::uuid AND item_id = $2) AS owned,
  (SELECT count(*) FROM game.item_owned_pending WHERE user_id = $1::uuid AND item_id = $2) AS pending,
  (SELECT COALESCE(string_agg(op || ' ' || delta || ' ' || COALESCE(trust, '-') || ' ' || COALESCE(event_type, '-'), ', ' ORDER BY seq), '') FROM game.item_ledger WHERE user_id = $1::uuid AND item_id = $2) AS ledger`, [userId, item])[0]!);
const NOTHING = { owned: '0', pending: '0', ledger: '' };

// ---------------------------------------------------------------- the first items
// Each goal gives its item in the first second of a session: there is no minimum time, so a player who finished
// it long ago gets it on the next visit. A second report, with a new key, gives nothing.
const FIRST = ['hpos_speed_trail', 'pet_kennel_pup', 'duel_warlock_robe', 'pet_scrapjaw', 'arc_the_remote', 'pb_gavel', 'racer_racing_stripes', 'fighter_duelist_title'];
for (const item of FIRST) {
  const one = rule(item);
  const user = addUser(pg, `first_${item}`);
  const give1 = (key: string) => (one.event.startsWith('srv.') ? award(user, one, key) : send(user, one, key));
  assert.deepEqual(give1('goal-1').granted_items, [item]);
  assert.deepEqual(rows(user, item), { owned: '1', pending: '0', ledger: `grant_item 1 ${one.trust} ${one.event}` }, item);
  assert.deepEqual(give1('goal-2').granted_items, [], `${item}: a second report gives nothing`);
  assert.deepEqual(rows(user, item), { owned: '1', pending: '0', ledger: `grant_item 1 ${one.trust} ${one.event}` }, item);
}
// Marina Anchor is a Relic: Coop Battle's match claims it for the players it seated, and no browser can.
{
  const user = addUser(pg, 'first_marina_anchor');
  const sid = openGameSession(pg, user, 'sproto-coop-battle');
  const StageRelics = mod.global.StageRelics as { grantCoopClear(nk: unknown, userId: string, sid: string): string };
  assert.equal(StageRelics.grantCoopClear(mod.nk, user, sid), 'marina_anchor');
  assert.equal(StageRelics.grantCoopClear(mod.nk, user, sid), '', 'once per account');
  assert.equal(rows(user, 'marina_anchor').ledger, 'grant_relic 1 verified -', 'its ledger row says who decided it');
}

// ---------------------------------------------------------------- who may be believed
{
  // The same goal through session.event's function, which a browser reaches, gives none of the verified items.
  for (const item of ['pb_gavel', 'racer_racing_stripes', 'fighter_duelist_title']) {
    const one = rule(item);
    const user = addUser(pg, `browser_${item}`);
    const sid = openGameSession(pg, user, one.game);
    const said = JSON.parse(pg.run("SELECT game.apply_event($1::uuid, $2::uuid, $3, $4, $5::jsonb, 'k', '00')::text AS r", [user, sid, one.game, one.event, one.match])[0]!.r!) as EventAnswer;
    assert.deepEqual(said.granted_items, [], item);
    assert.deepEqual(rows(user, item), NOTHING, item);
  }
  // Trust ends with its transaction: the next event on the same connection is only reported again.
  const one = rule('pb_gavel');
  const user = addUser(pg, 'trust_ends');
  const sid = openGameSession(pg, user, one.game);
  const same = pg.run(`SELECT game.apply_server_event('${user}'::uuid, '${sid}'::uuid, 'peoples-bitcoin', 'pb.nothing', '{}'::jsonb, 'a', '00');
    SELECT game.apply_event('${user}'::uuid, '${sid}'::uuid, 'peoples-bitcoin', '${one.event}', '${JSON.stringify(one.match)}'::jsonb, 'b', '00')::text AS r`);
  assert.ok(same.length > 0);
  assert.deepEqual(rows(user, 'pb_gavel'), NOTHING);
}
{
  // A reported rule can never give a title, a Relic, a starter, a retired item or one that is not account-bound, also when somebody
  // writes such a rule by hand.
  pg.run(`INSERT INTO game.item_def (item_id, display_name, item_type, account_bound, status) VALUES
    ('test_title', 'T', 'title', true, 'live'), ('test_loose', 'L', 'wearable', false, 'live'), ('test_retired', 'R', 'wearable', true, 'retired'), ('test_fine', 'F', 'wearable', true, 'live'), ('test_open', 'O', 'wearable', true, 'live')`);
  pg.run(`INSERT INTO game.item_rule (game_id, event_type, item_id, match) SELECT 'nobu', 'nobu.test', id, '{"a":1}'::jsonb
    FROM unnest(ARRAY['test_title', 'test_loose', 'test_retired', 'test_fine', 'cones_tip', 'pet_starter', 'pet_nobu']) AS t(id)`);
  pg.run("INSERT INTO game.item_rule (game_id, event_type, item_id, match) VALUES ('nobu', 'nobu.test', 'test_open', '{}'::jsonb)");
  const user = addUser(pg, 'by_hand');
  const answer = report(pg, mod, user, 'nobu', 'nobu.test', { a: 1, trust: 'verified' }, 'k');
  assert.deepEqual(answer.granted_items, ['test_fine'], 'only the item that a browser may report; a rule with an empty match gives nothing');
  pg.run("DELETE FROM game.item_rule WHERE event_type = 'nobu.test'");
}
{
  // At most 12 items a UTC day from what browsers report. No real player reaches it, and it holds for a script.
  const user = addUser(pg, 'script');
  pg.run("INSERT INTO game.item_def (item_id, display_name, item_type) SELECT 'test_many_' || n, 'M', 'wearable' FROM generate_series(1, 14) n");
  pg.run("INSERT INTO game.item_rule (game_id, event_type, item_id, match) SELECT 'nobu', 'nobu.many', 'test_many_' || n, '{\"a\":1}'::jsonb FROM generate_series(1, 14) n");
  assert.equal(report(pg, mod, user, 'nobu', 'nobu.many', { a: 1 }, 'k1').granted_items!.length, 12);
  assert.deepEqual(report(pg, mod, user, 'nobu', 'nobu.many', { a: 1 }, 'k2').granted_items, []);
  // What this server decided itself is not counted.
  assert.deepEqual(award(user, rule('racer_racing_stripes'), 'k3').granted_items, ['racer_racing_stripes']);
  pg.run("DELETE FROM game.item_rule WHERE event_type = 'nobu.many'");
  const earnable = rules.filter((one) => one.trust === 'reported' && !one.held && !(one.requires ?? []).some((id) => !rules.some((other) => other.item === id)));
  assert.ok(earnable.length <= 12, `${earnable.length} items can be earned through reported rules: raise the cap in grant_rule_items with them`);
}

// ---------------------------------------------------------------- the same key again
{
  const one = rule('hpos_speed_trail');
  const user = addUser(pg, 'same_key');
  const sid = openGameSession(pg, user, one.game);
  const first = send(user, one, 'same', sid);
  assert.deepEqual(first.granted_items, ['hpos_speed_trail']);
  pg.run("UPDATE game.game_session SET state = 'closed' WHERE session_id = $1::uuid", [sid]);
  assert.deepEqual(send(user, one, 'same', sid), first, 'the stored answer, also after the session closed');
  assert.equal(rows(user, 'hpos_speed_trail').ledger!.split(',').length, 1);
  assert.equal(send(user, { ...one, match: { ...one.match, more: 1 } }, 'same', sid).error, 'idempotency_mismatch');
  assert.equal(send(user, one, 'other', sid).error, 'session_closed', 'a new report needs the open session');
}
{
  // award: the same, with no game session at all.
  const one = rule('fighter_duelist_title');
  const user = addUser(pg, 'award_key');
  assert.deepEqual(award(user, one, 'srv:x'), { granted_items: ['fighter_duelist_title'] });
  assert.deepEqual(award(user, one, 'srv:x'), { granted_items: ['fighter_duelist_title'] });
  assert.equal(award(user, { ...one, match: { online: true, more: 1 } }, 'srv:x').error, 'idempotency_mismatch');
  assert.equal(rows(user, 'fighter_duelist_title').ledger!.split(',').length, 1);
  assert.equal(award(user, { ...one, game: 'no-such-game' }, 'srv:y').error, 'bad_game');
  assert.equal(award(user, one, 'k'.repeat(81)).error, 'bad_event');
  assert.equal(award('not-a-user', one, 'srv:z').error, 'bad_game');
}
{
  // A match ends right after a player deleted the account. The ledger keeps the first grant, so a second one
  // would be reported as one too many for good.
  const one = rule('racer_racing_stripes');
  const [gone, fresh] = [addUser(pg, 'award_gone'), addUser(pg, 'award_gone_fresh')];
  assert.deepEqual(award(gone, one, 'srv:1').granted_items, ['racer_racing_stripes']);
  for (const user of [gone, fresh]) {
    pg.run('DELETE FROM users WHERE id = $1::uuid', [user]);
    assert.equal(pg.run('SELECT game.account_erase_run($1::uuid) AS v', [user])[0]!.v, 't');
    assert.deepEqual(award(user, one, 'srv:2'), { granted_items: [] });
  }
  assert.deepEqual(rows(gone, one.item), { owned: '0', pending: '0', ledger: `grant_item 1 verified ${one.event}` });
  assert.deepEqual(rows(fresh, one.item), NOTHING);
  pg.audit();
}

// ---------------------------------------------------------------- a Ticket cap
{
  // Duel's second boss pays 20 Tickets and gives Presidential Sproto. With no Tickets left today, the pet still comes.
  const user = addUser(pg, 'at_the_cap');
  const sid = openGameSession(pg, user, 'sproto');
  const boss = { boss: 'obama', elapsed: 60 };
  const full = report(pg, mod, addUser(pg, 'below_the_cap'), 'sproto', 'sproto.boss_defeated', boss, 'boss');
  assert.deepEqual(full.granted_items, ['pet_presidential_sproto'], JSON.stringify(full));
  assert.equal(full.tickets, 20);
  pg.run(`INSERT INTO game.earn_window (user_id, bucket, day, amount)
    SELECT $1::uuid, bucket, (now() AT TIME ZONE 'utc')::date, 100000 FROM (SELECT DISTINCT bucket FROM game.earn_window WHERE bucket LIKE 'tickets%') b`, [user]);
  const capped = report(pg, mod, user, 'sproto', 'sproto.boss_defeated', boss, 'boss', sid);
  assert.match(String(capped.error), /_ticket_cap$/, JSON.stringify(capped));
  assert.deepEqual(capped.granted_items, ['pet_presidential_sproto'], 'the refusal names the item');
  assert.equal(tickets(pg, user, 'sproto'), 0);
  assert.deepEqual(rows(user, 'pet_presidential_sproto'), { owned: '1', pending: '0', ledger: 'grant_item 1 reported sproto.boss_defeated' });
  assert.deepEqual(report(pg, mod, user, 'sproto', 'sproto.boss_defeated', boss, 'boss', sid), capped, 'the same refusal again, item included');
}

// ---------------------------------------------------------------- held items and keys
{
  const user = addUser(pg, 'no_goggles');
  assert.deepEqual(send(user, rule('hub_v_coin'), 'q').granted_items, ['pb_gavel'], 'no V Coin without the goggles');
  give(pg, user, ['pb_space_goggles']);
  assert.deepEqual(send(user, rule('hub_v_coin'), 'q2').granted_items, ['hub_v_coin']);
  const medal = addUser(pg, 'medal');
  assert.deepEqual(send(medal, rule('hub_life_medal'), 'm').granted_items, [], 'the Life Medal waits');
  assert.deepEqual(rows(medal, 'hub_life_medal'), { owned: '0', pending: '1', ledger: '' });
  // A match result has no session to note for a held item: it is skipped, and the rest is granted.
  const winner = addUser(pg, 'held_award');
  pg.run("INSERT INTO game.item_rule (game_id, event_type, item_id, match, trust) VALUES ('hpos10i', 'srv.test', 'hub_life_medal', '{\"a\":1}', 'verified'), ('hpos10i', 'srv.test', 'test_fine', '{\"a\":1}', 'verified')");
  assert.deepEqual(plain(Inventory.award(mod.nk, mod.logger, { userId: winner, game: 'hpos10i' }, 'srv.test', { a: 1 }, 'w')), { granted_items: ['test_fine'] });
  assert.deepEqual(rows(winner, 'hub_life_medal'), NOTHING);
  pg.run("DELETE FROM game.item_rule WHERE event_type = 'srv.test'");
}

// ---------------------------------------------------------------- an operator takes an item back
{
  const revoke = (user: string, item: string) => JSON.parse(pg.run("SELECT game.revoke_item($1::uuid, $2, 'ticket 12')::text AS r", [user, item])[0]!.r!) as Record<string, unknown>;
  const one = rule('hpos_speed_trail');
  const had = addUser(pg, 'revoke_owned');
  send(had, one, 'a');
  assert.deepEqual(revoke(had, one.item), { revoked: 1, pending: false });
  assert.deepEqual(send(had, one, 'b').granted_items, [], 'and it cannot be earned again');
  assert.deepEqual(rows(had, one.item), { owned: '0', pending: '0', ledger: `grant_item 1 reported ${one.event}, admin_revoke -1 - -` });
  const never = addUser(pg, 'revoke_before');
  assert.deepEqual(revoke(never, one.item), { revoked: 0, pending: false });
  assert.deepEqual(send(never, one, 'a').granted_items, []);
  assert.deepEqual(rows(never, one.item), { owned: '0', pending: '0', ledger: 'admin_revoke 0 - -' });
  const waiting = addUser(pg, 'revoke_pending');
  send(waiting, rule('hub_life_medal'), 'a');
  assert.deepEqual(revoke(waiting, 'hub_life_medal'), { revoked: 0, pending: true });
  assert.deepEqual(rows(waiting, 'hub_life_medal'), { owned: '0', pending: '0', ledger: 'admin_revoke 0 - -' });
  send(waiting, rule('hub_life_medal'), 'b');
  assert.equal(rows(waiting, 'hub_life_medal').pending, '0');
  for (const id of ['cones_tip', 'pet_starter', 'pet_nobu']) assert.deepEqual(revoke(had, id), { error: 'not_revocable' }, id);
  assert.deepEqual(revoke(had, 'speed_trail'), { error: 'unknown_item' }, 'a typing mistake is not recorded as a revoke');
  assert.equal(count(pg, "SELECT 1 FROM game.item_ledger WHERE item_id IN ('speed_trail', 'cones_tip', 'pet_starter')"), 0);
}

// ---------------------------------------------------------------- two devices at once
{
  const one = rule('duel_warlock_robe');
  const call = (user: string, sid: string, key: string) => pg.runAsync("SELECT game.apply_event($1::uuid, $2::uuid, $3, $4, $5::jsonb, $6, '00')::text AS r", [user, sid, one.game, one.event, one.match, key])
    .then((r) => (JSON.parse(r[0]!.r!) as EventAnswer).granted_items!);
  const user = addUser(pg, 'race');
  const sid = openGameSession(pg, user, one.game);
  const other = addUser(pg, 'race_same_key');
  const otherSid = openGameSession(pg, other, one.game);
  const taken = addUser(pg, 'race_revoke');
  const takenSid = openGameSession(pg, taken, one.game);
  const [different, same] = await Promise.all([
    Promise.all(Array.from({ length: 6 }, (_, i) => call(user, sid, `k${i}`))),
    Promise.all(Array.from({ length: 6 }, () => call(other, otherSid, 'one'))),
    call(taken, takenSid, 'goal'),
    pg.runAsync("SELECT game.revoke_item($1::uuid, $2, 'race')", [taken, one.item]),
  ]);
  assert.deepEqual(different.flat(), [one.item], 'six reports with six keys: one of them got it');
  assert.ok(same.every((ids) => ids.length === 1 && ids[0] === one.item), 'six with one key: the same answer each time');
  for (const id of [user, other]) assert.deepEqual(rows(id, one.item), { owned: '1', pending: '0', ledger: `grant_item 1 reported ${one.event}` });
  assert.equal(rows(taken, one.item).owned, '0', 'a revoke wins, whichever came first');
}
pg.audit();
{
  // The audit of this suite and of the duplication suite sees an item that got lost. A deleted account's are gone on purpose.
  const { id: user } = pg.run("SELECT user_id::text AS id FROM game.item_owned ORDER BY acquired_at DESC, user_id LIMIT 1")[0]! as { id: string };
  pg.run('DELETE FROM game.item_owned WHERE user_id = $1::uuid', [user]);
  assert.throws(() => pg.audit(), /item_lost/);
  pg.run('DELETE FROM users WHERE id = $1::uuid', [user]);
  pg.audit();
}
console.log('inventory grants ok');
