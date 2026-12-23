import assert from 'node:assert/strict';
import { loadModule, plain, presence } from './harness';

const mod = loadModule();
mod.nk.sqlCalls.length = 0;
const userId = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const ctx = { userId, vars: { scope: 'hub' } };
let conesTip = false;
mod.nk.onSql(/FROM game.relic_claim WHERE user_id/, args => [{ result: JSON.stringify(args[0] === userId && conesTip ? ['cones_tip'] : []) }]);
mod.nk.onSql(/AT TIME ZONE/, () => [{ result: '2026-11-10T00:00:00Z' }]);
const equip = (pet: string | null, seq: number, extra = {}) => mod.call<{ ok?: boolean; reason?: string; error?: string; slots?: { pet: string | null } }>('loadout.set_hub', ctx, { pet, seq, ...extra });
assert.equal(equip('pet_nobu', 1).reason, 'not_owned');
assert.equal(equip('pet_nobu', 1).slots?.pet, 'pet_starter', 'fresh accounts start with Spark');
assert.equal(equip('pet_pepe_bull', 1).reason, 'not_owned', 'the bull is no longer free: it is bought from the store');
assert.equal(equip('pet_condor', 1).ok, true, 'Condor is available without a purchase or relic');
const gorillaOwner = { ...ctx, userId: '00000000-0000-4000-8000-000000000003' };
assert.equal(mod.call<{ ok: boolean }>('loadout.set_hub', gorillaOwner, { pet: 'pet_gorilla', seq: 1 }).ok, true);
const plaza = mod.startMatch('hub', { realm: 'plaza', shard: '8' });
plaza.join([presence(gorillaOwner.userId, 'gorilla', 'g1')], gorillaOwner);
assert.equal(plaza.dispatcher.sent<{ roster: { pt: string }[] }>(2)[0]!.body.roster[0]!.pt, 'pet_gorilla');
const arrival = mod.startMatch('hub', { realm: 'plaza', shard: '7' });
arrival.join([presence(userId, 'owner', 'c1')], ctx);
assert.equal(arrival.dispatcher.sent<{ roster: { pt: string }[] }>(2)[0]!.body.roster[0]!.pt, 'pet_condor');
assert.equal(equip('pet_starter', 2).ok, true);
const owned = mod.nk.storage.get(`pets/owned/${userId}`)!;
assert.deepEqual(plain(owned.value.ids), ['pet_condor', 'pet_gorilla', 'pet_starter']);
assert.equal(owned.permissionRead, 1);
assert.equal(owned.permissionWrite, 0);
const loadout = mod.nk.storage.get(`loadout/hub/${userId}`)!;
assert.equal(loadout.permissionWrite, 0);
assert.equal(loadout.permissionRead, 1);
assert.equal(equip('pet_starter', 2).ok, true, 'same seq replay is idempotent');
assert.equal(equip(null, 2).reason, 'stale_seq');
assert.equal(equip(null, 3).ok, true);
assert.equal(equip(null, 3).slots?.pet, null, 'an explicit recall survives an idempotent retry');
assert.equal(equip('pet_nobu', 3, { userId: other }).error, 'bad_json');
assert.equal(equip('pet_nobu', 3, { owned: ['pet_nobu'] }).error, 'bad_json');
assert.equal(mod.nk.storage.has(`loadout/hub/${other}`), false);
assert.equal(mod.call<{ error: string }>('loadout.set_hub', { userId: other, vars: { scope: 'game' } }, { pet: 'pet_starter', seq: 1 }).error, 'not_hub_session');
assert.equal(mod.call<{ error: string }>('loadout.set_hub', {}, { pet: null, seq: 1 }).error, 'unauthorized');
conesTip = true;
assert.equal(equip('pet_nobu', 4).ok, true);
assert.deepEqual(plain(mod.nk.storage.get(`pets/owned/${userId}`)!.value.ids), ['pet_condor', 'pet_gorilla', 'pet_nobu', 'pet_starter']);

// Reload / realm join hydrates the equipped pet without waiting for a client profile message.
// The match reads relics for the whole join in one batch (HubMatch.lookupRelics), answered here in that shape.
mod.nk.onSql(/FROM game.relic_claim WHERE user_id = ANY/, args => ((args[0] as string[]).includes(userId) && conesTip ? [{ user_id: userId, relics: JSON.stringify(['cones_tip']) }] : []));
const m = mod.startMatch('hub', { realm: 'plaza', shard: '8' });
const sender = presence(userId, 'owner', 's1');
m.join([sender], ctx);
const snapshot = m.dispatcher.sent<{ roster: { pt: string }[] }>(2)[0]!.body;
assert.equal(snapshot.roster[0]!.pt, 'pet_nobu');
m.dispatcher.clear();
m.loop([{ sender, opCode: 5, data: { pet: 'pet_speed_sproto', character: 'wizard', staff: 'shooter' } }]);
assert.equal(m.dispatcher.sent<{ upd: { pt: string }[] }>(4)[0]!.body.upd[0]!.pt, 'pet_nobu', 'forged presence must use the equipped pet');
assert.notEqual(m.dispatcher.sent<{ upd: { st: string }[] }>(4)[0]!.body.upd[0]!.st, 'shooter', 'forged profile cannot equip a staff without its relic');
// Recalling the pet reaches the shard as a signal from loadout.set_hub, not by the loop reading storage.
m.dispatcher.clear();
assert.equal(equip(null, 5).ok, true);
m.loop([]);
assert.equal(m.dispatcher.sent<{ upd: { pt: string }[] }>(4)[0]!.body.upd[0]!.pt, '');
for (let i = 0; i < 20; i++) m.loop([]);
m.dispatcher.clear();
m.loop([{ sender, opCode: 5, data: { pet: 'pet_nobu' } }]);
assert.equal(m.dispatcher.sent<{ upd: { pt: string }[] }>(4).some((r) => r.body.upd.some((e) => e.pt === 'pet_nobu')), false, 'a profile message cannot re-equip the recalled pet');
assert.equal(mod.nk.sqlCalls.some(call => /UPDATE.*wallet|INSERT INTO game.item_ledger/i.test(call.sql)), false);
console.log('follower pet RPC and presence tests ok');

for (const [hook, field] of [['registerBeforeWriteStorageObjects', 'objects'], ['registerBeforeDeleteStorageObjects', 'objectIds']]) {
  for (const entry of [{ collection: 'pets', key: 'owned' }, { collection: 'loadout', key: 'hub' }]) {
    assert.throws(() => mod.before(hook!, ctx, { [field!]: [entry] }), /pet_storage_rpc_only|object Object/);
  }
  // SRV-012: no collection is client-writable, so a direct save write is refused as well.
  assert.throws(() => mod.before(hook!, ctx, { [field!]: [{ collection: 'save', key: 'game' }] }),
    (error: unknown) => (error as { message?: string }).message === 'storage_rpc_only');
}

const catalog = mod.call<{ buyingEnabled: boolean; pets: { id: string; relic: string; ticketsPrice: number }[] }>('pets.catalog', ctx, {});
assert.equal(catalog.buyingEnabled, false);
assert.equal(catalog.pets.length, 24);
assert.equal(catalog.pets.find(pet => pet.id === 'pet_nobu')!.relic, 'cones_tip');
assert.deepEqual(catalog.pets.filter(pet => pet.ticketsPrice !== 0).map(pet => [pet.id, pet.ticketsPrice, pet.relic]), [['pet_pepe_bull', 10, '']], 'only the bull is priced');

// Each Relic pet needs its own Relic, in the profile and for equipping it. A row in item_owned alone unlocks
// none of them. HubPets and the shared catalog each have a list of which pet comes with which Relic: the same one.
{
  const FREE = ['pet_condor', 'pet_gorilla', 'pet_starter'];
  const pairs = (plain((mod.global.ItemCatalog as { PAIRS: unknown }).PAIRS) as { item: string; relic: string }[]).filter((one) => one.item.startsWith('pet_'));
  assert.equal(pairs.length, 9);
  for (const relic of new Set(pairs.map((one) => one.relic))) {
    const expected = [...pairs.filter((one) => one.relic === relic).map((one) => one.item), ...FREE].sort();
    for (const { item: pet } of pairs.filter((one) => one.relic === relic)) {
      const server = loadModule();
      let claimed = false;
      server.nk.onSql(/FROM game.item_owned WHERE user_id/, () => [{ result: JSON.stringify(pairs.map((one) => one.item)) }]);
      server.nk.onSql(/FROM game.relic_claim WHERE user_id/, () => [{ result: JSON.stringify(claimed ? [relic] : []) }]);
      server.nk.onSql(/AT TIME ZONE/, () => [{ result: '2026-01-01T00:00:00Z' }]);
      const { profilePets } = server.global.HubPets as { profilePets(nk: unknown, user: string): { owned: string[]; active: string | null } };
      const profile = () => plain(profilePets(server.nk, userId));
      const deploy = () => server.call<{ ok: boolean; reason?: string }>('loadout.set_hub', ctx, { pet, seq: 1 });
      assert.deepEqual(profile(), { owned: FREE, active: 'pet_starter' }, `${pet}: a stored row unlocks nothing`);
      assert.equal(deploy().reason, 'not_owned', pet);
      claimed = true;
      assert.deepEqual(profile(), { owned: expected, active: 'pet_starter' }, relic);
      assert.equal(deploy().ok, true, pet);
      assert.deepEqual(profile(), { owned: expected, active: pet });
    }
  }
}

// Sprotel's shelf: pets.store lists it, pets.buy pays with Tickets (SQL is game.buy_pet_tickets, covered on Postgres).
{
  interface Shelf { items: { id: string; name: string; price: number; owned: boolean }[]; tickets: number; buyingEnabled: boolean }
  interface Bought { error?: string; item?: string; price?: number; tickets?: number; owned?: string[] }
  const shop = loadModule();
  const buyer = '00000000-0000-4000-8000-000000000003';
  const hub = { userId: buyer, vars: { scope: 'hub' } };
  let flag = 'off';
  let bought = false;
  let held = 4;
  shop.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: flag, allowlist: [], percent: 0 }) }]);
  shop.nk.onSql(/FROM game.item_owned WHERE user_id = \$1/, () => [{ result: JSON.stringify(bought ? ['pet_pepe_bull'] : []) }]);
  shop.nk.onSql(/sum\(balance\)/, () => [{ result: String(held) }]);
  shop.nk.onSql(/^SELECT game\.buy_pet_tickets/, (args) => {
    if (held < Number(args[2])) return [{ result: JSON.stringify({ error: 'insufficient_tickets', tickets: held }) }];
    held -= Number(args[2]);
    bought = true;
    return [{ result: JSON.stringify({ item: args[1], price: args[2], tickets: held, purchaseId: '00000000-0000-4000-8000-0000000000aa' }) }];
  });
  const buys = () => shop.nk.sqlCalls.filter(call => /^SELECT game\.buy_pet_tickets/.test(call.sql));
  const buy = (body: Record<string, unknown>, ctx: Record<string, unknown> = hub) => shop.call<Bought>('pets.buy', ctx, body);
  const clearFlags = () => { for (const key of [...shop.nk.localcache.keys()]) if (String(key).startsWith('flag:')) shop.nk.localcache.delete(key); };

  const closed = shop.call<Shelf>('pets.store', hub, {});
  assert.deepEqual(plain(closed), { items: [{ id: 'pet_pepe_bull', name: 'Pepe Bull', price: 10, owned: false }], tickets: 4, buyingEnabled: false });
  assert.equal(buy({ pet: 'pet_pepe_bull', price: 10, key: 'k1' }).error, 'store_closed');
  flag = 'on';
  clearFlags();
  assert.equal(shop.call<Shelf>('pets.store', hub, {}).buyingEnabled, true);
  assert.equal(buy({ pet: 'pet_pepe_bull', price: 10, key: 'k1' }, { userId: buyer, vars: { scope: 'game' } }).error, 'not_hub_session');
  assert.equal(buy({ pet: 'pet_pepe_bull', price: 10, key: 'k1' }, {}).error, 'unauthorized');
  assert.equal(buy({ pet: 'pet_pepe_bull', price: 10 }).error, 'bad_key');
  assert.equal(buy({ pet: 'pet_nobu', price: 10, key: 'k1' }).error, 'unknown_item', 'a Relic pet is not on the shelf');
  assert.equal(buy({ pet: 'pet_starter', price: 0, key: 'k1' }).error, 'unknown_item', 'a free pet is not on the shelf');
  assert.deepEqual(plain(buy({ pet: 'pet_pepe_bull', price: 1, key: 'k1' })), { error: 'price_changed', message: 'price_changed', price: 10 });
  assert.equal(buys().length, 0, 'nothing reached the purchase function yet');
  const short = buy({ pet: 'pet_pepe_bull', price: 10, key: 'k1' });
  assert.deepEqual([short.error, short.tickets], ['insufficient_tickets', 4]);
  held = 25;
  const done = buy({ pet: 'pet_pepe_bull', price: 10, key: 'k2' });
  assert.deepEqual([done.item, done.price, done.tickets], ['pet_pepe_bull', 10, 15]);
  assert.deepEqual(plain(done.owned), ['pet_condor', 'pet_gorilla', 'pet_pepe_bull', 'pet_starter']);
  const sent = buys().at(-1)!;
  assert.deepEqual(plain(sent.args.slice(0, 4)), [buyer, 'pet_pepe_bull', 10, 'k2'], 'the debit is the catalog price for this account');
  assert.match(String(sent.args[4]), /^[0-9a-f]{64}$/);
  assert.deepEqual(plain(shop.call<Shelf>('pets.store', hub, {}).items), [{ id: 'pet_pepe_bull', name: 'Pepe Bull', price: 10, owned: true }]);
  shop.nk.onSql(/AT TIME ZONE/, () => [{ result: '2026-12-02T00:00:00Z' }]);
  assert.equal(shop.call<{ ok?: boolean }>('loadout.set_hub', hub, { pet: 'pet_pepe_bull', seq: 1 }).ok, true, 'a bought bull can be deployed');
  console.log('pet store tests ok');
}
