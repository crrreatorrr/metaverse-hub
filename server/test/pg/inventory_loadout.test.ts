// loadout.equip and what is shown, on a real Postgres (docs/contracts/items-rewards.md sections 2.5, 6 and 9.2).
// The answers of each refusal are in packages/hub-sdk/contract/items.json, which items_samples.test.ts runs here.
import assert from 'node:assert/strict';
import { addUser, count, freshPg, gameCtx, hubCtx, openGameSession } from './rig';
import { give, sayMatureOk } from './items_seed';

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
interface Row { target: string; slots: Record<string, string | null>; seq: number; updatedAt: number }
interface Equip extends Row { ok?: boolean; reason?: string; error?: string }
interface Get { error?: string; matureOk?: boolean; items: { id: string; from: string }[]; worn: { hub: Row; game: Row | null; games?: Row[] }; shown: Record<string, string> }

const pg = freshPg('inventory_loadout');
const { mod } = pg;
const Inventory = mod.global.HubInventory as {
  lookOf(nk: unknown, ids: string[], target: string): Record<string, Record<string, string>>;
  erase(nk: unknown, id: string): void;
};
const equip = (user: string, target: string, slot: string, itemId: string | null, seq: number, ctx: object = hubCtx(user)) =>
  plain(mod.call<Equip>('loadout.equip', ctx, { v: 1, target, slot, itemId, seq }));
const get = (user: string, ctx: object = hubCtx(user)) => plain(mod.call<Get>('inventory.get', ctx, { v: 1 }));
const stored = (user: string) => plain(pg.run('SELECT target, slots::text AS slots, seq FROM game.loadout WHERE user_id = $1::uuid ORDER BY target', [user]));

// Before hub-identity is live there is no table with the yes to 18+. Everything works, and the answer is no.
pg.run('DROP TABLE IF EXISTS game.account_identity CASCADE');
{
  const user = addUser(pg, 'no_identity');
  give(pg, user, ['pb_gavel', 'arc_the_remote', 'genesis_shard', 'pet_moon_sproto']);
  const seen = get(user);
  assert.equal(seen.error, undefined);
  const ids = seen.items.map((item) => item.id);
  assert.ok(ids.includes('arc_the_remote'));
  for (const id of ['pb_gavel', 'genesis_shard', 'pet_moon_sproto']) assert.equal(ids.includes(id), false, `${id} waits for the yes`);
  assert.equal(equip(user, 'sproto', 'staff_look', 'pb_gavel', 1000).ok, true, 'the player may choose it');
  assert.equal(equip(user, 'sproto', 'bolt', 'arc_the_remote', 1001).ok, true);
  const sid = openGameSession(pg, user, 'sproto');
  assert.deepEqual(get(user, gameCtx(user, 'sproto', sid)).shown, { bolt: 'arc_the_remote' }, 'and it is not shown in another game');
  assert.deepEqual(plain(Inventory.lookOf(mod.nk, [user], 'sproto')), { [user]: { bolt: 'arc_the_remote' } }, 'nor to other players');
  const inside = openGameSession(pg, user, 'peoples-bitcoin');
  assert.ok(get(user, gameCtx(user, 'peoples-bitcoin', inside)).items.some((item) => item.id === 'pb_gavel'), 'the 18+ game shows its own');
  // The yes makes it visible, for this account only.
  const other = addUser(pg, 'other_identity');
  give(pg, other, ['pb_gavel']);
  sayMatureOk(pg, user);
  assert.deepEqual(plain(Inventory.lookOf(mod.nk, [user], 'sproto')), { [user]: { bolt: 'arc_the_remote', staff_look: 'pb_gavel' } });
  assert.ok(get(user).items.some((item) => item.id === 'pb_gavel'));
  assert.equal(get(other).items.some((item) => item.id === 'pb_gavel'), false);
}

// Two devices at once: the later choice stays, whichever arrives first. Slots do not disturb each other.
{
  const user = addUser(pg, 'two_devices');
  give(pg, user, ['hpos_speed_trail', 'duel_warlock_robe']);
  const send = (slot: string, item: string | null, seq: number) => pg.runAsync("SELECT game.equip_item($1::uuid, NULL, 'hub', $2, $3, $4)::text AS r", [user, slot, item, seq]);
  await Promise.all([send('trail', null, 2001), send('trail', 'hpos_speed_trail', 2000)]);
  assert.equal(JSON.parse(stored(user)[0]!.slots!).trail, null);
  assert.equal(stored(user)[0]!.seq, '2001');
  await Promise.all(Array.from({ length: 5 }, () => send('outfit', 'duel_warlock_robe', 2002)));
  assert.deepEqual(stored(user).map((row) => [JSON.parse(row.slots!) as unknown, row.seq]), [[{ trail: null, outfit: 'duel_warlock_robe' }, '2002']]);
  // The later choice is written but not committed yet when the older one arrives: it waits, and is refused.
  const slow = pg.runAsync("SELECT r::text FROM (SELECT game.equip_item($1::uuid, NULL, 'nobu', 'trail', 'hpos_speed_trail', 3001) AS r OFFSET 0) q, LATERAL (SELECT pg_sleep(1.5) WHERE q.r IS NOT NULL) s", [user]);
  await new Promise((done) => setTimeout(done, 700));
  const older = await pg.runAsync("SELECT game.equip_item($1::uuid, NULL, 'nobu', 'trail', NULL, 3000)::text AS r", [user]);
  await slow;
  assert.equal((JSON.parse(older[0]!.r!) as Equip).reason, 'stale_seq');
  assert.deepEqual(pg.run("SELECT slots->>'trail' AS trail, seq FROM game.loadout WHERE user_id = $1::uuid AND target = 'nobu'", [user]).map((row) => [row.trail, row.seq]), [['hpos_speed_trail', '3001']]);
  // Only what the account owns can be worn, and a refusal changes nothing.
  const refused = equip(user, 'hub', 'title', 'fighter_duelist_title', 2003);
  assert.deepEqual([refused.ok, refused.reason, refused.seq], [false, 'not_owned', 2002]);
  // A repeat writes nothing and tells nobody.
  const at = pg.run('SELECT updated_at AS t FROM game.loadout WHERE user_id = $1::uuid', [user])[0]!.t;
  mod.nk.signals.length = 0;
  assert.equal(equip(user, 'hub', 'outfit', 'duel_warlock_robe', 2002).ok, true);
  assert.equal(pg.run('SELECT updated_at AS t FROM game.loadout WHERE user_id = $1::uuid', [user])[0]!.t, at);
}

// An item that is taken back stops showing, and the plaza look reaches the games that have a use for it.
{
  const user = addUser(pg, 'plaza_look');
  give(pg, user, ['hpos_speed_trail', 'fighter_duelist_title', 'pet_scrapjaw']);
  assert.equal(equip(user, 'hub', 'trail', 'hpos_speed_trail', 1000).ok, true);
  assert.equal(equip(user, 'hub', 'title', 'fighter_duelist_title', 1001).ok, true);
  assert.equal(plain(mod.call<{ ok: boolean }>('loadout.set_hub', hubCtx(user), { pet: 'pet_scrapjaw', seq: 1 })).ok, true);
  const look = (target: string) => plain(Inventory.lookOf(mod.nk, [user], target))[user];
  assert.deepEqual(look('sproto-racer'), { trail: 'hpos_speed_trail', passenger: 'pet_scrapjaw', title: 'fighter_duelist_title' });
  assert.deepEqual(look('hub'), { trail: 'hpos_speed_trail', title: 'fighter_duelist_title', pet: 'pet_scrapjaw' });
  assert.deepEqual(look('sproto-fighter'), { nameplate: 'hpos_speed_trail', title: 'fighter_duelist_title' });
  assert.deepEqual(look('sproto'), { title: 'fighter_duelist_title' }, 'the title fills no other slot');
  assert.equal(equip(user, 'sproto-racer', 'trail', null, 1000).ok, true);
  assert.deepEqual(look('sproto-racer'), { passenger: 'pet_scrapjaw', title: 'fighter_duelist_title' }, 'emptied on purpose in Racer');
  assert.deepEqual(get(user).worn.games!.map((row) => [row.target, row.slots]), [['sproto-racer', { trail: null }]]);
  pg.run("SELECT game.revoke_item($1::uuid, 'fighter_duelist_title', 'test')", [user]);
  assert.deepEqual(look('hub'), { trail: 'hpos_speed_trail', pet: 'pet_scrapjaw' }, 'what is no longer owned is not shown');
  const profile = plain(mod.call<{ worn: Record<string, string> }>('profile.get', hubCtx(user), {}));
  assert.deepEqual(profile.worn, { trail: 'hpos_speed_trail', pet: 'pet_scrapjaw' }, 'profile.get carries the same');
  // Several accounts in one call, each with its own.
  const plainUser = addUser(pg, 'plain_look');
  assert.deepEqual(plain(Inventory.lookOf(mod.nk, [plainUser, user, 'not-an-id'], 'hub')), { [plainUser]: { pet: 'pet_starter' }, [user]: { trail: 'hpos_speed_trail', pet: 'pet_scrapjaw' } });
}

// The five solo items do not open the Hatchery, for anyone.
{
  const user = addUser(pg, 'five_items');
  give(pg, user, ['arc_the_remote', 'hpos_speed_trail', 'pet_kennel_pup', 'duel_warlock_robe', 'pet_scrapjaw']);
  const gates = (id: string) => plain(mod.call<{ gates: Record<string, { unlocked: boolean }> | { id: string; unlocked: boolean }[] }>('profile.get', hubCtx(id), {})).gates;
  const text = JSON.stringify(gates(user));
  assert.match(text, /hatchery/);
  assert.equal(/true/.test(text), false, text);
  assert.equal(/true/.test(JSON.stringify(gates(addUser(pg, 'a_guest')))), false);
}

// Deleting an account takes what it wore, and nobody else's.
{
  const gone = addUser(pg, 'gone');
  const stays = addUser(pg, 'stays');
  for (const user of [gone, stays]) {
    give(pg, user, ['hpos_speed_trail']);
    equip(user, 'hub', 'trail', 'hpos_speed_trail', 1000);
    equip(user, 'sproto-racer', 'trail', null, 1000);
  }
  Inventory.erase(mod.nk, gone);
  assert.equal(count(pg, 'SELECT 1 FROM game.loadout WHERE user_id = $1::uuid', [gone]), 0);
  assert.equal(count(pg, 'SELECT 1 FROM game.loadout WHERE user_id = $1::uuid', [stays]), 2);
}
{
  // A change and a deletion at the same moment, on two connections, in both orders: no row is left either way.
  const [a, b] = [pg.session(), pg.session()];
  const change = (user: string, seq: number) => `SELECT game.equip_item('${user}', NULL, 'hub', 'trail', 'hpos_speed_trail', ${seq})::text`;
  const removal = (user: string) => `DELETE FROM users WHERE id = '${user}'`;
  const rows = (user: string) => count(pg, 'SELECT 1 FROM game.loadout WHERE user_id = $1::uuid', [user]);
  const [first, second] = [addUser(pg, 'change_first'), addUser(pg, 'deletion_first')];
  for (const user of [first, second]) give(pg, user, ['hpos_speed_trail']);
  await a.run('BEGIN');
  assert.equal((JSON.parse((await a.run(change(first, 1000)))[0]!) as { ok: boolean }).ok, true);
  await b.waits(removal(first));
  await a.run('COMMIT');
  await b.done();
  assert.equal(rows(first), 1, 'control: the change is saved before the account goes');
  Inventory.erase(mod.nk, first);
  assert.equal(rows(first), 0);
  await a.run('BEGIN');
  await a.run(removal(second));
  await b.waits(change(second, 1000));
  await a.run('COMMIT');
  assert.deepEqual((await b.done()).map((line) => JSON.parse(line)), [{ error: 'session_closed' }]);
  assert.equal(rows(second), 0);
  await Promise.all([a.close(), b.close()]);
}
{
  // The table with the yes is there and cannot be read: the answer is no, and the rest works.
  const user = addUser(pg, 'unreadable');
  give(pg, user, ['pb_gavel', 'arc_the_remote']);
  sayMatureOk(pg, user);
  equip(user, 'sproto', 'staff_look', 'pb_gavel', 1000);
  const slots = (seen: Get) => seen.worn.games?.map((row) => row.slots);
  assert.deepEqual([get(user).matureOk, slots(get(user)), plain(Inventory.lookOf(mod.nk, [user], 'sproto'))], [true, [{ staff_look: 'pb_gavel' }], { [user]: { staff_look: 'pb_gavel' } }]);
  pg.run('ALTER TABLE game.account_identity RENAME TO account_identity_away');
  pg.run('CREATE VIEW game.account_identity AS SELECT user_id, mature_ok_at + (1 / (random() * 0)::int) * interval \'1 day\' AS mature_ok_at FROM game.account_identity_away');
  const seen = get(user);
  assert.deepEqual([seen.error, seen.matureOk, slots(seen)], [undefined, false, [{}]]);
  assert.equal(seen.items.some((item) => item.id === 'pb_gavel'), false);
  assert.deepEqual(plain(Inventory.lookOf(mod.nk, [user], 'sproto')), { [user]: {} });
  assert.equal(equip(user, 'hub', 'held', 'arc_the_remote', 1001).ok, true);
  pg.run('DROP VIEW game.account_identity; ALTER TABLE game.account_identity_away RENAME TO account_identity');
}
pg.audit();
console.log('inventory loadout ok');
