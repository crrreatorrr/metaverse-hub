// 0.17.0: items, what is worn, and the goals that games report, through the real SDK on the mock hub.
// The single RPC answers are in contract/items.json; here is what needs a page, two tabs or a second visit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IDBFactory } from 'fake-indexeddb';
import { reportGoal, usableHere, type GoalEvent, type ItemDef, type OwnedItem } from '../src/entry/inventory';
import { createMockHub, type MockHub, type MockHubOptions } from '../src/entry/mock';
import { HUB_FEATURES, type HubFeature } from '../src/features';
import { HubSdkError, createHubSdk, type GameId, type HubSdk, type InitResult } from '../src/index';
import { GOALS, createInventoryClient } from '../src/inventory';
import { resetOutboxHandle } from '../src/live';
import { itemsArea } from '../src/mock/items';
import { CATALOG, CATALOG_VERSION, FROM_RELIC, ITEM_RULES, STARTERS } from '../src/mock/items.gen';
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

/** Duel's second boss pays 20 Tickets and gives a pet. At the cap the Tickets are refused and the pet stays. */
async function ticketCapKeepsTheItem(): Promise<void> {
  const hub = newHub();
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
  const hub = newHub({ features: [] });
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
  const extra = ['pet_baby_sproto', 'pet_coom_sproto', 'pet_hopium_sproto'];
  const at = ITEM_RULES.length;
  ITEM_RULES.push(...extra.map((itemId, n) => ({ game: 'nobu' as const, event: 'test.goal', match: { n }, itemId, trust: 'reported' as const })));
  try {
    const browser = ITEM_RULES.slice(0, at).filter((rule) => rule.trust === 'reported' && rule.game !== PB && !rule.held);
    assert.equal(browser.length, 10);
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
    assert.deepEqual(await test(sdk, 1, 'n1'), [extra[1]], 'the twelfth');
    assert.deepEqual(await test(sdk, 2, 'n2'), []);
    hub.advance(DAY);
    const tomorrow = await enter(hub, 'nobu');
    assert.deepEqual(await test(tomorrow.sdk, 2, 'n3'), [extra[2]]);
  } finally {
    ITEM_RULES.splice(at);
  }
  // The real rules never reach the cap: a rule that makes it 13 needs a higher cap first.
  const reachable = ITEM_RULES.filter((rule) => rule.trust === 'reported' && !rule.held && !rule.requires);
  assert.ok(new Set(reachable.map((rule) => rule.itemId)).size <= 12);
}

/** A game that changes two slots at once. The hub keeps one `seq` per row, so they must arrive in order. */
async function equipTwoSlotsAtOnce(): Promise<void> {
  const sent: { slot: string; seq: number; answer: (error?: Error) => void }[] = [];
  const client = createInventoryClient({
    now: () => 5_000,
    call: <T>(_id: string, body: object) => new Promise<T>((resolve, reject) => {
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
  assert.deepEqual(sent.map(({ slot, seq }) => [slot, seq]), [['trail', 5_000], ['raft', 5_001], ['title', 5_001]]);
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
  assert.equal(first.defs.get('pb_gavel')!.howTo, "Finish the quest The Way Out in The People's Bitcoin.");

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
  assert.equal(CATALOG.length, 66);
  const ids = CATALOG.map((def) => def.id);
  assert.equal(new Set(ids).size, 66);
  assert.equal(new Set(CATALOG.map((def) => def.sort)).size, 66);
  for (const id of [...STARTERS, ...Object.values(FROM_RELIC).flat(), ...ITEM_RULES.map((rule) => rule.itemId)]) assert.ok(ids.includes(id), id);
  assert.equal(Object.values(FROM_RELIC).flat().length, 30);
  assert.equal(ITEM_RULES.length, 17, "today's nine, five new goals and three for servers");
  for (const def of CATALOG) {
    assert.match(def.id, /^[a-z][a-z0-9_]{1,47}$/);
    assert.ok(def.name.length >= 1 && def.name.length <= 40, def.id);
    assert.deepEqual([def.maxQty, def.accountBound], [1, true], def.id);
    assert.equal(def.howTo === '', def.status === 'unreleased', def.id);
  }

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

  // HPOS10I scans the SDK for the 18+ game's id and name: this code takes both from SERVER_ONLY_GAME.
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
await plazaLookInGames();
await matureItems();
await ownedOnce();
await noItemReopensServerTickets();
await doors();
await catalogRows();
perksAndLooks();
resetOutboxHandle();
delete (globalThis as { indexedDB?: unknown }).indexedDB;
console.log('hub-sdk inventory tests ok');
