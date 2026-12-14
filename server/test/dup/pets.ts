/**
 * M6 item grants (migration 0030_m6_item_grants, docs/m6-server-prep.md).
 * session.event grants a pet once per player when a game.item_rule row matches. The grant runs
 * inside game.apply_event before the idempotency insert, so a replay returns the stored
 * granted_items. profile.get lists owned pets; loadout.set_hub equips one from a hub session.
 * audit.sql runs from the suite wrapper after every case (item_owned / grant_item checks included).
 */
import assert from 'node:assert/strict';
import {
  call,
  canonical,
  guest,
  login,
  num,
  openGame,
  pendingItems,
  pendingRelics,
  psql,
  sqlId,
  ticketBalance,
  verseBalance,
  type GameLogin,
  type RpcResult,
} from './harness.ts';

type TestFn = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

interface GrantBody {
  error?: string;
  granted?: string;
  granted_items?: string[];
}

interface ProfilePets {
  owned: string[];
  active: string | null;
}

const HPOS = 'hpos10i';
const LEVEL = 'hpos10i.level_complete';

function body(result: RpcResult): GrantBody {
  return result.body as GrantBody;
}

function owned(userId: string): string[] {
  const raw = psql(
    `SELECT COALESCE(string_agg(item_id || ':' || source, ',' ORDER BY item_id), '') FROM game.item_owned WHERE user_id = '${sqlId(userId)}'`,
  );
  return raw ? raw.split(',') : [];
}

function grantRows(userId: string): number {
  return num(`SELECT count(*) FROM game.item_ledger WHERE user_id = '${sqlId(userId)}' AND op = 'grant_item'`);
}

async function clear(session: GameLogin, zone: string, act: number, key: string, time = 12.3): Promise<RpcResult> {
  return call('session.event', { eventId: LEVEL, data: { zone, act, time }, key }, session.gameToken);
}

/** A live pet grant: one item_owned row, one grant_item ledger row, nothing pending, no Tickets or Verse. */
function assertGrantedItem(userId: string, itemId: string, result: RpcResult): void {
  const detail = JSON.stringify(result.body);
  assert.equal(result.status, 200, detail);
  assert.equal(body(result).error, undefined, detail);
  assert.equal(body(result).granted, undefined, detail);
  assert.deepEqual(body(result).granted_items ?? [], [itemId], detail);
  assert.deepEqual(owned(userId), [`${itemId}:event`]);
  assert.equal(grantRows(userId), 1);
  assert.equal(pendingItems(userId, itemId), 0);
  assert.equal(ticketBalance(userId, HPOS), 0);
  assert.equal(verseBalance(userId), 0);
  assert.equal(num(`SELECT count(*) FROM game.item_ledger WHERE user_id = '${sqlId(userId)}' AND item_id = '${itemId}'`), 1);
}

// 0061_relic_unhold released the act-2 pets: the first qualifying clear grants the pet, once.
async function honkOnce(): Promise<void> {
  const session = await login(HPOS);
  const user = session.hub.userId;
  const key = crypto.randomUUID();
  const first = await clear(session, 'z1_retro_rush_hills', 2, key);
  assertGrantedItem(user, 'pet_honk_sproto', first);

  const replay = await clear(session, 'z1_retro_rush_hills', 2, key);
  assert.equal(canonical(replay.body), canonical(first.body), 'replay of the same key changed the response');
  assert.deepEqual(owned(user), ['pet_honk_sproto:event']);
  assert.equal(grantRows(user), 1);
  assert.equal(pendingItems(user, 'pet_honk_sproto'), 0);

  const again = await clear(session, 'z1_retro_rush_hills', 2, crypto.randomUUID(), 11.1);
  assert.equal(body(again).error, undefined, JSON.stringify(again.body));
  assert.deepEqual(body(again).granted_items ?? [], [], JSON.stringify(again.body));
  assert.deepEqual(owned(user), ['pet_honk_sproto:event']);
  assert.equal(grantRows(user), 1);

  const next = await openGame(session.hub.token, HPOS);
  const other = await clear(next, 'z1_retro_rush_hills', 2, crypto.randomUUID());
  assert.deepEqual(body(other).granted_items ?? [], [], JSON.stringify(other.body));
  assert.equal(grantRows(user), 1);
  assert.equal(pendingItems(user, 'pet_honk_sproto'), 0);
}

async function spiral(): Promise<void> {
  const session = await login(HPOS);
  const user = session.hub.userId;
  const act1 = await clear(session, 'z2_wizard_academy', 1, crypto.randomUUID());
  assert.deepEqual(body(act1).granted_items ?? [], [], JSON.stringify(act1.body));
  assert.equal(grantRows(user), 0);
  const result = await clear(session, 'z2_wizard_academy', 2, crypto.randomUUID());
  assertGrantedItem(user, 'pet_spiral_sproto', result);
}

async function relicStillGrants(): Promise<void> {
  // 0043: hpos10i_core is live again. The first Z1A1 clear grants it once; no items, no Tickets.
  const session = await login(HPOS);
  const user = session.hub.userId;
  const result = await clear(session, 'z1_retro_rush_hills', 1, crypto.randomUUID());
  const detail = JSON.stringify(result.body);
  assert.equal(body(result).error, undefined, detail);
  assert.equal(body(result).granted, 'hpos10i_core', detail);
  assert.deepEqual(body(result).granted_items ?? [], [], detail);
  assert.deepEqual(owned(user), [], 'a relic clear wrote item_owned');
  assert.equal(grantRows(user), 0);
  assert.equal(num(`SELECT count(*) FROM game.relic_claim WHERE user_id = '${sqlId(user)}' AND relic_id = 'hpos10i_core'`), 1);
  assert.equal(pendingRelics(user, 'hpos10i_core'), 0);
  assert.equal(num(`SELECT count(*) FROM game.item_ledger WHERE user_id = '${sqlId(user)}' AND item_id = 'hpos10i_core' AND op = 'grant_relic'`), 1);
  assert.equal(num(`SELECT count(*) FROM game.game_beaten WHERE user_id = '${sqlId(user)}' AND game_id = 'hpos10i'`), 1);
  assert.equal(ticketBalance(user, HPOS), 0);
  assert.equal(verseBalance(user), 0);
  const again = await clear(session, 'z1_retro_rush_hills', 1, crypto.randomUUID());
  assert.equal(body(again).granted, undefined, JSON.stringify(again.body));
  assert.equal(num(`SELECT count(*) FROM game.item_ledger WHERE user_id = '${sqlId(user)}' AND item_id = 'hpos10i_core' AND op = 'grant_relic'`), 1);
}

async function wrongGameOrPayload(): Promise<void> {
  // The hpos10i event from a nobu session, a client-named item, and a non-matching zone grant nothing.
  const nobu = await login('nobu');
  const foreign = await clear(nobu, 'z1_retro_rush_hills', 2, crypto.randomUUID());
  assert.deepEqual(body(foreign).granted_items ?? [], [], JSON.stringify(foreign.body));
  const named = await call('session.event', {
    eventId: 'nobu.boss_defeated',
    data: { boss: 'nope', itemId: 'pet_mecha_sproto', pet: 'pet_honk_sproto' },
    key: crypto.randomUUID(),
  }, nobu.gameToken);
  assert.deepEqual(body(named).granted_items, [], JSON.stringify(named.body));
  assert.deepEqual(owned(nobu.hub.userId), []);
  const hpos = await login(HPOS);
  const wrong = await clear(hpos, 'z9_nowhere', 2, crypto.randomUUID());
  assert.deepEqual(body(wrong).granted_items, [], JSON.stringify(wrong.body));
  assert.deepEqual(owned(hpos.hub.userId), []);
}

async function profileAndLoadout(): Promise<void> {
  const session = await login(HPOS);
  const hub = session.hub;
  const empty = await call('profile.get', {}, hub.token);
  assert.deepEqual((empty.body as { pets?: ProfilePets }).pets, { owned: ['pet_condor', 'pet_gorilla', 'pet_starter'], active: 'pet_starter' }, JSON.stringify(empty.body));
  await clear(session, 'z1_retro_rush_hills', 1, crypto.randomUUID());
  await clear(session, 'z1_retro_rush_hills', 2, crypto.randomUUID());
  const profile = await call('profile.get', {}, hub.token);
  // The Z1A1 clear grants hpos10i_core (live since 0043), which derives the Speed and Runner pets.
  // The act-2 clear grants pet_honk_sproto (live since 0061_relic_unhold).
  assert.deepEqual(
    (profile.body as { pets?: ProfilePets; relics?: string[] }).pets,
    { owned: ['pet_condor', 'pet_gorilla', 'pet_honk_sproto', 'pet_runner', 'pet_speed_sproto', 'pet_starter'], active: 'pet_starter' },
    JSON.stringify(profile.body),
  );
  assert.equal(
    ((profile.body as { relics?: string[] }).relics ?? []).includes('hpos10i_core'),
    true,
    JSON.stringify(profile.body),
  );

  const fromGame = await call('loadout.set_hub', { v: 1, pet: 'pet_honk_sproto', seq: 1 }, session.gameToken);
  assert.equal(fromGame.body.error, 'not_hub_session', JSON.stringify(fromGame.body));
  const forged = await call('loadout.set_hub', { v: 1, pet: 'pet_coom_sproto', seq: 1 }, hub.token);
  assert.equal(forged.body.ok, false, JSON.stringify(forged.body));
  assert.equal((forged.body as { reason?: string }).reason, 'not_owned');
  // A pet this account has not earned (Wizard Academy act 2 was never cleared) cannot be equipped.
  const unearned = await call('loadout.set_hub', { v: 1, pet: 'pet_spiral_sproto', seq: 1 }, hub.token);
  assert.equal(unearned.body.ok, false, JSON.stringify(unearned.body));
  assert.equal((unearned.body as { reason?: string }).reason, 'not_owned');

  // Another game's pet grants and equips too.
  const nobu = await openGame(hub.token, 'nobu');
  const mecha = await call('session.event', {
    eventId: 'nobu.boss_defeated',
    data: { boss: 'bird' },
    key: crypto.randomUUID(),
  }, nobu.gameToken);
  assert.deepEqual(body(mecha).granted_items, ['pet_mecha_sproto'], JSON.stringify(mecha.body));
  assert.deepEqual(owned(hub.userId), ['pet_honk_sproto:event', 'pet_mecha_sproto:event']);
  assert.equal(grantRows(hub.userId), 2);
  const set = await call('loadout.set_hub', { v: 1, pet: 'pet_mecha_sproto', seq: 1 }, hub.token);
  assert.equal(set.body.ok, true, JSON.stringify(set.body));
  const stale = await call('loadout.set_hub', { v: 1, pet: null, seq: 1 }, hub.token);
  assert.equal((stale.body as { reason?: string }).reason, 'stale_seq', JSON.stringify(stale.body));
  const after = await call('profile.get', {}, hub.token);
  assert.equal((after.body as { pets?: ProfilePets }).pets?.active, 'pet_mecha_sproto', JSON.stringify(after.body));
  assert.equal(grantRows(hub.userId), 2);

  const stranger = await guest();
  const notMine = await call('loadout.set_hub', { v: 1, pet: 'pet_honk_sproto', seq: 1 }, stranger.token);
  assert.equal((notMine.body as { reason?: string }).reason, 'not_owned', JSON.stringify(notMine.body));
}

async function petStorageIsRpcOnly(): Promise<void> {
  const hub = await guest();
  const base = process.env.NAKAMA_URL ?? 'http://127.0.0.1:7350';
  const headers = { Authorization: `Bearer ${hub.token}`, 'Content-Type': 'application/json' };
  // Test before profile/RPC has had a chance to create any protected objects.
  for (const object of [{ collection: 'loadout', key: 'hub' }, { collection: 'pets', key: 'owned' }]) {
    const write = await fetch(`${base}/v2/storage`, { method: 'PUT', headers,
      body: JSON.stringify({ objects: [{ ...object, value: JSON.stringify({ slots: { pet: 'pet_nobu' }, seq: 999 }), permission_read: 1, permission_write: 1 }] }) });
    assert.equal(write.status, 403, await write.text());
    const remove = await fetch(`${base}/v2/storage/delete`, { method: 'PUT', headers,
      body: JSON.stringify({ object_ids: [object] }) });
    assert.equal(remove.status, 403, await remove.text());
  }
  const other = await guest();
  const forged = await call('loadout.set_hub', { pet: 'pet_starter', seq: 1, userId: other.userId }, hub.token);
  assert.equal(forged.body.error, 'bad_json');
  const equipped = await call('loadout.set_hub', { pet: 'pet_starter', seq: 1 }, hub.token);
  assert.equal(equipped.body.ok, true, JSON.stringify(equipped.body));
  const profile = await call('profile.get', {}, hub.token);
  assert.equal((profile.body as { pets?: ProfilePets }).pets?.active, 'pet_starter');
  const unequipped = await call('loadout.set_hub', { pet: null, seq: 2 }, hub.token);
  assert.equal(unequipped.body.ok, true, JSON.stringify(unequipped.body));
}

export async function runPets(test: TestFn): Promise<void> {
  await test('pets', 'pet storage rejects direct creation, deletion and foreign-user writes', petStorageIsRpcOnly);
  await test('pets', 'hpos10i z1 act 2 grants pet_honk_sproto once and a replay returns the same answer', honkOnce);
  await test('pets', 'hpos10i z2 act 2 grants pet_spiral_sproto and act 1 does not', spiral);
  await test('pets', 'hpos10i z1 act 1 grants hpos10i_core once with no items', relicStillGrants);
  await test('pets', 'wrong game, named item, or other zone grants no pet', wrongGameOrPayload);
  await test('pets', 'profile.get lists earned pets and loadout.set_hub equips only an owned one', profileAndLoadout);
}
