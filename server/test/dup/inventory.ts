/**
 * Shared inventory over HTTP (migration 0092_hub_inventory, docs/contracts/items-rewards.md section 13): many reports of one
 * goal at once, a revoke at the same moment as the goal, and two devices that change the same loadout.
 * audit.sql runs from the suite wrapper after every case, so what is owned must equal its ledger rows.
 */
import assert from 'node:assert/strict';
import { call, canonical, login, num, psql, psqlAsync, sqlId, type GameLogin, type RpcResult } from './harness.ts';

type TestFn = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

const GAME = 'sproto-arcade';
const ITEM = 'arc_the_remote';
const PARALLEL = 20;

interface Row { target: string; slots: Record<string, string | null>; seq: number }
interface InventoryBody { error?: string; items?: { id: string; qty: number }[]; worn?: { hub: Row }; shown?: Record<string, string> }
interface EquipBody { error?: string; ok?: boolean; reason?: string; slots?: Record<string, string | null>; seq?: number }

function finish(session: GameLogin, key: string): Promise<RpcResult> {
  return call('session.event', { eventId: 'arcade.campaign_complete', data: { complete: true }, key }, session.gameToken);
}

function granted(result: RpcResult): string[] {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.error, undefined, JSON.stringify(result.body));
  return (result.body as { granted_items?: string[] }).granted_items ?? [];
}

function owned(userId: string): string {
  return psql(`SELECT COALESCE(string_agg(qty::text, ','), '') FROM game.item_owned WHERE user_id = '${sqlId(userId)}' AND item_id = '${ITEM}'`);
}

function ledger(userId: string): string {
  return psql(`SELECT COALESCE(string_agg(op || ' ' || delta, ', ' ORDER BY seq), '') FROM game.item_ledger WHERE user_id = '${sqlId(userId)}' AND item_id = '${ITEM}'`);
}

async function oneKey(): Promise<void> {
  const session = await login(GAME);
  const user = session.hub.userId;
  const answers = await Promise.all(Array.from({ length: PARALLEL }, () => finish(session, 'campaign')));
  for (const answer of answers) assert.deepEqual(granted(answer), [ITEM]);
  assert.equal(new Set(answers.map((answer) => canonical(answer.body))).size, 1, 'every call has the same answer');
  assert.equal(owned(user), '1');
  assert.equal(ledger(user), 'grant_item 1');
}

async function manyKeys(): Promise<void> {
  const session = await login(GAME);
  const user = session.hub.userId;
  const answers = await Promise.all(Array.from({ length: PARALLEL }, (_, i) => finish(session, `campaign-${i}`)));
  assert.deepEqual(answers.flatMap(granted), [ITEM], 'one of them got it');
  assert.equal(owned(user), '1');
  assert.equal(ledger(user), 'grant_item 1');
  const seen = await call('inventory.get', { v: 1 }, session.hub.token);
  assert.deepEqual((seen.body as InventoryBody).items?.filter((item) => item.id === ITEM).map((item) => item.qty), [1], JSON.stringify(seen.body).slice(0, 400));
}

async function revokeWins(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    const session = await login(GAME);
    const user = session.hub.userId;
    const goals = Array.from({ length: 4 }, (_, i) => finish(session, `goal-${i}`));
    const revoke = psqlAsync(`SELECT game.revoke_item('${sqlId(user)}'::uuid, '${ITEM}', 'dup suite')::text`);
    for (const goal of await Promise.all(goals)) granted(goal);
    await revoke;
    assert.equal(owned(user), '', 'no item is left');
    assert.ok(['admin_revoke 0', 'grant_item 1, admin_revoke -1'].includes(ledger(user)), ledger(user));
    assert.deepEqual(granted(await finish(session, 'later')), [], 'and it is not earned again');
  }
}

async function twoDevices(): Promise<void> {
  const session = await login(GAME);
  const hub = session.hub;
  granted(await finish(session, 'campaign'));
  const equip = async (itemId: string | null, seq: number): Promise<EquipBody> =>
    (await call('loadout.equip', { v: 1, target: 'hub', slot: 'held', itemId, seq }, hub.token)).body as EquipBody;
  const seq = Date.now();
  for (let n = 0; n < 5; n++) {
    const [older, newer] = await Promise.all([equip(null, seq + n * 2), equip(ITEM, seq + n * 2 + 1)]);
    assert.equal(newer.ok, true, JSON.stringify(newer));
    assert.ok(older.ok || older.reason === 'stale_seq', JSON.stringify(older));
    const seen = (await call('inventory.get', { v: 1 }, hub.token)).body as InventoryBody;
    assert.deepEqual([seen.worn?.hub.slots.held, seen.worn?.hub.seq], [ITEM, seq + n * 2 + 1], 'the later choice stays');
    assert.equal(seen.shown?.held, ITEM);
    const profile = (await call('profile.get', {}, hub.token)).body as { worn?: Record<string, string> };
    assert.equal(profile.worn?.held, ITEM, 'profile.get tells the same');
  }
  // Without the plaza's session, or for an item of somebody else: refused, and nothing is written.
  const fromGame = await call('loadout.equip', { v: 1, target: 'hub', slot: 'held', itemId: null, seq: seq + 100 }, session.gameToken);
  assert.equal(fromGame.body.error, 'not_hub_session', JSON.stringify(fromGame.body));
  const stranger = await login(GAME);
  const theirs = await call('loadout.equip', { v: 1, target: 'hub', slot: 'held', itemId: ITEM, seq }, stranger.hub.token);
  assert.equal((theirs.body as EquipBody).reason, 'not_owned', JSON.stringify(theirs.body));
  assert.equal(num(`SELECT count(*) FROM game.loadout WHERE user_id = '${sqlId(stranger.hub.userId)}'`), 0);
}

async function serverReasons(): Promise<void> {
  // A browser cannot report what only a match decides, nor write its own loadout row in storage.
  const session = await login('sproto-fighter');
  const user = session.hub.userId;
  const answer = await call('session.event', { eventId: 'srv.fighter.duel_won', data: { online: true }, key: 'forged' }, session.gameToken);
  assert.equal(answer.body.error, 'server_reason', JSON.stringify(answer.body));
  assert.equal(num(`SELECT count(*) FROM game.item_ledger WHERE user_id = '${sqlId(user)}'`), 0);
}

export async function runInventory(test: TestFn): Promise<void> {
  await test('inventory', `${PARALLEL} parallel reports with one key leave one item and one ledger row`, oneKey);
  await test('inventory', `${PARALLEL} parallel reports with different keys leave one item and one ledger row`, manyKeys);
  await test('inventory', 'a revoke at the same moment as the goal leaves no item', revokeWins);
  await test('inventory', 'two devices equip at once and the later choice stays', twoDevices);
  await test('inventory', 'a browser cannot report a match result', serverReasons);
}
