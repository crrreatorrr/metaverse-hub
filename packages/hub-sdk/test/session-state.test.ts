// How a session ends, and what waits after that (§3 of docs/contracts/sign-in-import.md), with the real
// SDK on the mock hub and rewards in a fake IndexedDB.
import assert from 'node:assert/strict';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { createMockHub, type MockHub, type MockHubOptions, type MockPage } from '../src/entry/mock';
import { HubEvent, HubSdkError, SESSION_ENDED_TEXT, createHubSdk, createProgressStore, type GameId, type HubSdk, type HubSdkEnv, type HubSessionState, type InitResult, type ProgressStore } from '../src/index';
import { HUB_OUTBOX_DB_SCOPED, resetOutboxHandle } from '../src/live';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GAME: GameId = 'nobu';
const wait = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for a timer of the SDK. On a busy machine it may fire late. */
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; !done(); i += 1) {
    assert.ok(i < 400, `still waiting: ${what}`);
    await wait(50);
  }
}

const globals = globalThis as { indexedDB?: IDBFactory; document?: unknown };

/** A new browser: no rewards wait, and no listener is left from the case before. */
function newHub(options: MockHubOptions = {}): MockHub {
  globals.indexedDB = new IDBFactory();
  resetOutboxHandle();
  return createMockHub(options);
}

interface Tab {
  page: MockPage;
  sdk: HubSdk;
  init: InitResult;
  /** Every state this page was told about, after `init`. */
  seen: HubSessionState[];
}

/** The rewards here wait in the browser's own outbox, as on a real page, and not in the mock hub's. */
const envOf = (page: MockPage): HubSdkEnv => ({ ...page.env, client: { ...page.env.client!, outbox: undefined } });

async function open(page: MockPage, game: GameId = GAME): Promise<Tab> {
  const sdk = createHubSdk(envOf(page));
  const init = await sdk.init(game);
  const seen: HubSessionState[] = [];
  sdk.onSessionState!((state) => seen.push(state));
  return { page, sdk, init, seen };
}

const enter = async (hub: MockHub, game: GameId = GAME, player?: string): Promise<Tab> => open(hub.page(game, { hash: await hub.enter(game, { player }) }), game);
const reload = (tab: Tab, fragment?: string): Promise<Tab> => open(tab.page.reload(fragment));

const storeOf = (page: MockPage): ProgressStore<{ level: number }> => createProgressStore({
  key: 'progress',
  storage: page.env.local!,
  pushDelayMs: MINUTE,
  model: { empty: () => ({ level: 0 }), normalize: (raw) => ({ level: Number((raw as { level?: number } | null)?.level) || 0 }), merge: (a, b) => (a.level > b.level ? a : b) },
});

/** The error a call rejects with. */
async function refusal(work: Promise<unknown>): Promise<HubSdkError> {
  const outcome = await work.then((value) => ({ value }), (error: unknown) => ({ error }));
  assert.ok('error' in outcome && outcome.error instanceof HubSdkError, `expected a refusal, got ${JSON.stringify(outcome)}`);
  return outcome.error;
}

/** The call is refused because the session is over, with these details. */
async function over(work: Promise<unknown>, details: Record<string, unknown>, what?: string): Promise<void> {
  const error = await refusal(work);
  assert.deepEqual([error.code, error.details], ['session_closed', details], what);
}

/** Keys of the rows in the browser's outbox, read without the SDK. */
async function rows(): Promise<string[]> {
  const done = <T>(request: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const db = await done(globals.indexedDB!.open(HUB_OUTBOX_DB_SCOPED, 1));
  const all = await done(db.transaction('writes').objectStore('writes').getAll() as IDBRequest<{ key: string }[]>);
  db.close();
  return all.map((row) => row.key).sort();
}

const tickets = (hub: MockHub, game: GameId = GAME): number => hub.player().tickets[game] ?? 0;
const earn = (tab: Tab, key: string, amount = 5): Promise<unknown> => tab.sdk.earnTickets(amount, 'level_end', key);

/** What each ending needs: the hub does it, the state the SDK then reports, and whether saves go on. */
const ENDINGS: Record<'expired' | 'superseded' | 'closed' | 'signed_out', { happen(hub: MockHub, tab: Tab): unknown; saves: boolean }> = {
  expired: { happen: (hub) => hub.advance(6 * HOUR), saves: true },
  superseded: { happen: (hub) => hub.enter('sproto'), saves: true },
  closed: { happen: (_hub, tab) => tab.sdk.rpc!('session.close', { reason: 'test' }), saves: true },
  signed_out: { happen: (hub) => hub.plaza().rpc('account.sign_out'), saves: false },
};

for (const [reason, { happen, saves }] of Object.entries(ENDINGS)) {
  // --- §3.1 and §3.4: a call finds the ending. The reward waits, and the hub says why it ended. ---
  {
    const hub = newHub();
    const tab = await enter(hub);
    const { leaseUntil } = tab.sdk.sessionState!() as { leaseUntil: number };
    assert.ok(Math.abs(leaseUntil - (hub.now() + 6 * HOUR)) < 5000, 'the page knows when the 6 hours end');
    await happen(hub, tab);
    await over(earn(tab, 'r1'), { queued: true, waiting: 1 }, reason);
    await wait();
    const ended = { status: 'ended', reason, savesContinue: saves };
    assert.deepEqual([tab.sdk.sessionState!(), tab.seen], [ended, [ended]], reason);
    assert.equal(tab.sdk.getSession!() !== null, saves, `${reason}: the session is ${saves ? 'kept' : 'dropped'}`);

    if (saves) {
      assert.deepEqual((await tab.sdk.writeSave!({ level: 4 })).data, { level: 4 }, reason);
      assert.deepEqual((await tab.sdk.loadSave!()).data, { level: 4 });
    } else {
      for (const call of [() => tab.sdk.writeSave!({ level: 4 }), () => tab.sdk.loadSave!(), () => tab.sdk.rpc!('profile.get'), () => tab.sdk.getTicketBalance()]) assert.equal((await refusal(call())).code, 'session_closed');
      assert.equal(hub.player().save(GAME).data, null);
    }

    // The session is known to be over: a reward waits, a purchase does not. Nothing is sent.
    const asked: number = hub.calls().length;
    await over(tab.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'e1'), { queued: true, waiting: 2 }, reason);
    await over(tab.sdk.exchange(10, 'p1'), { queued: false }, reason);
    await over(tab.sdk.spendTickets('shop', 'item', 1, 'p2'), { queued: false }, reason);
    await over(tab.sdk.sellItem('shop', 'item', 1, 'p3'), { queued: false }, reason);
    assert.equal(hub.calls().length, asked, `${reason}: nothing was sent`);
    assert.deepEqual(await rows(), ['e1', 'r1'], reason);

    // The player's next session is paid, once.
    const next = await enter(hub);
    assert.equal(next.init.waiting, undefined);
    assert.deepEqual([await rows(), tickets(hub), hub.player().relics], [[], 5, ['cones_tip']], reason);
    await reload(next);
    assert.equal(tickets(hub), 5);
  }

  // --- The purchase that finds the ending leaves nothing behind. ---
  {
    const hub = newHub();
    const tab = await enter(hub);
    hub.player().tickets[GAME] = 100;
    await happen(hub, tab);
    await over(tab.sdk.exchange(10, 'p1'), { queued: false }, reason);
    assert.deepEqual(await rows(), [], reason);
    await enter(hub);
    assert.deepEqual([tickets(hub), hub.player().verse], [100, 0], `${reason}: nothing was bought later`);
  }

  // --- One whose first answer was lost stays, because it may have worked. ---
  {
    const hub = newHub();
    const tab = await enter(hub);
    hub.player().tickets[GAME] = 100;
    hub.fail('tickets.exchange', 'offline');
    await assert.rejects(tab.sdk.exchange(10, 'p1'), TypeError);
    await happen(hub, tab);
    await over(tab.sdk.exchange(10, 'p1'), { queued: true }, reason);
    await wait();
    await over(tab.sdk.exchange(10, 'p1'), { queued: true }, `${reason}, asked again`);
    assert.deepEqual(await rows(), ['p1'], reason);
  }

  // --- A page that loads after the ending. ---
  {
    const hub = newHub();
    const tab = await enter(hub);
    hub.fail('tickets.earn', 'offline');
    await assert.rejects(earn(tab, 'r1'), TypeError);
    await happen(hub, tab);
    const sent = hub.calls('tickets.earn').length;
    const again = await reload(tab);
    assert.deepEqual(again.sdk.sessionState!(), { status: 'ended', reason, savesContinue: saves, ...(saves ? {} : { atLoad: true }) });
    assert.equal(hub.calls('tickets.earn').length, sent, `${reason}: the row is not sent on a session that is over`);
    assert.deepEqual(await rows(), ['r1']);
    if (saves) {
      assert.deepEqual([again.init.playerId, again.init.waiting], ['player-1', 1], reason);
    } else {
      // The login is gone, so nobody is playing as this player: standalone, as with any session that is gone.
      assert.notEqual(again.init.playerId, 'player-1');
      assert.equal(again.init.waiting, undefined);
      assert.deepEqual(await earn(again, 'r2'), { balance: 0, capped: false, ok: false, reason: 'no_session' });
      assert.deepEqual(await again.sdk.loadSave!(), { data: null, updatedAt: 0 });
    }
  }
}

// --- A refused purchase whose row the browser cannot delete is sent again at the next visit, so the game must not say
// that nothing was bought. ---
for (const refused of ['the session is over', 'too few Tickets'] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  hub.player().tickets[GAME] = refused === 'too few Tickets' ? 0 : 100;
  if (refused === 'the session is over') hub.advance(6 * HOUR);
  const { delete: remove } = IDBObjectStore.prototype;
  IDBObjectStore.prototype.delete = () => {
    throw new Error('the disk is full');
  };
  try {
    const error = await refusal(tab.sdk.exchange(10, 'p1'));
    assert.deepEqual([error.code, error.details?.queued], [refused === 'too few Tickets' ? 'insufficient_tickets' : 'session_closed', true], refused);
    assert.deepEqual(await rows(), ['p1']);
    // Pressed again in a new page, which finds the row in the browser.
    resetOutboxHandle();
    assert.equal((await refusal(tab.sdk.exchange(10, 'p1'))).details?.queued, true, `${refused}, again`);
  } finally {
    IDBObjectStore.prototype.delete = remove;
  }
  hub.player().tickets[GAME] = 100;
  await enter(hub);
  assert.deepEqual([tickets(hub), hub.player().verse, await rows()], [90, 1, []], `${refused}: as the answer said`);
}
// The browser stops a transaction while the rows are read. `init` goes on without them, and the game's own handler for
// unhandled errors hears nothing.
{
  const hub = newHub();
  const unhandled: unknown[] = [];
  const hear = (error: unknown): void => void unhandled.push(error);
  process.on('unhandledRejection', hear);
  const { getAll } = IDBObjectStore.prototype;
  let stopped = 0;
  IDBObjectStore.prototype.getAll = function stop(...args) {
    const request = getAll.apply(this, args);
    this.transaction.abort();
    stopped += 1;
    return request;
  };
  try {
    const { sdk } = await enter(hub);
    await sdk.earnTickets(5, 'level_end', 'r1');
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    IDBObjectStore.prototype.getAll = getAll;
    process.off('unhandledRejection', hear);
  }
  assert.ok(stopped > 0);
  assert.deepEqual([tickets(hub), unhandled], [5, []]);
}
// Or it cannot even try, because its storage has stopped answering: after the purchase was stored, or while it was being
// stored. Where the browser refuses the storage, the row was only in memory, and it is gone.
for (const [storage, refused] of [
  ['silent later', 'too few Tickets'],
  ['silent later', 'the session is over'],
  ['slow to store', 'too few Tickets'],
  ['refused', 'too few Tickets'],
] as const) {
  const what = `${storage}, ${refused}`;
  const hub = newHub();
  const tab = await enter(hub);
  hub.player().tickets[GAME] = refused === 'too few Tickets' ? 0 : 100;
  let answer = (): void => {};
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const { client } = tab.page.env;
  const rpc = client!.rpc.bind(client!);
  client!.rpc = async (id, ...rest) => {
    if (id === 'tickets.exchange') await slow;
    return rpc(id, ...rest);
  };
  const sdk = createHubSdk(envOf(tab.page));
  await sdk.init(GAME);
  const { get, put } = IDBObjectStore.prototype;
  const browser = globals.indexedDB!;
  if (storage === 'slow to store') {
    IDBObjectStore.prototype.put = function (...args) {
      const until = Date.now() + 2300;
      const busy = (): void => {
        if (Date.now() < until) this.count().onsuccess = busy;
      };
      busy();
      return put.apply(this, args);
    };
  } else if (storage === 'refused') {
    resetOutboxHandle();
    globals.indexedDB = { open: () => { throw new Error('blocked'); } } as unknown as IDBFactory;
  }
  try {
    const buying = refusal(sdk.exchange(10, 'p1'));
    if (storage === 'silent later') {
      while (!(await rows()).length) await wait(10);
      IDBObjectStore.prototype.get = () => ({}) as IDBRequest;
      await sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'e1');
    }
    if (refused === 'the session is over') hub.advance(6 * HOUR);
    answer();
    const error = await buying;
    assert.equal(error.code, refused === 'too few Tickets' ? 'insufficient_tickets' : 'session_closed', what);
    assert.equal(error.details?.queued, storage === 'refused' ? undefined : true, what);
  } finally {
    Object.assign(IDBObjectStore.prototype, { get, put });
    globals.indexedDB = browser;
  }
  if (storage === 'slow to store') await wait(500);
  assert.deepEqual(await rows(), storage === 'refused' ? [] : ['p1'], `${what}: as the answer said`);
}
{
  const hub = newHub();
  const tab = await enter(hub);
  const error = await refusal(tab.sdk.exchange(10, 'p1'));
  assert.deepEqual([error.code, error.details?.queued, await rows()], ['insufficient_tickets', undefined, []], 'deleted, as nearly always');
  const { get } = IDBObjectStore.prototype;
  IDBObjectStore.prototype.get = () => ({}) as IDBRequest;
  try {
    assert.equal((await refusal(tab.sdk.exchange(10, 'p1'))).details?.queued, undefined, 'pressed again, only in memory this time');
  } finally {
    IDBObjectStore.prototype.get = get;
  }
}

// A purchase without an answer waits in the browser. The session ends and the storage stops answering: pressed again, it
// is not sent now, and it still waits.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.player().tickets[GAME] = 100;
  hub.fail('tickets.exchange', 'offline');
  await assert.rejects(tab.sdk.exchange(10, 'p1'), TypeError);
  hub.advance(6 * HOUR);
  await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
  const { get } = IDBObjectStore.prototype;
  IDBObjectStore.prototype.get = () => ({}) as IDBRequest;
  try {
    await over(tab.sdk.exchange(10, 'p1'), { queued: true }, 'known from this visit');
    await over(tab.sdk.exchange(10, 'p2'), { queued: false }, 'never sent');
  } finally {
    IDBObjectStore.prototype.get = get;
  }
  assert.deepEqual(await rows(), ['p1', 'r1']);
}

// The hub paid, then the answer was lost and the session ended: the same key gets the first answer.
for (const reason of ['expired', 'superseded', 'closed'] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  hub.player().tickets[GAME] = 100;
  hub.fail('tickets.exchange', 'lost_answer');
  await assert.rejects(tab.sdk.exchange(10, 'p1'), TypeError);
  await ENDINGS[reason].happen(hub, tab);
  await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
  await wait();
  assert.equal((await tab.sdk.exchange(10, 'p1')).verse, 1, `${reason}: asked again after the ending is known`);
  assert.deepEqual([tickets(hub), hub.player().verse, await rows()], [90, 1, ['r1']]);
}

// --- The login itself ran out (7 days): saves stop, the reward waits. ---
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.advance(8 * DAY);
  await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
  assert.deepEqual(tab.seen, [{ status: 'ended', reason: 'signed_out', savesContinue: false }]);
  assert.equal(tab.sdk.getSession!(), null);
  assert.equal(hub.calls('tickets.earn').length, 0, 'the refresh was refused before anything was sent');
  await over(tab.sdk.exchange(10, 'p1'), { queued: false });
  tab.sdk.exit('return');
  assert.equal(tab.page.left(), 'https://hub.test/#from=nobu', 'the player can still go to the hub');
  await enter(hub);
  assert.equal(tickets(hub), 5);
}
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.player().tickets[GAME] = 100;
  hub.advance(8 * DAY);
  await over(tab.sdk.exchange(10, 'p1'), { queued: false }, 'the purchase itself finds it');
  assert.deepEqual(await rows(), []);
}

// --- The profile the page asked for is the player's before. The next player's first call asks for their own. ---
{
  const hub = newHub();
  const page = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'ann' }) });
  const env = envOf(page);
  const late = (): { gate: Promise<void>; arrive(): void } => {
    let arrive = (): void => {};
    return { gate: new Promise<void>((done) => { arrive = done; }), arrive: () => arrive() };
  };
  const [login, profile] = [late(), late()];
  let [holdLogin, holdProfile] = [false, false];
  const sdk = createHubSdk({
    ...env,
    client: {
      ...env.client!,
      async authenticateCustom(...args) {
        const answer = await env.client!.authenticateCustom!(...args);
        if (holdLogin) await login.gate;
        return answer;
      },
      async rpc<T>(...args: Parameters<NonNullable<HubSdkEnv['client']>['rpc']>): Promise<T> {
        const held = holdProfile && args[0] === 'profile.get';
        holdProfile &&= !held;
        const answer = env.client!.rpc<T>(...args);
        answer.catch(() => undefined);
        if (held) await profile.gate;
        return answer;
      },
    },
  });
  await sdk.init(GAME);
  page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
  [holdLogin, holdProfile] = [true, true];
  const init = sdk.init(GAME);
  await wait();
  const anns = refusal(sdk.getInventory!());
  await wait();
  hub.fail('profile.get', 'offline');
  login.arrive();
  await init;
  assert.equal(sdk.getSession!()?.playerId, 'bob');
  const bobs = sdk.getInventory!();
  await wait();
  profile.arrive();
  assert.ok(await bobs, 'read on his own profile');
  assert.equal((await anns).code, 'no_session');
}

// --- Another player signs in while the renewal of the login before is on its way, and that one is refused. ---
// The save that waits for it is not stored for the new player.
for (const how of ['init', 'redeemTicket'] as const) {
  const hub = newHub();
  const page = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'ann' }) });
  const env = envOf(page);
  let refuse = (): void => assert.fail('the renewal is on its way');
  const sdk = createHubSdk({
    ...env,
    client: {
      ...env.client!,
      async sessionRefresh(token) {
        const answer = env.client!.sessionRefresh!(token);
        answer.catch(() => undefined);
        await new Promise<void>((go) => { refuse = go; });
        return answer;
      },
    },
  });
  assert.equal((await sdk.init(GAME)).playerId, 'ann');
  hub.advance(8 * DAY);
  const save = refusal(sdk.writeSave!({ of: 'ann' }));
  await wait();
  page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
  await (how === 'init' ? sdk.init(GAME) : sdk.redeemTicket!({ game: GAME }));
  refuse();
  assert.equal((await save).code, 'session_closed', how);
  assert.deepEqual([hub.calls('save.put').length, (await sdk.loadSave!()).data], [0, null], `${how}: nothing is saved for the next player`);
  await sdk.writeSave!({ of: 'bob' });
  assert.deepEqual([sdk.getSession!()?.playerId, (await sdk.loadSave!()).data], ['bob', { of: 'bob' }], how);
}

// --- A network failure is never an ending. ---
for (const how of ['offline', 'timeout', { error: 'rpc_failed', status: 502 }, { error: 'maintenance' }] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('*', how, 2);
  await assert.rejects(earn(tab, 'r1'));
  await assert.rejects(tab.sdk.writeSave!({ level: 1 }));
  await wait();
  assert.deepEqual([tab.sdk.sessionState!().status, tab.seen], ['live', []], JSON.stringify(how));
  await earn(tab, 'r1');
  assert.equal(tickets(hub), 5);
}

// The hub refuses a call as closed and cannot be asked why: the refusal itself is the news.
{
  const hub = newHub();
  const tab = await enter(hub);
  await hub.enter('sproto');
  hub.fail('profile.get', 'offline');
  await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
  await wait();
  assert.deepEqual(tab.sdk.sessionState!(), { status: 'ended', reason: 'closed', savesContinue: true });
}

// Any call may be the one that notices, not only a reward.
{
  const hub = newHub();
  const tab = await enter(hub);
  await hub.enter('sproto');
  hub.fail('save.put', { error: 'session_superseded' });
  assert.equal((await refusal(tab.sdk.writeSave!({ level: 1 }))).code, 'session_superseded');
  await wait();
  assert.deepEqual(tab.sdk.sessionState!(), { status: 'ended', reason: 'superseded', savesContinue: true });
}

// --- §3.3: a page that becomes visible asks, at most once a minute. ---
{
  const listeners = new Set<() => void>();
  const page = {
    visibilityState: 'visible',
    addEventListener: (_type: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => void listeners.delete(listener),
  };
  const show = async (state = 'visible'): Promise<void> => {
    page.visibilityState = state;
    for (const listener of [...listeners]) listener();
    await wait();
  };
  globals.document = page;
  try {
    const hub = newHub();
    const tab = await enter(hub);
    const asked = (): number => hub.calls('profile.get').length;
    const seen = (): HubSessionState[] => tab.seen;
    const before = asked();
    await show();
    assert.equal(asked(), before, 'init has just asked');
    hub.advance(MINUTE);
    await show('hidden');
    assert.equal(asked(), before, 'not while hidden');
    await show();
    await show();
    assert.equal(asked(), before + 1, 'once a minute');
    assert.deepEqual(seen(), [], 'the session goes on');

    hub.advance(MINUTE);
    hub.fail('profile.get', 'offline');
    await show();
    assert.deepEqual(seen(), [], 'no answer is no ending');

    await hub.enter('sproto');
    hub.advance(MINUTE);
    await show();
    assert.deepEqual(seen().map((s) => s.status === 'ended' && s.reason), ['superseded']);
    // Signed out after that: now the saves stop too.
    await hub.plaza().rpc('account.sign_out');
    hub.advance(MINUTE);
    await show();
    assert.deepEqual(seen().at(-1), { status: 'ended', reason: 'signed_out', savesContinue: false });
    tab.sdk.exit('return');
    assert.equal(listeners.size, 0, 'exit stops listening');

    const old = newHub({ features: [] });
    await enter(old);
    old.advance(MINUTE);
    const calls = old.calls().length;
    await show();
    assert.equal(old.calls().length, calls, 'an older hub has nothing to say');
  } finally {
    delete globals.document;
  }
}

// --- The 6 hours end while the page is open. The device's clock is 3 hours off, both ways. ---
await Promise.all(
  [0, 3 * HOUR, -3 * HOUR].flatMap((wrongBy) =>
    [true, false].map(async (reachable) => {
      const what = `clock wrong by ${wrongBy / HOUR} h, hub ${reachable ? 'reachable' : 'offline'}`;
      const hub = newHub();
      const first = await enter(hub);
      const { leaseUntil } = first.sdk.sessionState!() as { leaseUntil: number };
      hub.advance(6 * HOUR - 6000);
      const page = first.page.reload();
      const now = (): number => hub.now() + wrongBy;
      const sdk = createHubSdk({ ...envOf(page), now, visit: { ...page.visit, now } });
      await sdk.init(GAME);
      const seen: HubSessionState[] = [];
      sdk.onSessionState!((state) => seen.push(state));
      const state = sdk.sessionState!();
      assert.ok(state.status === 'live' && Math.abs(state.leaseUntil! - leaseUntil - wrongBy) < 5000, `${what}: the end, on this page's clock`);
      if (!reachable) hub.fail('*', 'offline', 9);
      await until(() => seen.length > 0, what);
      assert.deepEqual(seen, [{ status: 'ended', reason: 'expired', savesContinue: true }], what);
      sdk.exit('return');
    }),
  ),
);

// --- What waits is sent, and each answer has its rule. ---

// This session's Ticket cap is full: a waiting reward keeps its place for the next session.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline', 2);
  await assert.rejects(earn(tab, 'r1', 20));
  await assert.rejects(tab.sdk.earnTickets(500, 'level_end', 'huge'));
  const full = { error: 'session_ticket_cap', capLeft: 0, sessionCapLeft: 0 };
  hub.fail('tickets.earn', full, 2);
  const again = await reload(tab);
  assert.deepEqual([await rows(), again.init.waiting], [['r1'], 1], 'more than 200 at once never fits');
  // A reward the game sends now is told about the cap, as ever, and is not kept.
  hub.fail('tickets.earn', full);
  assert.equal((await refusal(earn(again, 'r2', 20))).code, 'session_ticket_cap');
  assert.deepEqual(await rows(), ['r1']);
  await enter(hub);
  assert.deepEqual([tickets(hub), await rows()], [20, []]);
}

// A game with a queue of its own sends the waiting key again. A refusal it gets itself ends the row, so the
// Tickets may move to a new key. A key whose answer was lost gets that answer, also when the cap is full.
for (const how of ['offline', 'lost_answer'] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', how);
  await assert.rejects(earn(tab, 'r1', 20));
  const paid = how === 'lost_answer';
  for (let i = tickets(hub) / 20; i < 10; i += 1) await earn(tab, `fill-${i}`, 20);
  const again = await reload(tab);
  assert.deepEqual([tickets(hub), await rows()], [200, paid ? [] : ['r1']], how);
  if (paid) {
    await earn(again, 'r1', 20);
  } else {
    assert.equal((await refusal(earn(again, 'r1', 20))).code, 'session_ticket_cap');
    assert.deepEqual(await rows(), [], 'the game knows: nothing waits any more');
    await earn(await enter(hub), 'r1-moved', 20);
  }
  await enter(hub);
  assert.equal(tickets(hub), paid ? 200 : 220, `${how}: paid once`);
}

// The daily cap, and any cap on an event, are final answers.
for (const [rpc, code] of [['tickets.earn', 'daily_ticket_cap'], ['session.event', 'session_ticket_cap'], ['session.event', 'daily_ticket_cap']] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail(rpc, 'offline');
  await assert.rejects(rpc === 'tickets.earn' ? earn(tab, 'r1') : tab.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'r1'));
  hub.fail(rpc, { error: code, capLeft: 0 });
  await reload(tab);
  assert.deepEqual(await rows(), [], `${code} on ${rpc}`);
}

// Too early in the session: sent once more, at the time the hub named, also with a wrong clock.
for (const wrongBy of [0, -3 * HOUR]) {
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline', 2);
  await assert.rejects(earn(tab, 'r1'));
  await assert.rejects(earn(tab, 'r2'));
  const page = tab.page.reload();
  const now = (): number => hub.now() + wrongBy;
  const sdk = createHubSdk({ ...envOf(page), now, visit: { ...page.visit, now } });
  hub.fail('tickets.earn', { error: 'too_soon', retryAt: hub.now() + 300 }, 3);
  const sent = hub.calls('tickets.earn').length;
  assert.equal((await sdk.init(GAME)).waiting, 2);
  assert.equal(hub.calls('tickets.earn').length, sent + 2);
  await until(() => tickets(hub) === 5, 'the hub named a time');
  await wait(50);
  assert.equal(hub.calls('tickets.earn').length, sent + 4, 'both, once more');
  assert.equal((await rows()).length, 1, 'one was too early again');
  await wait(1700);
  assert.equal(hub.calls('tickets.earn').length, sent + 4, 'the rest waits for the next visit');
  assert.equal(tickets(hub), 5);
  sdk.exit('return');
}

// `waiting` counts this player's rewards in this game. Not another player's, another game's or a purchase.
{
  const hub = newHub();
  hub.fail('tickets.earn', 'offline', 3);
  await assert.rejects(earn(await enter(hub, GAME, 'player-2'), 'other-player'));
  await assert.rejects((await enter(hub, 'sproto-arcade')).sdk.earnTickets(5, 'arcade_clear', 'other-game'));
  const tab = await enter(hub);
  // Nothing gets through, so every row stays where it is.
  hub.fail('tickets.earn', 'offline', 9);
  hub.fail('tickets.exchange', 'offline', 2);
  await assert.rejects(tab.sdk.exchange(10, 'purchase'));
  await assert.rejects(earn(tab, 'mine'));
  assert.equal((await reload(tab)).init.waiting, 1);
}

// --- An older hub, which cannot say why (§3.1). ---
{
  // A call in the visit finds the ending: the session stays, for the saves.
  const hub = newHub({ features: [] });
  const tab = await enter(hub);
  assert.deepEqual(tab.sdk.sessionState!(), { status: 'live' });
  await hub.enter('sproto');
  await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
  assert.deepEqual(tab.sdk.sessionState!(), { status: 'ended', reason: 'closed', savesContinue: true });
  assert.deepEqual((await tab.sdk.writeSave!({ level: 2 })).data, { level: 2 });

  // `init` finds it with a waiting row: the session is dropped, as in 0.16.1.
  const again = await reload(tab);
  assert.notEqual(again.init.playerId, 'player-1');
  assert.equal(again.sdk.getSession!(), null);
  assert.deepEqual(again.sdk.sessionState!(), { status: 'ended', reason: 'closed', savesContinue: false, atLoad: true });
  assert.deepEqual(await earn(again, 'r2'), { balance: 0, capped: false, ok: false, reason: 'no_session' });
  assert.deepEqual(await rows(), ['r1']);
  await enter(hub);
  assert.deepEqual([tickets(hub), await rows()], [5, []]);
}

// The same ending, found by the timer that sends a waiting row once more: the visit goes on, so the session stays.
{
  const hub = newHub({ features: [] });
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(earn(tab, 'r1'));
  hub.fail('tickets.earn', { error: 'too_soon', retryAt: hub.now() + 300 });
  const again = await reload(tab);
  assert.deepEqual([again.init.playerId, again.init.waiting], ['player-1', 1]);
  await hub.enter('sproto');
  await until(() => again.seen.length > 0, 'the timer finds the ending');
  assert.deepEqual(again.seen, [{ status: 'ended', reason: 'closed', savesContinue: true }]);
  assert.notEqual(again.sdk.getSession!(), null);
  assert.deepEqual((await again.sdk.writeSave!({ level: 3 })).data, { level: 3 });
  await over(earn(again, 'r2'), { queued: true, waiting: 2 });
  again.sdk.exit('return');
  assert.ok(again.page.left(), 'the way back to the hub still works');
  await enter(hub);
  assert.deepEqual([tickets(hub), await rows()], [10, []]);
}

// `init` could not read the profile, then a waiting row comes back dead: a hub that can say why still gets asked.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(earn(tab, 'r1'));
  await hub.enter('sproto');
  hub.fail('profile.get', 'offline');
  const again = await reload(tab);
  assert.deepEqual([again.init.playerId, again.init.waiting], ['player-1', 1]);
  assert.deepEqual(again.sdk.sessionState!(), { status: 'ended', reason: 'superseded', savesContinue: true });
}

// --- Before and after: no session, a listener that is gone, a new init. ---
{
  const hub = newHub();
  const alone = await open(hub.page(GAME));
  assert.deepEqual(alone.sdk.sessionState!(), { status: 'none' });
  assert.deepEqual(await alone.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'e1'), {});
  assert.deepEqual(await rows(), [], 'standalone play stores nothing');

  const tab = await enter(hub);
  let told = 0;
  const off = tab.sdk.onSessionState!(() => {
    told += 1;
  });
  off();
  tab.sdk.exit('return');
  assert.deepEqual([told, tab.seen, tab.sdk.sessionState!()], [0, [{ status: 'none' }], { status: 'none' }]);

  // The same page gets a fresh ticket after an ending (a room that stays open): everything works again.
  const kept = await enter(hub);
  hub.advance(6 * HOUR);
  await over(earn(kept, 'r1'), { queued: true, waiting: 1 });
  kept.page.env.writeHash!(await hub.enter(GAME));
  await kept.sdk.init(GAME);
  assert.equal(kept.sdk.sessionState!().status, 'live');
  assert.deepEqual([tickets(hub), await rows()], [5, []]);
}

// Who is told what after a sign-out. A page that was open keeps the account's progress; one that loads later plays standalone.
for (const waiting of [false, true]) {
  const hub = newHub();
  const kept = await enter(hub);
  if (waiting) {
    hub.fail('tickets.earn', 'offline');
    await earn(kept, 'r1').catch(() => undefined);
  }
  await hub.plaza().rpc('account.sign_out');
  const states: unknown[] = [];
  const later = createHubSdk(envOf(kept.page.reload()));
  later.onSessionState!((state) => states.push(state));
  const me = await later.init(GAME);
  assert.equal(later.getSession!(), null);
  assert.notEqual(me.playerId, hub.player().id, 'the last player is not shown to the next one');
  assert.deepEqual(states, [{ status: 'ended', reason: 'signed_out', savesContinue: false, atLoad: true }], `with a waiting reward: ${waiting}`);

  await over(earn(kept, 'r2'), { queued: true, waiting: waiting ? 2 : 1 });
  assert.deepEqual(kept.sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false }, 'the open page');
}

// The page is open and has its session, however the last `init` went: a sign-out now is no sign-out before the page loaded.
for (const how of ['a second init offline', 'a second init with a refused ticket', 'a ticket redeemed after a standalone start'] as const) {
  const hub = newHub();
  const page = hub.page(GAME, how.startsWith('a ticket') ? {} : { hash: await hub.enter(GAME) });
  const env = envOf(page);
  const sdk = createHubSdk(env);
  await sdk.init(GAME);
  if (how.startsWith('a ticket')) {
    env.writeHash!(await hub.enter(GAME));
    await sdk.redeemTicket!({ game: GAME });
  } else {
    env.writeHash!('#t=no-such-ticket');
    if (how.endsWith('offline')) hub.network('offline');
    await assert.rejects(sdk.init(GAME));
    hub.network('up');
  }
  await sdk.writeSave!({ level: 1 });
  await hub.plaza().rpc('account.sign_out');
  await assert.rejects(sdk.earnTickets(5, 'level_end', 'late'));
  await until(() => sdk.sessionState!().status === 'ended', how);
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false }, how);
}

// A second `init` on a page that has its session finds the sign-out: the page was open, so rewards wait for the player.
for (const how of ['the hub says so', 'the login is refused'] as const) {
  const hub = newHub();
  const { sdk } = await enter(hub);
  await hub.plaza().rpc('account.sign_out');
  if (how === 'the login is refused') {
    hub.fail('profile.get', { error: 'unauthorized', status: 401 });
    hub.fail('sessionRefresh', { error: 'unauthorized', status: 401 });
  }
  const again = await sdk.init(GAME);
  assert.equal(sdk.getSession!(), null, how);
  assert.notEqual(again.playerId, hub.player().id, how);
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false }, how);
  await over(sdk.earnTickets(5, 'level_end', 'after'), { queued: true, waiting: 1 });
  await enter(hub);
  assert.equal(tickets(hub), 5, how);
}
// The first `init` had no connection. The page has the session all the same.
{
  const hub = newHub();
  const tab = await enter(hub);
  const sdk = createHubSdk(envOf(tab.page.reload()));
  hub.network('offline');
  assert.equal((await sdk.init(GAME)).playerId, hub.player().id);
  hub.network('up');
  await hub.plaza().rpc('account.sign_out');
  await sdk.init(GAME);
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false });
}

// Two `init` calls at once. The first one is through, so the page has had its session when the second finds the sign-out.
{
  const hub = newHub();
  const tab = await enter(hub);
  const env = envOf(tab.page.reload());
  const { rpc } = env.client!;
  let reads = 0;
  let through = (): void => undefined;
  const firstIsThrough = new Promise<void>((resolve) => { through = resolve; });
  env.client!.rpc = async (id, body, opts) => {
    if (id === 'profile.get' && (reads += 1) === 2) {
      await firstIsThrough;
      await hub.plaza().rpc('account.sign_out');
    }
    return rpc(id, body, opts);
  };
  const sdk = createHubSdk(env);
  const [first, second] = [sdk.init(GAME), sdk.init(GAME)];
  assert.equal((await first).playerId, 'player-1');
  through();
  await second;
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false });
  await over(sdk.earnTickets(5, 'level_end', 'after'), { queued: true, waiting: 1 });
  await enter(hub);
  assert.equal(tickets(hub), 5);
}

/** Keeps the answer of the n-th call of `method` back until `go()`. `there` resolves when the hub has given it. */
function holdBack(env: HubSdkEnv, method: 'profile.get' | 'tickets.earn' | 'loadout.equip' | 'account.mature_set' | 'sessionRefresh' | 'authenticateCustom', n = 1): { there: Promise<void>; go(): void } {
  const client = env.client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const name = method.includes('.') ? 'rpc' : method;
  const real = client[name]!;
  let go = (): void => undefined;
  let arrived = (): void => undefined;
  const gate = new Promise<void>((resolve) => { go = resolve; });
  const there = new Promise<void>((resolve) => { arrived = resolve; });
  let calls = 0;
  client[name] = async (...args) => {
    const held = (name !== 'rpc' || args[0] === method) && (calls += 1) === n;
    const answer = real(...args);
    if (held) {
      await answer.catch(() => undefined);
      arrived();
      await gate;
    }
    return answer;
  };
  return { there, go };
}

// The answer of an `init` comes when another player has signed in on this page. It changes nothing: the page is theirs.
for (const by of ['init', 'redeemTicket'] as const) {
  for (const before of ['signed in', 'signed out', 'login renewed'] as const) {
    const what = `${before}, then ${by}`;
    const hub = newHub();
    const page = hub.page(GAME, { hash: await hub.enter(GAME) });
    const env = envOf(page);
    const sdk = createHubSdk(env);
    await sdk.init(GAME);
    if (before === 'signed out') await hub.plaza().rpc('account.sign_out');
    if (before === 'login renewed') hub.fail('profile.get', { error: 'unauthorized', status: 401 });
    const late = holdBack(env, before === 'login renewed' ? 'sessionRefresh' : 'profile.get');
    const first = sdk.init(GAME);
    await late.there;
    env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
    if (by === 'init') assert.equal((await sdk.init(GAME)).playerId, 'player-2', what);
    else await sdk.redeemTicket!({ game: GAME });
    late.go();
    assert.equal((await first).playerId, 'player-2', what);
    assert.equal(sdk.getSession!()?.playerId, 'player-2', what);
    assert.equal(sdk.sessionState!().status, 'live', what);
    await sdk.earnTickets(5, 'level_end', 'theirs');
    assert.deepEqual([tickets(hub), hub.player('player-2').tickets[GAME]], [0, 5], what);
  }
}

// Two tickets on one page, and the older one is answered last: the page belongs to the newer one's player.
for (const by of ['init', 'redeemTicket'] as const) {
  const hub = newHub();
  hub.player().give('pet_kennel_pup');
  const env = envOf(hub.page(GAME, { hash: await hub.enter(GAME) }));
  const late = holdBack(env, 'authenticateCustom');
  const sdk = createHubSdk(env);
  const first: Promise<InitResult | { token: string }> = by === 'init' ? sdk.init(GAME) : sdk.redeemTicket!({ game: GAME });
  await late.there;
  env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
  await sdk.init(GAME);
  late.go();
  const older = await first;
  if ('playerId' in older) assert.deepEqual([older.playerId, older.items?.includes('pet_kennel_pup')], ['player-2', false]);
  assert.equal(sdk.getSession!()?.playerId, 'player-2', by);
  await sdk.earnTickets(5, 'level_end', 'theirs');
  assert.deepEqual([tickets(hub), hub.player('player-2').tickets[GAME]], [0, 5], by);
}

// The same, but the older ticket gets no answer. It does not go back into the address: a reload would sign its player in,
// and that one would get the rewards.
for (const by of ['init', 'redeemTicket'] as const) {
  for (const newer of ['has opened the page', 'waits for its answer', 'waits for its profile'] as const) {
    const what = `${by}, the newer one ${newer}`;
    const hub = newHub();
    const old = await hub.enter(GAME);
    const page = hub.page(GAME, { hash: old });
    const env = envOf(page);
    const { authenticateCustom } = env.client!;
    let fail = (): void => undefined;
    const silence = new Promise<never>((_, reject) => { fail = () => reject(new TypeError('Failed to fetch')); });
    env.client!.authenticateCustom = (...args) => (old.endsWith(args[0].slice('t:'.length)) ? silence : authenticateCustom!(...args));
    const profile = newer === 'waits for its profile';
    const held = newer.startsWith('waits') ? holdBack(env, profile ? 'profile.get' : 'authenticateCustom', profile ? 1 : 2) : null;
    const sdk = createHubSdk(env);
    const first = assert.rejects(by === 'init' ? sdk.init(GAME) : sdk.redeemTicket!({ game: GAME }), TypeError, what);
    env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
    const second = sdk.init(GAME);
    await (held ? held.there : second);
    fail();
    await first;
    assert.equal(env.readHash!(), '', what);
    held?.go();
    await second;
    assert.equal(sdk.getSession!()?.playerId, 'player-2', what);
    assert.equal((await createHubSdk(envOf(page.reload())).init(GAME)).playerId, 'player-2', what);
  }
}

// Several tickets on one page. `steps`: `>1` is ticket 1 arriving, `1` its answer. `left` is the ticket that the address
// holds then: the newest one if it got no answer, and never an older one.
for (const [how, tickets, steps, left] of [
  ['the newest one gets no answer', ['silent', 'silent'], '>0 >1 0 1', 1],
  ['the same, and the older one is answered last', ['silent', 'silent'], '>0 >1 1 0', 1],
  ['the one that came back is tried again', ['silent', 'again'], '>0 0 >1 1', 0],
  ['the newest one is refused', ['silent', 'refused'], '>0 >1 1 0', null],
  ['the page goes on with the session of the newest one', ['silent', 'own'], '>0 >1 0 1', null],
  ['the same, and the older one is answered last', ['silent', 'own'], '>0 >1 1 0', null],
  ['the newest one is used, and its session is still in the tab; the good one before it is answered last', ['good', 'own'], '>0 >1 1 0', null],
  ['the same, and the good one is answered first', ['good', 'own'], '>0 >1 0 1', null],
] as const) {
  const hub = newHub();
  const own = await hub.enter(GAME, { player: 'player-2' });
  const page = hub.page(GAME, { hash: own });
  const holds = tickets.some((ticket) => ticket === 'own');
  if (holds) await createHubSdk(envOf(page)).init(GAME);
  const shown = page.reload('');
  const env = envOf(shown);
  const { authenticateCustom } = env.client!;
  const answer: (() => void)[] = [];
  env.client!.authenticateCustom = async (...args) => {
    const kind = tickets[answer.length];
    await new Promise<void>((go) => void answer.push(go));
    if (kind === 'good') return authenticateCustom!(...args);
    throw kind === 'silent' || kind === 'again' ? new TypeError('Failed to fetch') : new HubSdkError('auth_failed', 'refused', 401);
  };
  const hashes: string[] = [];
  for (const kind of tickets) hashes.push(kind === 'own' ? own : kind === 'again' ? hashes[0]! : await hub.enter(GAME, { player: 'player-1' }));
  const sdk = createHubSdk(env);
  const jobs: Promise<unknown>[] = [];
  for (const step of steps.split(' ')) {
    const nth = Number(step.replace('>', ''));
    if (step.startsWith('>')) {
      env.writeHash!(hashes[nth]!);
      jobs.push(sdk.init(GAME).catch(() => undefined));
      await new Promise((resolve) => setImmediate(resolve));
    } else {
      answer[nth]!();
      await jobs[nth];
      // No other ticket has arrived yet.
      if (jobs.length === 1) assert.equal(env.readHash!(), hashes[0], how);
    }
  }
  assert.equal(env.readHash!(), left === null ? '' : hashes[left], how);
  const good = tickets.some((ticket) => ticket === 'good');
  assert.equal(sdk.getSession!()?.playerId, good ? 'player-1' : holds ? 'player-2' : undefined, how);
  if (good) assert.equal((await createHubSdk(envOf(shown.reload())).init(GAME)).playerId, 'player-1', `${how}: after a reload`);
}

// The login is renewed while the page loads, and the browser takes no more data for this tab. The session stays all the same.
for (const how of ['refused with an error', 'lost without a word'] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  const env = envOf(tab.page.reload());
  const real = env.session!;
  env.session = {
    getItem: (key) => real.getItem(key),
    removeItem: (key) => real.removeItem(key),
    setItem: (key, value) => {
      if (!key.endsWith(':session')) return real.setItem(key, value);
      if (how.startsWith('refused')) throw new Error('QuotaExceededError');
    },
  };
  hub.fail('profile.get', { error: 'unauthorized', status: 401 });
  const sdk = createHubSdk(env);
  const init = await sdk.init(GAME);
  assert.equal(init.playerId, hub.player().id, how);
  assert.ok(init.account, how);
  await sdk.earnTickets(5, 'level_end', 'r1');
  assert.equal(tickets(hub), 5, how);
}

// A yes to the 18+ question is answered while the next player's `init` sends what waited. It is not that player's yes.
{
  const PB: GameId = 'peoples-bitcoin';
  const hub = newHub();
  const env = envOf(hub.page(PB, { hash: await hub.enter(PB, { player: 'player-1' }) }));
  const yes = holdBack(env, 'account.mature_set');
  const waiting = holdBack(env, 'tickets.earn');
  const sdk = createHubSdk(env);
  await sdk.init(PB);
  const theirs = await enter(hub, PB, 'player-2');
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(theirs.sdk.earnTickets(5, 'level_end', 'waits'));
  const answer = sdk.setMatureOk!(true);
  await yes.there;
  env.writeHash!(await hub.enter(PB, { player: 'player-2' }));
  const next = sdk.init(PB);
  await waiting.there;
  yes.go();
  assert.deepEqual(await answer, { matureOk: true });
  waiting.go();
  const { playerId, account } = await next;
  assert.deepEqual([playerId, account?.matureOk], ['player-2', false]);
}

// The page asks for something while the next player's ticket is redeemed, and the hub cannot read their profile then.
// Their `init` says nothing about them, instead of the name, the look and the 18+ yes of the player before.
for (const asks of ['getInventory', 'rpc'] as const) {
  const hub = newHub({ player: { name: 'Ann', matureOk: true, guest: false } });
  hub.player('player-2').guest = false;
  hub.player().give('hpos_speed_trail');
  const env = envOf(hub.page(GAME, { hash: await hub.enter(GAME) }));
  const login = holdBack(env, 'authenticateCustom', 2);
  const sdk = createHubSdk(env);
  await sdk.init(GAME);
  await sdk.equipItem!({ target: GAME, slot: 'trail', itemId: 'hpos_speed_trail' });
  env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
  const next = sdk.init(GAME);
  await login.there;
  await (asks === 'rpc' ? sdk.rpc!('profile.get') : sdk.getInventory!());
  hub.fail('profile.get', 'offline');
  login.go();
  const init = await next;
  assert.deepEqual([init.playerId, init.account, init.worn, init.features, init.items], ['player-2', undefined, undefined, undefined, undefined], asks);
  assert.equal((await sdk.getInventory!()).worn.game!.slots.trail ?? null, null, asks);
  assert.equal(sdk.supports!('items.v1'), true, `${asks}: the next call has read their own profile`);
}

/** Ann's page is open. In the same tab Bob then opens the game, or another one, and the browser's Back shows Ann's page again. */
async function backToAnn(theirs: GameId = GAME, renewal: { fails?: Error } = {}): Promise<{ hub: MockHub; ann: Tab; bobReloads: () => Promise<Tab>; kept: () => string | undefined }> {
  const hub = newHub();
  const own = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'player-1' }) });
  const { sessionRefresh } = own.env.client!;
  own.env.client!.sessionRefresh = (token) => (renewal.fails ? Promise.reject(renewal.fails) : sessionRefresh!(token));
  const ann = await open(own);
  const bobOpens = (hash: string): Promise<Tab> => {
    const page = hub.page(theirs, { hash });
    page.env.session = ann.page.env.session;
    return open(page, theirs);
  };
  const bob = await bobOpens(await hub.enter(theirs, { player: 'player-2' }));
  assert.deepEqual([ann.sdk.getSession!()!.playerId, bob.sdk.getSession!()!.playerId], ['player-1', 'player-2']);
  const kept = (): string | undefined => (JSON.parse(ann.page.env.session!.getItem(`hub:${theirs}:session`) ?? 'null') as { playerId?: string } | null)?.playerId;
  assert.equal(kept(), 'player-2');
  return { hub, ann, bobReloads: () => bobOpens(''), kept };
}
/** Until Ann's token has 4 minutes left. It holds for 2 hours. */
const NEARLY_OVER = 2 * HOUR - 4 * MINUTE;

// Ann's token cannot be renewed now. She keeps her own, and never gets Bob's: online play would run on his account.
for (const how of ['offline', 'refused'] as const) {
  const { hub, ann, kept } = await backToAnn(GAME, { fails: how === 'offline' ? new TypeError('Failed to fetch') : new HubSdkError('auth_failed', 'refused', 401) });
  hub.advance(NEARLY_OVER);
  const answer = await ann.sdk.refreshSession!().then((session) => session?.playerId, () => 'an error');
  assert.equal(answer, 'an error', how);
  assert.deepEqual([ann.sdk.getSession!()?.playerId, kept()], ['player-1', 'player-2'], how);
}

// Ann's login is over. Her page says so, and Bob's session stays in the tab: his page needs it for a reload.
for (const how of ['a call finds it', 'then exit()', 'exit() alone'] as const) {
  const { hub, ann, bobReloads } = await backToAnn();
  if (how !== 'exit() alone') {
    await hub.plaza('player-1').rpc('account.sign_out');
    await refusal(earn(ann, 'r1'));
    await wait();
    assert.equal(ann.sdk.sessionState!().status, 'ended', how);
  }
  if (how !== 'a call finds it') ann.sdk.exit!();
  const again = await bobReloads();
  assert.deepEqual([again.init.playerId, again.sdk.getSession!()?.playerId], ['player-2', 'player-2'], how);
}

// Ann's page renews its token, or notes a Relic. That is no reason to put her session in the place of Bob's.
for (const theirs of [GAME, 'hpos10i'] as const) {
  for (const how of ['the token', 'a Relic'] as const) {
    const { hub, ann, bobReloads, kept } = await backToAnn(theirs);
    if (how === 'the token') {
      hub.advance(NEARLY_OVER);
      assert.equal((await ann.sdk.refreshSession!())!.playerId, 'player-1');
    } else {
      assert.equal((await ann.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'cone')).granted, 'cones_tip');
    }
    assert.equal(kept(), 'player-2', `${theirs}: ${how}`);
    assert.equal((await bobReloads()).init.playerId, 'player-2', `${theirs}: ${how}`);
    // A new ticket on Ann's page is another matter: the tab is hers again.
    ann.page.env.writeHash!(await hub.enter(GAME, { player: 'player-1' }));
    await ann.sdk.init(GAME);
    assert.equal((await reload(ann)).init.playerId, 'player-1', `${theirs}: ${how}`);
  }
}

// Ann opened two games in this tab, or one twice, and Back shows the first page. It leaves the newer session alone: a
// reload of the newer page needs it.
for (const theirs of [GAME, 'hpos10i'] as const) {
  for (const how of ['the token', 'exit()'] as const) {
    const hub = newHub();
    const first = await enter(hub);
    const page = hub.page(theirs, { hash: await hub.enter(theirs) });
    page.env.session = first.page.env.session;
    const second = await open(page, theirs);
    const stored = (): string | null => page.env.session!.getItem(`hub:${theirs}:session`);
    const newer = stored();
    assert.ok(newer);
    if (how === 'the token') {
      hub.advance(NEARLY_OVER);
      assert.ok(await first.sdk.refreshSession!());
    } else {
      first.sdk.exit!();
    }
    assert.equal(stored(), newer, `${theirs}: ${how}`);
    const reloaded = second.page.reload();
    reloaded.env.session = first.page.env.session;
    const again = await open(reloaded, theirs);
    assert.deepEqual([again.init.playerId, again.sdk.sessionState!().status], ['player-1', 'live'], `${theirs}: ${how}`);
  }
}

// The tab has an older id for Ann. Her page corrects it, and stores that.
{
  const { page } = await enter(newHub());
  const key = `hub:${GAME}:session`;
  const session = page.env.session!;
  session.setItem(key, JSON.stringify({ ...(JSON.parse(session.getItem(key)!) as object), playerId: 'an-older-id' }));
  assert.equal((await createHubSdk(envOf(page.reload())).init(GAME)).playerId, 'player-1');
  assert.equal((JSON.parse(session.getItem(key)!) as { playerId: string }).playerId, 'player-1');
}

// The same while Ann's page still loads: it has renewed its login and asks for the profile again. Then Bob opens a game.
for (const theirs of [GAME, 'hpos10i'] as const) {
  for (const answer of ['ok', 'signed out', 'login refused', 'corrected'] as const) {
    const what = `${theirs}: ${answer}`;
    const hub = newHub();
    const tab = await enter(hub);
    if (answer === 'corrected') {
      const kept = JSON.parse(tab.page.env.session!.getItem(`hub:${GAME}:session`)!) as object;
      tab.page.env.session!.setItem(`hub:${GAME}:session`, JSON.stringify({ ...kept, playerId: 'an-older-id' }));
    }
    const env = envOf(tab.page.reload());
    hub.fail('profile.get', { error: 'unauthorized', status: 401 });
    if (answer === 'login refused') hub.fail('profile.get', { error: 'unauthorized', status: 401 });
    const second = holdBack(env, 'profile.get', 2);
    if (answer === 'signed out') {
      const { sessionRefresh } = env.client!;
      env.client!.sessionRefresh = async (token) => {
        const fresh = await sessionRefresh!(token);
        await hub.plaza().rpc('account.sign_out');
        return fresh;
      };
    }
    const first = createHubSdk(env);
    const loading = first.init(GAME);
    await second.there;
    const bob = hub.page(theirs, { hash: await hub.enter(theirs, { player: 'player-2' }) });
    bob.env.session = env.session!;
    await createHubSdk(envOf(bob)).init(theirs);
    second.go();
    await loading;
    const reloaded = hub.page(theirs);
    reloaded.env.session = env.session!;
    assert.equal((await createHubSdk(envOf(reloaded)).init(theirs)).playerId, 'player-2', what);
  }
}

// An `init` on an open page finds the sign-out. The game had called `hold()` for it, and gives the store back to its player.
{
  const hub = newHub();
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const sdk = createHubSdk(envOf(page));
  const store = storeOf(page);
  store.hold();
  const { playerId } = await sdk.init(GAME);
  await store.attach(sdk, playerId);
  await hub.plaza().rpc('account.sign_out');
  store.hold();
  await sdk.init(GAME);
  const state = sdk.sessionState!();
  assert.deepEqual([state.status, 'atLoad' in state, sdk.getSession!()], ['ended', false, null]);
  await store.attach(sdk, playerId);
  store.update(() => ({ level: 7 }));
  assert.deepEqual(store.owner(), { kind: 'account', playerId });
  const back = hub.page(GAME, { hash: await hub.enter(GAME) });
  back.env.local = page.env.local;
  const later = createHubSdk(envOf(back));
  const laterStore = storeOf(back);
  await laterStore.attach(later, (await later.init(GAME)).playerId);
  await laterStore.flush();
  assert.deepEqual(hub.player().save(GAME).data, { level: 7 });
  for (const each of [store, laterStore]) each.release();
}

// The page loaded after a sign-out and asks twice. The second answer comes first, and what it says stays.
{
  const hub = newHub();
  const tab = await enter(hub);
  await hub.plaza().rpc('account.sign_out');
  const env = envOf(tab.page.reload());
  const late = holdBack(env, 'profile.get');
  const sdk = createHubSdk(env);
  const first = sdk.init(GAME);
  await late.there;
  await sdk.init(GAME);
  late.go();
  await first;
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false, atLoad: true });
  assert.equal((await sdk.earnTickets(5, 'level_end', 'nobody')).reason, 'no_session');
  assert.deepEqual(await rows(), []);
}

// The first `init` still sends what waits when the second one finds the sign-out: the page is still loading.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await earn(tab, 'r1').catch(() => undefined);
  const env = envOf(tab.page.reload());
  const late = holdBack(env, 'tickets.earn');
  const sdk = createHubSdk(env);
  const first = sdk.init(GAME);
  await late.there;
  await hub.plaza().rpc('account.sign_out');
  await sdk.init(GAME);
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false, atLoad: true });
  late.go();
  await first;
}

// A call has noticed the sign-out, and then the game calls `init` again, and again: it is still that player's page.
{
  const hub = newHub();
  const tab = await enter(hub);
  await hub.plaza().rpc('account.sign_out');
  await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
  for (const [i, key] of ['r2', 'r3'].entries()) {
    assert.notEqual((await tab.sdk.init(GAME)).playerId, hub.player().id);
    assert.deepEqual(tab.sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false });
    await over(earn(tab, key), { queued: true, waiting: i + 2 });
    await over(tab.sdk.writeSave!({ level: 2 }), undefined as never);
  }
  // Another game on this page is not.
  await tab.sdk.init('hpos10i');
  assert.deepEqual(tab.sdk.sessionState!(), { status: 'none' });
  await enter(hub);
  assert.equal(tickets(hub), 15);
}

// `exit()` while the page loads, and then a new ticket: a sign-out after that comes in the middle of the visit.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await earn(tab, 'r0').catch(() => undefined);
  const env = envOf(tab.page.reload());
  const late = holdBack(env, 'tickets.earn');
  const sdk = createHubSdk(env);
  const first = sdk.init(GAME);
  await late.there;
  sdk.exit('return');
  late.go();
  await first;
  assert.deepEqual([sdk.getSession!(), sdk.sessionState!()], [null, { status: 'none' }]);
  env.writeHash!(await hub.enter(GAME));
  await sdk.redeemTicket!({ game: GAME });
  await hub.plaza().rpc('account.sign_out');
  await over(sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: 1 });
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false });
}

// Another player signs in while the `init` before still asks about its own, and their profile cannot be read.
// Nothing of the player before is shown to them.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('session.event', 'offline');
  await tab.sdk.reportEvent('nobu.boss_defeated', { boss: 'cone' }, 'cone').catch(() => undefined);
  const env = envOf(tab.page.reload());
  const secondLook = holdBack(env, 'profile.get', 2);
  const redeemed = holdBack(env, 'authenticateCustom');
  const sdk = createHubSdk(env);
  const first = sdk.init(GAME);
  await secondLook.there;
  env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
  const second = sdk.init(GAME);
  await redeemed.there;
  secondLook.go();
  const mine = await first;
  assert.ok(mine.account && mine.worn && mine.items?.length && sdk.supports!('items.v1'));
  hub.fail('profile.get', 'offline');
  redeemed.go();
  const theirs = await second;
  assert.deepEqual([theirs.playerId, theirs.account, theirs.worn, theirs.items], ['player-2', undefined, undefined, undefined]);
  assert.equal(sdk.supports!('items.v1'), false);
  assert.deepEqual(sdk.sessionState!(), { status: 'live' });
}

// The first waiting reward finds out that the login is over: still while the page loads.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await earn(tab, 'r1').catch(() => undefined);
  const env = envOf(tab.page.reload());
  const { rpc } = env.client!;
  env.client!.rpc = async (id, body, opts) => {
    if (id === 'tickets.earn') await hub.plaza().rpc('account.sign_out');
    return rpc(id, body, opts);
  };
  const states: unknown[] = [];
  const sdk = createHubSdk(env);
  sdk.onSessionState!((state) => states.push(state));
  await sdk.init(GAME);
  assert.equal(sdk.getSession!(), null);
  assert.deepEqual(states.at(-1), { status: 'ended', reason: 'signed_out', savesContinue: false, atLoad: true });
}

// A session that is over but still saves is the account's page, however it began.
for (const [reason, how] of [['superseded', (hub: MockHub) => hub.enter('nobu')], ['expired', async (hub: MockHub) => hub.advance(6 * HOUR)]] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  await how(hub);
  const sdk = createHubSdk(envOf(tab.page.reload()));
  await sdk.init(GAME);
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason, savesContinue: true });
  await hub.plaza().rpc('account.sign_out');
  await sdk.rpc!('profile.get');
  assert.deepEqual(sdk.sessionState!(), { status: 'ended', reason: 'signed_out', savesContinue: false }, 'signed out later, with the page open');
}

// A game acts inside its listener when `init` finds the ending. The session counts as over there already: on an open page
// a reward waits for its player, on a page that loads later nobody knows who plays. `exit()` goes to the hub on both.
for (const [what, features, happen] of [
  ['signed out', undefined, (hub: MockHub) => hub.plaza().rpc('account.sign_out')],
  ['login refused', undefined, async (hub: MockHub) => {
    await hub.plaza().rpc('account.sign_out');
    hub.fail('profile.get', { error: 'unauthorized', status: 401 });
    hub.fail('sessionRefresh', { error: 'unauthorized', status: 401 });
  }],
  ['an older hub, with a waiting reward', [], (hub: MockHub) => hub.enter('sproto')],
] as const) {
  for (const page of ['open', 'loads later'] as const) {
    for (const act of ['earn', 'exit'] as const) {
      const at = `${what}, ${page}, ${act}`;
      const hub = newHub(features ? { features: [...features] } : {});
      let tab = await enter(hub);
      if (features) {
        hub.fail('tickets.earn', 'offline');
        await earn(tab, 'r1').catch(() => undefined);
      }
      await happen(hub);
      if (page === 'loads later') {
        const next = tab.page.reload();
        tab = { ...tab, page: next, sdk: createHubSdk(envOf(next)) };
      }
      const acted: Promise<unknown>[] = [];
      const states: HubSessionState[] = [];
      tab.sdk.onSessionState!((state) => {
        states.push(state);
        if (state.status !== 'ended') return;
        if (act === 'exit') tab.sdk.exit('over');
        else acted.push(earn(tab, 'told').catch((error: unknown) => error));
      });
      await tab.sdk.init(GAME);
      assert.equal(states.filter(({ status }) => status === 'ended').length, 1, at);
      if (act === 'exit') {
        assert.match(tab.page.left() ?? '', /#from=nobu$/, at);
        continue;
      }
      const [answer] = await Promise.all(acted);
      if (page === 'open') assert.deepEqual([(answer as HubSdkError).code, (answer as HubSdkError).details?.queued], ['session_closed', true], at);
      else assert.deepEqual(answer, { balance: 0, capped: false, ok: false, reason: 'no_session' }, at);
      assert.deepEqual(await rows(), [...(features ? ['r1'] : []), ...(page === 'open' ? ['told'] : [])], at);
      tab.sdk.exit('later');
      assert.match(tab.page.left() ?? '', /#from=nobu$/, `${at}: exit() after init`);
    }
  }
}

// The tab's storage is full. The session is not kept for a reload, and the visit goes on from memory.
for (const how of ['refused with an error', 'lost without a word'] as const) {
  const hub = newHub();
  const env = envOf(hub.page(GAME, { hash: await hub.enter(GAME) }));
  const store = env.session!;
  env.session = {
    getItem: (key) => store.getItem(key),
    removeItem: (key) => store.removeItem(key),
    setItem: () => {
      if (how.startsWith('refused')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    },
  };
  const sdk = createHubSdk(env);
  assert.equal((await sdk.init(GAME)).playerId, hub.player().id);
  assert.equal((await sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'e1')).granted, 'cones_tip');
  assert.equal((await sdk.init(GAME)).playerId, hub.player().id, 'a second init on the page');
  await sdk.earnTickets(5, 'level_end', 'r1');
  assert.equal(sdk.sessionState!().status, 'live');
  // Signed out: nothing is left of it, in memory neither.
  await hub.plaza().rpc('account.sign_out');
  await over(sdk.earnTickets(5, 'level_end', 'r2'), { queued: true, waiting: 1 });
  await sdk.init(GAME);
  assert.deepEqual([sdk.getSession!(), sdk.sessionState!().status], [null, 'ended']);
}

// A new ticket is refused, or gets no answer. The page keeps the session it had, with all that is known about it.
for (const how of ['refused', 'no answer'] as const) {
  for (const before of ['live', 'expired'] as const) {
    const at = `${how}, ${before}`;
    const hub = newHub();
    const tab = await enter(hub);
    if (before === 'expired') {
      hub.advance(6 * HOUR);
      await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
    }
    const was = tab.sdk.sessionState!();
    assert.equal(was.status, before === 'live' ? 'live' : 'ended');
    tab.page.env.writeHash!('#t=not-a-ticket');
    if (how === 'no answer') hub.network('offline');
    await assert.rejects(tab.sdk.init(GAME), at);
    hub.network('up');
    assert.deepEqual([tab.sdk.sessionState!(), tab.sdk.supports!('items.v1'), tab.sdk.getSession!()?.playerId], [was, true, 'player-1'], at);
    if (before === 'live') assert.deepEqual(await earn(tab, 'r2'), { balance: 5, capped: false }, at);
    else await over(earn(tab, 'r2'), { queued: true, waiting: 2 }, at);
  }
}

// The end of the 6 hours is still noticed after an `init` that was refused.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.advance(6 * HOUR - 1500);
  tab.page.env.writeHash!('#t=not-a-ticket');
  await assert.rejects(tab.sdk.init(GAME));
  assert.equal(tab.sdk.sessionState!().status, 'live');
  hub.advance(1500);
  await until(() => tab.sdk.sessionState!().status === 'ended', 'the clock says that the session is over');
}

// `init` once more without a ticket, and the hub does not answer. It is the same session, so all that is known stays.
for (const before of ['live', 'expired'] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  if (before === 'expired') {
    hub.advance(6 * HOUR);
    await over(earn(tab, 'r1'), { queued: true, waiting: 1 });
  }
  const was = tab.sdk.sessionState!();
  hub.network('offline');
  const again = await tab.sdk.init(GAME);
  hub.network('up');
  assert.deepEqual([again.playerId, again.features, again.account], ['player-1', tab.init.features, tab.init.account], before);
  assert.deepEqual([tab.sdk.sessionState!(), tab.sdk.supports!('items.v1')], [was, true], before);
  if (before === 'live') assert.deepEqual(await earn(tab, 'r2'), { balance: 5, capped: false });
  else await over(earn(tab, 'r2'), { queued: true, waiting: 2 });
}
// Its two timers go on: the end of the 6 hours, and the renewal 10 minutes before the login token runs out.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.advance(6 * HOUR - 1500);
  hub.network('offline');
  await tab.sdk.init(GAME);
  hub.advance(1500);
  await until(() => tab.sdk.sessionState!().status === 'ended', 'the clock says that the session is over');
}
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.advance(2 * HOUR - 10 * MINUTE - 2500);
  hub.network('offline');
  await tab.sdk.init(GAME);
  hub.network('up');
  const renewed = hub.calls('sessionRefresh').length;
  await until(() => hub.calls('sessionRefresh').length > renewed, 'the token is renewed in time');
}

// A waiting row was too early, and its time is set. An `init` that opens no other session does not take that away.
for (const how of ['a refused ticket', 'no answer to the ticket', 'no ticket and no answer'] as const) {
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(earn(tab, 'r1'));
  hub.fail('tickets.earn', { error: 'too_soon', retryAt: hub.now() + 300 });
  const again = await reload(tab);
  assert.equal(again.init.waiting, 1, how);
  if (how !== 'no ticket and no answer') again.page.env.writeHash!('#t=not-a-ticket');
  if (how !== 'a refused ticket') hub.network('offline');
  if (how === 'no ticket and no answer') await again.sdk.init(GAME);
  else await assert.rejects(again.sdk.init(GAME));
  hub.network('up');
  await until(() => tickets(hub) === 5, `${how}: the row is sent at its time`);
  again.sdk.exit('return');
}
// Another session has opened: the old one's time says nothing about it.
{
  const hub = newHub();
  const tab = await enter(hub);
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(earn(tab, 'r1'));
  hub.fail('tickets.earn', { error: 'too_soon', retryAt: hub.now() + 300 }, 2);
  const again = await reload(tab);
  again.page.env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
  await again.sdk.init(GAME);
  const sent = hub.calls('tickets.earn').length;
  assert.deepEqual(await rows(), ['r1']);
  await wait(1700);
  assert.equal(hub.calls('tickets.earn').length, sent);
}

// After Back, `init` on Ann's page takes Bob's session from the tab. On the way the page still asks for hers. What the
// hub leaves out about him, or cannot say at all, is not told with her answer.
for (const his of ['has no `worn`', 'cannot be read', 'has no `worn`, after a renewed login'] as const) {
  const hub = newHub({ player: { name: 'Ann', guest: false } });
  hub.player().give('hpos_speed_trail');
  const env = envOf(hub.page(GAME, { hash: await hub.enter(GAME) }));
  const sdk = createHubSdk(env);
  await sdk.init(GAME);
  await sdk.equipItem!({ target: GAME, slot: 'trail', itemId: 'hpos_speed_trail' });
  const bob = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'player-2' }) });
  bob.env.session = env.session;
  const { init: known } = await open(bob);
  const { rpc } = env.client!;
  let first = true;
  env.client!.rpc = async (id, body, opts) => {
    if (id !== 'profile.get' || !first) return rpc(id, body, opts);
    first = false;
    const profile = await rpc<object>(id, body, opts);
    assert.ok((await sdk.getInventory!()).worn.game!.slots.trail);
    if (his === 'cannot be read') throw new TypeError('Failed to fetch');
    if (his.endsWith('login')) {
      env.client!.rpc = async (...call) => (call[0] === 'profile.get' ? { ...((await rpc(...call)) as object), worn: undefined } as never : rpc(...call));
      throw new HubSdkError('unauthorized', 'The login token has run out', 401);
    }
    return { ...profile, worn: undefined } as never;
  };
  const init = await sdk.init(GAME);
  const read = his !== 'cannot be read';
  assert.deepEqual([init.playerId, init.worn, init.account, init.features], ['player-2', undefined, read ? known.account : undefined, read ? known.features : undefined], his);
  assert.equal((await sdk.getInventory!()).worn.game!.slots.trail ?? null, null, his);
}

// The player has put something on since the profile was read. An `init` without an answer has the confirmed look, not the old one.
for (const how of ['before', 'during'] as const) {
  const hub = newHub();
  hub.player().give('hpos_speed_trail');
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const env = envOf(page);
  const sdk = createHubSdk(env);
  const init = await sdk.init(GAME);
  assert.deepEqual(init.worn, {});
  const { rpc } = env.client!;
  let putOn: Promise<unknown> = Promise.resolve();
  await new Promise<void>((sent) => {
    env.client!.rpc = async (id, ...rest) => {
      if (id === 'loadout.equip') sent();
      if (id !== 'profile.get') return rpc(id, ...rest);
      await putOn;
      throw new TypeError('Failed to fetch');
    };
    putOn = sdk.equipItem!({ target: GAME, slot: 'trail', itemId: 'hpos_speed_trail' });
  });
  if (how === 'before') await putOn;
  const again = await sdk.init(GAME);
  assert.deepEqual([again.playerId, again.worn, again.features], ['player-1', { trail: 'hpos_speed_trail' }, init.features], how);
  env.client!.rpc = rpc;
  assert.deepEqual((await sdk.init(GAME)).worn, { trail: 'hpos_speed_trail' }, how);
}

// The change is on its way during a whole `init`, and is confirmed after it.
{
  const hub = newHub();
  hub.player().give('hpos_speed_trail');
  const env = envOf(hub.page(GAME, { hash: await hub.enter(GAME) }));
  const sdk = createHubSdk(env);
  await sdk.init(GAME);
  const { rpc } = env.client!;
  let go = (): void => undefined;
  const gate = new Promise<void>((resolve) => { go = resolve; });
  let putOn: Promise<unknown> = Promise.resolve();
  await new Promise<void>((sent) => {
    env.client!.rpc = async (id, ...rest) => {
      if (id === 'loadout.equip') {
        sent();
        await gate;
      }
      return rpc(id, ...rest);
    };
    putOn = sdk.equipItem!({ target: GAME, slot: 'trail', itemId: 'hpos_speed_trail' });
  });
  assert.deepEqual((await sdk.init(GAME)).worn, {});
  go();
  await putOn;
  hub.network('offline');
  assert.deepEqual((await sdk.init(GAME)).worn, { trail: 'hpos_speed_trail' });
}

// Her change is answered while Bob's `init` is on its way. It says nothing about what he wears.
{
  const hub = newHub();
  hub.player().give('hpos_speed_trail');
  const his = await enter(hub, GAME, 'player-2');
  hub.fail('tickets.earn', 'offline', 2);
  await assert.rejects(earn(his, 'waits'));
  const env = envOf(hub.page(GAME, { hash: await hub.enter(GAME) }));
  const sdk = createHubSdk(env);
  await sdk.init(GAME);
  const late = holdBack(env, 'loadout.equip');
  let answered = false;
  const hers = sdk.equipItem!({ target: GAME, slot: 'trail', itemId: 'hpos_speed_trail' }).catch(() => undefined);
  await late.there;
  env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
  const { rpc } = env.client!;
  env.client!.rpc = async (...call) => {
    if (call[0] === 'tickets.earn') {
      late.go();
      await hers;
      answered = true;
    }
    return rpc(...call);
  };
  const init = await sdk.init(GAME);
  assert.equal(answered, true);
  assert.deepEqual([init.playerId, init.worn], ['player-2', {}]);
}

// After Back, `init` on Ann's page finds a session in the tab whose player has signed out since. If it was Bob's, it was
// over before this page had it: what is earned here is not his. If it was a later one of her own, it waits for her.
interface Back { hub: MockHub; env: HubSdkEnv; sdk: HubSdk }
/** Ann has played on this page. */
async function annPage(): Promise<Back> {
  const hub = newHub();
  const env = envOf(hub.page(GAME, { hash: await hub.enter(GAME) }));
  const sdk = createHubSdk(env);
  await sdk.init(GAME);
  return { hub, env, sdk };
}
/** A game is opened in the same tab, with a new ticket. */
async function openThere({ hub, env }: Back, player = 'player-2'): Promise<Tab> {
  const page = hub.page(GAME, { hash: await hub.enter(GAME, { player }) });
  page.env.session = env.session;
  return open(page);
}
const signOut = (hub: MockHub, player = 'player-2'): Promise<unknown> => hub.plaza(player).rpc('account.sign_out');
const SIGNED_OUT = { status: 'ended', reason: 'signed_out', savesContinue: false };
/** The next visit of both players sends what waits for them. */
async function paid(hub: MockHub, ...players: string[]): Promise<number[]> {
  for (const player of players) await enter(hub, GAME, player);
  return players.map((player) => hub.player(player).tickets[GAME] ?? 0);
}
/** The page has noticed that its own player signed out. */
async function noticed({ hub, sdk }: Back): Promise<void> {
  await signOut(hub, 'player-1');
  await over(sdk.earnTickets(1, 'level_end', 'hers'), { queued: true, waiting: 1 });
  await until(() => sdk.sessionState!().status === 'ended', 'the sign-out is noticed');
}

const TAKES: Record<string, { run(at: Back): Promise<unknown>; owner?: string; ann?: number }> = {
  'the hub refuses the login': { run: async (at) => { await openThere(at); await signOut(at.hub); await at.sdk.init(GAME); } },
  'the hub says so in its answer': {
    run: async (at) => {
      await openThere(at);
      const { rpc } = at.env.client!;
      at.env.client!.rpc = async (...call) => {
        const answer = await rpc(...call);
        return (call[0] === 'profile.get' ? { ...(answer as object), session: { state: 'signed_out' } } : answer) as never;
      };
      await at.sdk.init(GAME);
      at.env.client!.rpc = rpc;
    },
  },
  'after two calls of `init` and `exit`': {
    run: async (at) => { await at.sdk.init(GAME); at.sdk.exit('done'); await openThere(at); await signOut(at.hub); await at.sdk.init(GAME); },
  },
  'her own sign-out was noticed, and two calls run at once': {
    ann: 1,
    run: async (at) => { await noticed(at); await openThere(at); await signOut(at.hub); await Promise.all([at.sdk.init(GAME), at.sdk.init(GAME)]); },
  },
  'her own sign-out was noticed, and a ticket refused': {
    ann: 1,
    run: async (at) => {
      await noticed(at);
      at.env.writeHash!('#t=not-a-ticket');
      await assert.rejects(at.sdk.init(GAME));
      await openThere(at);
      await signOut(at.hub);
      await at.sdk.init(GAME);
    },
  },
  'for the second time': {
    run: async (at) => { for (let i = 0; i < 2; i += 1) { await openThere(at); await signOut(at.hub); await at.sdk.init(GAME); } },
  },
  'the page was his in between, and the session was hers': {
    owner: 'player-1',
    run: async (at) => {
      at.env.writeHash!(await at.hub.enter(GAME, { player: 'player-2' }));
      await at.sdk.init(GAME);
      await openThere(at, 'player-1');
      await signOut(at.hub, 'player-1');
      await at.sdk.init(GAME);
    },
  },
};
for (const [how, { run, ann = 0 }] of Object.entries(TAKES)) {
  const at = await annPage();
  await run(at);
  assert.deepEqual(at.sdk.sessionState!(), { ...SIGNED_OUT, atLoad: true }, how);
  assert.deepEqual(await at.sdk.earnTickets(5, 'level_end', 'r1'), { balance: 0, capped: false, ok: false, reason: 'no_session' }, how);
  assert.deepEqual(await paid(at.hub, 'player-1', 'player-2'), [ann, 0], how);
  at.sdk.exit('later');
}
{
  const at = await annPage();
  await openThere(at, 'player-1');
  await signOut(at.hub, 'player-1');
  await at.sdk.init(GAME);
  assert.deepEqual(at.sdk.sessionState!(), SIGNED_OUT);
  await over(at.sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: 1 });
  assert.deepEqual(await paid(at.hub, 'player-1'), [5]);
}

// The page is still hers until that `init` is through. Her own sign-out, found on the way, keeps her rewards and her save.
for (const his of ['alive', 'signed out']) {
  const at = await annPage();
  const { hub, env, sdk } = at;
  await signOut(hub, 'player-1');
  await openThere(at);
  if (his === 'signed out') await signOut(hub);
  const states: HubSessionState[] = [];
  sdk.onSessionState!((state) => states.push(state));
  const { rpc } = env.client!;
  env.client!.rpc = async (...call) => {
    if (call[0] !== 'profile.get') return rpc(...call);
    env.client!.rpc = rpc;
    await over(sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: 1 }, his);
    await over(sdk.earnTickets(5, 'level_end', 'r2'), { queued: true, waiting: 2 }, his);
    assert.equal((await refusal(sdk.writeSave!({ level: 7 }))).code, 'session_closed', his);
    assert.deepEqual(states.at(-1), SIGNED_OUT, his);
    return rpc(...call);
  };
  assert.equal((await sdk.init(GAME)).playerId === 'player-2', his === 'alive');
  assert.deepEqual(await paid(hub, 'player-1', 'player-2'), [10, 0], his);
  sdk.exit('later');
}

// A third player's ticket is redeemed meanwhile. From then on the page is theirs.
{
  const at = await annPage();
  const { hub, env, sdk } = at;
  await openThere(at);
  const late = holdBack(env, 'profile.get');
  const first = sdk.init(GAME);
  await late.there;
  env.writeHash!(await hub.enter(GAME, { player: 'cara' }));
  await sdk.redeemTicket!({ game: GAME });
  await signOut(hub, 'cara');
  await over(sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: 1 });
  await until(() => sdk.sessionState!().status === 'ended', 'the sign-out is noticed');
  await over(sdk.earnTickets(5, 'level_end', 'r2'), { queued: true, waiting: 2 });
  late.go();
  await first;
  assert.deepEqual(await paid(hub, 'player-1', 'player-2', 'cara'), [0, 0, 10]);
}

/** Keeps the first call of `id` from the hub until `go()`. */
function holdUp(env: HubSdkEnv, id: string): { there: Promise<void>; go(): void } {
  const { rpc } = env.client!;
  let go = (): void => undefined;
  let arrived = (): void => undefined;
  const gate = new Promise<void>((resolve) => { go = resolve; });
  const there = new Promise<void>((resolve) => { arrived = resolve; });
  env.client!.rpc = async (...call) => {
    if (call[0] === id) {
      env.client!.rpc = rpc;
      arrived();
      await gate;
    }
    return rpc(...call);
  };
  return { there, go: () => go() };
}

/** Bob earned something that still waits, so the next `init` as him sends it before it is through. */
async function bobWaits(at: Back): Promise<void> {
  const his = await openThere(at);
  at.hub.fail('tickets.earn', 'offline');
  await assert.rejects(earn(his, 'waits'));
}

// Bob's session comes from the tab, or with a ticket. While `init` still sends what waits for him, the page is hers.
for (const by of ['the tab', 'the tab, and no answer', 'a ticket']) {
  for (const hers of ['live', 'signed out']) {
    const what = `${by}, ${hers}`;
    const at = await annPage();
    const { hub, env, sdk } = at;
    const before = hers === 'signed out' ? 1 : 0;
    if (before) await noticed(at);
    await bobWaits(at);
    if (by === 'a ticket') env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
    if (by === 'the tab, and no answer') hub.fail('profile.get', 'offline');
    const late = holdBack(env, 'tickets.earn');
    const init = sdk.init(GAME);
    await late.there;
    await over(sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: before + 1 }, what);
    await over(sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'e1'), { queued: true, waiting: before + 2 }, what);
    assert.equal((await refusal(sdk.writeSave!({ level: 7 }))).code, 'session_closed', what);
    assert.equal((await refusal(sdk.loadSave!())).code, 'session_closed', what);
    assert.equal((await refusal(sdk.getTicketBalance())).code, 'session_closed', what);
    const forHer: (() => Promise<unknown>)[] = [
      () => sdk.submitScore('nobu_trial_time', 1000),
      () => sdk.getInventory!(),
      () => sdk.equipItem!({ target: GAME, slot: 'trail', itemId: null }),
      () => sdk.setMatureOk!(true),
      () => sdk.recordImport!('imported'),
    ];
    for (const call of forHer) {
      const error = await refusal(call());
      assert.deepEqual([error.code, error.details], ['session_closed', { arriving: true }], `${what}: ${call}`);
    }
    assert.equal(await sdk.importStatus!(), null, what);
    await over(sdk.exchange(10, 'p1'), { queued: false }, what);
    await over(sdk.spendTickets('shop', 'item', 1, 'p2'), { queued: false }, what);
    await over(sdk.sellItem('shop', 'item', 1, 'p3'), { queued: false }, what);
    for (const id of ['score.submit', 'tickets.exchange', 'tickets.spend', 'tickets.sell', 'inventory.get', 'loadout.equip', 'account.mature_set', 'account.import_decide']) assert.equal(hub.calls(id).length, 0, `${what}: ${id}`);
    late.go();
    assert.equal((await init).playerId, 'player-2', what);
    assert.equal(hub.player('player-2').save(GAME).data, null, what);
    assert.deepEqual(await sdk.earnTickets(5, 'level_end', 'r2'), { balance: 10, capped: false }, what);
    assert.deepEqual(await paid(hub, 'player-1'), [before + 5], what);
    assert.equal(hub.player('player-2').tickets[GAME], 10, what);
    sdk.exit('later');
  }
}

// Bob signs out on the way, so no `init` was through with his session. Another call that fails does not make the page his.
for (const page of ['her page', 'a new page']) {
  for (const by of ['the tab', 'a ticket']) {
    for (const other of ['none', 'a newer one fails first', 'an older one fails late']) {
      const what = `${page}, ${by}, ${other}`;
      const at = await annPage();
      const { hub } = at;
      await bobWaits(at);
      const env: HubSdkEnv = page === 'her page' ? at.env : envOf(hub.page(GAME));
      env.session = at.env.session;
      const sdk: HubSdk = page === 'her page' ? at.sdk : createHubSdk(env);
      const fails = (): Promise<unknown> => {
        env.writeHash!('#t=not-a-ticket');
        return refusal(sdk.init(GAME));
      };
      const refused = holdBack(env, 'authenticateCustom');
      const older = other === 'an older one fails late' ? fails() : null;
      if (older) await refused.there;
      if (by === 'a ticket') env.writeHash!(await hub.enter(GAME, { player: 'player-2' }));
      const late = holdUp(env, 'tickets.earn');
      const init = sdk.init(GAME);
      if (!older) refused.go();
      await late.there;
      if (other === 'a newer one fails first') await fails();
      refused.go();
      await older;
      await signOut(hub);
      late.go();
      assert.notEqual((await init).playerId, 'player-2', what);
      assert.deepEqual(sdk.sessionState!(), { ...SIGNED_OUT, atLoad: true }, what);
      assert.equal((await sdk.earnTickets(5, 'level_end', 'r1')).reason, 'no_session', what);
      assert.deepEqual(await paid(hub, 'player-1', 'player-2'), [0, 5], what);
      sdk.exit('later');
    }
  }
}

// On a new page two players come one after the other, and neither `init` is through: it is nobody's page yet.
{
  const at = await annPage();
  const { hub } = at;
  await bobWaits(at);
  const cara = await enter(hub, GAME, 'cara');
  hub.fail('tickets.earn', 'offline');
  await assert.rejects(earn(cara, 'hers waits'));
  const env = envOf(hub.page(GAME));
  env.session = at.env.session;
  const sdk = createHubSdk(env);
  const his = holdUp(env, 'tickets.earn');
  const first = sdk.init(GAME);
  await his.there;
  const hers = holdUp(env, 'tickets.earn');
  env.writeHash!(await hub.enter(GAME, { player: 'cara' }));
  const second = sdk.init(GAME);
  await hers.there;
  const mid = sdk.earnTickets(5, 'level_end', 'mid').catch((error: unknown) => error);
  his.go();
  hers.go();
  assert.ok(!((await mid) instanceof Error));
  assert.deepEqual([(await first).playerId, (await second).playerId], ['cara', 'cara']);
}

// Her sign-out was noticed before the `init`. Until the hub has answered, and when it refuses the ticket or does not
// answer, her rewards wait as before.
for (const comes of ['his session', 'her new ticket', 'a refused ticket', 'no answer', 'nothing']) {
  const at = await annPage();
  const { hub, env, sdk } = at;
  await noticed(at);
  if (comes === 'his session') await openThere(at);
  else if (comes === 'nothing') {
    const sent = hub.calls('tickets.earn').length;
    await sdk.init(GAME);
    assert.equal(hub.calls('tickets.earn').length, sent, 'her reward is not tried again without a session');
    assert.deepEqual(sdk.sessionState!(), SIGNED_OUT);
    await over(sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: 2 });
    continue;
  } else env.writeHash!(comes === 'a refused ticket' ? '#t=not-a-ticket' : await hub.enter(GAME));
  if (comes === 'no answer') hub.fail('authenticateCustom', 'offline');
  const late = holdBack(env, comes === 'his session' ? 'profile.get' : 'authenticateCustom');
  const init = sdk.init(GAME).catch((error: unknown) => error);
  await late.there;
  await over(sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: 2 }, comes);
  late.go();
  const answer = await init;
  if (comes === 'a refused ticket' || comes === 'no answer') {
    assert.ok(answer instanceof Error, comes);
    assert.deepEqual(sdk.sessionState!(), SIGNED_OUT, comes);
    await over(sdk.earnTickets(5, 'level_end', 'r2'), { queued: true, waiting: 3 }, comes);
    assert.deepEqual(await paid(hub, 'player-1'), [11], comes);
  } else {
    assert.deepEqual(await sdk.earnTickets(5, 'level_end', 'r2'), { balance: comes === 'his session' ? 5 : 11, capped: false }, comes);
    assert.deepEqual(await paid(hub, 'player-1', 'player-2'), comes === 'his session' ? [6, 5] : [11, 0], comes);
  }
  sdk.exit('later');
}

// An older `init` falls back on Bob's session after a newer one was through. He plays on, and signs out later: it waits for him.
{
  const at = await annPage();
  const { hub, env, sdk } = at;
  await openThere(at);
  const ask = env.client!.authenticateCustom!;
  let go!: () => void;
  const gate = new Promise<void>((resolve) => { go = resolve; });
  env.client!.authenticateCustom = async () => {
    await gate;
    throw new HubSdkError('ticket_used', 'The ticket was used', 401);
  };
  env.writeHash!('#t=an-old-one');
  const older = sdk.init(GAME);
  await wait();
  await sdk.init(GAME);
  go();
  assert.equal((await older).playerId, 'player-2');
  env.client!.authenticateCustom = ask;
  await signOut(hub);
  await over(sdk.earnTickets(5, 'level_end', 'r1'), { queued: true, waiting: 1 });
  await until(() => sdk.sessionState!().status === 'ended', 'the sign-out is noticed');
  assert.deepEqual(sdk.sessionState!(), SIGNED_OUT);
  await over(sdk.earnTickets(5, 'level_end', 'r2'), { queued: true, waiting: 2 });
  assert.deepEqual(await paid(hub, 'player-1', 'player-2'), [0, 10]);
}

// `redeemTicket` opens a session, and the profile cannot be read: the session is live all the same.
{
  const hub = newHub();
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  const sdk = createHubSdk(envOf(page));
  hub.fail('profile.get', 'offline');
  await sdk.redeemTicket!({ game: GAME });
  assert.deepEqual(sdk.sessionState!(), { status: 'live' });
  assert.deepEqual(await sdk.earnTickets(5, 'level_end', 'r1'), { balance: 5, capped: false });
}

assert.ok(SESSION_ENDED_TEXT.saved.includes('is saved') && SESSION_ENDED_TEXT.device.includes('on this device'));
assert.doesNotMatch(Object.values(SESSION_ENDED_TEXT).join(' '), /Tickets|Relics/, 'not every game pays them');
console.log('hub-sdk session state tests ok');
