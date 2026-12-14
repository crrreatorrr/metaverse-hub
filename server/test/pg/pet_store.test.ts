// Sprotel's pet shelf (0084_pet_ticket_store, pets.store, pets.buy) on a real Postgres.
// Pepe Bull costs 10 Tickets, is owned only through this purchase, and the debit walks the
// account's game wallets under the same economy lock and idempotency table as the exchange.
import assert from 'node:assert/strict';
import { addUser, count, freshPg, gameCtx, hubCtx, openGameSession, seedTickets, setFlag, tickets, verse } from './rig';

const pg = freshPg('pet_store');
const { mod } = pg;

interface Shelf { items: { id: string; name: string; price: number; owned: boolean }[]; tickets: number; buyingEnabled: boolean }
interface Bought { error?: string; item?: string; price?: number; tickets?: number; purchaseId?: string; owned?: string[] }
interface Profile { pets: { owned: string[]; active: string | null } }

const BULL = 'pet_pepe_bull';
const shelf = (user: string) => mod.call<Shelf>('pets.store', hubCtx(user), {});
const buy = (user: string, key: string, body: Record<string, unknown> = {}) =>
  mod.call<Bought>('pets.buy', hubCtx(user), { pet: BULL, price: 10, key, ...body });
const pets = (user: string) => (mod.global.HubPets as { profilePets(nk: unknown, id: string): Profile['pets'] }).profilePets(mod.nk, user);
const ledger = (user: string) =>
  pg.run("SELECT game_id, delta, balance_after, reason, kind FROM game.tickets_ledger WHERE user_id = $1::uuid AND kind = 'pet_store' ORDER BY delta, game_id", [user]);

// 0084 opens the shelf on a fresh database, and a restart does not reopen one the operator closed.
{
  const flag = () => pg.run("SELECT state FROM game.server_flags WHERE key = 'pet_buying'")[0]?.state;
  assert.equal(flag(), 'on');
  assert.equal(count(pg, "SELECT 1 FROM game.schema_migrations WHERE id = '0084_pet_ticket_store'"), 1);
  const user = addUser(pg, 'shelf_reader');
  assert.deepEqual(JSON.parse(JSON.stringify(shelf(user))), { items: [{ id: BULL, name: 'Pepe Bull', price: 10, owned: false }], tickets: 0, buyingEnabled: true });
  setFlag(pg, 'pet_buying', 'off');
  const closedBoot = pg.reload();
  assert.deepEqual(closedBoot.logger.lines.filter((line) => line.level === 'error'), []);
  assert.equal(flag(), 'off');
  seedTickets(pg, user, 'nobu', 30);
  assert.equal(closedBoot.call<Bought>('pets.buy', hubCtx(user), { pet: BULL, price: 10, key: 'closed' }).error, 'store_closed');
  assert.equal(tickets(pg, user, 'nobu'), 30);
  assert.equal(count(pg, "SELECT 1 FROM game.idempotency WHERE user_id = $1::uuid AND key = 'closed'", [user]), 0, 'a refused request leaves no key behind');
  setFlag(pg, 'pet_buying', 'on');
  pg.audit();
}

// The bull is not free: a new account starts with Spark and cannot deploy the bull until it is bought.
{
  const user = addUser(pg, 'no_free_bull');
  assert.deepEqual(JSON.parse(JSON.stringify(pets(user))), { owned: ['pet_condor', 'pet_gorilla', 'pet_starter'], active: 'pet_starter' });
  assert.equal(mod.call<{ ok?: boolean; reason?: string }>('loadout.set_hub', hubCtx(user), { pet: BULL, seq: 1 }).reason, 'not_owned');
}

// One wallet pays: 10 Tickets leave it, the bull is owned, and it can be deployed.
{
  const user = addUser(pg, 'one_wallet');
  seedTickets(pg, user, 'nobu', 25);
  const done = buy(user, 'buy-1');
  assert.equal(done.error, undefined, String(done.error));
  assert.deepEqual([done.item, done.price, done.tickets], [BULL, 10, 15]);
  assert.deepEqual(done.owned, ['pet_condor', 'pet_gorilla', BULL, 'pet_starter']);
  assert.equal(tickets(pg, user, 'nobu'), 15);
  assert.equal(verse(pg, user), 0, 'no Verse moves');
  assert.deepEqual(ledger(user), [{ game_id: 'nobu', delta: '-10', balance_after: '15', reason: 'pet_store', kind: 'pet_store' }]);
  assert.deepEqual(pg.run('SELECT item_id, source FROM game.item_owned WHERE user_id = $1::uuid', [user]), [{ item_id: BULL, source: 'store' }]);
  assert.deepEqual(pg.run('SELECT op, item_id, source FROM game.item_ledger WHERE user_id = $1::uuid', [user]), [{ op: 'purchase', item_id: BULL, source: 'store' }]);
  assert.equal(
    count(pg, 'SELECT 1 FROM game.item_owned o JOIN game.item_ledger l ON l.ref_id = o.ref_id JOIN game.tickets_ledger t ON t.ref_id = o.ref_id WHERE o.user_id = $1::uuid', [user]),
    1,
    'the owned row, its ledger row and the debit share the purchase id',
  );
  const after = shelf(user);
  assert.deepEqual([after.items[0]?.owned, after.tickets], [true, 15]);
  assert.equal(mod.call<{ ok?: boolean }>('loadout.set_hub', hubCtx(user), { pet: BULL, seq: 1 }).ok, true);
  assert.equal(pets(user).active, BULL);

  // A double click returns the stored answer and debits once; a second purchase is refused.
  const again = buy(user, 'buy-1');
  assert.deepEqual([again.item, again.tickets, again.purchaseId], [done.item, done.tickets, done.purchaseId]);
  assert.equal(tickets(pg, user, 'nobu'), 15, 'debited once');
  assert.equal(buy(user, 'buy-2').error, 'already_owned');
  assert.equal(tickets(pg, user, 'nobu'), 15);
  assert.equal(count(pg, "SELECT 1 FROM game.idempotency WHERE user_id = $1::uuid AND rpc = 'pets.buy'", [user]), 1);
  pg.audit();
}

// Tickets sit in one wallet per game: the price is taken from the largest wallets first.
{
  const user = addUser(pg, 'split_wallets');
  seedTickets(pg, user, 'hpos10i', 3);
  seedTickets(pg, user, 'sproto-arcade', 6);
  seedTickets(pg, user, 'sproto-fighter', 4);
  assert.equal(shelf(user).tickets, 13);
  const done = buy(user, 'split-1');
  assert.deepEqual([done.error, done.tickets], [undefined, 3]);
  assert.deepEqual([tickets(pg, user, 'sproto-arcade'), tickets(pg, user, 'sproto-fighter'), tickets(pg, user, 'hpos10i')], [0, 0, 3]);
  assert.deepEqual(ledger(user).map((row) => [row.game_id, row.delta, row.balance_after]), [['sproto-arcade', '-6', '0'], ['sproto-fighter', '-4', '0']]);
  pg.audit();
}

// Short of the price, forged prices, forged scopes and unknown items move nothing.
{
  const user = addUser(pg, 'refused');
  seedTickets(pg, user, 'nobu', 5);
  seedTickets(pg, user, 'sproto', 4);
  const short = buy(user, 'short-1');
  assert.deepEqual([short.error, short.tickets], ['insufficient_tickets', 9]);
  assert.equal(count(pg, 'SELECT 1 FROM game.idempotency WHERE user_id = $1::uuid AND key = $2', [user, 'short-1']), 0);
  seedTickets(pg, user, 'nobu', 1);
  assert.equal(buy(user, 'cheap', { price: 1 }).error, 'price_changed');
  assert.equal(buy(user, 'free', { price: 0 }).error, 'price_changed');
  assert.equal(buy(user, 'nobu-pet', { pet: 'pet_nobu' }).error, 'unknown_item', 'a Relic pet is never sold');
  assert.equal(buy(user, 'made-up', { pet: 'pet_made_up' }).error, 'unknown_item');
  const sid = openGameSession(pg, user, 'nobu');
  assert.equal(mod.call<Bought>('pets.buy', gameCtx(user, 'nobu', sid), { pet: BULL, price: 10, key: 'from-game' }).error, 'not_hub_session');
  assert.equal(mod.call<Bought>('pets.buy', { userId: '', vars: { scope: 'hub' } }, { pet: BULL, price: 10, key: 'anon' }).error, 'unauthorized');
  assert.deepEqual([tickets(pg, user, 'nobu'), tickets(pg, user, 'sproto')], [6, 4], 'nothing was taken');
  assert.equal(count(pg, 'SELECT 1 FROM game.item_owned WHERE user_id = $1::uuid', [user]), 0);
  // The same key that was refused for being short works once the Tickets are there.
  assert.equal(buy(user, 'short-1').tickets, 0);
  assert.equal(buy(user, 'short-1', { price: 10, pet: BULL }).tickets, 0, 'and replays');
  pg.audit();
}

// Two connections racing with different keys: one purchase, one debit.
{
  const user = addUser(pg, 'racer');
  seedTickets(pg, user, 'sproto-shooter', 20);
  const call = (key: string) =>
    pg.runAsync("SELECT game.buy_pet_tickets($1::uuid, $2::text, 10::bigint, $3::text, encode(sha256($3::bytea), 'hex'))::text AS result", [user, BULL, key]);
  const answers = (await Promise.all([call('race-a'), call('race-b')])).map((rows) => JSON.parse(rows[0]!.result!) as Bought);
  assert.deepEqual(answers.map((answer) => answer.error ?? 'ok').sort(), ['already_owned', 'ok']);
  assert.equal(tickets(pg, user, 'sproto-shooter'), 10);
  assert.equal(count(pg, 'SELECT 1 FROM game.item_owned WHERE user_id = $1::uuid', [user]), 1);
  pg.audit();
}

console.log('pet store pg tests ok');
