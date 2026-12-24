// 0.17.0: items, what is worn, and the goals that games report, through the real SDK on the mock hub.
// The single RPC answers are in contract/items.json; here is what needs a page, two tabs or a second visit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { IDBFactory } from 'fake-indexeddb';
import { ITEM_TEXT, announceEarned, earnedText, equipText, readLook, reportGoal, usableHere, type GoalEvent, type ItemDef, type OwnedItem } from '../src/entry/inventory';
import { createMockHub, type MockHub, type MockHubOptions } from '../src/entry/mock';
import { HUB_FEATURES, type HubFeature } from '../src/features';
import { HubSdkError, createHubSdk, type GameId, type HubSdk, type InitResult, type NakamaClient, type Worn } from '../src/index';
import { GOALS, createInventoryClient, type Inventory } from '../src/inventory';
import { resetOutboxHandle } from '../src/live';
import { itemsArea } from '../src/mock/items';
import { CATALOG, CATALOG_VERSION, FROM_RELIC, ITEM_RULES, STARTERS, TARGET_NAMES } from '../src/mock/items.gen';
import type { MockHubCore } from '../src/mock/types';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const DAY = 86_400_000;
const PB: GameId = 'peoples-bitcoin';
const isCode = (code: string) => (error: unknown) => error instanceof HubSdkError && error.code === code;
const GOAL_GAMES: Record<GoalEvent, GameId> = {
  'hpos10i.emeralds_complete': 'hpos10i',
  'nobu.kennel_complete': 'nobu',
  'sproto.gauntlet_complete': 'sproto',
  'openworld.boss_defeated': 'sproto-open-world',
  'arcade.campaign_complete': 'sproto-arcade',
};
const goals = Object.keys(GOAL_GAMES) as GoalEvent[];

/** A hub with a standing clock, and a browser whose outbox is empty. */
function newHub(options: MockHubOptions = {}): MockHub {
  (globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory();
  resetOutboxHandle();
  return createMockHub({ now: () => NOW, ...options });
}

interface Visit {
  sdk: HubSdk;
  init: InitResult;
}

/** The player goes from the plaza into a game, in a new tab. */
async function enter(hub: MockHub, game: GameId): Promise<Visit> {
  const sdk = createHubSdk(hub.page(game, { hash: await hub.enter(game) }).env);
  return { sdk, init: await sdk.init(game) };
}

const events = (hub: MockHub) => hub.calls('session.event').map((call) => call.body);

/** The mock's inside, for a state that no browser call can reach. */
function insideOf(hub: MockHub): MockHubCore {
  let core: MockHubCore | undefined;
  itemsArea.onAdvance = (given) => {
    core = given;
  };
  hub.advance(0);
  delete itemsArea.onAdvance;
  return core!;
}

async function eachGoalGivesItsItemOnce(): Promise<void> {
  const hub = newHub();
  assert.deepEqual(Object.keys(GOALS).sort(), [...goals].sort());
  for (const goal of goals) {
    const { data, itemId } = GOALS[goal];
    const rule = ITEM_RULES.find((row) => row.event === goal)!;
    assert.deepEqual([rule.game, rule.match, rule.itemId, rule.trust], [GOAL_GAMES[goal], data, itemId, 'reported'], 'the SDK sends what the rule asks for');

    const { sdk, init } = await enter(hub, GOAL_GAMES[goal]);
    const before = events(hub).length;
    assert.deepEqual(await reportGoal(sdk, init, goal), [itemId]);
    assert.deepEqual(await reportGoal(sdk, init, goal), [], 'one send per page load');
    const sent = events(hub).slice(before);
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0]!.eventId, sent[0]!.data], [goal, data]);
    assert.match(String(sent[0]!.key), new RegExp(`^goal:${goal.replace('.', '\\.')}:[0-9a-f-]{36}$`));
    assert.ok(String(sent[0]!.key).length <= 80);

    const next = await enter(hub, GOAL_GAMES[goal]);
    assert.ok(next.init.items!.includes(itemId));
    assert.deepEqual(await reportGoal(next.sdk, next.init, goal), []);
    assert.equal(events(hub).length, before + 1, 'the next visit has the item, so it sends nothing');
  }
}

/** Two calls at the same moment, as from a finished level and a save that was just read. */
async function twoCallsSendOnce(): Promise<void> {
  const hub = newHub();
  const { sdk, init } = await enter(hub, 'nobu');
  const got = await Promise.all([reportGoal(sdk, init, 'nobu.kennel_complete'), reportGoal(sdk, init, 'nobu.kennel_complete')]);
  assert.deepEqual(got, [['pet_kennel_pup'], []], 'one of them has the news to show');
  assert.equal(events(hub).length, 1);
}

/** Finished before this release: the first visit after the hub's update brings the item. */
async function finishedLongAgo(): Promise<void> {
  const features: HubFeature[] = [];
  const hub = newHub({ features });
  const old = await enter(hub, 'hpos10i');
  assert.deepEqual([old.init.features, old.init.worn, old.sdk.supports!('items.v1')], [undefined, undefined, false]);
  assert.deepEqual(await reportGoal(old.sdk, old.init, 'hpos10i.emeralds_complete'), [], 'an older hub takes the event and gives nothing');
  assert.deepEqual(await reportGoal(old.sdk, old.init, 'hpos10i.emeralds_complete'), []);
  assert.equal(events(hub).length, 1);
  await assert.rejects(old.sdk.getInventory!(), isCode('unsupported'));
  await assert.rejects(old.sdk.equipItem!({ target: 'hpos10i', slot: 'pet', itemId: null }), isCode('unsupported'));

  features.push(...HUB_FEATURES);
  const visit = await enter(hub, 'hpos10i');
  assert.deepEqual(await reportGoal(visit.sdk, visit.init, 'hpos10i.emeralds_complete'), ['hpos_speed_trail']);
  const [first, second] = events(hub).map((body) => body.key);
  assert.notEqual(first, second, "a new key: the old key's answer would be the old one");
}

/** Today's rules are older than the feature list: they grant whatever it says. The new goals wait for `rewards.v1`. */
async function featuresOff(): Promise<void> {
  for (const features of [[], ['items.v1']] as HubFeature[][]) {
    const hub = newHub({ features });
    const { sdk, init } = await enter(hub, 'hpos10i');
    assert.deepEqual((await sdk.reportEvent('hpos10i.level_complete', { zone: 'z2_wizard_academy', act: 2 }, 'k1')).granted_items, ['pet_spiral_sproto']);
    assert.deepEqual(await reportGoal(sdk, init, 'hpos10i.emeralds_complete'), []);
    assert.equal(hub.player().items.includes('hpos_speed_trail'), false);
  }
}

async function lostAnswers(): Promise<void> {
  for (const how of ['lost_answer', 'timeout', 'offline'] as const) {
    const hub = newHub();
    const { sdk, init } = await enter(hub, 'sproto-arcade');
    hub.fail('session.event', how);
    assert.deepEqual(await reportGoal(sdk, init, 'arcade.campaign_complete'), [], how);
    assert.deepEqual(await reportGoal(sdk, init, 'arcade.campaign_complete'), ['arc_the_remote'], `${how}: sent again, and the news is not lost`);
    assert.deepEqual(await reportGoal(sdk, init, 'arcade.campaign_complete'), []);
    const [first, second, ...more] = events(hub);
    assert.deepEqual([first, more], [second, []], `${how}: the same key and data`);
    assert.equal(hub.player().items.filter((id) => id === 'arc_the_remote').length, 1);
  }

  // Never sent again on that page: the next visit delivers the queued row, under its key.
  const hub = newHub();
  const lost = await enter(hub, 'nobu');
  hub.fail('session.event', 'offline');
  assert.deepEqual(await reportGoal(lost.sdk, lost.init, 'nobu.kennel_complete'), []);
  assert.equal(hub.player().items.includes('pet_kennel_pup'), false);
  await enter(hub, 'nobu');
  assert.ok(hub.player().items.includes('pet_kennel_pup'));
  assert.equal(new Set(events(hub).map((body) => body.key)).size, 1);

  // The login ended in the middle of the visit: the next visit still brings the item.
  const signedOut = newHub();
  const gone = await enter(signedOut, 'nobu');
  insideOf(signedOut).revokeTokens(signedOut.player().id);
  assert.deepEqual(await reportGoal(gone.sdk, gone.init, 'nobu.kennel_complete'), []);
  assert.equal(signedOut.player().items.includes('pet_kennel_pup'), false);
  const back = await enter(signedOut, 'nobu');
  await reportGoal(back.sdk, back.init, 'nobu.kennel_complete');
  assert.ok(signedOut.player().items.includes('pet_kennel_pup'));

  // An answer that refuses is an answer.
  const refusing = newHub();
  const closed = await enter(refusing, 'nobu');
  refusing.fail('session.event', 'session_closed');
  assert.deepEqual(await reportGoal(closed.sdk, closed.init, 'nobu.kennel_complete'), []);
  assert.deepEqual(await reportGoal(closed.sdk, closed.init, 'nobu.kennel_complete'), []);
  assert.equal(events(refusing).length, 1);
}

async function goalNeverThrows(): Promise<void> {
  const hub = newHub();
  const alone = createHubSdk(hub.page('nobu').env);
  const init = await alone.init('nobu');
  assert.deepEqual(await reportGoal(alone, init, 'nobu.kennel_complete'), []);
  assert.equal(events(hub).length, 0, 'nothing is sent without a session');
  assert.deepEqual((await alone.getInventory!()).items, []);
  assert.equal((await alone.equipItem!({ target: 'nobu', slot: 'trail', itemId: null })).reason, 'no_session');

  const double = (reportEvent: () => unknown) => ({ reportEvent }) as unknown as HubSdk;
  const at = { playerId: 'p', items: [] };
  const thrown = double(() => {
    throw new Error('broken');
  });
  assert.deepEqual(await reportGoal(thrown, at, 'nobu.kennel_complete'), []);
  assert.deepEqual(await reportGoal(double(async () => ({})), at, 'nobu.kennel_complete'), [], 'an answer with no items in it');
  assert.deepEqual(await reportGoal(double(async () => undefined), at, 'nobu.kennel_complete'), []);
  assert.deepEqual(await reportGoal(double(async () => ({ granted_items: [7, '', 'a_pet'] })), at, 'nobu.kennel_complete'), ['a_pet']);
  assert.deepEqual(await reportGoal(thrown, undefined as unknown as InitResult, 'nobu.kennel_complete'), []);
  assert.deepEqual(await reportGoal(undefined as unknown as HubSdk, at, 'nobu.kennel_complete'), []);
  for (const name of ['nobu.no_such_goal', 'toString']) assert.deepEqual(await reportGoal(thrown, at, name as GoalEvent), []);

  // A Ticket cap refuses the event, and its item is in the refusal. That is an answer: it is not sent again.
  let sent = 0;
  const capped = double(async () => {
    sent += 1;
    throw new HubSdkError('daily_ticket_cap', 'daily_ticket_cap', undefined, 0, undefined, 0, { granted_items: ['pet_kennel_pup'] });
  });
  assert.deepEqual(await reportGoal(capped, at, 'nobu.kennel_complete'), ['pet_kennel_pup']);
  assert.deepEqual(await reportGoal(capped, at, 'nobu.kennel_complete'), []);
  assert.equal(sent, 1);
}

/** The boss the mock leaves out, so the tests name it. */
const PRESIDENT = { game: 'sproto', boss: 'obama', itemId: 'pet_presidential_sproto' } as const;

/** Duel's second boss pays 20 Tickets and gives a pet. At the cap the Tickets are refused and the pet stays. */
async function ticketCapKeepsTheItem(): Promise<void> {
  const hub = newHub({ storyBosses: [PRESIDENT] });
  const { sdk } = await enter(hub, 'sproto');
  insideOf(hub).openSession(hub.player().id)!.credited = 200;
  const win = () => sdk.reportEvent('sproto.boss_defeated', { boss: 'obama', elapsed: 60 }, 'win-1');
  const refusal = (error: unknown) => {
    assert.ok(error instanceof HubSdkError);
    assert.deepEqual([error.code, error.sessionCapLeft, error.details?.granted_items], ['session_ticket_cap', 0, ['pet_presidential_sproto']]);
    return true;
  };
  await assert.rejects(win(), refusal);
  await assert.rejects(win(), refusal, 'the same key gives the same refusal, the item included');
  assert.ok(hub.player().items.includes('pet_presidential_sproto'));
  assert.equal(hub.player().tickets.sproto ?? 0, 0);

  const next = await enter(hub, 'sproto');
  assert.ok(next.init.items!.includes('pet_presidential_sproto'));
  assert.deepEqual(await next.sdk.reportEvent('sproto.boss_defeated', { boss: 'sahil', elapsed: 60 }, 'win-2'), { tickets: 20, granted_items: [] });
  const again = await next.sdk.reportEvent('sproto.boss_defeated', { boss: 'sahil', elapsed: 60 }, 'win-3');
  assert.equal(again.tickets ?? 0, 0, 'a boss pays once a day');
}

/** Today's hub stops at the cap: the Relic is granted, the item is lost, and the answer has no `granted_items`. */
async function ticketCapBefore017(): Promise<void> {
  const hub = newHub({ features: [], storyBosses: [PRESIDENT] });
  const { sdk } = await enter(hub, 'sproto');
  const session = insideOf(hub).openSession(hub.player().id)!;
  session.credited = 200;
  const win = (boss: string, key: string) => sdk.reportEvent('sproto.boss_defeated', { boss, elapsed: 60 }, key);
  const refusal = (relic_granted: boolean) => ({ code: 'session_ticket_cap', details: { capLeft: 0, sessionCapLeft: 0, relic_granted, tickets: 0 } });
  await assert.rejects(win('obama', 'win-1'), refusal(false));
  await assert.rejects(win('tinubu', 'win-2'), refusal(true));
  session.credited = 0;
  await assert.rejects(win('obama', 'win-1'), refusal(false), 'the refusal is stored under the key');
  assert.ok(hub.player().relics.includes('tinubu_crown'));
  assert.ok(!hub.player().items.includes('pet_presidential_sproto'));
  // The boss has not paid, so a new win pays, and gives the item.
  assert.deepEqual(await win('obama', 'win-3'), { tickets: 20, granted_items: ['pet_presidential_sproto'] });
}

/** Twelve reported items a day, for one account in all games. */
async function reportedCap(): Promise<void> {
  const hub = newHub();
  const extra = ['pet_speed_sproto', 'pet_baby_sproto', 'pet_coom_sproto', 'pet_hopium_sproto'];
  const at = ITEM_RULES.length;
  ITEM_RULES.push(...extra.map((itemId, n) => ({ game: 'nobu' as const, event: 'test.goal', match: { n }, itemId, trust: 'reported' as const })));
  try {
    const browser = ITEM_RULES.slice(0, at).filter((rule) => rule.trust === 'reported' && rule.game !== PB && !rule.held);
    assert.equal(browser.length, 9);
    for (const [i, rule] of browser.entries()) {
      const { sdk } = await enter(hub, rule.game);
      // Duel's page sends the length of the fight too, and the hub refuses a boss win without it.
      const data = { ...rule.match, elapsed: 60 };
      assert.deepEqual((await sdk.reportEvent(rule.event, data, `item-${i}`)).granted_items, [rule.itemId]);
      assert.deepEqual((await sdk.reportEvent(rule.event, data, `again-${i}`)).granted_items, [], 'an owned item does not use up the cap');
    }
    const { sdk } = await enter(hub, 'nobu');
    const test = async (on: HubSdk, n: number, key: string) => (await on.reportEvent('test.goal', { n }, key)).granted_items;
    assert.deepEqual(await test(sdk, 0, 'n0'), [extra[0]]);
    assert.deepEqual(await test(sdk, 1, 'n1'), [extra[1]]);
    assert.deepEqual(await test(sdk, 2, 'n2'), [extra[2]], 'the twelfth');
    assert.deepEqual(await test(sdk, 3, 'n3'), []);
    hub.advance(DAY);
    const tomorrow = await enter(hub, 'nobu');
    assert.deepEqual(await test(tomorrow.sdk, 3, 'n4'), [extra[3]]);
  } finally {
    ITEM_RULES.splice(at);
  }
  // The real rules never reach the cap: a rule that makes it 13 needs a higher cap first.
  const reachable = ITEM_RULES.filter((rule) => rule.trust === 'reported' && !rule.held && !rule.requires);
  assert.ok(new Set([PRESIDENT.itemId, ...reachable.map((rule) => rule.itemId)]).size <= 12);
}

/** An empty inventory that says the hub's time. */
const emptyAnswer = (serverTime: number) => {
  const worn: Worn = { hub: { target: 'hub', slots: {}, seq: 0, updatedAt: 0 }, game: null };
  return { ok: true, v: 1, catalogVersion: 'a', catalog: [], items: [], worn, shown: {}, serverTime };
};

/** A game that changes two slots at once. The hub keeps one `seq` per row, so they must arrive in order. */
async function equipTwoSlotsAtOnce(): Promise<void> {
  const sent: { slot: string; seq: number; answer: (error?: Error) => void }[] = [];
  const client = createInventoryClient({
    now: () => 5_000,
    call: <T>(id: string, body: object) => new Promise<T>((resolve, reject) => {
      if (id === 'inventory.get') {
        resolve(emptyAnswer(5_000) as T);
        return;
      }
      const { slot, seq, itemId } = body as { slot: string; seq: number; itemId: string };
      sent.push({ slot, seq, answer: (error) => (error ? reject(error) : resolve({ ok: true, v: 1, target: 'nobu', slots: { [slot]: itemId }, seq, updatedAt: 0 } as T)) });
    }),
  });
  const turn = () => new Promise((done) => { setTimeout(done, 0); });
  const all = Promise.allSettled(['trail', 'raft', 'title'].map((slot) => client.equip({ target: 'nobu', slot, itemId: `for_${slot}` })));
  await turn();
  assert.deepEqual(sent.map(({ slot }) => slot), ['trail'], 'one at a time');
  sent[0]!.answer();
  await turn();
  sent[1]!.answer(new Error('offline'));
  await turn();
  sent[2]!.answer();
  const done = await all;
  assert.deepEqual(sent.map(({ slot, seq }) => [slot, seq]), [['trail', 5_000], ['raft', 5_001], ['title', 5_002]]);
  assert.deepEqual(done.map(({ status }) => status), ['fulfilled', 'rejected', 'fulfilled'], 'one that fails does not stop the next');
}

/** One session open in two tabs: one change wins, the other tab gets the stored row and can try again. */
async function equipFromTwoTabs(): Promise<void> {
  const hub = newHub();
  for (const id of ['hpos_speed_trail', 'racer_racing_stripes', 'marina_anchor']) hub.player().give(id);
  const page = hub.page('nobu', { hash: await hub.enter('nobu') });
  const a = createHubSdk(page.env);
  await a.init('nobu');
  const b = createHubSdk(page.reload().env);
  await b.init('nobu');
  assert.equal(b.getSession!()?.playerId, hub.player().id, 'the copied tab has the same session');
  await b.getInventory!();

  const first = await a.equipItem!({ target: 'nobu', slot: 'raft', itemId: 'racer_racing_stripes' });
  assert.deepEqual([first.ok, first.slots], [true, { raft: 'racer_racing_stripes' }]);
  const late = await b.equipItem!({ target: 'nobu', slot: 'raft', itemId: 'marina_anchor' });
  assert.deepEqual([late.ok, late.reason, late.slots, late.seq], [false, 'stale_seq', { raft: 'racer_racing_stripes' }, first.seq]);
  // `seq` is the whole row's: a change to another slot is refused too when it comes late.
  assert.equal((await a.equipItem!({ target: 'nobu', slot: 'trail', itemId: null })).ok, true);
  assert.equal((await b.equipItem!({ target: 'nobu', slot: 'raft', itemId: 'marina_anchor' })).reason, 'stale_seq');
  const retry = await b.equipItem!({ target: 'nobu', slot: 'raft', itemId: 'marina_anchor' });
  assert.deepEqual([retry.ok, retry.slots], [true, { raft: 'marina_anchor', trail: null }]);

  // A lost answer: the change was made, and the player presses again.
  hub.fail('loadout.equip', 'lost_answer');
  await assert.rejects(b.equipItem!({ target: 'nobu', slot: 'trail', itemId: 'hpos_speed_trail' }));
  const pressed = await b.equipItem!({ target: 'nobu', slot: 'trail', itemId: 'hpos_speed_trail' });
  assert.deepEqual([pressed.ok, pressed.slots], [true, { raft: 'marina_anchor', trail: 'hpos_speed_trail' }]);

  const denied = await b.equipItem!({ target: 'nobu', slot: 'trail', itemId: 'pb_gavel' });
  assert.deepEqual([denied.ok, denied.reason, denied.slots], [false, 'bad_slot', pressed.slots]);
  assert.deepEqual((await b.getInventory!()).worn.game!.slots, pressed.slots);
  const next = await enter(hub, 'nobu');
  assert.deepEqual(next.init.worn, pressed.slots, 'the next visit draws it from init, with no extra call');
}

async function catalogOncePerVersion(): Promise<void> {
  const hub = newHub();
  const { sdk } = await enter(hub, 'nobu');
  const first = await sdk.getInventory!();
  const second = await sdk.getInventory!();
  await sdk.init('nobu');
  await sdk.getInventory!();
  assert.deepEqual(hub.calls('inventory.get').map((call) => call.body), [{ v: 1 }, { v: 1, catalogVersion: CATALOG_VERSION }, { v: 1, catalogVersion: CATALOG_VERSION }]);
  assert.equal(second.defs, first.defs);
  assert.equal(first.defs.size, CATALOG.length);
  assert.equal(first.defs.get('pb_gavel')!.howTo, 'Finish the quest The Way Out in the 18+ game.');

  // A hub release while the page is open: the new catalog comes once.
  let version = 'a';
  let silent = false;
  const asked: unknown[] = [];
  const client = createInventoryClient({
    now: () => NOW,
    async call<T>(_id: string, body: object) {
      asked.push((body as { catalogVersion?: string }).catalogVersion);
      const known = (body as { catalogVersion?: string }).catalogVersion;
      const row = { target: 'hub', slots: {}, seq: 0, updatedAt: 0 };
      const catalog = known === version || (silent && known) ? undefined : [{ id: `item_${version}` }];
      return { ok: true, v: 1, catalogVersion: version, catalog, items: [], worn: { hub: row, game: null }, shown: {}, serverTime: NOW } as T;
    },
  });
  await client.get();
  version = 'b';
  assert.deepEqual([...(await client.get()).defs.keys()], ['item_b']);
  await client.get();
  assert.deepEqual(asked, [undefined, 'a', 'b']);
  // An answer for a version this page does not hold, with no catalog in it.
  version = 'c';
  silent = true;
  const got = await client.get();
  assert.deepEqual([got.catalogVersion, [...got.defs.keys()]], ['c', ['item_c']]);
  assert.deepEqual(asked.slice(3), ['b', undefined]);
}

/** The hub refuses a `seq` more than a day ahead of its clock, and an old one. This page's clock can be wrong either way. */
async function wrongClock(): Promise<void> {
  const hub = newHub();
  hub.player().give('racer_racing_stripes');
  const plaza = hub.plaza();
  /** Each call named in `fail` gets no answer, once. */
  const page = (off: number, ...fail: string[]) => {
    let clock = NOW + off;
    const sent: string[] = [];
    const client = createInventoryClient({
      now: () => clock,
      async call<T>(id: string, body: object): Promise<T> {
        sent.push(id);
        if (!fail.includes(id)) return plaza.rpc<T>(id, body);
        fail.splice(fail.indexOf(id), 1);
        throw new HubSdkError('timeout', 'no answer');
      },
    });
    return { client, sent, jump: (ms: number) => { clock += ms; }, wear: (itemId: string | null) => client.equip({ target: 'nobu', slot: 'raft', itemId }) };
  };
  for (const days of [3, -3]) {
    const { sent, wear } = page(days * DAY);
    const first = await wear('racer_racing_stripes');
    assert.deepEqual([first.ok, first.slots], [true, { raft: 'racer_racing_stripes' }], `${days} days off, and nothing was read before`);
    assert.equal((await wear(null)).ok, true);
    assert.deepEqual(sent, ['inventory.get', 'loadout.equip', 'loadout.equip'], 'the time is asked for once');
  }

  // The clock jumps ahead after the read. One change is refused; the next one works, without a reload.
  const jumping = page(0);
  await jumping.client.get();
  jumping.jump(3 * DAY);
  await assert.rejects(jumping.wear('racer_racing_stripes'), isCode('bad_json'));
  assert.equal((await jumping.wear('racer_racing_stripes')).ok, true);

  // Without the hub's time, this page's clock has to do. The next change asks again.
  const silent = page(DAY / 2, 'inventory.get');
  assert.equal((await silent.wear(null)).ok, true);
  assert.equal((await silent.wear('racer_racing_stripes')).ok, true);
  assert.deepEqual(silent.sent, ['inventory.get', 'loadout.equip', 'inventory.get', 'loadout.equip']);

  // Offline at first, with a clock that is days ahead: the time of that try is not kept.
  const offline = page(3 * DAY, 'inventory.get', 'loadout.equip');
  await assert.rejects(offline.wear(null), isCode('timeout'));
  assert.equal((await offline.wear('racer_racing_stripes')).ok, true);
}

/** What one account did never reaches the next one on the same page, and a lost answer uses its `seq` up. */
async function changesOfOneAccount(): Promise<void> {
  let timed = false;
  const calls: { itemId: string | null; seq: number }[] = [];
  const answers: ((answer: object | Error) => void)[] = [];
  const client = createInventoryClient({
    now: () => 5_000,
    call: <T>(_id: string, body: object) => new Promise<T>((done, fail) => {
      if (!timed) {
        timed = true;
        done(emptyAnswer(5_000) as T);
        return;
      }
      calls.push(body as { itemId: string; seq: number });
      answers.push((answer) => (answer instanceof Error ? fail(answer) : done(answer as T)));
    }),
  });
  const settle = () => new Promise((done) => setImmediate(done));
  const wear = (itemId: string) => client.equip({ target: 'nobu', slot: 'raft', itemId });

  const lost = wear('one');
  const next = wear('two');
  await settle();
  answers[0]!(new HubSdkError('network', 'gone'));
  await assert.rejects(lost, isCode('network'));
  await settle();
  assert.deepEqual(calls.map((call) => [call.itemId, call.seq]), [['one', 5_000], ['two', 5_001]], 'the hub may have stored the lost one');

  const waiting = wear('three');
  client.forget();
  const other = wear('first of the next player');
  await settle();
  assert.deepEqual(calls.slice(2).map((call) => [call.itemId, call.seq]), [['first of the next player', 5_000]], 'it waits for nothing of the player before');
  answers[1]!({ ok: true, target: 'nobu', slots: {}, seq: 9_000, updatedAt: 0 });
  await next;
  await assert.rejects(waiting, isCode('no_session'));
  answers[2]!({ ok: true, target: 'nobu', slots: {}, seq: 5_000, updatedAt: 0 });
  await other;
  void wear('second');
  await settle();
  assert.deepEqual(calls.slice(3).map((call) => call.seq), [5_001], 'an old answer does not count for the next player');

  // The same for a read that was on its way.
  client.forget();
  const read = client.get();
  await settle();
  client.forget();
  const row = { target: 'nobu', slots: {}, seq: 9_000, updatedAt: 0 };
  answers[4]!({ ok: true, v: 1, catalogVersion: 'a', catalog: [], items: [], worn: { hub: { ...row, target: 'hub' }, game: row }, serverTime: 5_000 });
  await assert.rejects(read, isCode('no_session'));
  void wear('third');
  await settle();
  assert.equal(calls[5]!.seq, 5_000);
}

/** A call waits for the profile, and meanwhile another player signs in on this page. It must not act for that player. */
async function callOfThePlayerBefore(): Promise<void> {
  const hub = newHub();
  const [ann, bob] = [hub.player('ann'), hub.player('bob')];
  for (const player of [ann, bob]) {
    player.guest = false;
    player.give('arc_the_remote');
  }
  const { env } = hub.page('sproto', { hash: await hub.enter('sproto', { player: 'ann' }) });
  let reads = 0;
  let release = (): void => assert.fail('the second read is on its way');
  const client: typeof env.client = {
    ...env.client!,
    async rpc<T>(...call: Parameters<NakamaClient['rpc']>): Promise<T> {
      if (call[0] === 'profile.get') {
        reads += 1;
        if (reads === 1) throw new TypeError('offline');
        if (reads === 2) await new Promise<void>((go) => { release = go; });
      }
      return env.client!.rpc<T>(...call);
    },
  };
  const sdk = createHubSdk({ ...env, client });
  assert.equal((await sdk.init('sproto')).playerId, 'ann');
  const waiting = [
    sdk.equipItem!({ target: 'sproto', slot: 'bolt', itemId: 'arc_the_remote' }),
    sdk.recordImport!('imported'),
  ].map((call) => assert.rejects(call, isCode('no_session')));
  env.writeHash!(await hub.enter('sproto', { player: 'bob' }));
  assert.equal((await sdk.init('sproto')).playerId, 'bob');
  release();
  await Promise.all(waiting);
  assert.deepEqual([hub.calls('loadout.equip'), hub.calls('account.import_decide')], [[], []]);
}

const settle = async (): Promise<void> => { for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done)); };

/** The hub does its work at once. `hold` keeps the next answer of an RPC, or of a login, on its way until it is let go. */
function slowClient(real: NakamaClient): { client: NakamaClient; hold(id: string): () => void } {
  const held = new Map<string, Promise<void>>();
  const late = async <T>(id: string, answer: Promise<T>): Promise<T> => {
    const wait = held.get(id);
    held.delete(id);
    answer.catch(() => undefined);
    await wait;
    return answer;
  };
  return {
    client: {
      ...real,
      authenticateCustom: (...call) => late('login', real.authenticateCustom!(...call)),
      rpc: <T>(...call: Parameters<NakamaClient['rpc']>) => late(call[0], real.rpc<T>(...call)),
    },
    hold(id) {
      let go = (): void => undefined;
      held.set(id, new Promise((done) => { go = done; }));
      return go;
    },
  };
}

/** A read never resolves with something older than the player's last change (contract §8). */
async function readDuringChanges(): Promise<void> {
  const STRIPES = 'racer_racing_stripes';
  const ANCHOR = 'marina_anchor';
  const open = async (game: GameId = 'nobu') => {
    const hub = newHub();
    for (const id of ['hpos_speed_trail', STRIPES, ANCHOR]) hub.player().give(id);
    await hub.plaza().rpc('loadout.equip', { v: 1, target: 'hub', slot: 'trail', itemId: 'hpos_speed_trail', seq: NOW - 5 });
    const { env } = hub.page(game, { hash: await hub.enter(game) });
    const { client, hold } = slowClient(env.client!);
    const sdk = createHubSdk({ ...env, client });
    await sdk.init(game);
    const look = async (): Promise<unknown[]> => {
      const { shown, worn } = await sdk.getInventory!();
      return [shown, worn.game!.slots];
    };
    return { hub, sdk, hold, look, wear: (itemId: string | null, slot = 'raft') => sdk.equipItem!({ target: 'nobu', slot, itemId }), reads: () => hub.calls('inventory.get').length };
  };
  const TRAIL = { trail: 'hpos_speed_trail' };

  // The old answer arrives after the change, and before the change has its own answer.
  for (const first of ['the read', 'the change'] as const) {
    const { hold, look, wear, reads } = await open();
    await look();
    const letRead = hold('inventory.get');
    const reading = look();
    await settle();
    const letChange = hold('loadout.equip');
    const change = wear(STRIPES);
    await settle();
    if (first === 'the read') letRead();
    else letChange();
    await settle();
    letRead();
    letChange();
    assert.deepEqual(await reading, [{ ...TRAIL, raft: STRIPES }, { raft: STRIPES }], `${first} answers first`);
    assert.equal((await change).ok, true);
    assert.equal(reads(), 2, 'one question is enough');
  }

  // The read comes while the change is on its way, and another change begins meanwhile: one question is enough.
  {
    const { hold, look, wear, reads } = await open();
    await look();
    const letGo = hold('loadout.equip');
    const change = wear(null, 'trail');
    await settle();
    const reading = look();
    await settle();
    assert.equal(reads(), 1);
    const letNext = hold('loadout.equip');
    const next = wear(STRIPES);
    letGo();
    await change;
    await settle();
    assert.equal(reads(), 1, 'it waits for the second change too');
    letNext();
    assert.deepEqual([await reading, reads()], [[{ raft: STRIPES }, { trail: null, raft: STRIPES }], 2]);
    await next;
  }

  // The first change of a page reads the hub's time itself. Neither waits for the other for ever.
  {
    const { look, wear } = await open();
    const [change, reading] = [wear(STRIPES), look()];
    assert.deepEqual(await reading, [{ ...TRAIL, raft: STRIPES }, { raft: STRIPES }]);
    assert.equal((await change).ok, true);
  }

  // Two quick changes: the second one counts.
  {
    const { hold, look, wear } = await open();
    const letGo = hold('inventory.get');
    const reading = look();
    await settle();
    const changes = [wear(STRIPES), wear(ANCHOR)];
    letGo();
    assert.deepEqual(await reading, [{ ...TRAIL, raft: ANCHOR }, { raft: ANCHOR }]);
    await Promise.all(changes);
  }

  // A change that is refused, or that never reaches the hub, changes nothing and does not stop the read.
  {
    const { hub, hold, look, wear } = await open();
    await wear(STRIPES);
    for (const how of ['refused', 'offline'] as const) {
      const letGo = hold('inventory.get');
      const reading = look();
      await settle();
      if (how === 'offline') hub.fail('loadout.equip', 'offline');
      const change = wear(how === 'offline' ? ANCHOR : 'pb_gavel').then(({ ok }) => ok, () => 'no answer');
      letGo();
      assert.deepEqual(await reading, [{ ...TRAIL, raft: STRIPES }, { raft: STRIPES }], how);
      assert.equal(await change, how === 'offline' ? 'no answer' : false);
    }
  }

  // The hub always answers with what was stored before, and the player never stops changing things. The read ends
  // all the same, with the newest change that has an answer.
  for (const where of ['a game', 'the plaza'] as const) {
    const target = where === 'a game' ? 'nobu' : 'hub';
    let [seq, asked, more] = [1, 0, false];
    const row = (of: string, slots: Record<string, string | null>, at: number) => ({ target: of, slots, seq: at, updatedAt: 0 });
    const client = createInventoryClient({
      now: () => 0,
      async call<T>(id: string, body: object): Promise<T> {
        await settle();
        if (id === 'loadout.equip') {
          const change = body as { target: 'hub' | 'nobu' | 'sproto'; itemId: string | null };
          seq += 1;
          if (more) wear(change.target);
          return { ok: true, v: 1, ...row(change.target, change.target === 'sproto' ? { bolt: change.itemId } : { title: 'old', trail: null, held: change.itemId }, seq) } as T;
        }
        asked += 1;
        const old = row(target, { title: 'old', trail: 'old' }, 1);
        const worn = where === 'a game' ? { hub: row('hub', {}, 0), game: old } : { hub: old, game: null, games: [row('nobu', { raft: 'kept' }, 1)] };
        return { ok: true, v: 1, catalogVersion: 'a', catalog: [], items: [], worn, shown: { title: 'old', trail: 'old', pet: 'pet_starter' }, serverTime: 0 } as T;
      },
    });
    let last = 0;
    const wear = (to: 'hub' | 'nobu' | 'sproto'): void => {
      last += 1;
      const mine = last;
      void client.equip({ target: to, slot: to === 'sproto' ? 'bolt' : 'held', itemId: `item_${mine}` }).then(() => done.set(to, mine));
    };
    const done = new Map<string, number>();
    // The page knows the hub's time, so only `get` asks from here on.
    await client.get();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      [asked, more] = [0, true];
      wear(target);
      if (where === 'the plaza') wear('sproto');
      let got: Inventory | null = null;
      let then = new Map<string, number>();
      const reading = client.get().then((answer) => { [got, then] = [answer, new Map(done)]; });
      for (let i = 0; i < 10; i += 1) await settle();
      assert.equal(got, null, 'it still waits');
      mock.timers.tick(5_000);
      await reading;
      more = false;
      const { shown, worn } = got!;
      const held = `item_${then.get(target)}`;
      assert.equal(asked, 1);
      assert.ok(then.get(target)! > 2, `${where}: the player went on`);
      assert.deepEqual(shown, { title: 'old', pet: 'pet_starter', held }, `${where}: with the newest change that has an answer`);
      assert.deepEqual((worn.game ?? worn.hub).slots, { title: 'old', trail: null, held });
      if (where === 'the plaza') assert.deepEqual(worn.games!.map(({ target: of, slots }) => [of, slots]), [['nobu', { raft: 'kept' }], ['sproto', { bolt: `item_${then.get('sproto')}` }]]);
      for (let i = 0; i < 4; i += 1) await settle();
    } finally {
      mock.timers.reset();
    }
  }

  // A change that gets no answer for long: the read does not wait for its timeout, and says what the hub has.
  {
    const { hold, look, wear, reads } = await open();
    await wear(STRIPES);
    const before = reads();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const letGo = hold('loadout.equip');
      const change = wear(ANCHOR);
      let answer: unknown[] | null = null;
      const reading = look().then((got) => { answer = got; });
      await settle();
      mock.timers.tick(4_999);
      await settle();
      assert.equal(answer, null, 'it waits for the change');
      const letRead = hold('inventory.get');
      mock.timers.tick(1);
      await settle();
      const next = wear(null, 'trail');
      letRead();
      await reading;
      // This hub had done the work at once, so the anchor is already there. The next change has not gone out yet.
      assert.deepEqual(answer, [{ ...TRAIL, raft: ANCHOR }, { raft: ANCHOR }]);
      assert.equal(reads(), before + 1);
      letGo();
      await Promise.all([change, next]);
    } finally {
      mock.timers.reset();
    }
  }

  // The change reached the hub and its answer got lost. The read ends with what the hub said; the next one knows more.
  {
    const { hub, hold, look, wear } = await open();
    await look();
    const letGo = hold('inventory.get');
    const reading = look();
    await settle();
    hub.fail('loadout.equip', 'lost_answer');
    await assert.rejects(wear(ANCHOR));
    letGo();
    assert.deepEqual([await reading, await look()], [[TRAIL, {}], [{ ...TRAIL, raft: ANCHOR }, { raft: ANCHOR }]]);
  }

  // Ann's read has its answer and still waits for her change, when Bob signs in: it does not end with her items.
  {
    const hub = newHub();
    hub.player('ann').give(STRIPES);
    hub.player('bob');
    const { env } = hub.page('nobu', { hash: await hub.enter('nobu', { player: 'ann' }) });
    const { client, hold } = slowClient(env.client!);
    const sdk = createHubSdk({ ...env, client });
    await sdk.init('nobu');
    await sdk.getInventory!();
    const letRead = hold('inventory.get');
    const reading = assert.rejects(sdk.getInventory!(), isCode('no_session'));
    await settle();
    const letGo = hold('loadout.equip');
    const change = sdk.equipItem!({ target: 'nobu', slot: 'raft', itemId: STRIPES });
    letRead();
    await settle();
    env.writeHash!(await hub.enter('nobu', { player: 'bob' }));
    await sdk.redeemTicket!({ game: 'nobu' });
    letGo();
    await reading;
    assert.equal((await change).ok, true, 'it went out for Ann, before Bob came');
  }

  // Two reads overlap, and another device changes the plaza look in between. In a game only the hub can say what
  // that look does there, so the late answer stays as it came: its rows and its look fit together.
  {
    const { hub, sdk, hold } = await open();
    const letGo = hold('inventory.get');
    const late = sdk.getInventory!();
    await settle();
    await hub.plaza().rpc('loadout.equip', { v: 1, target: 'hub', slot: 'trail', itemId: null, seq: NOW + 5 });
    const next = await sdk.getInventory!();
    letGo();
    const first = await late;
    assert.deepEqual([next.shown, next.worn.hub.slots], [{}, { trail: null }]);
    assert.deepEqual([first.shown, first.worn.hub.slots], [TRAIL, TRAIL]);
  }

  // 18+ items. The hub decides with each answer what it shows, and a change's own answer is the newer one.
  for (const saysYes of [false, true]) {
    const { hub, sdk, hold } = await open('sproto');
    hub.player().matureOk = false;
    hub.player().give('pb_gavel');
    const wear = (itemId: string) => sdk.equipItem!({ target: 'sproto', slot: 'staff_look', itemId });
    await wear(ANCHOR);
    const letGo = hold('inventory.get');
    const reading = sdk.getInventory!();
    await settle();
    hub.player().matureOk = saysYes;
    assert.equal((await wear('pb_gavel')).ok, true);
    letGo();
    const now = saysYes ? { staff_look: 'pb_gavel' } : {};
    const [late, next] = [await reading, await sdk.getInventory!()];
    for (const { shown, worn } of [late, next]) assert.deepEqual([shown.staff_look, worn.game!.slots], [now.staff_look, now], `yes to 18+: ${saysYes}`);
  }

  // The change is refused, because another device was newer. Its answer brings that device's row.
  {
    const { hub, sdk, hold } = await open();
    await sdk.getInventory!();
    const letGo = hold('inventory.get');
    const reading = sdk.getInventory!();
    await settle();
    const letNext = hold('inventory.get');
    const next = sdk.getInventory!();
    await settle();
    await hub.plaza().rpc('loadout.equip', { v: 1, target: 'nobu', slot: 'raft', itemId: ANCHOR, seq: NOW + 500 });
    assert.equal((await sdk.equipItem!({ target: 'nobu', slot: 'raft', itemId: STRIPES })).reason, 'stale_seq');
    letGo();
    const { shown, worn } = await reading;
    assert.deepEqual([shown.raft, worn.game!.slots], [ANCHOR, { raft: ANCHOR }]);
    // What the page does with its copy stays there.
    worn.game!.slots.raft = 'scribble';
    letNext();
    assert.deepEqual((await next).worn.game!.slots, { raft: ANCHOR });
  }

  // No timer is left behind, however the read ends.
  for (const ends of ['well', 'badly'] as const) {
    const [set, cleared] = [mock.method(globalThis, 'setTimeout'), mock.method(globalThis, 'clearTimeout')];
    try {
      const client = createInventoryClient({
        now: () => 0,
        async call<T>(): Promise<T> {
          if (ends === 'badly') throw new HubSdkError('offline', 'no answer');
          return { ok: true, v: 1, catalogVersion: 'a', catalog: [], items: [], worn: { hub: { target: 'hub', slots: {}, seq: 0, updatedAt: 0 }, game: null }, shown: {}, serverTime: 0 } as T;
        },
      });
      await client.get().catch(() => undefined);
      assert.equal(set.mock.callCount(), 1);
      assert.deepEqual(cleared.mock.calls.map((call) => call.arguments[0]), [set.mock.calls[0]!.result], ends);
    } finally {
      set.mock.restore();
      cleared.mock.restore();
    }
  }

  // Ann's read is on its way, Bob signs in and reads, and his session ends. Then Ann's answer comes, and after it Bob's.
  for (const enter of ['init', 'redeemTicket'] as const) {
    for (const leave of ['exit', 'the login ends'] as const) {
      const hub = newHub();
      hub.player('ann').give(STRIPES);
      hub.player('bob').give(ANCHOR);
      const { env } = hub.page('nobu', { hash: await hub.enter('nobu', { player: 'ann' }) });
      const { client, hold } = slowClient(env.client!);
      const sdk = createHubSdk({ ...env, client });
      await sdk.init('nobu');
      await sdk.equipItem!({ target: 'nobu', slot: 'raft', itemId: STRIPES });
      const letAnn = hold('inventory.get');
      let ann = sdk.getInventory!();
      ann.catch(() => undefined);
      await settle();
      env.writeHash!(await hub.enter('nobu', { player: 'bob' }));
      if (enter === 'init') {
        // Ann's session is still in use while Bob's `init` is under way, so this read is hers too, and of the same visit.
        letAnn();
        const login = hold('login');
        const init = sdk.init('nobu');
        await settle();
        const letLate = hold('inventory.get');
        ann = sdk.getInventory!();
        ann.catch(() => undefined);
        await settle();
        login();
        await init;
        await bobReads(letLate);
      } else {
        await sdk.redeemTicket!({ game: 'nobu' });
        await bobReads(letAnn);
      }
      async function bobReads(letFirst: () => void): Promise<void> {
        const what = `${enter}, then ${leave}`;
        assert.equal(sdk.getSession!()?.playerId, 'bob', what);
        const letBob = hold('inventory.get');
        const bob = sdk.getInventory!();
        await settle();
        if (leave === 'exit') sdk.exit('return');
        else {
          await hub.plaza('bob').rpc('account.sign_out');
          await assert.rejects(sdk.earnTickets(5, 'level_end', 'k'), isCode('session_closed'));
        }
        assert.equal(sdk.getSession!(), null, what);
        letFirst();
        await assert.rejects(ann, isCode('no_session'), what);
        letBob();
        const { shown, worn } = await bob;
        assert.deepEqual([shown, worn.game!.slots], [{}, {}], `${what}: nothing of Ann's`);
      }
    }
  }

  // The same, and Bob never asks for anything before his session ends.
  for (const leave of ['exit', 'the login ends'] as const) {
    const hub = newHub();
    hub.player('ann').give(STRIPES);
    hub.player('bob');
    const { env } = hub.page('nobu', { hash: await hub.enter('nobu', { player: 'ann' }) });
    const { client, hold } = slowClient(env.client!);
    const sdk = createHubSdk({ ...env, client });
    await sdk.init('nobu');
    const letAnn = hold('inventory.get');
    const ann = assert.rejects(sdk.getInventory!(), isCode('no_session'), leave);
    await settle();
    env.writeHash!(await hub.enter('nobu', { player: 'bob' }));
    await sdk.redeemTicket!({ game: 'nobu' });
    assert.equal(sdk.getSession!()?.playerId, 'bob');
    if (leave === 'exit') sdk.exit('return');
    else {
      await hub.plaza('bob').rpc('account.sign_out');
      await assert.rejects(sdk.earnTickets(5, 'level_end', 'k'), isCode('session_closed'));
    }
    assert.equal(sdk.getSession!(), null, leave);
    letAnn();
    await ann;
  }

  // Ann's read waits for her change, and Bob signs in meanwhile: her read is never sent, least of all for him.
  {
    const hub = newHub();
    hub.player('ann').give(STRIPES);
    hub.player('bob').give(ANCHOR);
    const { env } = hub.page('nobu', { hash: await hub.enter('nobu', { player: 'ann' }) });
    const { client, hold } = slowClient(env.client!);
    const sdk = createHubSdk({ ...env, client });
    await sdk.init('nobu');
    await sdk.getInventory!();
    const letGo = hold('loadout.equip');
    const change = sdk.equipItem!({ target: 'nobu', slot: 'raft', itemId: STRIPES });
    const ann = assert.rejects(sdk.getInventory!(), isCode('no_session'));
    await settle();
    env.writeHash!(await hub.enter('nobu', { player: 'bob' }));
    await sdk.redeemTicket!({ game: 'nobu' });
    const before = hub.calls('inventory.get').length;
    letGo();
    await ann;
    await change;
    await settle();
    assert.equal(hub.calls('inventory.get').length, before);
  }

  // What one player wears is never put into the next one's answer, also without a new `init`.
  {
    const hub = newHub();
    hub.player('ann').give(STRIPES);
    hub.player('bob').give(ANCHOR);
    const { env } = hub.page('nobu', { hash: await hub.enter('nobu', { player: 'ann' }) });
    const sdk = createHubSdk(env);
    await sdk.init('nobu');
    await sdk.equipItem!({ target: 'nobu', slot: 'raft', itemId: STRIPES });
    env.writeHash!(await hub.enter('nobu', { player: 'bob' }));
    await sdk.redeemTicket!({ game: 'nobu' });
    const { shown, worn } = await sdk.getInventory!();
    assert.deepEqual([sdk.getSession!()?.playerId, shown, worn.game!.slots], ['bob', {}, {}]);
  }
}

/**
 * A change waits inside the inventory client: for the hub's time, or behind another change. Whoever is signed in
 * by then, it goes out for the player who made it or not at all.
 */
async function changeThatWaits(): Promise<void> {
  const change = { target: 'sproto', slot: 'bolt', itemId: 'arc_the_remote' } as const;
  for (const how of ['the change, then init', 'the change, then redeemTicket', 'init is under way, then the change', 'behind another change', 'the login ends'] as const) {
    const hub = newHub();
    for (const player of [hub.player('ann'), hub.player('bob')]) {
      player.guest = false;
      player.give('arc_the_remote');
    }
    const { env } = hub.page('sproto', { hash: await hub.enter('sproto', { player: 'ann' }) });
    const { client, hold } = slowClient(env.client!);
    const sdk = createHubSdk({ ...env, client });
    await sdk.init('sproto');
    const end = (call: Promise<{ ok: boolean }>): Promise<string> => call.then((answer) => `ok ${answer.ok}`, (error: { code?: string }) => String(error.code));
    const tap = (): Promise<string> => end(sdk.equipItem!(change));
    const sentFor = (): string[] => hub.calls('loadout.equip').map((call) => call.userId);

    if (how === 'behind another change') {
      await sdk.getInventory!();
      const letGo = hold('loadout.equip');
      const taps = [tap(), tap()];
      await settle();
      env.writeHash!(await hub.enter('sproto', { player: 'bob' }));
      await sdk.redeemTicket!({ game: 'sproto' });
      letGo();
      assert.deepEqual([await Promise.all(taps), sentFor()], [['ok true', 'no_session'], ['ann']], how);
      continue;
    }
    const letGo = hold('inventory.get');
    if (how === 'the login ends') {
      const waiting = tap();
      await settle();
      await hub.plaza('ann').rpc('account.sign_out');
      await assert.rejects(sdk.earnTickets(5, 'level_end', 'k'), isCode('session_closed'));
      letGo();
      assert.deepEqual([await waiting, sentFor()], ['session_closed', []], how);
      continue;
    }
    let waiting: Promise<string>;
    if (how === 'init is under way, then the change') {
      env.writeHash!(await hub.enter('sproto', { player: 'bob' }));
      const login = hold('login');
      const init = sdk.init('sproto');
      await settle();
      assert.equal(sdk.getSession!()?.playerId, 'ann', "Ann's session is still the one in use");
      waiting = tap();
      await settle();
      login();
      await init;
    } else {
      waiting = tap();
      await settle();
      env.writeHash!(await hub.enter('sproto', { player: 'bob' }));
      await (how === 'the change, then init' ? sdk.init('sproto') : sdk.redeemTicket!({ game: 'sproto' }));
    }
    assert.equal(sdk.getSession!()?.playerId, 'bob', how);
    letGo();
    assert.deepEqual([await waiting, sentFor()], ['no_session', []], how);
    // Bob's own change goes through.
    assert.deepEqual([await tap(), sentFor()], ['ok true', ['bob']], how);
  }

  // A read that has to ask twice is not finished with the next player's items.
  let who = 'ann';
  const asked: string[] = [];
  const client = createInventoryClient({
    async call<T>(): Promise<T> {
      asked.push(who);
      who = 'bob';
      return { v: 1, catalogVersion: 'not the one this page has', items: [], worn: { hub: { target: 'hub', slots: {}, seq: 0 }, game: null } } as T;
    },
    now: () => 0,
    session: () => who,
  });
  await assert.rejects(client.get(), isCode('no_session'));
  assert.deepEqual(asked, ['ann']);

  // A read that is already on its way does not show one player's items to the next.
  const hub = newHub();
  hub.player('ann').give('arc_the_remote');
  const { env } = hub.page('sproto', { hash: await hub.enter('sproto', { player: 'ann' }) });
  let arrive = (): void => assert.fail('the read is on its way');
  const sdk = createHubSdk({
    ...env,
    client: {
      ...env.client!,
      async rpc<T>(...call: Parameters<NakamaClient['rpc']>): Promise<T> {
        const answer = await env.client!.rpc<T>(...call);
        if (call[0] === 'inventory.get') await new Promise<void>((go) => { arrive = go; });
        return answer;
      },
    },
  });
  await sdk.init('sproto');
  const read = assert.rejects(sdk.getInventory!(), isCode('no_session'));
  await settle();
  env.writeHash!(await hub.enter('sproto', { player: 'bob' }));
  await sdk.redeemTicket!({ game: 'sproto' });
  assert.equal(sdk.getSession!()?.playerId, 'bob');
  arrive();
  await read;
}

/** The player signed out elsewhere. An empty inventory would say "you own nothing", so every call rejects, not only the first. */
async function loginThatEnded(): Promise<void> {
  type Visited = Visit & { hub: MockHub };
  const refused = async ({ sdk }: Visited, what: string): Promise<void> => {
    for (const time of ['first', 'second']) {
      await assert.rejects(sdk.getInventory!(), isCode('session_closed'), `${what}, ${time} read`);
      await assert.rejects(sdk.equipItem!({ target: 'nobu', slot: 'raft', itemId: null }), isCode('session_closed'), `${what}, ${time} change`);
    }
  };
  const visit = async (before?: (hub: MockHub) => void): Promise<Visited> => {
    const hub = newHub();
    hub.player().give('racer_racing_stripes');
    before?.(hub);
    return { hub, ...(await enter(hub, 'nobu')) };
  };
  // The refused token: the inventory itself finds out.
  const revoked = await visit();
  insideOf(revoked.hub).revokeTokens(revoked.hub.player().id);
  await refused(revoked, 'tokens revoked');
  // Another call has found out before.
  const told = await visit();
  await told.hub.plaza().rpc('account.sign_out');
  await assert.rejects(told.sdk.earnTickets(5, 'level_end', 'k'), isCode('session_closed'));
  await refused(told, 'the profile said it');
  // `init` could not read the profile, so the inventory reads it first and finds out there.
  const unread = await visit((hub) => hub.fail('profile.get', 'offline'));
  await unread.hub.plaza().rpc('account.sign_out');
  await refused(unread, 'the first profile says it');
  // Without a session the answer is empty, as standalone: after the way back to the hub, and on a page that was
  // loaded again after the login had ended.
  const standalone = async (sdk: HubSdk, what: string): Promise<void> => {
    assert.deepEqual((await sdk.getInventory!()).items, [], what);
    assert.equal((await sdk.equipItem!({ target: 'nobu', slot: 'raft', itemId: null })).reason, 'no_session', what);
  };
  told.sdk.exit!();
  await standalone(told.sdk, 'after exit');
  for (const how of ['signed out', 'tokens revoked']) {
    const hub = newHub();
    const page = hub.page('nobu', { hash: await hub.enter('nobu') });
    await createHubSdk(page.env).init('nobu');
    if (how === 'signed out') await hub.plaza().rpc('account.sign_out');
    else insideOf(hub).revokeTokens(hub.player().id);
    const again = createHubSdk(page.reload().env);
    await again.init('nobu');
    assert.equal(again.getSession!(), null, how);
    await standalone(again, `${how}, then loaded again`);
  }
}

/** What a game adds to a goal goes along, and cannot change what the rule asks for. */
async function factsOfAGoal(): Promise<void> {
  const hub = newHub();
  const { sdk, init } = await enter(hub, 'sproto-arcade');
  assert.deepEqual(await reportGoal(sdk, init, 'arcade.campaign_complete', { parts: 3, complete: false }), ['arc_the_remote']);
  assert.deepEqual(events(hub)[0]!.data, { parts: 3, complete: true });

  // A goal reached in god mode does not count, whatever the rule asks for. A later run without it does.
  for (const goal of goals) {
    const cheat = newHub();
    const run = await enter(cheat, GOAL_GAMES[goal]);
    assert.deepEqual(await reportGoal(run.sdk, run.init, goal, { godMode: true }), [], goal);
    assert.equal(events(cheat).length, 0, goal);
    assert.deepEqual(await reportGoal(run.sdk, run.init, goal, { godMode: false }), [GOALS[goal].itemId], goal);
  }
}

/** "You earned X": once per item, from the catalog, a little after the match. */
async function earnedNews(): Promise<void> {
  const reads = (hub: MockHub) => hub.calls('inventory.get').length;
  const defs = new Map<string, ItemDef>(CATALOG.map((def) => [def.id, def]));
  assert.equal(earnedText(defs.get('racer_racing_stripes')!, TARGET_NAMES), 'You earned Racing Stripes. Use it in HPOS10I, NOBU: Saviour Dog and Sproto Arcade.');
  assert.equal(earnedText(defs.get('fighter_duelist_title')!, TARGET_NAMES), 'You earned Duelist. Use it in the plaza.');
  assert.equal(earnedText(defs.get('genesis_shard')!, TARGET_NAMES), 'You earned Genesis Block Shard.', 'no use anywhere');
  assert.equal(earnedText(defs.get('fighter_duelist_title')!, {}), 'You earned Duelist.', 'a hub that sends no names');
  assert.equal(PB in TARGET_NAMES, false, 'every account gets the names');

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    /** Lets the time pass, and every answer arrive. */
    const pass = async (ms: number): Promise<void> => {
      for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
      mock.timers.tick(ms);
      for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
    };
    const signedIn = (options: MockHubOptions = {}) => newHub({ player: { guest: false }, ...options });
    const watch = (visit: Visit, granted?: readonly string[]) => {
      const shown: string[] = [];
      return { shown, done: announceEarned(visit.sdk, visit.init, ({ text }) => shown.push(text), granted) };
    };

    // The grant comes 3 s after the result: the read at 2 s is too early, the one at 6 s finds it.
    const hub = signedIn();
    const visit = await enter(hub, 'sproto-racer');
    const first = watch(visit);
    await pass(1_999);
    assert.equal(reads(hub), 0);
    await pass(1);
    assert.deepEqual([reads(hub), first.shown], [1, []]);
    hub.player().give('racer_racing_stripes');
    hub.player().give('hpos_speed_trail');
    await pass(4_000);
    await first.done;
    assert.deepEqual([reads(hub), first.shown], [2, ['You earned Racing Stripes. Use it in HPOS10I, NOBU: Saviour Dog and Sproto Arcade.']], 'what another game gave meanwhile is not news here');
    // The next race: nothing new, and nothing left to win here, so one read is enough.
    const second = watch(visit);
    await pass(2_000);
    await second.done;
    assert.deepEqual([reads(hub), second.shown], [3, []], 'said once');
    // A later visit: the item is in init.items.
    const later = await enter(hub, 'sproto-racer');
    const third = watch(later);
    await pass(2_000);
    await third.done;
    assert.deepEqual(third.shown, []);

    // A Relic from long ago is in the inventory, and not in init.items. It is no news.
    const veteran = signedIn();
    veteran.player().give('tidebreaker_belt');
    const duel = await enter(veteran, 'sproto-fighter');
    assert.equal(duel.init.items!.includes('tidebreaker_belt'), false);
    const won = watch(duel);
    await pass(2_000);
    veteran.player().give('fighter_duelist_title');
    await pass(4_000);
    await won.done;
    assert.deepEqual(won.shown, ['You earned Duelist. Use it in the plaza.']);

    // A Relic this build does not know comes in a list of its own.
    const other = await enter(veteran, 'sproto-fighter');
    const listed = watch({ ...other, init: { ...other.init, relics: [], otherRelics: ['tidebreaker_belt'] } });
    await pass(2_000);
    await pass(4_000);
    await listed.done;
    assert.deepEqual(listed.shown, []);

    // The hub could not read what the player owns, so nobody knows what is new.
    const unread = signedIn();
    unread.player().give('racer_racing_stripes');
    const blind = await enter(unread, 'sproto-racer');
    const quiet = watch({ ...blind, init: { ...blind.init, items: [] } });
    await pass(2_000);
    await pass(4_000);
    await quiet.done;
    assert.deepEqual([reads(unread), quiet.shown], [0, []]);

    // One item is there after 2 s and the next after 5 s. What comes with a Relic is not said on its own.
    const lucky = signedIn();
    const champion = await enter(lucky, 'sproto-fighter');
    const two = watch(champion);
    lucky.player().give('tidebreaker_belt');
    await pass(2_000);
    assert.deepEqual(two.shown, ['You earned Tidebreaker Belt.']);
    lucky.player().give('fighter_duelist_title');
    await pass(4_000);
    await two.done;
    assert.deepEqual(two.shown, ['You earned Tidebreaker Belt.', 'You earned Duelist. Use it in the plaza.']);

    // A game that fails to draw one line still gets the others the next time.
    const clumsy = signedIn();
    const board = await enter(clumsy, 'sproto-fighter');
    clumsy.player().give('tidebreaker_belt');
    clumsy.player().give('fighter_duelist_title');
    const said: string[] = [];
    const drops = announceEarned(board.sdk, board.init, ({ def }) => {
      said.push(def.id);
      throw new Error('no place for it');
    });
    drops.catch(() => undefined);
    await pass(2_000);
    await assert.rejects(drops, /no place for it/);
    const rest = announceEarned(board.sdk, board.init, ({ def }) => said.push(def.id));
    await pass(2_000);
    await pass(4_000);
    await rest;
    assert.deepEqual(said.sort(), ['fighter_duelist_title', 'tidebreaker_belt']);

    // Two finished matches close together say it once.
    const twice = signedIn();
    const fighter = await enter(twice, 'sproto-fighter');
    twice.player().give('fighter_duelist_title');
    const both = [watch(fighter), watch(fighter)];
    await pass(2_000);
    await pass(4_000);
    await Promise.all(both.map((one) => one.done));
    assert.deepEqual(both.flatMap((one) => one.shown), ['You earned Duelist. Use it in the plaza.']);

    // After reportGoal: at once, for guests too, and only what it granted.
    const guests = newHub({ player: { guest: true } });
    const dog = await enter(guests, 'nobu');
    const granted = await reportGoal(dog.sdk, dog.init, 'nobu.kennel_complete');
    guests.player().give('cones_tip');
    const goal = watch(dog, granted);
    await pass(0);
    await goal.done;
    assert.deepEqual(goal.shown, [earnedText(defs.get('pet_kennel_pup')!, TARGET_NAMES)]);
    const nothing = watch(dog, await reportGoal(dog.sdk, dog.init, 'nobu.kennel_complete'));
    await nothing.done;
    assert.deepEqual([nothing.shown, reads(guests)], [[], 1]);
    // A guest's match gives nothing, so nobody asks.
    await watch(dog).done;
    assert.equal(reads(guests), 1);

    // `init` could not read the profile. What a goal has just granted is new anyway; after a match nobody can tell.
    const dropped = signedIn();
    dropped.fail('profile.get', 'offline');
    const late = await enter(dropped, 'nobu');
    assert.deepEqual([late.init.items, late.init.account, late.sdk.supports!('items.v1')], [undefined, undefined, false]);
    const kennel = watch(late, await reportGoal(late.sdk, late.init, 'nobu.kennel_complete'));
    await pass(0);
    await kennel.done;
    assert.deepEqual(kennel.shown, [earnedText(defs.get('pet_kennel_pup')!, TARGET_NAMES)]);
    await watch(late).done;
    assert.equal(reads(dropped), 1);

    // The goal got no answer, and the next page load delivers it: the item is in `init.items` before the game can ask.
    // It is still news, once. A match does not bring it, so the call after a match does not speak of it.
    for (const order of ['the goal first', 'a match first']) {
      const slow = signedIn();
      const ride = await enter(slow, 'sproto-arcade');
      slow.fail('session.event', 'offline');
      assert.deepEqual(await reportGoal(ride.sdk, ride.init, 'arcade.campaign_complete'), []);
      const back = await enter(slow, 'sproto-arcade');
      assert.deepEqual([back.init.newItems, await reportGoal(back.sdk, back.init, 'arcade.campaign_complete')], [['arc_the_remote'], []]);
      const afterGoal = async (): Promise<string[]> => {
        const news = watch(back, ['arc_the_remote']);
        await pass(0);
        await pass(4_000);
        await news.done;
        return news.shown;
      };
      const afterMatch = async (): Promise<string[]> => {
        const news = watch(back);
        await pass(2_000);
        await pass(4_000);
        await news.done;
        return news.shown;
      };
      const line = earnedText(defs.get('arc_the_remote')!, TARGET_NAMES);
      if (order === 'a match first') assert.deepEqual(await afterMatch(), [], order);
      assert.deepEqual([await afterGoal(), await afterGoal(), await afterMatch()], [[line], [], []], order);
      const again = await enter(slow, 'sproto-arcade');
      const quietNow = watch(again, ['arc_the_remote']);
      await pass(0);
      await pass(4_000);
      await quietNow.done;
      assert.deepEqual([again.init.newItems, quietNow.shown], [undefined, []], order);
    }

    // The hub gave the item after the page was closed, so it looks like an old one. The way around it in the contract, §10.1.
    const judged = signedIn();
    await enter(judged, 'sproto-fighter');
    for (const given of [false, true]) {
      if (given) judged.player().give('fighter_duelist_title');
      const { sdk: again, init: now } = await enter(judged, 'sproto-fighter');
      const waited = watch({ sdk: again, init: { ...now, items: now.items!.filter((id) => id !== 'fighter_duelist_title') } }, ['fighter_duelist_title']);
      await pass(0);
      await pass(4_000);
      await waited.done;
      assert.deepEqual([now.newItems, waited.shown], [undefined, given ? ['You earned Duelist. Use it in the plaza.'] : []]);
    }

    // An older hub, and the game on its own.
    const older = signedIn({ features: [] });
    const old = watch(await enter(older, 'sproto-racer'));
    await pass(2_000);
    await old.done;
    assert.equal(reads(older), 0);
    const alone = createHubSdk({ ...hub.page('sproto-racer').env });
    await watch({ sdk: alone, init: await alone.init('sproto-racer') }).done;

    // A read that fails is tried once more, and is never an error for the game.
    const shaky = signedIn();
    const online = await enter(shaky, 'sproto-racer');
    shaky.player().give('racer_racing_stripes');
    const get = online.sdk.getInventory!;
    let fails = 1;
    const sdk = { ...online.sdk, getInventory: () => ((fails -= 1) >= 0 ? Promise.reject(new HubSdkError('network', 'gone')) : get()) } as HubSdk;
    const retried = watch({ ...online, sdk });
    await pass(2_000);
    assert.deepEqual(retried.shown, []);
    await pass(4_000);
    await retried.done;
    assert.equal(retried.shown.length, 1);

    // The session ends, or another player comes, while it waits or while the hub answers.
    for (const during of ['the wait', 'the answer']) {
      const shared = signedIn();
      const ann = await enter(shared, 'sproto-racer');
      shared.player().give('racer_racing_stripes');
      let tell: (state: { status: 'none' }) => void = () => assert.fail('it listens');
      let listening = 0;
      const swapped = { ...ann.sdk, onSessionState: (listener: typeof tell) => {
        tell = listener;
        listening += 1;
        return () => { listening -= 1; };
      }, getInventory: async () => {
        const answer = await ann.sdk.getInventory!();
        if (during === 'the answer') tell({ status: 'none' });
        return answer;
      } } as unknown as HubSdk;
      const news = watch({ ...ann, sdk: swapped });
      if (during === 'the wait') tell({ status: 'none' });
      await pass(2_000);
      await news.done;
      assert.deepEqual([news.shown, reads(shared), listening], [[], during === 'the wait' ? 0 : 1, 0], during);
    }

    // The next player signs in without a new `init`, so the page is never without a session. What they own from
    // before is not news, and for the player who was here nothing is said any more.
    for (const during of ['the wait', 'the answer', 'the moment after it'] as const) {
      const shared = newHub();
      const [ann, bob] = [shared.player('ann'), shared.player('bob')];
      for (const player of [ann, bob]) player.guest = false;
      bob.give('racer_racing_stripes');
      const { env } = shared.page('sproto-racer', { hash: await shared.enter('sproto-racer', { player: 'ann' }) });
      const { client, hold } = slowClient(env.client!);
      const sdk = createHubSdk({ ...env, client });
      const ticket = await shared.enter('sproto-racer', { player: 'bob' });
      const bobComes = async (): Promise<void> => {
        env.writeHash!(ticket);
        await sdk.redeemTicket!({ game: 'sproto-racer' });
      };
      const getInventory = async () => {
        const answer = await sdk.getInventory!();
        if (during === 'the moment after it') await bobComes();
        return answer;
      };
      const news = watch({ sdk: { ...sdk, getInventory } as HubSdk, init: await sdk.init('sproto-racer') });
      if (during === 'the moment after it') ann.give('racer_racing_stripes');
      const letGo = hold('inventory.get');
      if (during !== 'the wait') await pass(2_000);
      if (during !== 'the moment after it') await bobComes();
      letGo();
      await pass(2_000);
      await pass(4_000);
      await news.done;
      assert.equal(sdk.getSession!()?.playerId, 'bob');
      assert.deepEqual([news.shown, reads(shared)], [[], during === 'the wait' ? 0 : 1], during);
    }
  } finally {
    mock.timers.reset();
  }
}

/** The example of the contract: Speed Trail, Scrapjaw and the title Duelist, worn in the plaza. */
async function plazaLookInGames(): Promise<void> {
  const hub = newHub();
  const plaza = hub.plaza();
  const { player } = plaza;
  const plazaWorn = async () => (await plaza.rpc<{ worn: Record<string, string> }>('profile.get')).worn;
  assert.deepEqual(await plazaWorn(), { pet: 'pet_starter' }, 'an account that never chose a pet has Spark');
  for (const id of ['hpos_speed_trail', 'pet_scrapjaw', 'fighter_duelist_title', 'arc_the_remote', 'duel_warlock_robe']) player.give(id);
  const wear = async (target: string, slot: string, itemId: string | null, seq: number) =>
    assert.equal((await plaza.rpc<{ ok: boolean }>('loadout.equip', { v: 1, target, slot, itemId, seq })).ok, true);
  await wear('hub', 'trail', 'hpos_speed_trail', 1);
  await wear('hub', 'title', 'fighter_duelist_title', 2);
  await wear('hub', 'held', 'arc_the_remote', 3);
  type PetAnswer = { ok: boolean; seq: number; slots: { pet: string | null }; reason?: string };
  assert.equal((await plaza.rpc<PetAnswer>('loadout.set_hub', { v: 1, pet: 'pet_scrapjaw', seq: 5 })).ok, true);
  const stale = await plaza.rpc<PetAnswer>('loadout.set_hub', { v: 1, pet: 'pet_starter', seq: 4 });
  assert.deepEqual([stale.ok, stale.reason, stale.slots.pet, stale.seq], [false, 'stale_seq', 'pet_scrapjaw', 5]);
  assert.equal((await plaza.rpc<PetAnswer>('loadout.set_hub', { v: 1, pet: 'pet_mecha', seq: 6 })).reason, 'not_owned');

  const title = { title: 'fighter_duelist_title' };
  const expected: [GameId, Record<string, string>][] = [
    ['sproto-racer', { trail: 'hpos_speed_trail', passenger: 'pet_scrapjaw', ...title }],
    ['nobu', { trail: 'hpos_speed_trail', ...title }],
    ['hpos10i', { pet: 'pet_scrapjaw', ...title }],
    ['sproto', { bolt: 'arc_the_remote', ...title }],
    ['sproto-coop-battle', title],
    [PB, title],
  ];
  for (const [game, worn] of expected) {
    const { sdk, init } = await enter(hub, game);
    assert.deepEqual(init.worn, worn, game);
    assert.deepEqual((await sdk.getInventory!()).shown, worn, game);
  }
  assert.deepEqual(await plazaWorn(), { trail: 'hpos_speed_trail', held: 'arc_the_remote', pet: 'pet_scrapjaw', ...title });

  // The game's own row wins, and an empty slot there is a choice.
  await wear('sproto-racer', 'passenger', null, 1);
  assert.deepEqual((await enter(hub, 'sproto-racer')).init.worn, { trail: 'hpos_speed_trail', ...title });
}

async function matureItems(): Promise<void> {
  const hub = newHub();
  const player = hub.player();
  player.give('genesis_shard');
  player.give('pb_gavel');
  const mature = CATALOG.filter((def) => def.mature).map((def) => def.id);
  assert.deepEqual([...mature].sort(), ['genesis_shard', 'hub_v_coin', 'pb_gavel', 'pb_space_goggles', 'pet_moon_sproto', 'pet_sproto_pup']);
  const { sdk, init } = await enter(hub, 'sproto');
  const ids = async (on: HubSdk) => (await on.getInventory!()).items.map((item) => item.id);

  assert.ok(init.items!.includes('pb_gavel') && init.relics.includes('genesis_shard'), 'what is owned never vanishes from the profile');
  const put = await sdk.equipItem!({ target: 'sproto', slot: 'staff_look', itemId: 'pb_gavel' });
  assert.deepEqual([put.ok, put.slots], [true, {}], 'worn, and not named');
  const refused = await sdk.equipItem!({ target: 'sproto', slot: 'bolt', itemId: 'arc_the_remote' });
  assert.deepEqual([refused.reason, refused.slots], ['not_owned', {}], 'nor in a refusal');
  const hidden = await sdk.getInventory!();
  assert.deepEqual(hidden.items.filter((item) => mature.includes(item.id)), []);
  assert.deepEqual([hidden.shown, hidden.worn.game!.slots], [{}, {}]);
  assert.equal(hidden.defs.get('pb_gavel')?.mature, true, 'the catalog is the same for everyone');
  assert.ok(hidden.items.some((item) => item.id === 'pet_president'), 'what comes with the Shard is for everyone');

  player.matureOk = true;
  assert.deepEqual((await sdk.getInventory!()).shown, { staff_look: 'pb_gavel' });
  assert.ok((await ids(sdk)).includes('genesis_shard'));
  player.matureOk = false;
  assert.ok((await ids((await enter(hub, PB)).sdk)).includes('pb_gavel'), 'the 18+ game hides nothing');
}

/** An item that an account has in two ways is listed once, and says the first way. */
async function ownedOnce(): Promise<void> {
  const hub = newHub();
  const player = hub.player();
  player.give('breakwater_coin');
  hub.advance(1000);
  player.give('cones_tip');
  player.give('cones_tip');
  player.give('hpos_skin_nobu');
  player.give('pet_starter');
  assert.throws(() => player.give('no_such_item'));
  const { sdk } = await enter(hub, 'nobu');
  const { items } = await sdk.getInventory!();
  const one = (id: string): OwnedItem[] => items.filter((item) => item.id === id);
  assert.deepEqual(one('hpos_skin_nobu'), [{ id: 'hpos_skin_nobu', qty: 1, acquiredAt: NOW, from: 'derived' }], 'the earliest of its two Relics');
  assert.deepEqual(one('cones_tip'), [{ id: 'cones_tip', qty: 1, acquiredAt: NOW + 1000, from: 'relic' }]);
  assert.deepEqual(one('pet_starter'), [{ id: 'pet_starter', qty: 1, acquiredAt: null, from: 'starter' }]);
  assert.equal(new Set(items.map((item) => item.id)).size, items.length);
}

/** No item, goal or rule makes a Ticket in the game whose Tickets only its server grants. */
async function noItemReopensServerTickets(): Promise<void> {
  const hub = newHub();
  const player = hub.player();
  for (const def of CATALOG) player.give(def.id);
  assert.equal(player.items.length, CATALOG.length);
  player.matureOk = true;
  const { sdk, init } = await enter(hub, PB);
  for (const [i, reason] of ['pb_bank', 'pb_drop', 'pb_lobby', 'pb_sell', 'pb_quest'].entries()) {
    await assert.rejects(sdk.earnTickets(5, reason, `earn-${i}`), isCode('server_reason'), reason);
  }
  for (const [i, rule] of ITEM_RULES.entries()) await assert.rejects(sdk.reportEvent(rule.event, rule.match, `event-${i}`), isCode('server_reason'), rule.event);
  for (const goal of goals) assert.deepEqual(await reportGoal(sdk, { ...init, items: [] }, goal), []);
  await assert.rejects(sdk.spendTickets('shop_terminal', 'item_rounds', 1, 'spend'), isCode('server_only'));
  await assert.rejects(sdk.sellItem('shop_terminal', 'item_rounds', 1, 'sell'), isCode('server_only'));
  assert.equal((await sdk.getTicketBalance()).balance, 0);
  assert.equal(player.tickets[PB] ?? 0, 0);

  // Nothing gets a verified item from a browser either, in its own game or in this one.
  const fresh = newHub();
  for (const rule of ITEM_RULES.filter((row) => row.trust === 'verified')) {
    const visit = await enter(fresh, rule.game);
    await assert.rejects(visit.sdk.reportEvent(rule.event, rule.match, `verified-${rule.itemId}`), isCode('server_reason'));
    assert.equal(fresh.player().items.includes(rule.itemId), false);
  }
}

async function doors(): Promise<void> {
  const keys = ['arc_the_remote', 'duel_time_spirit_potion', 'pb_space_goggles', 'hub_v_coin', 'hub_life_medal', 'quantum_cell'];
  const hub = newHub();
  const open = async () => (await enter(hub, 'nobu')).init.gates!.filter((gate) => gate.unlocked).map((gate) => gate.gateId);
  for (const goal of goals) {
    const { sdk, init } = await enter(hub, GOAL_GAMES[goal]);
    await reportGoal(sdk, init, goal);
  }
  const deathbot = await enter(hub, 'hpos10i');
  await deathbot.sdk.reportEvent('hpos10i.boss_defeated', { boss: 'deathbot' }, 'medal');
  assert.equal(hub.player().items.includes('hub_life_medal'), false, 'the medal is held back');
  assert.deepEqual(await open(), [], 'the goals open no door');
  for (const key of keys.slice(0, 5)) hub.player().give(key);
  assert.deepEqual(await open(), ['hub_arcade_vcoin_game']);
  hub.player().give('quantum_cell');
  assert.deepEqual(await open(), ['hub_arcade_vcoin_game', 'hub_hatchery', 'hub_quantum_door'], 'all six do');
}

async function catalogRows(): Promise<void> {
  assert.equal(CATALOG.length, 68);
  const ids = CATALOG.map((def) => def.id);
  assert.equal(new Set(ids).size, 68);
  assert.equal(new Set(CATALOG.map((def) => def.sort)).size, 68);
  for (const id of [...STARTERS, ...Object.values(FROM_RELIC).flat(), ...ITEM_RULES.map((rule) => rule.itemId)]) assert.ok(ids.includes(id), id);
  assert.equal(Object.values(FROM_RELIC).flat().length, 30);
  assert.equal(ITEM_RULES.some((rule) => rule.itemId === PRESIDENT.itemId), false, 'left out');
  assert.equal(ITEM_RULES.length, 18, "eight of today's nine (one is left out, see PRESIDENT), five new goals and five for servers");
  for (const def of CATALOG) {
    assert.match(def.id, /^[a-z][a-z0-9_]{1,47}$/);
    assert.ok(def.name.length >= 1 && def.name.length <= 40, def.id);
    assert.deepEqual([def.maxQty, def.accountBound], [1, true], def.id);
    assert.equal(def.howTo === '', def.status === 'unreleased', def.id);
  }

  // Guests cannot win what a match on the hub's server gives. The Gavel comes from a quest, which they can finish.
  assert.deepEqual(CATALOG.filter((def) => def.signedInOnly).map((def) => def.id), ['racer_racing_stripes', 'fighter_duelist_title', 'duel_spellbreaker_title', 'arcade_player_two_title']);
  // A retired Relic takes what comes only with it along. What is not on sale yet is not out.
  assert.deepEqual(CATALOG.filter((def) => def.status === 'retired').map((def) => def.id), ['dragon_scale', 'pet_soldier', 'duel_staff_shooter']);
  for (const id of ['pet_hopium_sproto', 'pet_coom_sproto']) assert.equal(CATALOG.find((def) => def.id === id)!.status, 'unreleased', id);

  // Every use names a slot the hub accepts, and nothing else does.
  const hub = newHub();
  const plaza = hub.plaza();
  for (const def of CATALOG) plaza.player.give(def.id);
  let seq = 0;
  for (const def of CATALOG) {
    for (const [target, use] of Object.entries(def.uses)) {
      const plazaPet = target === 'hub' && use.slot === 'pet';
      const answer = await plaza.rpc<{ ok: boolean; reason?: string }>('loadout.equip', { v: 1, target, slot: use.slot, itemId: def.id, seq: (seq += 1) });
      assert.deepEqual([answer.ok, answer.reason], plazaPet ? [false, 'bad_slot'] : [true, undefined], `${def.id} in ${target}`);
    }
  }

  // HPOS10I scans the SDK for the 18+ game's id and name: this code refers to that game by SERVER_ONLY_GAME and never names it.
  for (const file of ['inventory.ts', 'entry/inventory.ts', 'mock/items.ts', 'mock/items.gen.ts']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), /people'?s[\s_-]*bitcoin/i, file);
  }
}

function perksAndLooks(): void {
  const defs = new Map<string, ItemDef>(CATALOG.map((def) => [def.id, def]));
  const anchor = defs.get('marina_anchor');
  assert.equal(usableHere(anchor, 'nobu', false)?.kind, 'perk');
  assert.equal(usableHere(anchor, 'nobu', true), null, 'a perk is off in competitive play');
  assert.equal(usableHere(anchor, 'sproto', true)?.slot, 'staff_look', 'a look stays on');
  assert.equal(usableHere(anchor, 'hpos10i', false), null, 'no use there');
  assert.equal(usableHere(defs.get('no_such_item'), 'nobu', false), null);
}

/** Coop Battle and Sproto Arcade have no bundler: they get these functions from the classic script, and nothing else would notice if one went missing. */
async function classicScript(): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), 'hub-sdk-earned-'));
  try {
    const file = join(out, 'hub-sdk.iife.js');
    execFileSync(process.execPath, [fileURLToPath(new URL('../../../scripts/build-sdk-iife.mjs', import.meta.url)), '--unreleased', '--out', file]);
    runInThisContext(readFileSync(file, 'utf8'));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  const { HubSDK } = globalThis as unknown as { HubSDK: typeof import('../src/index') };
  assert.equal(typeof HubSDK.announceEarned, 'function');
  assert.equal(typeof HubSDK.earnedText, 'function');
  assert.notEqual(HubSDK.announceEarned, announceEarned, 'the classic script has its own');
  assert.equal('createInventoryClient' in HubSDK, false, 'the plaza has an import path of its own');
  const hub = newHub();
  const sdk = HubSDK.createHubSdk(hub.page('sproto-arcade', { hash: await hub.enter('sproto-arcade') }).env);
  const init = await sdk.init('sproto-arcade');
  const lines: string[] = [];
  await HubSDK.announceEarned(sdk, init, ({ text }) => lines.push(text), await HubSDK.reportGoal(sdk, init, 'arcade.campaign_complete'));
  assert.deepEqual(lines, [earnedText(CATALOG.find((def) => def.id === 'arc_the_remote')!, TARGET_NAMES)]);
  // The mock hub throws the errors of the classic script while there is one.
  (globalThis as { HubSDK?: unknown }).HubSDK = undefined;
  resetOutboxHandle();
}

/** Every way `equipItem` can say no has its own words, and nothing else is told as a refusal of the hub. */
async function refusedInWords(): Promise<void> {
  const target: GameId = 'sproto-arcade';
  const pet = { target, slot: 'pet', itemId: 'pet_scrapjaw' };
  const hub = newHub();
  const { sdk } = await enter(hub, target);
  const words = async (input: Parameters<NonNullable<HubSdk['equipItem']>>[0] = pet): Promise<string> => equipText(await sdk.equipItem!(input).catch((error: unknown) => error));
  assert.match(await words(), /not on this account/);
  hub.player().give('pet_scrapjaw');
  assert.equal(await words(), '', 'saved: nothing to say');
  assert.match(await words({ ...pet, slot: 'vehicle' }), /cannot be worn there/);
  hub.fail('loadout.equip', { error: 'rate_limited' });
  assert.match(await words(), /too many changes/);
  for (const how of ['offline', 'timeout', 'lost_answer', { error: 'maintenance' }, { error: 'rpc_failed', status: 500 }] as const) {
    hub.fail('loadout.equip', how);
    assert.equal(await words(), 'The hub did not answer, so this change may not be saved.', JSON.stringify(how));
  }
  // A 200 with nothing in it is no answer either. The hub may have saved the change, so the game must not hear "refused".
  const { env } = hub.page(target, { hash: await hub.enter(target) });
  let nothing = true;
  const client: NakamaClient = {
    ...env.client!,
    rpc: async <T>(...call: Parameters<NakamaClient['rpc']>): Promise<T> => {
      const answer = await env.client!.rpc<T>(...call);
      return call[0] === 'loadout.equip' && nothing ? ({} as T) : answer;
    },
  };
  const page = createHubSdk({ ...env, client });
  await page.init(target);
  await assert.rejects(page.equipItem!(pet), (error: unknown) => isCode('rpc_failed')(error) && (error as HubSdkError).retryable && /may not be saved/.test(equipText(error)));
  assert.equal((await page.getInventory!()).worn.game!.slots.pet, 'pet_scrapjaw', 'the hub had saved it');
  nothing = false;
  assert.equal((await page.equipItem!({ ...pet, itemId: null })).ok, true, 'the next change is newer all the same');
  await hub.enter('nobu');
  const ended = await page.equipItem!(pet).catch((error: unknown) => error);
  assert.ok(isCode('session_closed')(ended));
  assert.equal(equipText(ended), 'Your hub session has ended, so nothing changed. Sign in again.');

  assert.match(equipText({ ok: false, reason: 'stale_seq' }), /changed on another screen/);
  assert.match(equipText(await createHubSdk(hub.page(target).env).equipItem!(pet)), /not connected/);
  const older = await enter(newHub({ features: [] }), target);
  assert.match(equipText(await older.sdk.equipItem!(pet).catch((error: unknown) => error)), /does not have items yet/);
  for (const odd of [undefined, null, 'no', {}, { ok: false }, { code: 'toString' }, new TypeError('Failed to fetch')]) assert.match(equipText(odd), /did not answer/);
  assert.equal(new Set(Object.values(ITEM_TEXT)).size, 5);

  assert.deepEqual(readLook({ pet: 'pet_scrapjaw', trail: null, 'Bad Slot': 'x', outfit: '<b>' }), { pet: 'pet_scrapjaw' });
}

await classicScript();
await eachGoalGivesItsItemOnce();
await twoCallsSendOnce();
await finishedLongAgo();
await featuresOff();
await lostAnswers();
await goalNeverThrows();
await ticketCapKeepsTheItem();
await ticketCapBefore017();
await reportedCap();
await equipTwoSlotsAtOnce();
await equipFromTwoTabs();
await catalogOncePerVersion();
await wrongClock();
await changesOfOneAccount();
await loginThatEnded();
await callOfThePlayerBefore();
await changeThatWaits();
await readDuringChanges();
await factsOfAGoal();
await earnedNews();
await plazaLookInGames();
await matureItems();
await ownedOnce();
await noItemReopensServerTickets();
await doors();
await catalogRows();
await refusedInWords();
perksAndLooks();
resetOutboxHandle();
delete (globalThis as { indexedDB?: unknown }).indexedDB;
console.log('hub-sdk inventory tests ok');
