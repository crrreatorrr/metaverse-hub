// Migration 0092 on a database with existing players (docs/contracts/items-rewards.md section 3): every item, pet
// and Relic is still there afterwards, the old rules answer as before, and a module without 0092 still runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addUser, freshPg, hubCtx, type Row } from './rig';
import { RELICS, before0092, give, report } from './items_seed';
import type { LoadedModule } from '../unit/harness';

interface Item { id: string; type: string; starter?: boolean }
interface Rule { item: string; game: string; event: string; match: Record<string, unknown> }
const file = JSON.parse(readFileSync(new URL('../../data/items.json', import.meta.url), 'utf8')) as { items: Item[]; fromRelic: Record<string, string[]>; rules: Rule[] };
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const errors = (mod: LoadedModule) => mod.logger.lines.filter((line) => line.level === 'error').map((line) => line.message);

const pg = freshPg('inventory_migration', undefined, before0092);
const old = pg.mod;
assert.equal(pg.run("SELECT to_regclass('game.item_def') IS NULL AS t")[0]!.t, 't', 'control: this database is from before 0092');

// ---------------------------------------------------------------- the players
const comesWithRelic = new Set(Object.values(file.fromRelic).flat());
const eventPets = file.items.filter((item) => item.type === 'pet' && !item.starter && !comesWithRelic.has(item.id)).map((item) => item.id);
assert.ok(eventPets.length >= 11, String(eventPets));
const players: Record<string, string> = {};
const player = (name: string, ids: readonly string[] = []): string => {
  players[name] = addUser(pg, name);
  give(pg, players[name]!, ids);
  return players[name]!;
};
player('newcomer');
for (const relic of RELICS) player(`only_${relic}`, [relic]);
player('all_relics', RELICS);
player('all_pets', eventPets);
player('everything', [...RELICS, ...eventPets, 'arc_the_remote', 'pb_space_goggles']);
player('odd_id', ['an_id_nobody_knows']);
// Owned from before, and held again since: while the pending row is there, it does not count.
player('owned_and_held', ['pet_honk_sproto', 'pet_mecha_sproto']);
pg.run("INSERT INTO game.item_owned_pending (user_id, item_id, session_id, game_id, event_type) VALUES ($1::uuid, 'pet_honk_sproto', gen_random_uuid(), 'hpos10i', 'hpos10i.level_complete')", [players.owned_and_held]);
// Earned through the server of that time, not written by this test.
const fire = (mod: LoadedModule, user: string, rule: Rule, key: string) => report(pg, mod, user, rule.game, rule.event, rule.match, key);
const NINE = ['pet_honk_sproto', 'pet_spiral_sproto', 'pet_mecha_sproto', 'pet_conehead_sproto', 'pet_presidential_sproto', 'hub_life_medal', 'pet_moon_sproto', 'pet_sproto_pup', 'hub_v_coin'];
const nine = file.rules.filter((rule) => NINE.includes(rule.item));
assert.deepEqual(nine.map((rule) => rule.item).sort(), [...NINE].sort());
assert.deepEqual(pg.run('SELECT item_id FROM game.item_rule ORDER BY 1').map((row) => row.item_id), [...NINE].sort(), 'control: the nine rules of that time');
/** What each old rule does for a new player, one without the goggles and one with. */
const outcomes = (mod: LoadedModule, tag: string): Record<string, unknown> => Object.fromEntries(nine.map((rule) => {
  const user = player(`${tag}_${rule.item}`, rule.item === 'hub_v_coin' ? ['pb_space_goggles'] : []);
  const answer = fire(mod, user, rule, `${tag}-1`);
  const again = fire(mod, user, rule, `${tag}-2`);
  const rows = pg.run(`SELECT 'owned' AS t, item_id, source AS s FROM game.item_owned WHERE user_id = $1::uuid
    UNION ALL SELECT 'pending', item_id, game_id FROM game.item_owned_pending WHERE user_id = $1::uuid
    UNION ALL SELECT 'ledger', item_id, op FROM game.item_ledger WHERE user_id = $1::uuid ORDER BY 1, 2, 3`, [user]);
  return [rule.item, { answer, again, rows: plain(rows) }];
}));
const rulesBefore = outcomes(old, 'old');
assert.deepEqual((rulesBefore.pet_honk_sproto as { answer: { granted_items: string[] } }).answer.granted_items, ['pet_honk_sproto'], 'control: the old server grants');

// ---------------------------------------------------------------- before
const TABLES = ['relic_claim', 'relic_claim_pending', 'item_owned', 'item_owned_pending', 'item_ledger', 'game_beaten', 'idempotency', 'tickets_balance', 'tickets_ledger', 'verse_wallet', 'hub_gate', 'event_rule'];
const columns = new Map<string, string>(pg.run("SELECT table_name AS t, string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS c FROM information_schema.columns WHERE table_schema = 'game' GROUP BY 1").map((row) => [row.t!, row.c!]));
/** Rows and a hash of every row, over the columns the table had before. */
const tables = (): Row[] => plain(pg.run(TABLES.map((t) =>
  `SELECT '${t}' AS t, count(*) AS n, md5(COALESCE(string_agg(r::text, '|' ORDER BY r::text), '')) AS h FROM (SELECT ${columns.get(t)} FROM game.${t}) r`).join(' UNION ALL ')));
const owned = (): Map<string, string[]> => new Map(pg.run('SELECT id, array_to_json(game.owned_item_ids(id)) AS ids FROM users').map((row) => [row.id!, JSON.parse(row.ids!) as string[]]));
interface Profile { relics: string[]; gameBeaten: string[]; items: string[]; pets: { owned: string[]; active: string | null }; gates: unknown }
const SEEN = ['newcomer', 'all_relics', 'all_pets', 'everything', 'odd_id', 'only_breakwater_coin', 'old_hub_life_medal'];
const profiles = (mod: LoadedModule) => new Map(SEEN.map((name) => [name, plain(mod.call<Profile>('profile.get', hubCtx(players[name]!), {}))]));

const tablesBefore = tables();
const ownedBefore = owned();
const profilesBefore = profiles(old);
for (const t of ['relic_claim', 'item_owned', 'item_owned_pending', 'item_ledger', 'idempotency', 'hub_gate']) {
  assert.ok(Number(tablesBefore.find((row) => row.t === t)!.n) > 0, `control: ${t} has rows to lose`);
}

// ---------------------------------------------------------------- the update
/** hub-identity's function that deletes an account's rows, line by line. */
const eraseLines = (): string[] => JSON.parse(pg.run("SELECT to_json(string_to_array(prosrc, E'\\n'))::text AS r FROM pg_proc WHERE proname = 'account_erase_run'")[0]!.r!) as string[];
const eraseOf0091 = eraseLines();
const mod = pg.reload();
{
  // 0092 replaces it, because a rollback to 0091 has nothing else that knows the loadout, 0093 once more for
  // friends and parties, and 0096 for Sproto Fighter's rating. One line more each, and no other difference: when 0091
  // changes, this says that all of them have to follow.
  const mine = ['  DELETE FROM game.fighter_rating WHERE user_id = p_user;', '  DELETE FROM game.loadout WHERE user_id = p_user;', '  PERFORM game.social_erase(p_user);'];
  assert.deepEqual(eraseOf0091.filter((line) => mine.includes(line)), []);
  assert.deepEqual(eraseLines().filter((line) => mine.includes(line)).sort(), mine);
  assert.deepEqual(eraseLines().filter((line) => !mine.includes(line)), eraseOf0091);
}
assert.deepEqual(errors(mod), []);
assert.equal(pg.run("SELECT count(*) AS n FROM game.schema_migrations WHERE id = '0092_hub_inventory' AND NOT breaks_older")[0]!.n, '1');

assert.deepEqual(tables(), tablesBefore, 'no row of an existing player is changed, added or gone');
assert.deepEqual(plain(pg.run("SELECT (SELECT count(*) FROM game.item_owned WHERE qty <> 1) AS qty, (SELECT count(*) FROM game.item_ledger WHERE delta <> 1) AS delta, (SELECT count(*) FROM game.item_ledger WHERE trust IS NOT NULL OR event_type IS NOT NULL) AS trust")[0]),
  { qty: '0', delta: '0', trust: '0' }, 'rows from before count one each, and say nothing about trust');

/** The only ids that may be new, by the Relics an account has. */
const STARTER_PETS = ['pet_starter', 'pet_gorilla', 'pet_condor'];
const NEW_BY_RELIC: Record<string, string[]> = {
  hpos10i_core: ['pet_runner'], genesis_shard: ['pet_president'], tinubu_crown: ['pet_wizard'], tidebreaker_belt: ['pet_fighter'],
  breakwater_coin: ['pet_mecha', 'nobu_wizard_hat_2', 'hpos_skin_nobu'], dragon_scale: ['pet_soldier'],
};
{
  const relicsOf = new Map(pg.run('SELECT user_id, array_to_json(array_agg(relic_id)) AS ids FROM game.relic_claim GROUP BY 1').map((row) => [row.user_id!, JSON.parse(row.ids!) as string[]]));
  const after = owned();
  assert.equal(after.size, ownedBefore.size);
  for (const [name, id] of Object.entries(players)) {
    const was = ownedBefore.get(id)!;
    const may = [...STARTER_PETS, ...(relicsOf.get(id) ?? []).flatMap((relic) => NEW_BY_RELIC[relic] ?? [])];
    // Exactly the old answer plus what may be new. A Breakwater Coin owner with Cone's Tip had the Nobu Suit already.
    assert.deepEqual(after.get(id), [...new Set([...was, ...may])].sort(), name);
    assert.ok(was.every((item) => after.get(id)!.includes(item)), `${name} lost an item`);
  }
  assert.ok(ownedBefore.get(players.odd_id!)!.includes('an_id_nobody_knows') && after.get(players.odd_id!)!.includes('an_id_nobody_knows'), 'an id without a catalog row stays owned');
  assert.equal(after.get(players.old_hub_life_medal!)!.includes('hub_life_medal'), false, 'a held item does not count as owned');
  assert.equal(after.get(players.owned_and_held!)!.includes('pet_honk_sproto'), false);
  assert.ok(after.get(players.owned_and_held!)!.includes('pet_mecha_sproto'));
}
assert.ok(mod.logger.lines.some((line) => line.level === 'warn' && line.message.includes('an_id_nobody_knows')), 'and the boot names it once');

{
  const after = profiles(mod);
  for (const name of SEEN) {
    const { items: itemsWas, ...was } = profilesBefore.get(name)!;
    const now = after.get(name)!;
    assert.deepEqual({ relics: now.relics, gameBeaten: now.gameBeaten, pets: now.pets, gates: now.gates }, { relics: was.relics, gameBeaten: was.gameBeaten, pets: was.pets, gates: was.gates }, `${name}: Relics, pets and gates as before`);
    assert.ok(itemsWas.every((item) => now.items.includes(item)), name);
  }
}

// The Hatchery needs the same six keys, and nobody's door opened.
assert.equal(pg.run("SELECT array_to_json(ARRAY(SELECT unnest(required_item_ids) ORDER BY 1)) AS k FROM game.hub_gate WHERE gate_id = 'hub_hatchery' AND enabled AND require_all")[0]?.k,
  JSON.stringify(['arc_the_remote', 'duel_time_spirit_potion', 'hub_life_medal', 'hub_v_coin', 'pb_space_goggles', 'quantum_cell']));

// ---------------------------------------------------------------- the nine old rules
{
  const now = outcomes(mod, 'new');
  // One addition, on purpose: the quest of the V Coin now gives the Gavel too.
  const coin = now.hub_v_coin as { answer: { granted_items: string[] }; rows: Row[] };
  assert.deepEqual(coin.answer.granted_items, ['hub_v_coin', 'pb_gavel']);
  coin.answer.granted_items = ['hub_v_coin'];
  assert.equal(coin.rows.filter((row) => row.item_id === 'pb_gavel').length, 2, 'owned, with one ledger row');
  coin.rows = coin.rows.filter((row) => row.item_id !== 'pb_gavel');
  assert.deepEqual(now, rulesBefore, 'the same answers and the same rows');
}

// ---------------------------------------------------------------- again, and back
{
  const all = plain((mod.global.HubSchema as { all(): { id: string; statements: string[] }[] }).all());
  const again = all.find((row) => row.id === '0092_hub_inventory')!;
  const state = () => plain([tables(), pg.run(`SELECT md5(string_agg(d::text, '|' ORDER BY item_id)) AS d, (SELECT md5(string_agg(f::text, '|' ORDER BY item_id, relic_id)) FROM game.item_from_relic f) AS f,
    (SELECT md5(string_agg(r::text, '|' ORDER BY game_id, event_type, item_id)) FROM game.item_rule r) AS r FROM game.item_def d`)]);
  const before = state();
  pg.run(['BEGIN', ...again.statements, 'COMMIT'].join(';\n'));
  assert.deepEqual(state(), before, 'its statements can run twice');
}
{
  // A rollback: a module without 0092 runs on the new database and still grants the old rules.
  const rolledBack = pg.reload(before0092);
  assert.deepEqual(errors(rolledBack), []);
  const user = player('rollback');
  for (const item of ['pet_moon_sproto', 'pet_sproto_pup', 'pet_honk_sproto']) {
    assert.deepEqual(fire(rolledBack, user, nine.find((rule) => rule.item === item)!, `back-${item}`).granted_items, [item]);
  }
  // Somebody deletes the account meanwhile. That release only calls the SQL function, so the function knows the look.
  const gone = player('gone_in_rollback');
  pg.run(`INSERT INTO game.loadout (user_id, target, slots, seq) VALUES ($1::uuid, 'hub', '{"trail":null}'::jsonb, 1)`, [gone]);
  pg.run('DELETE FROM users WHERE id = $1::uuid', [gone]);
  const { HubIdentity } = rolledBack.global as unknown as { HubIdentity: { erase(nk: unknown, logger: unknown, userId: string): boolean } };
  assert.equal(HubIdentity.erase(rolledBack.nk, rolledBack.logger, gone), true);
  assert.equal(pg.run('SELECT count(*) AS n FROM game.loadout WHERE user_id = $1::uuid', [gone])[0]!.n, '0');
  assert.deepEqual(errors(pg.reload()), [], 'and the new one starts again after it');
}
pg.audit();
console.log(`inventory migration ok (${Object.keys(players).length} players)`);
