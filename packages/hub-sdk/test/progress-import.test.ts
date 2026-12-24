// Adding progress made before sign-in to an account (§5 of docs/contracts/sign-in-import.md): when a game
// may ask, what "Add it" does step by step, and what is left when it stops halfway. Real SDK, mock hub.
import assert from 'node:assert/strict';
import { createMockHub, type MockHub, type MockPage, type MockPageOptions } from '../src/entry/mock';
import { HUB_FEATURES } from '../src/features';
import { IMPORT_TEXT, createHubSdk, createProgressStore, type GameId, type HubSdk, type ImportOffer, type ProgressImport, type ProgressModel, type ProgressStore } from '../src/index';

const GAME: GameId = 'nobu';
const KEY = 'nobu-progress';

/** As in NOBU, a higher `run` replaces the story: that is why `merge` cannot be the import. */
interface Save {
  run: number;
  levels: string[];
  /** Never imported: worth something to others. */
  coins: number;
}

const list = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((x): x is string => typeof x === 'string'))].sort() : []);
const model: ProgressModel<Save> = {
  empty: () => ({ run: 1, levels: [], coins: 0 }),
  normalize(raw) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Save>;
    return { run: Number(r.run) || 1, levels: list(r.levels), coins: Number(r.coins) || 0 };
  },
  merge(a, b) {
    const story = a.run === b.run ? { run: a.run, levels: list([...a.levels, ...b.levels]) } : a.run > b.run ? { run: a.run, levels: a.levels } : { run: b.run, levels: b.levels };
    return { ...story, coins: Math.max(a.coins, b.coins) };
  },
};
const rules: ProgressImport<Save> = {
  from(device, account) {
    const levels = list([...account.levels, ...device.levels]);
    return levels.length === account.levels.length ? null : { ...account, levels };
  },
  summary: (device, account) => [`${device.levels.filter((level) => !account.levels.includes(level)).length} levels`],
};

interface Visit {
  page: MockPage;
  sdk: HubSdk;
  store: ProgressStore<Save>;
  errors: unknown[];
}

const stores: ProgressStore<Save>[] = [];

/** A page of the game: the store holds, the SDK starts, then the store belongs to the player or the device. */
async function open(page: MockPage, importRules: ProgressImport<Save> | null = rules): Promise<Visit> {
  const errors: unknown[] = [];
  const store = createProgressStore<Save>({
    key: KEY,
    model,
    storage: page.env.local!,
    pushDelayMs: 60_000,
    retryDelayMs: 60_000,
    onError: (error) => errors.push(error),
    ...(importRules ? { import: importRules } : {}),
  });
  stores.push(store);
  const sdk = createHubSdk(page.env);
  store.hold();
  const { playerId } = await sdk.init(GAME);
  if (sdk.getSession!()) await store.attach(sdk, playerId);
  else store.release();
  return { page, sdk, store, errors };
}

/** Play without a hub session leaves `levels` on the device. */
async function playAlone(hub: MockHub, levels: string[], extra: Partial<Save> = {}, device?: string): Promise<void> {
  const { store } = await open(hub.page(GAME, { device }));
  assert.equal(store.owner().kind, 'device');
  store.update((save) => ({ ...save, ...extra, levels }));
}

async function signIn(hub: MockHub, opts: MockPageOptions & { player?: string; rules?: ProgressImport<Save> | null } = {}): Promise<Visit> {
  const { player, rules: importRules, ...page } = opts;
  return open(hub.page(GAME, { ...page, hash: await hub.enter(GAME, { player }) }), importRules);
}

const newHub = (options: Parameters<typeof createMockHub>[0] = {}): MockHub => createMockHub({ player: { name: 'kenji' }, ...options });
const stored = (visit: Visit, key: string): unknown => JSON.parse(visit.page.env.local!.getItem(key) ?? 'null');
const cloud = (hub: MockHub, player?: string): unknown => hub.player(player).save(GAME).data;
const decided = (hub: MockHub): number => hub.calls('account.import_decide').length;

async function offerOf(visit: Visit): Promise<ImportOffer> {
  const offer = await visit.store.importOffer!();
  assert.ok(offer, 'the player is asked');
  return offer;
}

/** The player is not asked, and nothing is stored about it: not here, not on the hub. */
async function notAsked(hub: MockHub, visit: Visit, why: string): Promise<void> {
  const before = [stored(visit, `${KEY}:imported-by`), stored(visit, `${KEY}:not-mine`), decided(hub)];
  assert.equal(await visit.store.importOffer!(), null, why);
  assert.deepEqual([stored(visit, `${KEY}:imported-by`), stored(visit, `${KEY}:not-mine`), decided(hub)], before, why);
}

// --- §5.2 and §5.3: the question, and "Add it" all the way. ---
{
  const hub = newHub();
  await playAlone(hub, ['1', '2', '3'], { run: 3, coins: 900 });
  hub.player().save(GAME, { run: 1, levels: ['1', 'a'], coins: 5 });
  const visit = await signIn(hub);
  const before = stored(visit, KEY);
  const offer = await offerOf(visit);
  assert.deepEqual([offer.accountName, offer.summary], ['kenji', ['2 levels']]);
  assert.equal(await offer.accept(), 'imported');

  const both = { run: 1, levels: ['1', '2', '3', 'a'], coins: 5 };
  assert.deepEqual([visit.store.get(), cloud(hub)], [both, both], 'nothing of the account is lost, and no coins came over');
  assert.deepEqual(stored(visit, KEY), before, 'the device copy is as it was');
  assert.equal(stored(visit, `${KEY}:imported-by`), 'player-1');

  assert.equal(await offer.accept(), 'imported', 'twice is the same as once');
  assert.deepEqual(cloud(hub), both);
  await notAsked(hub, visit, 'done');
  await notAsked(hub, await signIn(hub), 'done, next visit');
  for (const rpc of ['tickets.earn', 'session.event', 'score.submit']) assert.equal(hub.calls(rpc).length, 0, `an import never calls ${rpc}`);

  // Another device of the same account: the hub remembers.
  await playAlone(hub, ['9'], {}, 'tablet');
  await notAsked(hub, await signIn(hub, { device: 'tablet' }), 'once for each game and account');
}

// Closing the question stores nothing: it comes back.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  await offerOf(await signIn(hub));
  await offerOf(await signIn(hub));
  assert.equal(decided(hub), 0);
}

// --- §5.1: each condition on its own. ---
{
  const without = (name: string): string[] => HUB_FEATURES.filter((feature) => feature !== name);
  const cases: [string, Parameters<typeof signIn>[1], Parameters<typeof newHub>[0]?][] = [
    ['the game has no import', { rules: null }],
    ['the hub has no import.v1', {}, { features: without('import.v1') }],
    ['an older hub', {}, { features: [] }],
    ['the visit is not verified', { referrer: '' }],
    ['a page of another game sent the ticket', { referrer: 'https://play.hub.test/sproto/' }],
    ['a guest', {}, { player: { guest: true } }],
    ['nothing to add', { rules: { from: () => null } }],
    ['the import itself fails', { rules: { from: () => { throw new Error('a bug in the game'); } } }],
    ['the result does not fit into a cloud save', { rules: { from: (_device, account) => ({ ...account, levels: Array.from({ length: 3000 }, (_, i) => `level-${i}`) }) } }],
  ];
  for (const [why, opts, options] of cases) {
    const hub = newHub(options);
    await playAlone(hub, ['1', '2']);
    const visit = await signIn(hub, opts);
    assert.equal(visit.store.owner().kind, 'account', why);
    await notAsked(hub, visit, why);
    assert.equal(cloud(hub), null, why);
  }
}

// The cloud save could not be read: the account may only look empty. Once it is read, the player is asked.
for (const rpc of ['save.get', 'account.import_get', 'profile.get']) {
  const hub = newHub();
  await playAlone(hub, ['1']);
  hub.player().save(GAME, { levels: ['1', '2'], run: 2 });
  const page = hub.page(GAME, { hash: await hub.enter(GAME) });
  hub.fail(rpc, 'offline', rpc === 'profile.get' ? 2 : 1);
  const visit = await open(page, { from: (device, account) => (account.levels.includes('x') ? null : { ...account, levels: [...account.levels, ...device.levels, 'x'] }) });
  await notAsked(hub, visit, `${rpc} failed`);
  assert.deepEqual(cloud(hub), { levels: ['1', '2'], run: 2 });
  await visit.store.flush();
  await visit.store.attach(visit.sdk, 'player-1');
  assert.ok(await visit.store.importOffer!(), `${rpc} works again`);
}

// A reload keeps what the first arrival proved, both ways.
for (const referrer of ['https://hub.test/', '']) {
  const hub = newHub();
  await playAlone(hub, ['1']);
  const first = await signIn(hub, { referrer });
  assert.equal((await (await open(first.page.reload())).store.importOffer!()) !== null, referrer !== '', `referrer "${referrer}"`);
}

// Signing in from the game counts as verified, whatever the browser hides.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const alone = await open(hub.page(GAME));
  alone.sdk.signIn!(GAME);
  assert.equal((await offerOf(await open(alone.page.reload(await hub.signIn(alone.page.left()!))))).accountName, 'kenji');
}

// --- §5.3: "Add it" stops after each step. ---

// 1. It works on the account as it is now, not as it was when the question opened.
{
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  visit.store.update((save) => ({ ...save, levels: [...save.levels, 'played-on'], coins: 7 }));
  assert.equal(await offer.accept(), 'imported');
  assert.deepEqual(cloud(hub), { run: 1, levels: ['1', '2', 'played-on'], coins: 7 });
}

// 2. Too large by now: nothing has changed.
{
  const hub = newHub();
  const many = (name: string): string[] => Array.from({ length: 700 }, (_, i) => `${name}-${String(i).padStart(4, '0')}`);
  await playAlone(hub, many('device'));
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  visit.store.update((save) => ({ ...save, levels: many('account') }));
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([visit.store.get().levels, stored(visit, `${KEY}:imported-by`), decided(hub)], [many('account'), null, 0]);
  assert.equal(visit.errors.length, 1, 'the game hears about it');
}

// 4. The push fails: added here, not in the cloud. The next visit sends it and tells the hub, without asking.
{
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  hub.fail('save.put', 'offline');
  assert.equal(await offer.accept(), 'pending');
  assert.deepEqual([visit.store.get().levels, cloud(hub), decided(hub)], [['1', '2'], null, 0]);
  const next = await signIn(hub);
  assert.equal(await next.store.importOffer!(), null);
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1', '2'], coins: 0 }, 1]);
}

// 5. Another device wrote meanwhile, and the game's `merge` dropped what was added: asked again, nothing recorded.
{
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  hub.player().save(GAME, { run: 2, levels: ['z'], coins: 0 });
  assert.equal(await offer.accept(), 'pending');
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 2, levels: ['z'], coins: 0 }, 0]);
  assert.equal(await (await offerOf(await signIn(hub))).accept(), 'imported');
  assert.deepEqual(cloud(hub), { run: 2, levels: ['1', '2', 'z'], coins: 0 });
}

// The same while the push is on its way: the hub refuses the older write, and both are kept.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const put = visit.sdk.writeSave!;
  visit.sdk.writeSave = (data, opts) => {
    visit.sdk.writeSave = put;
    hub.player().save(GAME, { run: 1, levels: ['tablet'], coins: 0 });
    return put(data, opts);
  };
  assert.equal(await offer.accept(), 'imported');
  assert.deepEqual(cloud(hub), { run: 1, levels: ['1', 'tablet'], coins: 0 });
}

// 6. The hub did not hear of it, or its answer was lost: the next visit records it, without asking.
for (const how of ['offline', 'lost_answer'] as const) {
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  hub.fail('account.import_decide', how);
  assert.equal(await (await offerOf(visit)).accept(), 'pending', how);
  assert.deepEqual(cloud(hub), { run: 1, levels: ['1'], coins: 0 });
  const next = await signIn(hub);
  assert.equal(await next.store.importOffer!(), null);
  assert.equal(decided(hub), how === 'offline' ? 2 : 1);
  assert.equal((await next.sdk.importStatus!())?.decision, 'imported');
}

// The player signs out while the question is open. What was added stays on the device for the next sign-in.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  await hub.plaza().rpc('account.sign_out');
  await visit.sdk.rpc!('profile.get');
  assert.equal(await offer.accept(), 'pending');
  assert.equal(cloud(hub), null);
  assert.equal(await (await signIn(hub)).store.importOffer!(), null);
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1'], coins: 0 }, 1]);
}

// The store belongs to someone else by the time the player answers: nothing changes.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  visit.store.release();
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([cloud(hub), stored(visit, `${KEY}:imported-by`), decided(hub)], [null, null, 0]);
}

// Another player arrives on the same page while a call waits: Ann's answer is never written down for Bob.
for (const how of ['the call waits, then init', 'init is under way, then the call', 'the call waits, then redeemTicket'] as const) {
  const hub = createMockHub();
  hub.player('ann');
  hub.player('bob');
  const page = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'ann' }) });
  /** One answer that is on its way until `arrive` is called. */
  const late = () => {
    let arrive = () => {};
    const gate = new Promise<void>((done) => (arrive = done));
    return { gate, arrive };
  };
  const [profile, login] = [late(), late()];
  const held: Record<string, Promise<void> | undefined> = {};
  const answered = async <T>(id: string, answer: Promise<T>): Promise<T> => {
    const gate = held[id];
    delete held[id];
    await gate;
    return answer;
  };
  const real = page.env.client!;
  const sdk = createHubSdk({
    ...page.env,
    client: {
      ...real,
      authenticateCustom: (...args) => answered('login', real.authenticateCustom!(...args)),
      rpc: <T>(...args: Parameters<typeof real.rpc>) => answered(args[0], real.rpc<T>(...args)),
    },
  });
  const player = (): string => sdk.getSession!()!.playerId;
  // Ann's profile could not be read, so her first call asks for it.
  hub.fail('profile.get', 'offline', 1);
  await sdk.init(GAME);
  const ann = player();
  held['profile.get'] = profile.gate;
  const annSays = () => sdk.recordImport!('imported').then(() => 'recorded', (error: { code?: string }) => error.code);
  let call: Promise<string | undefined>;
  if (how === 'init is under way, then the call') {
    page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
    held.login = login.gate;
    const init = sdk.init(GAME);
    await new Promise((done) => setTimeout(done, 5));
    assert.equal(player(), ann, "Ann's session is still the one in use");
    call = annSays();
    login.arrive();
    await init;
  } else {
    call = annSays();
    page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
    await (how === 'the call waits, then init' ? sdk.init(GAME) : sdk.redeemTicket({ game: GAME }));
  }
  const bob = player();
  assert.notEqual(bob, ann);
  // Bob's own answer goes through.
  await sdk.recordImport!('imported');
  profile.arrive();
  assert.equal(await call, 'no_session', how);
  assert.deepEqual(hub.calls('account.import_decide').map((sent) => sent.userId), [bob], how);
}

// The same with both answers in one task: whichever comes first, by however little, Ann's call is sent for Ann or not at all.
await Promise.all(Array.from({ length: 360 }, async (_, i) => {
  const hub = createMockHub();
  hub.player('ann');
  hub.player('bob');
  const page = hub.page(GAME, { hash: await hub.enter(GAME, { player: 'ann' }) });
  const real = page.env.client!;
  let steps: Record<string, number> = {};
  const after = async <T>(id: string, answer: Promise<T>): Promise<T> => {
    const value = await answer;
    for (let n = steps[id] ?? 0; n > 0; n -= 1) await null;
    return value;
  };
  const sdk = createHubSdk({
    ...page.env,
    client: {
      ...real,
      authenticateCustom: (...args) => after('login', real.authenticateCustom!(...args)),
      rpc: <T>(...args: Parameters<typeof real.rpc>) => after(args[0], real.rpc<T>(...args)),
    },
  });
  hub.fail('profile.get', 'offline', 1);
  const ann = (await sdk.init(GAME)).playerId;
  page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
  steps = { 'profile.get': i % 30, login: Math.floor(i / 30) };
  const init = sdk.init(GAME);
  await null;
  await sdk.recordImport!('imported').catch(() => undefined);
  await init;
  const sent = hub.calls('account.import_decide').map((call) => call.userId);
  assert.ok(sent.every((player) => player === ann), `Ann ${i % 30} steps late, Bob ${Math.floor(i / 30)}`);
}));

// --- §5.2: the words. ---
assert.equal(
  IMPORT_TEXT.question({ accountName: 'kenji', summary: ['3 levels', '12 dogs'] }),
  'Add progress from this device to kenji? 3 levels, 12 dogs. You can do this once for each game. If you choose Not mine, we will not ask again on this device.',
);
assert.ok(IMPORT_TEXT.question({ accountName: 'kenji', summary: [] }).startsWith('Add progress from this device to kenji? You can'));
assert.deepEqual([IMPORT_TEXT.accept, IMPORT_TEXT.decline, IMPORT_TEXT.later], ['Add it', 'Not mine', 'Ask me later']);
for (const result of ['imported', 'pending', 'failed'] satisfies Awaited<ReturnType<ImportOffer['accept']>>[]) assert.ok(IMPORT_TEXT[result], result);

// --- §5.1: a wrapper that hides the two calls would never ask. The console says so, once. ---
{
  const warnings: string[] = [];
  const real = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
  try {
    const hub = newHub();
    await playAlone(hub, ['1']);
    const { sdk, store } = await signIn(hub);
    const { playerId } = sdk.getSession!()!;
    assert.deepEqual(warnings, [], 'the SDK itself');
    const wrapper = { loadSave: () => sdk.loadSave!(), writeSave: sdk.writeSave!.bind(sdk), importStatus: () => sdk.importStatus!() };
    await store.attach(wrapper, playerId);
    await store.attach(wrapper, playerId);
    assert.equal(await store.importOffer!(), null);
    assert.equal(warnings.length, 1, warnings.join());
    assert.match(warnings[0]!, /importStatus and recordImport/);
    const without = createProgressStore<Save>({ key: 'no-import', model, storage: null });
    stores.push(without);
    await without.attach(wrapper, playerId);
    // The SDK without a hub behind it, as in a game's own unit tests.
    const alone = createProgressStore<Save>({ key: 'alone', model, storage: null, import: rules });
    stores.push(alone);
    await alone.attach(createHubSdk({ useMock: true }), 'p1');
    assert.equal(warnings.length, 1, warnings.join());
  } finally {
    console.warn = real;
  }
}

// --- §5.4: shared devices, and "Not mine". ---

// What one account took is not offered to another one.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  assert.equal(await (await offerOf(await signIn(hub))).accept(), 'imported');
  await notAsked(hub, await signIn(hub, { player: 'mika' }), 'player-1 has it');
  assert.equal(cloud(hub, 'mika'), null);
}

// "Not mine" counts for this account on this device, and the hub never hears of it.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  await (await offerOf(visit)).decline();
  await notAsked(hub, visit, 'said so just now');
  await notAsked(hub, await signIn(hub), 'said so last visit');
  assert.deepEqual([stored(visit, `${KEY}:not-mine`), decided(hub)], [['player-1'], 0]);
  assert.equal(await (await offerOf(await signIn(hub, { player: 'mika' }))).accept(), 'imported', 'it was theirs');

  await playAlone(hub, ['7'], {}, 'tablet');
  assert.equal(await (await offerOf(await signIn(hub, { device: 'tablet' }))).accept(), 'imported', 'asked on the other device');
  assert.deepEqual(cloud(hub), { run: 1, levels: ['7'], coins: 0 });
}

// The device keeps the last 50 answers, this one among them.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  visit.page.env.local!.setItem(`${KEY}:not-mine`, JSON.stringify(Array.from({ length: 50 }, (_, i) => `old-${i}`)));
  await (await offerOf(visit)).decline();
  const kept = stored(visit, `${KEY}:not-mine`) as string[];
  assert.deepEqual([kept.length, kept[0], kept.at(-1)], [50, 'old-1', 'player-1']);
  await notAsked(hub, await signIn(hub), 'remembered');
}

for (const store of stores) store.release();
console.log('hub-sdk progress import tests ok');
