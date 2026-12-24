// inventory.get, loadout.equip, lookOf and award without a database: what they refuse, what they show, and what they do when a
// read or a signal fails. The SQL behind them is covered on Postgres (server/test/pg/inventory_*.test.ts, items_samples.test.ts).
import assert from 'node:assert/strict';
import { loadModule, plain } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';
const NOW = 1_800_000_000_000;
const hub = { userId: USER, vars: { scope: 'hub' } };
const game = (id: string) => ({ userId: USER, vars: { scope: 'game', game: id, sid: SID } });

interface World { items: string[]; rows: Record<string, Record<string, string | null>>; mature: boolean; fail: boolean; reason: string | null; written: boolean }
type Answer = Record<string, unknown> & { error?: string; ok?: boolean; reason?: string; shown?: Record<string, string>; items?: { id: string }[]; catalog?: unknown[]; catalogVersion?: string };

function start(over: Partial<World> = {}) {
  const world: World = { items: [], rows: {}, mature: false, fail: false, reason: null, written: true, ...over };
  const mod = loadModule({ clock: NOW });
  const guard = <T>(answer: () => T) => () => {
    if (world.fail) throw new Error('database is down');
    return answer();
  };
  mod.nk.onSql(/epoch FROM now\(\)/, () => [{ ms: String(NOW) }]);
  mod.nk.onSql(/hub_gate/, () => [{ result: '[]' }]);
  mod.nk.onSql(/FROM game\.verse_wallet/, () => [{ result: JSON.stringify({ balance: 0, earned: [] }) }]);
  const row = (target: string) => ({ target, slots: world.rows[target], seq: 5, updatedAt: 7 });
  mod.nk.onSql(/game\.inventory_items\(/, guard(() => [{ result: JSON.stringify({ items: world.items.map((id) => ({ id, qty: 1, acquiredAt: null, from: 'event' })), rows: Object.keys(world.rows).map(row), mature: world.mature, now: NOW }) }]));
  mod.nk.onSql(/jsonb_array_elements_text\(\$1::jsonb\) AS t\(id\)\) u/, (args) => guard(() => [{ result: JSON.stringify((JSON.parse(String(args[0])) as string[]).map((u) => ({ u, hub: world.rows.hub ?? null, game: world.rows[String(args[1])] ?? null, owned: world.items, mature: world.mature }))) }])());
  mod.nk.onSql(/^SELECT \(\$1::uuid = ANY \(game\.mature_ok_ids/, guard(() => [{ result: String(world.mature) }]));
  mod.nk.onSql(/game\.equip_item\(/, guard(() => [{ result: JSON.stringify({ ok: !world.reason, reason: world.reason, written: world.written && !world.reason, slots: world.rows.hub ?? {}, seq: 5, updatedAt: 7 }) }]));
  const Inventory = mod.global.HubInventory as { lookOf(nk: unknown, ids: string[], target: string): Record<string, Record<string, string>>; award(...args: unknown[]): { error?: string; granted_items?: string[] } };
  const pet = (id: string | null) => mod.nk.storage.set(`loadout/hub/${USER}`, { value: { slots: { pet: id }, seq: 1 }, version: 'v', permissionRead: 1, permissionWrite: 0 });
  return {
    mod, world, pet, Inventory,
    get: (ctx: object = hub, body: object = { v: 1 }) => plain(mod.call<Answer>('inventory.get', ctx, body)),
    equip: (body: object, ctx: object = hub) => plain(mod.call<Answer>('loadout.equip', ctx, { v: 1, target: 'hub', slot: 'trail', itemId: null, seq: 1, ...body })),
    look: (target: string) => plain(Inventory.lookOf(mod.nk, [USER], target))[USER],
  };
}

// ---------------------------------------------------------------- a failed read is never an empty inventory
{
  const t = start({ items: ['hpos_speed_trail'] });
  assert.equal(t.get().items!.length, 1);
  t.world.fail = true;
  const failed = t.get();
  assert.equal(failed.error, 'inventory_unavailable');
  assert.equal('items' in failed, false);
  // profile.get still answers, without `worn`: the plaza and every game open with it.
  const profile = plain(t.mod.call<Answer>('profile.get', hub, {}));
  assert.equal(profile.playerId, USER);
  assert.equal('worn' in profile, false);
  t.world.fail = false;
  assert.deepEqual(plain(t.mod.call<Answer>('profile.get', hub, {})).worn, {});
}

// ---------------------------------------------------------------- the catalog is sent once per version
{
  const t = start();
  const first = t.get();
  assert.ok(Array.isArray(first.catalog) && first.catalog.length > 40);
  const again = t.get(hub, { v: 1, catalogVersion: first.catalogVersion });
  assert.deepEqual(['catalog' in again, 'targetNames' in again], [false, false]);
  assert.ok('catalog' in t.get(hub, { v: 1, catalogVersion: 'older' }));
}

// ---------------------------------------------------------------- who may ask, and how often
{
  const t = start();
  assert.equal(t.get({ userId: USER, vars: { scope: 'game', game: 'sproto', sid: 'x' } }).error, 'not_game_session');
  assert.equal(t.get({ vars: { scope: 'hub' } }).error, 'unauthorized', 'no login');
  const refused = Array.from({ length: 40 }, () => t.get()).filter((answer) => answer.error === 'rate_limited').length;
  assert.equal(refused, 10, '30 reads a minute');
  assert.equal(t.get({ ...hub, userId: OTHER }).error, undefined, 'each account has its own count');
  t.mod.clock!.now += 61_000;
  assert.equal(t.get().error, undefined);
  assert.equal(Array.from({ length: 70 }, () => t.equip({})).filter((answer) => answer.error === 'rate_limited').length, 10, '60 changes a minute');
}

// ---------------------------------------------------------------- a change, checked before the database is asked
{
  const t = start({ items: ['hpos_speed_trail'] });
  const asked = () => t.mod.nk.sqlCalls.filter((call) => call.sql.startsWith('SELECT game.equip_item(')).length;
  const DAY = 86_400_000;
  for (const bad of [{ v: 2 }, { slot: '' }, { slot: 3 }, { target: 1 }, { itemId: '' }, { itemId: 4 }, { seq: 0 }, { seq: -1 }, { seq: 1.5 }, { seq: '1' }, { seq: null }, { seq: NOW + DAY + 60_000 }, { seq: 2 ** 53 }]) {
    assert.equal(t.equip(bad).error, 'bad_json', JSON.stringify(bad));
  }
  assert.equal(t.equip({ target: 'chess' }).error, 'bad_target');
  assert.equal(t.equip({ target: 'sproto-shooter' }).error, 'bad_target', 'a game that is not live');
  assert.equal(t.equip({}, game('nobu')).error, 'not_hub_session');
  assert.equal(t.equip({ target: 'sproto' }, game('nobu')).error, 'wrong_game');
  for (const wrong of [{ slot: 'pet' }, { slot: 'constructor' }, { slot: 'title', itemId: 'hpos_speed_trail' }, { itemId: 'no_such_item' }, { target: 'sproto-racer', slot: 'outfit' }]) {
    assert.equal(t.equip(wrong).reason, 'bad_slot', JSON.stringify(wrong));
  }
  assert.equal(asked(), 0, 'none of these reached the database');
  assert.equal(t.equip({ seq: NOW + DAY - 60_000 }).ok, true);
  assert.equal(t.equip({ target: 'nobu', itemId: 'hpos_speed_trail' }, game('nobu')).ok, true);
  const calls = t.mod.nk.sqlCalls.filter((call) => call.sql.startsWith('SELECT game.equip_item('));
  assert.deepEqual(calls.map((call) => plain(call.args.slice(1, 5))), [[null, 'hub', 'trail', null], [SID, 'nobu', 'trail', 'hpos_speed_trail']], 'the session of a game goes along; a plaza session has none');
}

// ---------------------------------------------------------------- the plaza is told after a change of the plaza look, and only then
{
  const t = start({ items: ['hpos_speed_trail'] });
  const rooms = t.mod.nk.matches.size;
  assert.ok(rooms > 0, 'the plaza runs from boot');
  // Every room is asked once: the player may be in any of them.
  const signals = () => {
    const sent = t.mod.nk.signals.splice(0);
    assert.equal(new Set(sent.map((one) => one.matchId)).size, sent.length, 'once per room');
    return [...new Set(sent.map((one) => one.data))].map((text) => JSON.parse(text) as unknown);
  };
  signals();
  assert.equal(t.equip({ itemId: 'hpos_speed_trail' }).ok, true);
  assert.deepEqual(signals(), [{ op: 'look', u: USER }]);
  t.world.written = false;
  assert.equal(t.equip({ itemId: 'hpos_speed_trail' }).ok, true);
  assert.deepEqual(signals(), [], 'a repeated call');
  t.world.written = true;
  t.world.reason = 'stale_seq';
  assert.equal(t.equip({ itemId: 'hpos_speed_trail' }).ok, false);
  assert.deepEqual(signals(), [], 'a refused one');
  t.world.reason = null;
  assert.equal(t.equip({ target: 'nobu', itemId: 'hpos_speed_trail' }).ok, true);
  assert.deepEqual(signals(), [], 'the look of a game');
  t.mod.nk.matchList = () => { throw new Error('no list'); };
  assert.equal(t.equip({ itemId: 'hpos_speed_trail' }).ok, true, 'a signal that fails does not change the answer');
}

// ---------------------------------------------------------------- what is shown where (section 6.3)
{
  const t = start({ items: ['hpos_speed_trail', 'pet_scrapjaw', 'pet_kennel_pup', 'fighter_duelist_title', 'duel_warlock_robe', 'marina_anchor', 'pet_starter'] });
  assert.deepEqual(t.look('hub'), { pet: 'pet_starter' }, 'an account that never chose a pet has Spark');
  t.pet(null);
  assert.deepEqual(t.look('hub'), {}, 'or none, on purpose');
  t.pet('pet_scrapjaw');
  t.world.rows = { hub: { trail: 'hpos_speed_trail', title: 'fighter_duelist_title', outfit: 'duel_warlock_robe' } };
  assert.deepEqual(t.look('sproto-racer'), { trail: 'hpos_speed_trail', passenger: 'pet_scrapjaw', title: 'fighter_duelist_title' });
  assert.deepEqual(t.look('sproto-open-world'), { trail: 'hpos_speed_trail', outfit: 'duel_warlock_robe', title: 'fighter_duelist_title' }, 'Scrapjaw has no use there');
  t.world.rows['sproto-racer'] = { trail: null, decal: 'marina_anchor' };
  assert.deepEqual(t.look('sproto-racer'), { passenger: 'pet_scrapjaw', decal: 'marina_anchor', title: 'fighter_duelist_title' }, "the game's own choice comes first, also an empty one");
  // The title is the account's in every target, whether or not the game has a use for it.
  for (const target of ['hub', 'hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'sproto-coop-battle', 'sproto-open-world', 'sproto-racer']) {
    assert.equal(t.look(target)!.title, 'fighter_duelist_title', target);
  }
  t.world.items = ['pet_scrapjaw'];
  assert.deepEqual(t.look('sproto-racer'), { passenger: 'pet_scrapjaw' }, 'what the account no longer owns is dropped');
}
{
  // 18+ items wait for the account's yes, except in the 18+ game itself.
  const t = start({ items: ['pb_gavel', 'arc_the_remote', 'pet_moon_sproto', 'an_id_nobody_knows'], rows: { sproto: { staff_look: 'pb_gavel', bolt: 'arc_the_remote' }, hub: {} } });
  t.pet('pet_moon_sproto');
  assert.deepEqual(t.look('sproto'), { bolt: 'arc_the_remote' });
  assert.deepEqual(t.look('hub'), {});
  assert.deepEqual(t.get().items!.map((one) => one.id), ['arc_the_remote'], 'and an id without a catalog row is not listed');
  assert.deepEqual(t.get(game('peoples-bitcoin')).items!.map((one) => one.id), ['pb_gavel', 'arc_the_remote', 'pet_moon_sproto']);
  t.world.mature = true;
  assert.deepEqual(t.look('sproto'), { bolt: 'arc_the_remote', staff_look: 'pb_gavel' });
  assert.deepEqual(t.look('hub'), { pet: 'pet_moon_sproto' });
  assert.throws(() => t.Inventory.lookOf(t.mod.nk, Array.from({ length: 101 }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`), 'hub'), /look_too_many/);
  assert.deepEqual(plain(t.Inventory.lookOf(t.mod.nk, ['nobody', ''], 'hub')), {});
}

{
  // The 18+ answer is read after the write: a "no" that the hub stores in between already counts.
  const t = start({ items: ['pb_gavel'], mature: true, rows: { sproto: { staff_look: 'pb_gavel' }, hub: {} } });
  const row = () => ({ ok: true, reason: null, written: true, slots: { staff_look: 'pb_gavel' }, seq: 5, updatedAt: 7 });
  let saidNo = false;
  t.mod.nk.onSql(/game\.equip_item\(/, () => { if (saidNo) t.world.mature = false; return [{ result: JSON.stringify(row()) }]; });
  const change = () => t.equip({ target: 'sproto', slot: 'staff_look', itemId: 'pb_gavel' }).slots;
  assert.deepEqual(change(), { staff_look: 'pb_gavel' });
  saidNo = true;
  assert.deepEqual(change(), {});
}

// ---------------------------------------------------------------- award: a match result never fails because of an item
{
  const t = start();
  const send = (userId: unknown, id: string, event: string, key: string, data: unknown = { online: true }) => plain(t.Inventory.award(t.mod.nk, t.mod.logger, { userId, game: id }, event, data, key));
  t.mod.nk.onSql(/game\.award_event\(/, () => [{ result: JSON.stringify({ granted_items: ['fighter_duelist_title'] }) }]);
  assert.deepEqual(send(USER, 'sproto-fighter', 'srv.fighter.duel_won', 'k'), { granted_items: ['fighter_duelist_title'] });
  assert.equal(send('x', 'sproto-fighter', 'e', 'k').error, 'bad_game');
  assert.equal(send(USER, 'sproto-shooter', 'e', 'k').error, 'bad_game');
  assert.equal(send(USER, 'sproto-fighter', 'e'.repeat(81), 'k').error, 'bad_event');
  assert.equal(send(USER, 'sproto-fighter', 'e', '').error, 'bad_event');
  assert.equal(send(USER, 'sproto-fighter', 'e', 'k', [1]).error, 'bad_event');
  t.mod.nk.onSql(/game\.award_event\(/, () => { throw new Error('database is down'); });
  assert.equal(send(USER, 'sproto-fighter', 'e', 'k').error, 'award_failed');
  // Both callers go on without the item, so the log is the only place that says who missed it.
  const said = (code: string) => t.mod.logger.lines.filter((line) => line.level === 'error' && line.message.includes(`item award ${code} user ${USER} event e`));
  assert.equal(said('award_failed').length, 1, 'and it is logged, with the player');
  assert.equal(said('bad_event').length, 3);
  assert.equal(send(undefined, 'sproto-fighter', 'e', 'k').error, 'bad_game');
}

// ---------------------------------------------------------------- no catalog, no server
{
  const sql: [RegExp, () => never][] = [[/game\.sync_items\(/, () => { throw new Error('new row violates check constraint'); }]];
  assert.throws(() => loadModule({ sql }), /check constraint/);
}
console.log('inventory ok');
