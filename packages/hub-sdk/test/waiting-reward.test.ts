// `rewardWaits(error)` tells a game whether the SDK keeps a refused reward and sends it later. Each case is checked
// against what the SDK then does: at the next visit the same key is sent again, or it is not.
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createMockHub, type MockFailure, type MockHub, type MockHubOptions } from '../src/entry/mock';
import { HubSdkError, announceEarned, createHubSdk, reportGoal, rewardWaits, waitingText, type GameId, type HubSdk, type InitResult } from '../src/index';
import { resetOutboxHandle } from '../src/live';

const realWarn = console.warn;
console.warn = () => undefined;

const NOT_ANSWERED = 'The hub did not answer. Your Marina Anchor is saved and will be sent again.';
const SENT_AGAIN = 'Your Marina Anchor is saved and will be sent again.';
const SIGN_IN = 'Your Marina Anchor is saved. Sign in to receive it.';
const refusal = (error: string, status?: number): MockFailure => ({ error, ...(status ? { status } : {}) });
const caught = (work: Promise<unknown>): Promise<unknown> => work.then(() => assert.fail('it was not refused'), (error: unknown) => error);

const CALLS = {
  'session.event': (sdk: HubSdk) => sdk.reportEvent('coop.stage_clear', { stage: 1 }, 'reward'),
  'tickets.earn': (sdk: HubSdk) => sdk.earnTickets(5, 'level_end', 'reward'),
} as const;

const CASES: [name: string, how: MockFailure, waits: boolean, text?: string][] = [
  ['no network', 'offline', true, NOT_ANSWERED],
  ['the answer was lost', 'lost_answer', true, NOT_ANSWERED],
  ['timeout', 'timeout', true, NOT_ANSWERED],
  ['maintenance', refusal('maintenance'), true, SENT_AGAIN],
  ['maintenance as HTTP 503', refusal('maintenance', 503), true, SENT_AGAIN],
  ['too soon after the start', refusal('too_soon'), true, SENT_AGAIN],
  ['too many calls', refusal('rate_limited'), true, SENT_AGAIN],
  ['a server failure', refusal('rpc_failed', 500), true, NOT_ANSWERED],
  ['the session is over', 'session_closed', true, SIGN_IN],
  ['replaced by a newer session', refusal('session_superseded'), true, SIGN_IN],
  ['the amount is over the rule', refusal('amount_over_rule'), false],
  ['the key was used for something else', refusal('idempotency_mismatch'), false],
  ['the daily cap is full', refusal('daily_ticket_cap'), false],
  ['a page of a server-only game', refusal('server_reason'), false],
];

for (const [rpc, send] of Object.entries(CALLS)) {
  const game = rpc === 'session.event' ? 'sproto-coop-battle' : 'hpos10i';
  for (const [name, how, waits, text] of CASES) {
    const at = `${rpc}: ${name}`;
    Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true });
    resetOutboxHandle();
    const hub = createMockHub();
    const page = hub.page(game, { hash: await hub.enter(game) });
    const sdk = createHubSdk(page.env);
    await sdk.init(game);
    hub.fail(rpc, how);
    const error = await caught(send(sdk));
    assert.equal(rewardWaits(error), waits, at);
    if (text) assert.equal(waitingText('Marina Anchor', error), text, at);

    const before = hub.calls(rpc).length;
    await createHubSdk(page.reload(await hub.enter(game)).env).init(game);
    const later = hub.calls(rpc).slice(before);
    assert.equal(later.length, waits ? 1 : 0, `${at}: sent again at the next visit`);
    if (waits) assert.equal(later[0]!.body.key, 'reward', at);
  }
}

/** A browser with an empty outbox, on a new hub. */
function fresh(options: MockHubOptions = {}): MockHub {
  Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true });
  resetOutboxHandle();
  return createMockHub(options);
}

async function visit(hub: MockHub, game: GameId, player?: string): Promise<{ sdk: HubSdk; init: InitResult }> {
  const sdk = createHubSdk(hub.page(game, { hash: await hub.enter(game, { player }) }).env);
  return { sdk, init: await sdk.init(game) };
}

/** 200 Tickets: all that one session of HPOS10I can pay. */
async function fill(sdk: HubSdk): Promise<void> {
  for (let i = 0; i < 10; i += 1) await sdk.earnTickets(20, 'level_end', `fill-${i}`);
}

// The session's Ticket cap is full (sign-in-import.md §3.4). A direct call is refused and nothing is kept, so the
// game's own record sends the key again. A row that waited is kept. Either way, or both at once, the key pays once.
for (const lost of [false, true]) {
  const hub = fresh();
  const tickets = (): number => hub.player().tickets.hpos10i ?? 0;
  const { sdk } = await visit(hub, 'hpos10i');
  await fill(sdk);
  assert.equal(tickets(), 200);
  if (lost) hub.fail('tickets.earn', 'offline');
  const error = await caught(sdk.earnTickets(15, 'level_end', 'over'));
  assert.deepEqual([(error as { code?: string }).code, rewardWaits(error)], lost ? [undefined, true] : ['session_ticket_cap', false]);

  const before = hub.calls('tickets.earn').length;
  const next = await visit(hub, 'hpos10i');
  const sentByTheSdk = hub.calls('tickets.earn').slice(before).map((call) => call.body.key);
  assert.deepEqual(sentByTheSdk, lost ? ['over'] : [], 'only the row that got no answer went out by itself');
  assert.equal(tickets(), lost ? 215 : 200);
  await next.sdk.earnTickets(15, 'level_end', 'over');
  await next.sdk.earnTickets(15, 'level_end', 'over');
  await visit(hub, 'hpos10i');
  assert.equal(tickets(), 215, 'the same key pays once');
}

// A row that waited and then met a full cap stays for the next session, also when the game sends the key as well.
{
  const hub = fresh();
  const tab = hub.page('hpos10i', { hash: await hub.enter('hpos10i') });
  const sdk = createHubSdk(tab.env);
  await sdk.init('hpos10i');
  hub.fail('tickets.earn', 'offline');
  await caught(sdk.earnTickets(15, 'level_end', 'over'));
  await fill(sdk);
  const again = createHubSdk(tab.reload().env);
  assert.equal((await again.init('hpos10i')).waiting, 1, 'refused at the cap, and kept');
  // The game's record sends it too. That call is answered, so the SDK's row goes. The record is what is left.
  const error = await caught(again.earnTickets(15, 'level_end', 'over'));
  assert.equal(rewardWaits(error), false);
  const next = await visit(hub, 'hpos10i');
  assert.deepEqual([next.init.waiting, hub.player().tickets.hpos10i], [undefined, 200]);
  await next.sdk.earnTickets(15, 'level_end', 'over');
  await visit(hub, 'hpos10i');
  assert.equal(hub.player().tickets.hpos10i, 215);
}

// What a waiting event gave is in `init().items` of the same page load, also when a cap refused its Tickets.
for (const player of ['player-1', 'player-2']) {
  const hub = fresh();
  const { sdk, init } = await visit(hub, 'nobu');
  assert.equal(init.items!.includes('pet_kennel_pup'), false);
  hub.fail('session.event', 'offline');
  assert.deepEqual(await reportGoal(sdk, init, 'nobu.kennel_complete'), []);
  const next = await visit(hub, 'nobu', player);
  assert.ok(hub.player().items.includes('pet_kennel_pup'), 'this page load delivered it');
  assert.equal(next.init.items!.filter((id) => id === 'pet_kennel_pup').length, player === 'player-1' ? 1 : 0, `${player} opens the game next`);
  if (player !== 'player-1') continue;
  const sent = hub.calls('session.event').length;
  assert.deepEqual(await reportGoal(next.sdk, next.init, 'nobu.kennel_complete'), []);
  assert.equal(hub.calls('session.event').length, sent, 'so the goal is not sent again');
}
{
  const others = Array.from({ length: 10 }, (_, i) => `boss-${i}`);
  const hub = fresh({ storyBosses: [{ game: 'sproto', boss: 'test_boss', itemId: 'pet_scrapjaw' }, ...others.map((boss) => ({ game: 'sproto' as const, boss }))] });
  const { sdk } = await visit(hub, 'sproto');
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('sproto.boss_defeated', { boss: 'test_boss', elapsed: 60 }, 'win'));
  for (const boss of others) await sdk.reportEvent('sproto.boss_defeated', { boss, elapsed: 60 }, boss);
  assert.equal(hub.player().tickets.sproto, 200);
  // The next player on this device delivers it, and does not get it.
  const theirs = await visit(hub, 'sproto', 'player-2');
  assert.ok(hub.player().items.includes('pet_scrapjaw'), 'the cap took the Tickets, not the item');
  assert.equal(theirs.init.items!.includes('pet_scrapjaw'), false);
}
{
  const others = Array.from({ length: 10 }, (_, i) => `boss-${i}`);
  const hub = fresh({ storyBosses: [{ game: 'sproto', boss: 'test_boss', itemId: 'pet_scrapjaw' }, ...others.map((boss) => ({ game: 'sproto' as const, boss }))] });
  const tab = hub.page('sproto', { hash: await hub.enter('sproto') });
  const sdk = createHubSdk(tab.env);
  await sdk.init('sproto');
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('sproto.boss_defeated', { boss: 'test_boss', elapsed: 60 }, 'win'));
  for (const boss of others) await sdk.reportEvent('sproto.boss_defeated', { boss, elapsed: 60 }, boss);
  // The same session, so its cap is still full.
  const init = await createHubSdk(tab.reload().env).init('sproto');
  assert.ok(init.items!.includes('pet_scrapjaw'));
}

// A Relic that waited brings its items with it.
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'cone'));
  const { init } = await visit(hub, 'nobu');
  assert.ok(init.relics.includes('cones_tip'));
  assert.deepEqual(init.items!.filter((id) => ['pet_nobu', 'duel_staff_nobu'].includes(id)).sort(), ['duel_staff_nobu', 'pet_nobu']);
  const reads = hub.calls('profile.get').length;
  await visit(hub, 'nobu');
  assert.equal(hub.calls('profile.get').length, reads + 1, 'read twice only when something was given');
}

// The hub goes away right after the delivery: `init` answers all the same, with the Relic, and the next one has the rest.
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'cone'));
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const { rpc } = page.env.client!;
  let delivered = false;
  page.env.client!.rpc = async (id, body, opts) => {
    if (delivered) throw new TypeError('Failed to fetch');
    delivered = id === 'session.event';
    return rpc(id, body, opts);
  };
  const init = await createHubSdk(page.env).init('nobu');
  assert.deepEqual([init.playerId, init.relics.includes('cones_tip'), init.items!.includes('pet_nobu')], [hub.player().id, true, false]);
}

/** NOBU's first boss waits on the device. The next page load delivers it, and `second` stands in for its second look at the profile. */
async function delivered(second: (hub: MockHub, read: () => Promise<unknown>, page: ReturnType<MockHub['page']>, sdk: () => HubSdk) => Promise<unknown>) {
  const hub = fresh();
  hub.player().give('hpos_speed_trail');
  const { sdk } = await visit(hub, 'nobu');
  await sdk.equipItem!({ target: 'nobu', slot: 'trail', itemId: 'hpos_speed_trail' });
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'cone'));
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const { rpc } = page.env.client!;
  let reads = 0;
  page.env.client!.rpc = (id, body, opts) => {
    if (id === 'profile.get' && (reads += 1) === 2) return second(hub, () => rpc(id, body, opts), page, () => next) as never;
    return rpc(id, body, opts);
  };
  const next: HubSdk = createHubSdk(page.env);
  const init = await next.init('nobu');
  assert.ok(reads >= 2);
  return { hub, sdk: next, init };
}
// The player signs out before that second look: the page has no session, and says so.
{
  const { hub, sdk, init } = await delivered(async (it, read) => {
    await it.plaza().rpc('account.sign_out');
    return read();
  });
  assert.notEqual(init.playerId, hub.player().id);
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false, atLoad: true });
  await sdk.writeSave!({ level: 9 });
  assert.equal(hub.calls('save.put').length, 0);
}
// Another player signs in on the page meanwhile: the answer is about the one before, and changes nothing.
{
  const { hub, sdk, init } = await delivered(async (it, read, page, now) => {
    const answer = { ...((await read()) as object), account: { name: 'the player before', guest: false, matureOk: true } };
    page.env.writeHash!(await it.enter('nobu', { player: 'player-2' }));
    await now().redeemTicket!({ game: 'nobu' });
    return answer;
  });
  await sdk.writeSave!({ level: 2 });
  assert.deepEqual([hub.player('player-1').save('nobu').data, hub.player('player-2').save('nobu').data], [null, { level: 2 }]);
  assert.notEqual(init.account?.name, 'the player before');
}
// The hub could not read the lists this time: it answers with empty ones, and what the first look said stays.
{
  const { init } = await delivered(async (_hub, read) => ({ ...((await read()) as object), items: [], gates: [], worn: undefined }));
  assert.ok(init.relics.includes('cones_tip'));
  assert.ok(init.items!.length > 0 && init.gates!.length > 0);
  assert.deepEqual(init.worn, { trail: 'hpos_speed_trail' });
}
// A full cap refuses the Tickets, and the refusal says that the Relic was given all the same.
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'cone'));
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const { rpc } = page.env.client!;
  page.env.client!.rpc = async (id, body, opts) => {
    if (id !== 'session.event') return rpc(id, body, opts);
    await rpc(id, body, opts);
    throw new HubSdkError('session_ticket_cap', 'session_ticket_cap', undefined, 0, undefined, 0, { relic_granted: true });
  };
  assert.ok((await createHubSdk(page.env).init('nobu')).relics.includes('cones_tip'));
}
// What another player's row gave is no reason to ask again, and a hub that stopped answering is not asked again.
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'cone'));
  await visit(hub, 'nobu', 'player-2');
  assert.ok(hub.player().relics.includes('cones_tip'));
  assert.equal(hub.calls('profile.get').length, 2);
}
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  for (const boss of ['cone', 'wall']) {
    hub.fail('session.event', 'offline');
    await caught(sdk.reportEvent('nobu.boss_defeated', { boss }, boss));
  }
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const { rpc } = page.env.client!;
  let sent = 0;
  page.env.client!.rpc = async (id, body, opts) => {
    if (id === 'session.event' && (sent += 1) === 2) throw new HubSdkError('timeout', 'No answer');
    return rpc(id, body, opts);
  };
  const before = hub.calls('profile.get').length;
  await createHubSdk(page.env).init('nobu');
  assert.deepEqual([sent, hub.calls('profile.get').length - before], [2, 1]);
}

// `init().newItems`: what a waiting event has given and no page has heard of yet. In `items` it looks like an old item.
for (const how of ['offline', 'lost_answer'] as const) {
  const hub = fresh();
  const { sdk, init } = await visit(hub, 'nobu');
  assert.equal('newItems' in init, false, 'nothing waited');
  hub.fail('session.event', how);
  assert.deepEqual(await reportGoal(sdk, init, 'nobu.kennel_complete'), []);
  assert.equal(hub.player().items.includes('pet_kennel_pup'), how === 'lost_answer', 'with a lost answer the first look has the item already');
  const next = await visit(hub, 'nobu');
  assert.deepEqual([next.init.newItems, next.init.items!.includes('pet_kennel_pup')], [['pet_kennel_pup'], true], how);
  const later = await visit(hub, 'nobu');
  assert.deepEqual(['newItems' in later.init, later.init.items!.includes('pet_kennel_pup')], [false, true], `${how}: news once`);
}
// The item was owned before: the event brings nothing new.
{
  const hub = fresh();
  const { sdk, init } = await visit(hub, 'nobu');
  hub.player().give('pet_kennel_pup');
  hub.fail('session.event', 'offline');
  await reportGoal(sdk, init, 'nobu.kennel_complete');
  const next = await visit(hub, 'nobu');
  assert.deepEqual(['newItems' in next.init, next.init.items!.includes('pet_kennel_pup')], [false, true]);
}
// Another player signs in while the rows are still going out. The pet is news for the one before, and theirs is an old one.
{
  const hub = fresh();
  const { sdk, init } = await visit(hub, 'nobu');
  hub.fail('session.event', 'offline');
  await reportGoal(sdk, init, 'nobu.kennel_complete');
  hub.fail('tickets.earn', 'offline');
  await caught(sdk.earnTickets(5, 'level_end', 'second'));
  hub.player('player-2').give('pet_kennel_pup');
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const next = createHubSdk(page.env);
  const { rpc } = page.env.client!;
  let switched = false;
  page.env.client!.rpc = async (id, body, opts) => {
    if (id === 'tickets.earn' && !switched) {
      switched = true;
      page.env.writeHash!(await hub.enter('nobu', { player: 'player-2' }));
      await next.redeemTicket!({ game: 'nobu' });
    }
    return rpc(id, body, opts);
  };
  const theirs = await next.init('nobu');
  assert.deepEqual([switched, hub.player('player-1').items.includes('pet_kennel_pup')], [true, true]);
  assert.deepEqual([theirs.playerId, theirs.items!.includes('pet_kennel_pup'), 'newItems' in theirs], [hub.player('player-2').id, true, false]);
}
// A Relic that waited: its items are new. The Relic itself is in `relics`, as always.
assert.deepEqual((await delivered(async (_hub, read) => read())).init.newItems?.sort(), ['duel_staff_nobu', 'hpos_skin_nobu', 'pb_summon_nobu', 'pet_nobu']);
// The answer to the event names the item. That is enough when one of the two looks failed or had no items.
const LOOKS = ['the first look is empty', 'the first look fails', 'the second look is empty', 'the second look fails', 'both looks fail', 'the next row gets no answer'] as const;
for (const how of LOOKS) {
  const hub = fresh();
  const { sdk, init } = await visit(hub, 'nobu');
  hub.player().give('hpos_speed_trail');
  hub.fail('session.event', 'offline');
  await reportGoal(sdk, init, 'nobu.kennel_complete');
  hub.fail('tickets.earn', 'offline');
  await caught(sdk.earnTickets(5, 'level_end', 'second'));
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const { rpc } = page.env.client!;
  const looks = how.startsWith('the first') ? [1] : how.startsWith('the second') ? [2] : how === 'both looks fail' ? [1, 2] : [];
  let reads = 0;
  page.env.client!.rpc = async (id, body, opts) => {
    if (id === 'tickets.earn' && how === 'the next row gets no answer') throw new HubSdkError('timeout', 'No answer');
    if (id !== 'profile.get' || !looks.includes(reads += 1)) return rpc(id, body, opts);
    if (!how.endsWith('empty')) throw new TypeError('Failed to fetch');
    return { ...((await rpc(id, body, opts)) as object), items: [] } as never;
  };
  const nextSdk = createHubSdk(page.env);
  const next = await nextSdk.init('nobu');
  assert.deepEqual(next.newItems, ['pet_kennel_pup'], how);
  // Without any look nobody knows what this account has, and a list of one item would say that it has nothing else.
  if (how === 'both looks fail') assert.equal('items' in next, false);
  else assert.deepEqual(['pet_kennel_pup', 'hpos_speed_trail'].map((id) => next.items!.filter((item) => item === id).length), [1, 1], `${how}: in the list, once`);
  const lines: string[] = [];
  await announceEarned(nextSdk, next, ({ def }) => lines.push(def.id), next.newItems ?? []);
  assert.deepEqual(lines, ['pet_kennel_pup'], how);
}
// A look that has items is right about them: what the hub has taken back since is not told. An answer that names no
// item tells nothing without the first look, because every other item would seem new.
{
  const hub = fresh();
  const { sdk, init } = await visit(hub, 'nobu');
  hub.fail('session.event', 'lost_answer');
  await reportGoal(sdk, init, 'nobu.kennel_complete');
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const { rpc } = page.env.client!;
  page.env.client!.rpc = async (id, body, opts) => {
    const answer = (await rpc(id, body, opts)) as { items?: string[] };
    return (id === 'profile.get' ? { ...answer, items: answer.items!.filter((item) => item !== 'pet_kennel_pup') } : answer) as never;
  };
  const next = await createHubSdk(page.env).init('nobu');
  assert.deepEqual(['newItems' in next, next.items!.includes('pet_kennel_pup')], [false, false]);
}
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  hub.fail('session.event', 'offline');
  await caught(sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'cone'));
  hub.fail('profile.get', 'offline');
  const { init } = await visit(hub, 'nobu');
  assert.deepEqual([init.relics.includes('cones_tip'), init.items!.includes('pet_nobu'), 'newItems' in init], [true, true, false]);
}

// Data that is not JSON is never stored, so nothing waits.
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  for (const data of [loop, { score: 10n }]) {
    const error = await caught(sdk.reportEvent('nobu.boss_defeated', data, 'bad'));
    assert.deepEqual([(error as HubSdkError).code, rewardWaits(error)], ['bad_event', false]);
  }
  assert.deepEqual([hub.calls('session.event').length, (await visit(hub, 'nobu')).init.waiting], [0, undefined]);
}

// After the end of the session was noticed, a reward is not even tried, and still waits. A purchase does not.
{
  const hub = createMockHub();
  const sdk = createHubSdk(hub.page('hpos10i', { hash: await hub.enter('hpos10i') }).env);
  await sdk.init('hpos10i');
  await hub.enter('hpos10i');
  await caught(sdk.earnTickets(5, 'level_end', 'first'));
  const reward = await caught(sdk.earnTickets(5, 'level_end', 'second'));
  const purchase = await caught(sdk.exchange(1, 'third'));
  assert.deepEqual([rewardWaits(reward), rewardWaits(purchase)], [true, false]);
  assert.deepEqual([(reward as HubSdkError).details!.queued, (purchase as HubSdkError).details!.queued], [true, false]);
}

// A purchase without an answer is not decided: the next `init` sends it. One that is refused has taken nothing.
{
  const hub = fresh();
  const { sdk } = await visit(hub, 'nobu');
  for (let i = 0; i < 5; i += 1) await sdk.earnTickets(20, 'level_end', `e${i}`);
  hub.network('offline');
  const lost = await caught(sdk.exchange(10, 'x1'));
  hub.network('up');
  const refused = await caught(sdk.exchange(100_000, 'x2'));
  assert.deepEqual([rewardWaits(lost), rewardWaits(refused), hub.player().tickets.nobu], [true, false, 100]);
  await visit(hub, 'nobu');
  assert.deepEqual([hub.player().tickets.nobu, hub.player().verse], [90, 1]);
}

// Without `queued` the rule of the outbox decides: a session that is over is no final refusal.
assert.equal(rewardWaits(new HubSdkError('session_closed', 'over')), true);
assert.equal(rewardWaits(new HubSdkError('session_closed', 'over', undefined, undefined, undefined, undefined, { queued: false })), false);
// What the SDK itself refuses was never stored.
{
  const hub = createMockHub();
  const sdk = createHubSdk(hub.page('hpos10i', { hash: await hub.enter('hpos10i') }).env);
  await sdk.init('hpos10i');
  for (const work of [sdk.earnTickets(0, 'level_end', 'k'), sdk.earnTickets(5, 'level_end', ''), sdk.reportEvent('x', [] as never, 'k')]) {
    assert.equal(rewardWaits(await caught(work)), false);
  }
}

console.warn = realWarn;
console.log('hub-sdk waiting reward tests ok');
