// The mock hub's own promises (docs/contracts/registry-sdk-touch.md §5): it never makes a Ticket of
// SERVER_ONLY_GAME, it fails the ways a real network and hub fail, and the same calls give the same
// ids. What each RPC answers is in contract/*.json, checked by contract.test.ts.
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createMockHub, type MockFailure, type MockHub } from '../src/entry/mock';
import { GAME_IDS, HubEvent, HubSdkError, beginHubVisit, createHubSdk, usableHere, type GameId, type HubSdk, type HubSdkEnv } from '../src/index';
import { SERVER_ONLY_GAME } from '../src/earnRules';
import { HUB_FEATURES } from '../src/features';
import { HUB_OUTBOX_DB_SCOPED, resetOutboxHandle } from '../src/live';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function freshBrowser(): void {
  Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true });
  resetOutboxHandle();
}

async function open(hub: MockHub, game: GameId): Promise<HubSdk> {
  const sdk = createHubSdk(hub.page(game, { hash: await hub.enter(game) }).env);
  await sdk.init(game);
  assert.ok(sdk.getSession?.(), `${game} has a session`);
  return sdk;
}

const codeOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return 'ok';
  } catch (error) {
    return error instanceof HubSdkError ? error.code : `not a hub error: ${String(error)}`;
  }
};

// A plaza in Low graphics says so on every way into a game, as `apps/hub/src/travel.ts` does. In High it says nothing.
{
  freshBrowser();
  const hub = createMockHub();
  assert.match(await hub.enter('nobu', { graphics: 'low' }), /^#t=[^&]+&g=low$/);
  assert.match(await hub.enter('nobu', { graphics: 'high' }), /^#t=[^&]+$/);
  for (const cancel of [false, true]) {
    const page = hub.page('nobu', { hash: '#level=3' });
    createHubSdk(page.env).signIn!('nobu');
    const back = await hub.signIn(page.left()!, { cancel, graphics: 'low' });
    assert.match(back, cancel ? /^#signin=cancelled&state=[\w-]{43}&g=low$/ : /^#t=[^&]+&state=[\w-]{43}&g=low$/);
    assert.doesNotMatch(await hub.signIn(page.left()!, { cancel }), /g=/);
    const game = page.reload(back);
    assert.equal(beginHubVisit('nobu', game.visit).kind, cancel ? 'cancelled' : 'signed_in');
    assert.match(game.address(), cancel ? /#g=low&level=3$/ : /#t=[^&]+&g=low&level=3$/, 'and it is still there for `graphicsHint`');
  }
}

// No browser call makes a Ticket of the server-only game, with every feature on or none.
for (const features of [[...HUB_FEATURES], []]) {
  freshBrowser();
  const hub = createMockHub({ features });
  const player = hub.player();
  const sdk = await open(hub, SERVER_ONLY_GAME);
  const reasons = ['level_end', 'win', 'duel_win', 'fighter_win', 'arcade_clear', 'race_place', 'boss', 'shop', 'srv_boss', '__proto__', 'constructor'];
  for (const [i, reason] of reasons.entries()) assert.equal(await codeOf(sdk.earnTickets(1, reason, `earn-${i}`)), 'server_reason', reason);
  const events = [...Object.values(HubEvent), 'arcade.campaign_complete', 'openworld.boss_defeated', 'srv.boss', 'anything'];
  for (const [i, event] of events.entries()) {
    assert.equal(await codeOf(sdk.reportEvent(event, { bossId: 'x', complete: true, count: 8 }, `event-${i}`)), 'server_reason', event);
  }
  assert.equal(await codeOf(sdk.spendTickets('shop', 'item', 1, 'spend-1')), 'server_only');
  assert.equal(await codeOf(sdk.sellItem('shop', 'item', 1, 'sell-1')), 'server_only');
  assert.equal(await codeOf(sdk.exchange(10, 'swap-1')), 'insufficient_tickets', 'there is nothing to exchange');

  // Not from another game's session either, nor when the answer is lost and the call is sent again.
  const other = await open(hub, 'sproto-arcade');
  for (const extra of [{ game: SERVER_ONLY_GAME }, { gameId: SERVER_ONLY_GAME, playerId: player.id }]) {
    await codeOf(other.rpc!('tickets.earn', { amount: 20, reason: 'arcade_clear', key: `other-${JSON.stringify(extra)}`, ...extra }));
  }
  hub.fail('tickets.earn', 'lost_answer');
  const third = await open(hub, SERVER_ONLY_GAME);
  await codeOf(third.earnTickets(20, 'arcade_clear', 'lost-1'));
  await open(hub, SERVER_ONLY_GAME);

  assert.equal(player.tickets[SERVER_ONLY_GAME] ?? 0, 0);
  assert.deepEqual([...player.items].filter((id) => id.startsWith('pb_')), [], 'and none of its items');
  assert.equal(player.verse, 0);
}

// Every other game's Tickets do work, so the refusal above is about that game and not a broken mock.
{
  freshBrowser();
  const hub = createMockHub();
  assert.equal((await (await open(hub, 'sproto-arcade')).earnTickets(20, 'arcade_clear', 'k')).balance, 20);
  assert.equal(await codeOf((await open(hub, 'nobu')).earnTickets(21, 'level_end', 'k2')), 'amount_over_rule');
}

// The ways a call fails: what the hub did, and that the reward arrives exactly once afterwards.
{
  const cases: [MockFailure, number][] = [
    ['timeout', 0],
    ['offline', 0],
    ['lost_answer', 20],
    [{ error: 'maintenance', status: 503 }, 0],
    [{ error: 'rate_limited' }, 0],
  ];
  for (const [how, atOnce] of cases) {
    freshBrowser();
    const hub = createMockHub();
    const page = hub.page('sproto-arcade', { hash: await hub.enter('sproto-arcade') });
    const sdk = createHubSdk(page.env);
    await sdk.init('sproto-arcade');
    hub.fail('tickets.earn', how);
    const name = JSON.stringify(how);
    assert.notEqual(await codeOf(sdk.earnTickets(20, 'arcade_clear', 'k')), 'ok', name);
    assert.equal(hub.player().tickets['sproto-arcade'] ?? 0, atOnce, name);
    await createHubSdk(page.reload().env).init('sproto-arcade');
    assert.equal(hub.player().tickets['sproto-arcade'], 20, `${name}: sent again, paid once`);
  }
}

// One test's unsent reward never reaches the next test, though both players are `player-1`: not after `reset`,
// not on a new hub, with or without IndexedDB, and also when the clock stands still.
for (const storage of ['IndexedDB', 'no IndexedDB']) {
  for (const next of ['reset', 'new hub']) {
    freshBrowser();
    if (storage === 'no IndexedDB') delete (globalThis as { indexedDB?: unknown }).indexedDB;
    const options = { now: () => Date.UTC(2026, 0, 1) };
    let hub = createMockHub(options);
    const page = hub.page('sproto-arcade', { hash: await hub.enter('sproto-arcade') });
    const before = createHubSdk(page.env);
    await before.init('sproto-arcade');
    hub.fail('tickets.earn', 'offline');
    assert.notEqual(await codeOf(before.earnTickets(20, 'arcade_clear', 'k')), 'ok');

    if (next === 'reset') hub.reset();
    else hub = createMockHub(options);
    const what = `${storage}, ${next}`;
    await open(hub, 'sproto-arcade');
    assert.deepEqual([hub.player().tickets, hub.calls('tickets.earn').length], [{}, 0], what);
    // The page of the test before is still open, and tries again with the login it had.
    if (next === 'reset') {
      await codeOf(before.earnTickets(20, 'arcade_clear', 'k'));
      await createHubSdk(page.reload().env).init('sproto-arcade');
      assert.deepEqual(hub.player().tickets, {}, `${what}: the old login is no login here`);
    }
  }
}

// Rewards of the real hub wait in the browser's outbox. A mock page on that address leaves them alone: with the
// page's env, with only the client, and also when the mock is told to refuse.
{
  type Row = { id: string; rpc: string; body: object; key: string; token: string; gameId: string };
  const done = <T>(request: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  freshBrowser();
  const opening = indexedDB.open(HUB_OUTBOX_DB_SCOPED, 1);
  opening.onupgradeneeded = () => void opening.result.createObjectStore('writes', { keyPath: 'id' });
  const db = await done(opening);
  const token = `x.${Buffer.from(JSON.stringify({ uid: 'real-user', exp: 4e9 })).toString('base64url')}.y`;
  const real: Row = { id: '["real-user","nobu","real"]', rpc: 'tickets.earn', body: { amount: 5, reason: 'level_end' }, key: 'real', token, gameId: 'nobu' };
  await done(db.transaction('writes', 'readwrite').objectStore('writes').put(real));
  const rows = () => done<Row[]>(db.transaction('writes').objectStore('writes').getAll());

  const hub = createMockHub();
  const envs: ((hash: string) => HubSdkEnv)[] = [(hash) => hub.page('nobu', { hash }).env, (hash) => ({ client: hub.client, now: hub.now, readHash: () => hash })];
  for (const env of envs) {
    hub.fail('tickets.earn', { error: 'amount_over_rule' });
    const sdk = createHubSdk(env(await hub.enter('nobu')));
    await sdk.init('nobu');
    assert.ok(sdk.getSession?.());
    assert.equal(await codeOf(sdk.earnTickets(5, 'level_end', 'mock')), 'amount_over_rule');
    assert.deepEqual(await rows(), [real]);
  }
  db.close();
}

// A planned refusal is the RPC's own answer, so it is only for a caller the hub knows. The network fails for anyone.
{
  const hub = createMockHub();
  const call = (token: string, key: string) => hub.client.rpc('tickets.earn', { amount: 5, reason: 'level_end', key }, { token });
  const { token } = await hub.client.authenticateCustom!(`t:${(await hub.enter('nobu')).slice(3)}`, false, { game: 'nobu' });
  for (const how of ['session_closed', { error: 'amount_over_rule' }] as const) {
    hub.fail('tickets.earn', how);
    await assert.rejects(call('not-a-login', 'k'), { code: 'rpc_failed', status: 401 });
    await assert.rejects(call(token, 'k'), { code: typeof how === 'string' ? how : how.error }, 'the refusal is still there for the player');
  }
  hub.fail('tickets.earn', { error: 'maintenance', status: 503 });
  await assert.rejects(call('not-a-login', 'k'), { status: 503 });
}

// A planned failure can be cancelled, one RPC at a time or all of them.
{
  const hub = createMockHub();
  const { token } = await hub.client.authenticateCustom!(`t:${(await hub.enter('nobu')).slice(3)}`, false, { game: 'nobu' });
  const fails = (rpc: string): Promise<boolean> => hub.client.rpc(rpc, { game: 'nobu' }, { token }).then(() => false, () => true);
  const plan = (): void => { for (const rpc of ['profile.get', 'tickets.balance', '*']) hub.fail(rpc, 'offline', 3); };
  plan();
  assert.equal(await fails('profile.get'), true);
  hub.fail('profile.get', 'timeout', 0);
  hub.fail('*', 'offline', 0);
  assert.deepEqual([await fails('profile.get'), await fails('tickets.balance')], [false, false], '* cancels everything');
  plan();
  hub.fail('profile.get', 'offline', 0);
  assert.deepEqual([await fails('tickets.balance'), await fails('profile.get')], [true, true], 'what was planned for * is still there');
}

// A hub from before 0.17.0: no new fields, and the new functions are missing as they are on that hub.
{
  freshBrowser();
  const hub = createMockHub({ features: [] });
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const sdk = createHubSdk(page.env);
  const init = await sdk.init('nobu');
  assert.deepEqual([init.features, init.account, init.worn], [undefined, undefined, undefined]);
  for (const feature of HUB_FEATURES) assert.equal(sdk.supports!(feature), false);
  await assert.rejects(sdk.rpc!('inventory.get', {}), (e) => e instanceof HubSdkError && e.code === 'rpc_failed' && e.status === 404);
}

// A hub whose switches for friends and parties are off has the functions and says so, before it looks
// at anything else in the call. A feature without a switch is just not built yet: HTTP 404.
{
  freshBrowser();
  const hub = createMockHub({ features: ['identity.v1'] });
  const sdk = await open(hub, 'nobu');
  const refused = async (rpc: string, body: object = {}): Promise<unknown> => {
    const error = await sdk.rpc!(rpc, body).catch((e: unknown) => e);
    assert.ok(error instanceof HubSdkError, rpc);
    return [error.code, error.status];
  };
  assert.deepEqual(await refused('friends.list'), ['unsupported', undefined]);
  assert.deepEqual(await refused('party.get'), ['unsupported', undefined]);
  // Only a plaza page may call this one, but the switch comes first.
  assert.deepEqual(await refused('party.travel', { game: 'nobu' }), ['unsupported', undefined]);
  assert.deepEqual(await refused('inventory.get'), ['rpc_failed', 404]);
  assert.deepEqual(await refused('no.such_rpc'), ['rpc_failed', 404]);

  const plaza = hub.plaza();
  assert.equal(await codeOf(plaza.rpc('portal.enter', { game: 'nobu', travel: 'travel-1' })), 'unsupported');
  assert.equal(await codeOf(plaza.rpc('portal.enter', { game: 'nobu', travel: 7 })), 'bad_json');
  assert.equal(await codeOf(hub.realtime.connect({ userId: 'bob' }).rpc('party.get', {})), 'unsupported');
  // A hub that never heard of parties ignores the field.
  assert.equal(await codeOf(createMockHub({ features: [] }).plaza().rpc('portal.enter', { game: 'nobu', travel: 'travel-1' })), 'ok');
}

// Time: a ticket lives 60 s and works once, a login 2 hours, a session 6 hours.
{
  freshBrowser();
  const hub = createMockHub();
  const late = await hub.enter('nobu');
  hub.advance(61_000);
  const page = hub.page('nobu', { hash: late });
  const first = createHubSdk(page.env);
  await codeOf(first.init('nobu'));
  assert.equal(first.getSession!(), null, 'the ticket was too old');

  const hash = await hub.enter('nobu');
  const tab = hub.page('nobu', { hash });
  const sdk = createHubSdk(tab.env);
  await sdk.init('nobu');
  const copied = createHubSdk(hub.page('nobu', { hash }).env);
  await codeOf(copied.init('nobu'));
  assert.equal(copied.getSession!(), null, 'a ticket works once');

  hub.advance(3 * HOUR);
  assert.deepEqual((await sdk.writeSave!({ a: 1 })).data, { a: 1 }, 'the SDK renewed its login');
  assert.ok(hub.calls('sessionRefresh').length > 0);
  hub.advance(3 * HOUR + MINUTE);
  assert.notEqual(await codeOf(sdk.earnTickets(20, 'level_end', 'k')), 'ok', 'the 6 hours are over');
}

// The same calls give the same ids, and reset() starts over.
{
  freshBrowser();
  const run = async (hub: ReturnType<typeof createMockHub>): Promise<string[]> => [await hub.enter('nobu'), await hub.enter('sproto')];
  const hub = createMockHub();
  const first = await run(hub);
  assert.deepEqual(await run(createMockHub()), first);
  hub.player().tickets.nobu = 5;
  hub.reset();
  assert.deepEqual(await run(hub), first);
  assert.deepEqual(hub.player().tickets, {});
}

// Two accounts never see each other's things, and an answer is a copy.
{
  freshBrowser();
  const hub = createMockHub();
  const a = hub.player('a');
  hub.player('b').save('nobu', { level: 9 });
  a.save('nobu', { level: 1 }).data!.level = 99;
  assert.deepEqual(a.save('nobu').data, { level: 1 });
  assert.throws(() => a.give('no_such_item'), /no item/);
}

// A classic page brings its own copy of the SDK: refusals carry that copy's error class.
{
  freshBrowser();
  class OtherError extends Error {
    constructor(
      readonly code: string,
      message: string,
      readonly status?: number,
    ) {
      super(message);
    }
  }
  const hub = createMockHub({ HubSdkError: OtherError as unknown as typeof HubSdkError });
  await assert.rejects(hub.plaza().rpc('tickets.earn', {}), (e) => e instanceof OtherError && e.code === 'not_game_session');
}

// A failure planned for a call that does not exist would never come, and the test would pass without testing anything.
{
  const hub = createMockHub({ features: [] });
  for (const wrong of ['equipItem', 'loadout.equp', '', 'toString', 'racer']) {
    assert.throws(() => hub.fail(wrong, 'offline'), /has no function/, wrong);
    assert.throws(() => hub.fail(wrong, 'offline', 0), /has no function/, wrong);
  }
  // The functions of a feature that is off are known: how a page meets an older hub is worth a test.
  // So are a game's own, which the mock does not have: `sdk.rpc` can call them, and a planned refusal comes.
  for (const known of ['*', 'racer.room_create', 'tickets.earn', 'loadout.equip', 'account.import_get', 'party.travel', 'sessionRefresh', 'authenticateCustom']) hub.fail(known, 'offline');
}

// One switch for the network of the game pages. The plaza still reaches the hub.
{
  freshBrowser();
  const hub = createMockHub();
  const sdk = await open(hub, 'hpos10i');
  const other = await open(hub, 'nobu');
  hub.fail('tickets.earn', { error: 'rate_limited' });
  hub.network('offline');
  for (const page of [sdk, other]) assert.match(await codeOf(page.loadSave!()), /Failed to fetch/);
  assert.match(await codeOf(sdk.earnTickets(5, 'level_end', 'k1')), /Failed to fetch/);
  await hub.plaza().rpc('profile.get');
  const arriving = createHubSdk(hub.page('nobu', { hash: await hub.enter('nobu') }).env);
  assert.match(await codeOf(arriving.init('nobu')), /Failed to fetch/, 'a ticket needs the hub too');
  const guest = (await hub.client.authenticateDevice('a-new-device')) as { refreshToken?: string };
  await hub.client.sessionRefresh!(guest.refreshToken!);
  hub.network('up');
  await other.loadSave!();
  assert.equal(await codeOf(sdk.earnTickets(5, 'level_end', 'k1')), 'rate_limited', 'a planned failure waited for the connection');

  const next = await open(hub, 'hpos10i');
  assert.equal(hub.player().tickets.hpos10i, 5, 'the reward went out at the next start');
  hub.network('lost_answer');
  assert.match(await codeOf(next.earnTickets(7, 'level_end', 'k2')), /Failed to fetch/);
  assert.equal(hub.player().tickets.hpos10i, 12, 'the hub did the work');
  hub.network('up');
  await next.earnTickets(7, 'level_end', 'k2');
  assert.equal(hub.player().tickets.hpos10i, 12, 'and the same key pays once');

  hub.network('offline');
  hub.reset();
  assert.ok((await open(hub, 'hpos10i')).getSession!(), 'a reset brings the network back');
}

// A test's own catalog rows act like the hub's: a perk, and an 18+ item with a use in the game.
{
  freshBrowser();
  const game = 'sproto-open-world';
  const hub = createMockHub({
    items: [
      { id: 'test_perk', uses: { [game]: { slot: 'trail', kind: 'perk', text: 'You run faster.' } } },
      { id: 'test_mature', name: 'Test Coat', mature: true, uses: { [game]: { slot: 'outfit', kind: 'look', text: 'A coat.' } } },
    ],
  });
  const player = hub.player();
  for (const id of ['test_perk', 'test_mature']) player.give(id);
  const sdk = await open(hub, game);
  const read = await sdk.getInventory!();
  const perk = read.defs.get('test_perk')!;
  assert.deepEqual([perk.name, perk.type, perk.status, perk.mature, read.defs.get('test_mature')?.name], ['test_perk', 'wearable', 'live', false, 'Test Coat']);
  assert.deepEqual([usableHere(perk, game, false)?.kind, usableHere(perk, game, true)], ['perk', null]);
  assert.deepEqual(read.items.filter(({ id }) => id.startsWith('test_')).map(({ id }) => id), ['test_perk'], 'the 18+ item waits for the yes');
  assert.equal((await sdk.equipItem!({ target: game, slot: 'trail', itemId: 'test_perk' })).ok, true);
  assert.equal((await sdk.equipItem!({ target: game, slot: 'outfit', itemId: 'test_mature' })).ok, true);
  assert.deepEqual((await sdk.getInventory!()).shown.outfit, undefined);
  player.matureOk = true;
  assert.deepEqual((await sdk.getInventory!()).shown, { ...read.shown, trail: 'test_perk', outfit: 'test_mature' });
  assert.notEqual(read.catalogVersion, (await (await open(createMockHub(), game)).getInventory!()).catalogVersion);

  const row = { id: 'x', uses: {} };
  assert.throws(() => createMockHub({ items: [{ ...row, id: 'pet_scrapjaw' }] }), /already has/);
  assert.throws(() => createMockHub({ storyBosses: [{ game: 'nobu', boss: 'cone' }] }), /nobu has no story bosses, only sproto and sproto-fighter/);
  assert.throws(() => createMockHub({ storyBosses: [{ game: 'sproto', boss: 'test_boss', itemId: 'pet_scrapjow' }] }), /no item "pet_scrapjow"/);
  assert.throws(() => createMockHub({ items: [row, row] }), /already has/);
  assert.throws(() => createMockHub({ items: [{ ...row, id: 'Test-Hat' }] }), /no item id/);
  const plain = await (await open(createMockHub({ items: [{ ...row, name: undefined, status: undefined }] }), game)).getInventory!();
  assert.deepEqual([plain.defs.get('x')?.name, plain.defs.get('x')?.status], ['x', 'live'], 'left out and undefined are the same');
  assert.throws(() => createMockHub({ items: [{ id: 'x', uses: { nobbu: { slot: null, kind: 'key', text: '' } } as never }] }), /no game "nobbu"/);
  assert.throws(() => createMockHub({ items: [{ ...row, status: 'open' as never }] }), /no status "open"/);
  assert.throws(() => createMockHub({ items: [{ id: 'x', uses: { hub: { slot: 'pet', kind: 'look', text: '' } } }] }), /hub has no slot "pet"/);
  assert.throws(() => createMockHub({ items: [{ id: 'x', uses: { nobu: { slot: 'hat', kind: 'look', text: '' } } }] }), /nobu has no slot "hat", only raft, trail/);
  for (const def of (await sdk.getInventory!()).defs.values()) if (!def.id.startsWith('test_')) assert.doesNotThrow(() => createMockHub({ items: [{ ...def, id: 'copy' }] }), def.id);
}

assert.ok(GAME_IDS.includes(SERVER_ONLY_GAME));
console.log('hub-sdk mock hub ok');
