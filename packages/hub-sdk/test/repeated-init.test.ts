// A game that calls `init` more than once in one page load: again after an ending, two calls at the same time, or with
// another player's session (docs/contracts/sign-in-import.md §3.5 and §15.1). The real SDK on the mock hub, one case for
// each thing that 0.17.1 repaired, and then logins in random order.
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createMockHub, type MockHub, type MockHubOptions, type MockPage } from '../src/entry/mock';
import { HubSdkError, createHubSdk, createProgressStore, type GameId, type HubSdk, type HubSdkEnv, type InitResult, type ProgressStore } from '../src/index';
import { resetOutboxHandle } from '../src/live';

const HOUR = 3_600_000;
const GAME: GameId = 'nobu';
const PUP = 'pet_kennel_pup';
const TRAIL = 'hpos_speed_trail';
const SIGNED_OUT = { status: 'ended', reason: 'signed_out', savesContinue: false } as const;
const wait = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
console.warn = () => undefined;

async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; !done(); i += 1) {
    assert.ok(i < 400, `still waiting: ${what}`);
    await wait(25);
  }
}

function newHub(options: MockHubOptions = {}): MockHub {
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = new IDBFactory();
  resetOutboxHandle();
  return createMockHub(options);
}

type Call = NonNullable<HubSdkEnv['client']>['rpc'];
interface Tab { hub: MockHub; page: MockPage; env: HubSdkEnv; sdk: HubSdk }

/** A page whose SDK has not started. Rewards wait in the browser, as on a real page. */
function pageOf(hub: MockHub, page: MockPage): Tab {
  const env: HubSdkEnv = { ...page.env, client: { ...page.env.client!, outbox: undefined } };
  return { hub, page, env, sdk: createHubSdk(env) };
}

async function enter(hub: MockHub, player?: string): Promise<Tab & { init: InitResult }> {
  const tab = pageOf(hub, hub.page(GAME, { hash: await hub.enter(GAME, { player }) }));
  return { ...tab, init: await tab.sdk.init(GAME) };
}

/** A game was opened in the same tab, and the browser's Back has shown this page again: the tab has that session. */
async function openThere({ hub, env }: Tab, player: string): Promise<Tab> {
  const page = hub.page(GAME, { hash: await hub.enter(GAME, { player }) });
  page.env.session = env.session;
  const tab = pageOf(hub, page);
  await tab.sdk.init(GAME);
  return tab;
}

const signOut = (hub: MockHub, player?: string): Promise<unknown> => hub.plaza(player).rpc('account.sign_out');

/** Runs `before` ahead of every call of `id`. */
function ahead({ env }: Tab, id: string, before: () => unknown): void {
  const { rpc } = env.client!;
  env.client!.rpc = (async (...call: Parameters<Call>) => {
    if (call[0] === id) await before();
    return rpc(...call);
  }) as Call;
}

/** Holds the answer to the next call of `id` back until `go()`. The hub has done the work by then. */
function holdBack({ env }: Tab, id: string): { there: Promise<void>; go(): void } {
  const { rpc } = env.client!;
  let go!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>((resolve) => { go = resolve; });
  const there = new Promise<void>((resolve) => { arrived = resolve; });
  let held = false;
  env.client!.rpc = (async (...call: Parameters<Call>) => {
    if (call[0] !== id || held) return rpc(...call);
    held = true;
    const answer = rpc(...call);
    await answer.catch(() => undefined);
    arrived();
    await gate;
    return answer;
  }) as Call;
  return { there, go };
}

const failures: string[] = [];
async function check(what: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    failures.push(`${what}\n${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
}

/** How an `init` can end without a session of its own. */
const EMPTY_HANDED: Record<string, (tab: Tab) => Promise<unknown>> = {
  'no ticket': ({ sdk }) => sdk.init(GAME),
  'a refused ticket': async ({ env, sdk }) => {
    env.writeHash!('#t=not-a-ticket');
    await assert.rejects(sdk.init(GAME));
  },
  'no answer to the ticket': async ({ hub, env, sdk }) => {
    env.writeHash!(await hub.enter(GAME));
    hub.fail('authenticateCustom', 'offline');
    await assert.rejects(sdk.init(GAME));
    env.writeHash!('');
  },
};

// --- The login was over before this page loaded. ---
for (const [how, again] of Object.entries(EMPTY_HANDED)) {
  await check(`over at page load, then ${how}`, async () => {
    const hub = newHub();
    const before = await enter(hub);
    await signOut(hub);
    const tab = pageOf(hub, before.page.reload());
    await tab.sdk.init(GAME);
    const ended = { ...SIGNED_OUT, atLoad: true };
    assert.deepEqual(tab.sdk.sessionState!(), ended);
    for (let i = 0; i < 2; i += 1) {
      await again(tab);
      assert.deepEqual([tab.sdk.sessionState!(), tab.sdk.getSession!()], [ended, null]);
      assert.equal((await tab.sdk.earnTickets(5, 'level_end', `r${i}`)).reason, 'no_session', 'nobody plays here as that player');
    }
    tab.sdk.exit('back');
    assert.match(tab.page.left() ?? '', /#from=nobu$/);
    assert.deepEqual(tab.sdk.sessionState!(), { status: 'none' });
    // From here on it is over with that ending.
    await tab.sdk.init(GAME);
    assert.deepEqual(tab.sdk.sessionState!(), { status: 'none' });
  });
}
await check('over at page load, then another game on this page', async () => {
  const hub = newHub();
  const before = await enter(hub);
  await signOut(hub);
  const { sdk } = pageOf(hub, before.page.reload());
  await sdk.init(GAME);
  await sdk.init('hpos10i');
  assert.deepEqual(sdk.sessionState!(), { status: 'none' });
});

// --- A hub that cannot say why (older than 0.17.0) has closed the session. The reason stays. ---
for (const [how, again] of Object.entries(EMPTY_HANDED)) {
  await check(`an older hub closed the session, then ${how}`, async () => {
    const hub = newHub({ features: [] });
    const before = await enter(hub);
    hub.fail('tickets.earn', 'offline');
    await assert.rejects(before.sdk.earnTickets(5, 'level_end', 'r1'));
    await hub.enter('sproto');
    const tab = pageOf(hub, before.page.reload());
    await tab.sdk.init(GAME);
    const was = tab.sdk.sessionState!();
    assert.deepEqual(was, { status: 'ended', reason: 'closed', savesContinue: false, atLoad: true });
    await again(tab);
    assert.deepEqual(tab.sdk.sessionState!(), was);
  });
}

// The first `init` of a page: its waiting reward meets the ending, and the login is renewed on the way. That happens for each
// call when the clock is this far ahead, and with a right clock in the last minutes of the two hours that a login lasts.
for (const renewed of ['the clock is hours ahead', 'the login is nearly over'] as const) {
  for (const older of [true, false]) {
    await check(`${older ? 'an older hub closed the session' : 'another game is opened while the page loads'}, and ${renewed}`, async () => {
      const hub = newHub(older ? { features: [] } : {});
      const before = await enter(hub);
      hub.fail('tickets.earn', 'offline');
      await assert.rejects(before.sdk.earnTickets(5, 'level_end', 'r1'));
      const page = before.page.reload();
      if (renewed === 'the clock is hours ahead') page.env.now = () => hub.now() + 5 * HOUR;
      else hub.advance(2 * HOUR - 120_000);
      const tab = pageOf(hub, page);
      let opened = false;
      const openOther = async (): Promise<void> => {
        if (!opened) await hub.enter('sproto');
        opened = true;
      };
      if (older) await openOther();
      else ahead(tab, 'tickets.earn', openOther);
      const { waiting } = await tab.sdk.init(GAME);
      assert.ok(hub.calls('sessionRefresh').length > 0, 'the login was renewed');
      assert.deepEqual(tab.sdk.sessionState!(), older ? { status: 'ended', reason: 'closed', savesContinue: false, atLoad: true } : { status: 'ended', reason: 'superseded', savesContinue: true });
      assert.equal(waiting, older ? undefined : 1);
      tab.sdk.exit('done');
      await enter(hub);
      assert.equal(hub.player().tickets[GAME], 5, 'the next visit brings it');
    });
  }
}

// --- A listener acts when it hears of the ending again. ---
for (const act of ['exit', 'init'] as const) {
  await check(`a listener calls ${act}() when the ending is put back`, async () => {
    const hub = newHub();
    const tab = await enter(hub);
    hub.advance(6 * HOUR);
    await tab.sdk.rpc!('profile.get');
    assert.equal(tab.sdk.sessionState!().status, 'ended');
    let next: Promise<unknown> | null = null;
    const ticket = await hub.enter(GAME);
    tab.sdk.onSessionState!((state) => {
      if (state.status !== 'ended' || next) return;
      if (act === 'exit') tab.sdk.exit('over');
      else {
        tab.env.writeHash!(ticket);
        next = tab.sdk.init(GAME);
      }
    });
    hub.fail('profile.get', 'offline');
    await tab.sdk.init(GAME);
    await next;
    if (act === 'exit') assert.deepEqual([tab.sdk.getSession!(), tab.sdk.sessionState!()], [null, { status: 'none' }]);
    else assert.deepEqual([tab.sdk.getSession!()?.playerId, tab.sdk.sessionState!().status], [hub.player().id, 'live']);
  });
}

// --- Two calls at the same time, and neither opens a session. ---
for (const before of ['live', 'expired', 'signed out', 'signed out at load'] as const) {
  await check(`two calls at once without an answer: ${before}`, async () => {
    const hub = newHub();
    let tab: Tab = await enter(hub);
    if (before === 'expired') hub.advance(6 * HOUR);
    if (before.startsWith('signed out')) await signOut(hub);
    if (before === 'signed out at load') tab = pageOf(hub, tab.page.reload());
    if (before === 'signed out at load') await tab.sdk.init(GAME);
    else await tab.sdk.rpc!('profile.get').catch(() => undefined);
    const was = [tab.sdk.sessionState!(), tab.sdk.supports!('items.v1'), tab.sdk.getSession!()?.playerId];
    assert.deepEqual(was.slice(1), before.startsWith('signed out') ? [false, undefined] : [true, hub.player().id]);
    hub.network('offline');
    await Promise.all([tab.sdk.init(GAME), tab.sdk.init(GAME), wait().then(() => tab.sdk.init(GAME))]);
    assert.deepEqual([tab.sdk.sessionState!(), tab.sdk.supports!('items.v1'), tab.sdk.getSession!()?.playerId], was);
    // The same with tickets that get no answer.
    const refused = async (): Promise<void> => {
      tab.env.writeHash!('#t=no-answer');
      await assert.rejects(tab.sdk.init(GAME));
    };
    await Promise.all([refused(), refused()]);
    assert.deepEqual([tab.sdk.sessionState!(), tab.sdk.supports!('items.v1'), tab.sdk.getSession!()?.playerId], was);
  });
}

// --- A waiting reward brings an item. One of the calls that overlap names it, and that one has it in its list. ---
/** The player has earned the item, and its answer was lost, or never came to the hub. */
async function pupWaits(lost: 'offline' | 'lost_answer'): Promise<Tab> {
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('session.event', lost);
  await assert.rejects(tab.sdk.reportEvent('nobu.kennel_complete', { all: true }, 'pup'));
  return pageOf(hub, tab.page.reload());
}
const names = (results: InitResult[]): number[] => results.flatMap((result, i) => (result.newItems?.includes(PUP) ? [i] : []));

for (const lost of ['offline', 'lost_answer'] as const) {
  await check(`one call alone names the item, ${lost}`, async () => {
    const tab = await pupWaits(lost);
    const results = [await tab.sdk.init(GAME), await tab.sdk.init(GAME)];
    assert.deepEqual(names(results), [0]);
    assert.ok(results.every((result) => result.items!.includes(PUP)));
  });
  await check(`two calls at once, ${lost}`, async () => {
    const tab = await pupWaits(lost);
    const results = await Promise.all([tab.sdk.init(GAME), tab.sdk.init(GAME)]);
    assert.deepEqual(names(results), [1]);
    assert.ok(results[1]!.items!.includes(PUP));
  });
  for (const at of ['session.event', 'profile.get'] as const) {
    await check(`a second call while the first waits for ${at}, ${lost}`, async () => {
      const tab = await pupWaits(lost);
      // The first look of the first call is through: the held answer is the row's, or the second look's.
      const row = holdBack(tab, 'session.event');
      const first = tab.sdk.init(GAME);
      await row.there;
      let held = row;
      if (at === 'profile.get') {
        held = holdBack(tab, 'profile.get');
        row.go();
        await held.there;
      }
      const second = tab.sdk.init(GAME);
      await wait(20);
      held.go();
      const results = [await first, await second];
      assert.equal(names(results).length, 1, `named by ${names(results)}`);
      assert.ok(results[names(results)[0]!]!.items!.includes(PUP));
    });
  }
}
await check('the newer call is refused: the next one names the item', async () => {
  const tab = await pupWaits('offline');
  const row = holdBack(tab, 'session.event');
  const first = tab.sdk.init(GAME);
  await row.there;
  let refuse!: () => void;
  const gate = new Promise<void>((resolve) => { refuse = resolve; });
  tab.env.client!.authenticateCustom = async () => {
    await gate;
    throw new HubSdkError('auth_failed', 'The ticket has expired', 401);
  };
  tab.env.writeHash!('#t=expired');
  const second = assert.rejects(tab.sdk.init(GAME));
  row.go();
  const results = [await first];
  refuse();
  await second;
  results.push(await tab.sdk.init(GAME), await tab.sdk.init(GAME));
  assert.deepEqual(names(results), [1]);
});

for (const how of ['a ticket', 'the browser\'s Back'] as const) {
  await check(`the newer call brings another player, by ${how}: the next one of the player before names the item`, async () => {
    const tab = await pupWaits('offline');
    const row = holdBack(tab, 'session.event');
    const first = tab.sdk.init(GAME);
    await row.there;
    const his = how === 'a ticket' ? null : await openThere(tab, 'player-2');
    if (!his) tab.env.writeHash!(await tab.hub.enter(GAME, { player: 'player-2' }));
    // His session opens on this page only after the first call is through.
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const { authenticateCustom, rpc } = tab.env.client!;
    tab.env.client!.authenticateCustom = async (...call) => {
      await gate;
      return authenticateCustom!(...call);
    };
    const token = his?.sdk.getSession!()?.token;
    tab.env.client!.rpc = (async (...call: Parameters<Call>) => {
      if (token && call[2]?.token === token) await gate;
      return rpc(...call);
    }) as Call;
    const second = tab.sdk.init(GAME);
    row.go();
    const results = [await first];
    open();
    results.push(await second);
    tab.env.writeHash!(await tab.hub.enter(GAME));
    results.push(await tab.sdk.init(GAME));
    assert.deepEqual([results.map(({ playerId }) => playerId), names(results)], [['player-1', 'player-2', 'player-1'], [2]]);
  });
}

// --- `equipItem` is answered while a later `init` is on its way. ---
const putOn = (sdk: HubSdk, itemId: string | null = TRAIL): Promise<unknown> => sdk.equipItem!({ target: GAME, slot: 'trail', itemId });
for (const how of ['the hub answered before the change', 'the hub does not answer', 'a new ticket of the same player'] as const) {
  for (const change of ['on', 'off'] as const) {
    await check(`put ${change} while ${how}`, async () => {
      const hub = newHub();
      hub.player().give(TRAIL);
      const tab = await enter(hub);
      if (change === 'off') await putOn(tab.sdk);
      const answer = holdBack(tab, 'loadout.equip');
      const { rpc } = tab.env.client!;
      let asked = false;
      let changed: Promise<unknown> | null = null;
      tab.env.client!.rpc = (async (...call: Parameters<Call>) => {
        if (call[0] !== 'profile.get' || asked) return rpc(...call);
        asked = true;
        if (how === 'the hub does not answer') {
          answer.go();
          await changed;
          throw new TypeError('Failed to fetch');
        }
        // This answer is from before the change, and comes after it.
        const profile = { ...(await rpc<object>(...(call as Parameters<typeof rpc>))), worn: change === 'on' ? {} : { trail: TRAIL } };
        answer.go();
        await changed;
        return profile;
      }) as Call;
      changed = putOn(tab.sdk, change === 'on' ? TRAIL : null);
      await answer.there;
      if (how === 'a new ticket of the same player') tab.env.writeHash!(await hub.enter(GAME));
      const { worn } = await tab.sdk.init(GAME);
      assert.equal(asked, true);
      assert.deepEqual(worn, change === 'on' ? { trail: TRAIL } : {});
      // Known from then on, also for a call that gets no answer.
      hub.network('offline');
      assert.deepEqual((await tab.sdk.init(GAME)).worn, worn);
    });
  }
}
await check('a change that got no answer: the look is not known', async () => {
  const hub = newHub();
  hub.player().give(TRAIL);
  const { sdk } = await enter(hub);
  hub.fail('loadout.equip', 'lost_answer');
  await assert.rejects(putOn(sdk));
  hub.network('offline');
  assert.equal((await sdk.init(GAME)).worn, undefined);
});
// The hub leaves an 18+ item out of the row when the player has not said yes, or has taken it back in the plaza.
const RAFT = 'test_raft_18';
for (const said of ['yes', 'no', 'no, and the item list was open'] as const) {
  await check(`an 18+ item in another slot, and the player says ${said}`, async () => {
    const hub = newHub({ player: { matureOk: true }, items: [{ id: RAFT, mature: true, uses: { nobu: { slot: 'raft', kind: 'look', text: '' } } }] });
    for (const id of [RAFT, TRAIL]) hub.player().give(id);
    await (await enter(hub)).sdk.equipItem!({ target: GAME, slot: 'raft', itemId: RAFT });
    const { sdk, init } = await enter(hub);
    assert.deepEqual(init.worn, { raft: RAFT });
    if (said === 'no, and the item list was open') await sdk.getInventory!();
    if (said !== 'yes') await hub.plaza().rpc('account.mature_set', { ok: false });
    await putOn(sdk);
    hub.network('offline');
    assert.deepEqual((await sdk.init(GAME)).worn, said === 'yes' ? { raft: RAFT, trail: TRAIL } : undefined);
    hub.network('up');
    assert.deepEqual((await sdk.init(GAME)).worn, said === 'yes' ? { raft: RAFT, trail: TRAIL } : { trail: TRAIL });
  });
}
await check('what is worn in the plaza stays in the look, although the row of the game does not name it', async () => {
  const hub = newHub();
  for (const id of ['racer_racing_stripes', TRAIL]) hub.player().give(id);
  await hub.plaza().rpc('loadout.equip', { v: 1, target: 'hub', slot: 'trail', itemId: TRAIL, seq: hub.now() });
  const { sdk, init } = await enter(hub);
  assert.deepEqual(init.worn, { trail: TRAIL });
  await sdk.equipItem!({ target: GAME, slot: 'raft', itemId: 'racer_racing_stripes' });
  hub.network('offline');
  assert.deepEqual((await sdk.init(GAME)).worn, { raft: 'racer_racing_stripes', trail: TRAIL });
});
await check('changed on another device since: the hub has the newest look', async () => {
  const hub = newHub();
  hub.player().give(TRAIL);
  const tab = await enter(hub);
  await putOn(tab.sdk);
  await wait(5);
  await putOn((await enter(hub)).sdk, null);
  assert.deepEqual((await tab.sdk.init(GAME)).worn, {});
});

// --- A store is attached as soon as the state is `live`, while the `init` that brings its player still sends rewards. ---
interface Level { level: number }
interface Arrival { hub: MockHub; tab: Tab; errors: unknown[]; through(): Promise<InitResult>; newStore(): ProgressStore<Level>; unsynced(player: string): boolean }

/** The page is `player-1`'s, and `player-2`'s session is on its way: that `init` still waits for the answer to a reward. */
async function arrival(before?: (tab: Tab, newStore: () => ProgressStore<Level>) => Promise<void>): Promise<Arrival> {
  const hub = newHub();
  const tab = await enter(hub);
  const errors: unknown[] = [];
  const newStore = (): ProgressStore<Level> => createProgressStore({
    key: 'progress',
    storage: tab.page.env.local!,
    pushDelayMs: HOUR,
    retryDelayMs: 30,
    model: { empty: () => ({ level: 0 }), normalize: (raw) => ({ level: Number((raw as Level | null)?.level) || 0 }), merge: (a, b) => (a.level > b.level ? a : b) },
    onError: (error) => errors.push(error),
  });
  await before?.(tab, newStore);
  const his = await openThere(tab, 'player-2');
  await his.sdk.writeSave!({ level: 7 });
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(his.sdk.earnTickets(5, 'level_end', 'waits'));
  const row = holdBack(tab, 'tickets.earn');
  const init = tab.sdk.init(GAME);
  await row.there;
  const through = (): Promise<InitResult> => {
    row.go();
    return init;
  };
  return { hub, tab, errors, through, newStore, unsynced: (player) => tab.page.env.local!.getItem(`progress@${player}:unsynced`) === '1' };
}

await check('a progress store attached while its player arrives', async () => {
  let attached: Promise<void> | null = null;
  let store!: ProgressStore<Level>;
  const { hub, errors, through } = await arrival(async ({ sdk }, newStore) => {
    store = newStore();
    await store.attach(sdk, sdk.getSession!()!.playerId);
    sdk.onSessionState!((state) => {
      if (state.status === 'live') attached = store.attach(sdk, sdk.getSession!()!.playerId);
    });
  });
  assert.ok(attached, 'the game has heard of him');
  await wait(150);
  assert.deepEqual([store.owner(), store.sync()], [{ kind: 'account', playerId: 'player-2' }, 'syncing']);
  assert.equal((await through()).playerId, 'player-2');
  await attached;
  assert.deepEqual([store.get(), store.sync(), errors], [{ level: 7 }, 'synced', []]);
  assert.equal(hub.player().save(GAME).data, null, 'nothing went to the player before');
});

// He leaves, or signs out, before that `init` is through. Nothing is saved then, and the store does not say that it is.
for (const how of ['exit()', 'a sign-out'] as const) {
  for (const closing of [false, true]) {
    await check(`a progress store attached while its player arrives, then ${how}${closing ? ', and the page was hidden before' : ''}`, async () => {
      const { hub, tab, through, newStore, unsynced } = await arrival(async ({ page }) => {
        // From a visit whose last save did not arrive.
        page.env.local!.setItem('progress@player-2', '{"level":9}');
        page.env.local!.setItem('progress@player-2:unsynced', '1');
      });
      const store = newStore();
      const attached = store.attach(tab.sdk, 'player-2');
      if (closing) store.flushKeepalive();
      await wait(10);
      if (how === 'exit()') tab.sdk.exit('back');
      else {
        await signOut(hub, 'player-2');
        await tab.sdk.rpc!('profile.get').catch(() => undefined);
      }
      assert.equal(tab.sdk.getSession!(), null);
      await attached;
      await through();
      await wait(100);
      assert.deepEqual([store.sync(), store.get(), unsynced('player-2')], ['error', { level: 9 }, true]);
      assert.deepEqual(hub.player('player-2').save(GAME).data, { level: 7 });
      // His next visit brings it to the cloud.
      const next = await enter(hub, 'player-2');
      await store.attach(next.sdk, 'player-2');
      assert.deepEqual([store.sync(), unsynced('player-2'), hub.player('player-2').save(GAME).data], ['synced', false, { level: 9 }]);
    });
  }
}

// An object without `getSession` cannot say whose session it is: what it refuses while a player arrives stays refused.
for (const refused of ['read', 'write', 'last save'] as const) {
  await check(`the ${refused} of the player before is refused, through an object without getSession`, async () => {
    let store!: ProgressStore<Level>;
    let read: ReturnType<typeof holdBack> | null = null;
    let sent: Promise<void> = Promise.resolve();
    const { hub, through, unsynced } = await arrival(async (tab, newStore) => {
      const { loadSave, writeSave, onBeforeExit } = tab.sdk;
      store = newStore();
      await store.attach({ loadSave, writeSave, onBeforeExit }, 'player-1');
      store.update(() => ({ level: 42 }));
      if (refused !== 'write') return;
      // The hub has answered the read before the other player comes.
      read = holdBack(tab, 'save.get');
      sent = store.flush();
      await read.there;
    });
    if (refused === 'read') sent = store.flush();
    if (refused === 'write') read!.go();
    if (refused === 'last save') assert.equal(store.flushKeepalive(), true);
    await wait(10);
    assert.equal((await through()).playerId, 'player-2');
    await sent;
    await wait(200);
    // Played on, until the game moves the store.
    store.update(() => ({ level: 43 }));
    await store.flush();
    assert.deepEqual(hub.player('player-2').save(GAME).data, { level: 7 }, 'his save is his own');
    assert.deepEqual([store.sync(), store.get(), unsynced('player-1')], ['error', { level: 43 }, true]);
    const back = await enter(hub);
    await store.attach(back.sdk, 'player-1');
    assert.deepEqual([store.sync(), hub.player().save(GAME).data], ['synced', { level: 43 }]);
  });
}

// --- A waiting row was too early, and this device's clock is hours off. ---
for (const off of [-5 * HOUR, 5 * HOUR]) {
  for (const heard of ['earlier', 'never'] as const) {
    await check(`the clock is ${off / HOUR} hours off, and the hub's time was heard ${heard}`, async () => {
      const hub = newHub();
      const before = await enter(hub);
      hub.fail('tickets.earn', 'offline');
      await assert.rejects(before.sdk.earnTickets(5, 'level_end', 'r1'));
      const page = before.page.reload();
      page.env.now = () => hub.now() + off;
      const tab = pageOf(hub, page);
      if (heard === 'earlier') {
        hub.fail('tickets.earn', 'offline');
        await tab.sdk.init(GAME);
      }
      const at = hub.now() + 400;
      ahead(tab, 'tickets.earn', () => {
        if (hub.now() < at) throw new HubSdkError('too_soon', 'Too soon', undefined, undefined, undefined, undefined, { retryAt: at });
      });
      hub.fail('profile.get', 'offline');
      assert.equal((await tab.sdk.init(GAME)).waiting, 1);
      await until(() => hub.player().tickets[GAME] === 5, 'the row is sent at its time');
      tab.sdk.exit('done');
    });
  }
}
await check('the clock is put right while the row waits', async () => {
  const hub = newHub();
  const before = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(before.sdk.earnTickets(5, 'level_end', 'r1'));
  const page = before.page.reload();
  let off = 5 * HOUR;
  page.env.now = () => hub.now() + off;
  const tab = pageOf(hub, page);
  hub.fail('tickets.earn', { error: 'too_soon', retryAt: hub.now() + 400 });
  assert.equal((await tab.sdk.init(GAME)).waiting, 1);
  off = 0;
  hub.network('offline');
  await tab.sdk.init(GAME);
  hub.network('up');
  await until(() => hub.player().tickets[GAME] === 5, 'the row is sent at its time');
  tab.sdk.exit('done');
});

// --- Logins in random order: tickets, the tab's session, refusals, sign-outs, and what is earned between them. ---
// In half of the walks one login comes at a time. In the other half two or three overlap, and the answers come in any
// order. HUB_WALKS sets how many there are, HUB_WALK names one seed to run alone.
const PLAYERS = ['ann', 'bob', 'cara'];

/** The same numbers for the same seed. */
function numbers(seed: number): (below: number) => number {
  let n = seed;
  return (below) => {
    n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

async function walk(seed: number): Promise<void> {
  const roll = numbers(seed);
  const pick = <T>(list: readonly T[]): T => list[roll(list.length)]!;
  const overlap = seed % 2 === 1;
  const hub = newHub();
  for (const player of PLAYERS) hub.player(player).give(TRAIL);
  const tab = pageOf(hub, hub.page(GAME));
  const { env, sdk } = tab;
  const real = { ...env.client! };
  const late = async (): Promise<void> => { if (overlap) for (let i = roll(6); i > 0; i -= 1) await wait(); };
  /** Tickets get their answer or not, as each login says. */
  const unanswered = new Set<string>();
  env.client!.authenticateCustom = async (...call) => {
    await late();
    if (unanswered.has(call[0])) throw new TypeError('Failed to fetch');
    try {
      return await real.authenticateCustom!(...call);
    } finally {
      await late();
    }
  };
  env.client!.rpc = (async (...call: Parameters<Call>) => {
    await late();
    try {
      return await real.rpc(...call);
    } finally {
      await late();
    }
  }) as Call;

  const steps: string[] = [];
  /** Whose page it is, as the player sees it: also after their login has ended here. */
  let shown: string | null = null;
  /** Key of a reward to who must get it, and how. Null: nobody. */
  const due = new Map<string, string | null>();
  const looks = new Map<string, string | null>();
  /** A change of theirs was not answered with a look, so an `init` without an answer says nothing about it. */
  const unsure = new Set<string>();
  const known = new Set<string>();
  const say = (what: string): string => `seed ${seed}, ${what} after ${steps.join(', ')}`;

  /** What `init` answered on the other pages of this tab. */
  let elsewhere: InitResult[] = [];
  /** One login. Resolves with what `init` answered on this page. */
  async function login(): Promise<InitResult[]> {
    const how = pick(['ticket', 'ticket', 'ticket', 'back', 'back', 'plain', 'plain', 'refused', 'silent'] as const);
    const player = pick(PLAYERS);
    steps.push(how === 'ticket' || how === 'back' || how === 'silent' ? `${how} ${player}` : how);
    if (how === 'back') {
      const page = hub.page(GAME, { hash: await hub.enter(GAME, { player }) });
      page.env.session = env.session;
      elsewhere.push(await pageOf(hub, page).sdk.init(GAME));
      return [await sdk.init(GAME)];
    }
    if (how === 'plain') return [await sdk.init(GAME)];
    const hash = how === 'refused' ? `#t=bad-${steps.length}` : await hub.enter(GAME, { player });
    if (how === 'silent') unanswered.add(`t:${hash.slice(3)}`);
    env.writeHash!(hash);
    if (how === 'ticket') return [await sdk.init(GAME)];
    await assert.rejects(sdk.init(GAME), say('a ticket without an answer'));
    if (env.readHash!() === hash) env.writeHash!('');
    return [];
  }

  /** A session, and only with one the state says that something is saved. */
  function agrees(): void {
    const session = sdk.getSession!();
    const state = sdk.sessionState!();
    const saves = state.status === 'live' || (state.status === 'ended' && state.savesContinue);
    assert.equal(saves, session !== null, say(`the state is ${JSON.stringify(state)}, and the session ${session ? session.playerId : 'null'}`));
    shown = session?.playerId ?? (state.status === 'ended' && !state.atLoad ? shown : null);
    if (session) {
      if (sdk.supports!('items.v1')) known.add(session.playerId);
      else assert.ok(!known.has(session.playerId), say('what the hub can do is forgotten'));
    }
  }

  let rewards = 0;
  let mids = 0;
  async function earn(): Promise<void> {
    const key = `r${(rewards += 1)}`;
    const mode = sdk.sessionState!().status === 'live' && roll(2) ? 'lost' : 'sent';
    steps.push(`earn ${key} ${mode}`);
    if (mode === 'lost') hub.fail('tickets.earn', 'offline');
    const player = shown;
    const answer = await sdk.earnTickets(1, 'level_end', key).catch((error: unknown) => error);
    if (answer instanceof Error) {
      assert.ok(mode === 'lost' ? answer instanceof TypeError : (answer as HubSdkError).details?.queued, say(`${key}: ${answer}`));
      assert.ok(player, say(`${key} waits, but for whom?`));
      due.set(key, player);
    } else {
      const { ok } = answer as { ok?: boolean };
      assert.equal(ok === false, player === null, say(`${key} was answered ${JSON.stringify(answer)} for ${player}`));
      due.set(key, player);
    }
  }

  async function act(): Promise<void> {
    const what = pick(['earn', 'earn', 'out', 'elsewhere', 'wear', 'pup'] as const);
    if (what === 'earn') return earn();
    const player = pick(PLAYERS);
    if (what === 'out') {
      steps.push(`${player} signs out`);
      await signOut(hub, player);
    } else if (what === 'elsewhere') {
      steps.push(`${player} opens another game`);
      await hub.enter('sproto', { player });
    } else if (shown && sdk.sessionState!().status === 'live') {
      if (what === 'pup') {
        steps.push('the pup waits');
        hub.fail('session.event', 'offline');
        await assert.rejects(sdk.reportEvent('nobu.kennel_complete', { all: true }, `pup-${shown}`));
      } else {
        const itemId = pick([TRAIL, null]);
        steps.push(`wear ${itemId}`);
        const wearer = shown;
        const answer = await sdk.equipItem!({ target: GAME, slot: 'trail', itemId }).catch(() => null);
        if (answer?.ok) looks.set(wearer, itemId);
        else unsure.add(wearer);
      }
    }
    await wait();
  }

  for (let i = 0; i < 8; i += 1) {
    const before = sdk.sessionState!();
    const had = PLAYERS.filter((player) => hub.player(player).items.includes(PUP));
    const from = steps.length;
    elsewhere = [];
    const logins = Promise.all(Array.from({ length: overlap ? 2 + roll(2) : 1 }, login));
    // Earned while they are on their way. It goes to one of the players, and not twice.
    if (overlap && roll(2)) {
      await wait(roll(4));
      const answer = await sdk.earnTickets(1, 'level_end', `mid${i}`).catch((error: unknown) => error);
      if (answer instanceof Error) assert.equal((answer as HubSdkError).details?.queued, true, say(`mid${i}: ${answer}`));
      if ((answer as { ok?: boolean }).ok !== false) mids += 1;
    }
    const results = (await logins).flat();
    await wait(2);
    agrees();
    const opened = steps.slice(from).some((step) => step.startsWith('ticket') || step.startsWith('back'));
    if (!opened && before.status === 'ended' && !before.savesContinue) assert.deepEqual(sdk.sessionState!(), before, say('the ending changed'));
    if (!opened && shown === null && before.status === 'none') assert.deepEqual(sdk.sessionState!(), before, say('an ending from nowhere'));
    for (const { playerId, worn } of results) if (worn) unsure.delete(playerId);
    for (const player of PLAYERS) {
      const named = results.filter((result) => result.playerId === player && result.newItems?.includes(PUP));
      assert.ok(named.length <= 1, say(`${player}'s item is named ${named.length} times`));
      assert.ok(named.every((result) => result.items!.includes(PUP)), say('an item is news, and not in the list'));
      assert.ok(!named.length || hub.player(player).items.includes(PUP), say(`${player} is told of another player's item`));
      const all = [...results, ...elsewhere];
      const only = all.length > 0 && all.every((result) => result.playerId === player);
      if (only && !had.includes(player) && hub.player(player).items.includes(PUP)) assert.ok(all.some((result) => result.newItems?.includes(PUP)), say(`nobody was told of ${player}'s item`));
    }
    if (!overlap && sdk.getSession!()) {
      const { worn } = results.at(-1) ?? {};
      const look = looks.get(shown!);
      if (worn) assert.equal(worn.trail ?? null, look ?? null, say(`${shown} wears something else`));
    }
    for (let n = roll(4); n > 0; n -= 1) {
      await act();
      agrees();
    }
    // Without an answer from the hub, the page keeps what it knew.
    if (roll(3) === 0) {
      const state = sdk.sessionState!();
      const session = sdk.getSession!()?.playerId;
      steps.push('offline');
      hub.network('offline');
      const { worn } = await sdk.init(GAME);
      hub.network('up');
      agrees();
      assert.deepEqual([sdk.sessionState!().status, sdk.getSession!()?.playerId], [state.status, session], say('changed without an answer'));
      if (session && !unsure.has(session)) assert.ok(worn, say(`the look of ${session} is forgotten`));
      if (session && worn) assert.equal(worn.trail ?? null, looks.get(session) ?? null, say(`${session} wears something else`));
    }
  }

  const { status } = sdk.sessionState!();
  sdk.exit('done');
  assert.equal(tab.page.left() !== null, status !== 'none', say('exit() goes to the hub'));
  // The next visit of each player brings what waits, once, and to nobody else.
  for (const player of PLAYERS) await enter(hub, player);
  let more = 0;
  for (const player of PLAYERS) {
    const extra = (hub.player(player).tickets[GAME] ?? 0) - [...due.values()].filter((owner) => owner === player).length;
    if (overlap) assert.ok(extra >= 0, say(`${player} misses ${-extra} Tickets`));
    else assert.equal(extra, 0, say(`${player}'s Tickets`));
    more += extra;
  }
  assert.equal(more, mids, say('Tickets earned during a login'));
}

const only = Number(process.env.HUB_WALK ?? 0);
for (let seed = only || 1; seed <= (only || Number(process.env.HUB_WALKS ?? 60)); seed += 1) await check(`walk ${seed}`, () => walk(seed));

if (failures.length) {
  console.error(`${failures.length} cases failed:\n${failures.join('\n\n')}`);
  process.exit(1);
}
console.log('hub-sdk repeated init tests ok');
