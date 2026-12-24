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

/** Runs `then` once, when this visit's next save is on its way to the hub. */
function whilePutting(visit: Visit, then: () => Promise<void> | void): void {
  const put = visit.sdk.writeSave!;
  visit.sdk.writeSave = async (data, opts) => {
    visit.sdk.writeSave = put;
    await then();
    return put(data, opts);
  };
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

// A game without types may return nothing at all for "nothing to add".
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const offer = await offerOf(await signIn(hub, { rules: { from: (device, account) => rules.from(device, account) ?? (undefined as never) } }));
  assert.equal(await offer.accept(), 'imported');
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

// A page opened from the hub keeps the hub as its referrer. Another ticket put into its address, then a reload: that
// ticket did not come from the hub, so its player is never asked to take what is on this device.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const reloaded = (page: MockPage): MockPage => ({ ...page, env: { ...page.env, visit: { ...page.visit, navigation: { type: 'reload', name: 'https://play.hub.test/nobu/' } } } });
  const opened = await signIn(hub);
  const other = await open(reloaded(opened.page.reload(await hub.enter(GAME, { player: 'mallory' }))));
  assert.deepEqual([other.store.owner(), other.page.visit.referrer], [{ kind: 'account', playerId: 'mallory' }, 'https://hub.test/']);
  await notAsked(hub, other, 'another ticket, then a reload');
  assert.equal(cloud(hub, 'mallory'), null);
  await offerOf(await open(reloaded((await signIn(hub)).page.reload())));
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

// The device as it is now, too: a tab without a login finished a level while the question was open.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  await playAlone(hub, ['1', '2']);
  assert.equal(await offer.accept(), 'imported');
  assert.deepEqual(cloud(hub), { run: 1, levels: ['1', '2'], coins: 0 }, 'the hub allows one import, so all of it goes now');
}
// Or while the answer was on its way: that level is asked about next time, and nothing is recorded yet.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  whilePutting(visit, () => playAlone(hub, ['1', '2']));
  assert.equal(await offer.accept(), 'pending');
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1'], coins: 0 }, 0]);
  assert.equal(await (await offerOf(await signIn(hub))).accept(), 'imported');
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1', '2'], coins: 0 }, 1]);
}

// 2. Too large by now: nothing has changed.
const many = (name: string): string[] => Array.from({ length: 700 }, (_, i) => `${name}-${String(i).padStart(4, '0')}`);
{
  const hub = newHub();
  await playAlone(hub, many('device'));
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  visit.store.update((save) => ({ ...save, levels: many('account') }));
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([visit.store.get().levels, stored(visit, `${KEY}:imported-by`), decided(hub)], [many('account'), null, 0]);
  assert.equal(visit.errors.length, 1, 'the game hears about it');
}
// Too large for what another device has saved meanwhile, before the answer or while it was on its way. The account's
// copy on this device stays without it, or every later save would be too large as well.
for (const when of ['before', 'on its way'] as const) {
  const hub = newHub();
  await playAlone(hub, many('device'));
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const tablet = () => void hub.player().save(GAME, { run: 1, levels: many('tablet'), coins: 0 });
  if (when === 'before') tablet();
  else whilePutting(visit, tablet);
  assert.equal(await offer.accept(), 'failed', when);
  assert.deepEqual([visit.store.get().levels, stored(visit, `${KEY}:imported-by`), decided(hub)], [[], null, 0], when);
  visit.store.update((save) => ({ ...save, coins: 9 }));
  await visit.store.flush();
  assert.deepEqual([visit.store.sync(), visit.store.get().levels], ['synced', many('tablet')], `${when}: saves go on`);
  const next = await signIn(hub);
  assert.deepEqual([next.store.sync(), cloud(hub)], ['synced', { run: 1, levels: many('tablet'), coins: 9 }], when);
}
// The hub refuses the save for good: the same.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  hub.fail('save.put', { error: 'save_too_large' });
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([visit.store.get().levels, stored(visit, `${KEY}:imported-by`), decided(hub)], [[], null, 0]);
}

// The same refusal in one tab, while the player's other tab adds it: it is in the account, so nobody else is offered it.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const other = await offerOf(await signIn(hub));
  whilePutting(visit, async () => {
    assert.equal(await other.accept(), 'imported');
    hub.fail('save.put', { error: 'save_too_large' });
  });
  assert.equal(await offer.accept(), 'failed');
  await notAsked(hub, await signIn(hub, { player: 'mika' }), 'the other tab added it');
}
// Or that other tab's save has reached the hub, and only its answer is still on the way.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const second = await signIn(hub);
  const other = await offerOf(second);
  let answer = (): void => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const put = second.sdk.writeSave!;
  let otherDone: Promise<string> | null = null;
  const arrived = new Promise<void>((resolve) => {
    second.sdk.writeSave = async (data, opts) => {
      const save = await put(data, opts);
      resolve();
      await answered;
      return save;
    };
  });
  whilePutting(visit, async () => {
    otherDone = other.accept();
    await arrived;
    hub.fail('save.put', { error: 'save_too_large' });
  });
  assert.equal(await offer.accept(), 'failed');
  answer();
  assert.equal(await otherDone, 'imported');
  await notAsked(hub, await signIn(hub, { player: 'mika' }), 'the other tab was adding it');
}
// Mika adds the same progress before that answer comes: the mark stays theirs, so their next visit records it.
{
  const hub = newHub();
  hub.player('mika');
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  whilePutting(visit, async () => {
    visit.page.env.local!.removeItem(`${KEY}:imported-by`);
    hub.fail('account.import_decide', 'offline');
    assert.equal(await (await offerOf(await signIn(hub, { player: 'mika' }))).accept(), 'pending');
  });
  await offer.accept();
  assert.equal(stored(visit, `${KEY}:imported-by`), 'mika');
}
// The browser cannot store whose it is: nothing is sent, or the next account here would be offered the same.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const local = visit.page.env.local!;
  const set = local.setItem.bind(local);
  local.setItem = (key, text) => {
    if (key === `${KEY}:imported-by`) throw new Error('quota');
    set(key, text);
  };
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([visit.store.get().levels, cloud(hub), decided(hub), visit.errors.length], [[], null, 0, 1]);
  local.setItem = set;
  assert.equal(await offer.accept(), 'imported');
}

// 3. The cloud copy cannot be read, so nobody knows whether it fits: nothing has changed, and the question comes back.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  hub.fail('save.get', 'offline');
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([visit.store.get().levels, stored(visit, `${KEY}:imported-by`), cloud(hub), decided(hub)], [[], null, null, 0]);
  assert.equal(await offer.accept(), 'imported', 'the player can press again');
  assert.deepEqual(cloud(hub), { run: 1, levels: ['1'], coins: 0 });
}

// The game is played on while the answer is on its way: both are kept.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  whilePutting(visit, () => void visit.store.update((save) => ({ ...save, levels: [...save.levels, 'now'] })));
  assert.equal(await offer.accept(), 'pending', 'what was just played is not in the cloud yet');
  assert.deepEqual(visit.store.get().levels, ['1', 'now']);
  const next = await signIn(hub);
  assert.equal(await next.store.importOffer!(), null);
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1', 'now'], coins: 0 }, 1]);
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
  assert.equal(stored(visit, `${KEY}@player-1:unsynced`), 1, 'the last save on exit sends it too');
  const next = await signIn(hub);
  assert.equal(await next.store.importOffer!(), null);
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1', '2'], coins: 0 }, 1]);
}

// Another device wrote a newer story meanwhile, which the game's `merge` would keep alone: it is read first, or the
// hub refuses the older write, and the levels are added on top of it.
for (const when of ['before', 'on its way'] as const) {
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const tablet = () => void hub.player().save(GAME, { run: 2, levels: ['z'], coins: 0 });
  if (when === 'before') tablet();
  else whilePutting(visit, tablet);
  assert.equal(await offer.accept(), 'imported', when);
  assert.deepEqual([cloud(hub), visit.store.get(), decided(hub)], [{ run: 2, levels: ['1', '2', 'z'], coins: 0 }, { run: 2, levels: ['1', '2', 'z'], coins: 0 }, 1], when);
}

// The hub has it, and then the game's own code throws: added, and the next visit records it.
for (const which of ['listener', 'import'] as const) {
  const hub = newHub();
  await playAlone(hub, ['1']);
  let bug = false;
  const visit = await signIn(hub, {
    rules: {
      from: (device, account) => {
        if (bug && which === 'import') throw new Error('a bug in the game');
        return rules.from(device, account);
      },
    },
  });
  const offer = await offerOf(visit);
  visit.store.subscribe(() => {
    if (bug && which === 'listener') throw new Error('a bug in the game');
  });
  whilePutting(visit, () => void (bug = true));
  assert.equal(await offer.accept(), 'pending', which);
  bug = false;
  assert.deepEqual([cloud(hub), stored(visit, `${KEY}:imported-by`), visit.errors.length], [{ run: 1, levels: ['1'], coins: 0 }, 'player-1', 1], which);
  assert.equal(await (await signIn(hub)).store.importOffer!(), null);
  assert.equal(decided(hub), 1, which);
}

// 5. The player starts a new story while the answer is on its way, and the game's `merge` drops what was added: asked
// again, nothing recorded.
{
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  whilePutting(visit, () => void visit.store.update((save) => ({ ...save, run: 2, levels: ['z'] })));
  assert.equal(await offer.accept(), 'pending');
  await visit.store.flush();
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 2, levels: ['z'], coins: 0 }, 0]);
  assert.equal(await (await offerOf(await signIn(hub))).accept(), 'imported');
  assert.deepEqual(cloud(hub), { run: 2, levels: ['1', '2', 'z'], coins: 0 });
}

// The page closes while the answer is on its way. Nobody else is offered these levels, and the player is asked again
// only when the hub did not get them.
for (const arrived of [true, false]) {
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const put = visit.sdk.writeSave!;
  let closed = false;
  visit.sdk.writeSave = async (data) => {
    if (arrived) await put(data);
    closed = true;
    return new Promise(() => {});
  };
  void offer.accept();
  while (!closed) await new Promise((done) => setTimeout(done));
  await notAsked(hub, await signIn(hub, { player: 'mika' }), 'it may be in the first account');
  const next = await signIn(hub);
  if (arrived) assert.equal(await next.store.importOffer!(), null);
  else assert.equal(await (await offerOf(next)).accept(), 'imported');
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1'], coins: 0 }, 1], arrived ? 'arrived' : 'lost');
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

// The player signs out while the question is open: nothing changes, and the next sign-in asks again.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  await hub.plaza().rpc('account.sign_out');
  await visit.sdk.rpc!('profile.get');
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([visit.store.get().levels, cloud(hub), stored(visit, `${KEY}:imported-by`)], [[], null, null]);
  assert.equal(await (await offerOf(await signIn(hub))).accept(), 'imported');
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
// Or while the cloud save is being read.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const get = visit.sdk.loadSave!;
  visit.sdk.loadSave = async () => {
    const save = await get();
    visit.store.release();
    return save;
  };
  assert.equal(await offer.accept(), 'failed');
  assert.deepEqual([visit.store.get().levels, cloud(hub), stored(visit, `${KEY}:imported-by`), decided(hub)], [['1'], null, null, 0]);
}

// Or while the hub refuses the save because another device was quicker, or the game's import fails on that newer save:
// the levels are still nobody's.
for (const what of ['the store moves on', 'the import fails', 'the import fails from now on'] as const) {
  const hub = newHub();
  await playAlone(hub, ['1']);
  let bug = false;
  const visit = await signIn(hub, {
    rules: {
      from: (device, account) => {
        const tablet = account.levels.includes('tablet');
        bug ||= tablet;
        if (what === 'the import fails' ? tablet : what === 'the import fails from now on' && bug) throw new Error('a bug in the game');
        return rules.from(device, account);
      },
    },
  });
  const offer = await offerOf(visit);
  whilePutting(visit, () => {
    hub.player().save(GAME, { run: 1, levels: ['tablet'], coins: 0 });
    if (what === 'the store moves on') visit.store.release();
  });
  assert.equal(await offer.accept(), 'failed', what);
  assert.deepEqual([cloud(hub), stored(visit, `${KEY}:imported-by`), decided(hub)], [{ run: 1, levels: ['tablet'], coins: 0 }, null, 0], what);
}

// The device's copy is gone when the player says yes, or the browser does not hand it out. Nothing was added, so nothing
// says so, and the one import is still there when the copy comes back.
for (const how of ['gone', 'not JSON', 'empty', 'blocked', 'gone at the second try'] as const) {
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const local = visit.page.env.local!;
  const copy = local.getItem(KEY)!;
  const { getItem } = local;
  const lose = (): void => {
    if (how === 'not JSON') local.setItem(KEY, '{');
    else if (how === 'empty') local.setItem(KEY, JSON.stringify(model.empty()));
    else if (how === 'blocked') local.getItem = (key) => (key === KEY ? assert.fail('SecurityError') : getItem.call(local, key));
    else local.removeItem(KEY);
  };
  const atTheSecondTry = how === 'gone at the second try';
  if (!atTheSecondTry) lose();
  else {
    whilePutting(visit, () => {
      hub.player().save(GAME, { run: 1, levels: ['tablet'], coins: 0 });
      lose();
    });
  }
  assert.equal(await offer.accept(), 'failed', how);
  const there = atTheSecondTry ? { run: 1, levels: ['tablet'], coins: 0 } : null;
  assert.deepEqual([cloud(hub), stored(visit, `${KEY}:imported-by`), decided(hub)], [there, null, 0], how);
  local.getItem = getItem;
  local.setItem(KEY, copy);
  const next = await signIn(hub);
  assert.equal(await (await offerOf(next)).accept(), 'imported', how);
  assert.deepEqual([next.store.get().levels, decided(hub)], [atTheSecondTry ? ['1', '2', 'tablet'] : ['1', '2'], 1], how);
}

// Less is on the device than the question was about, but something is: another tab has emptied the levels and kept the
// coins, or only a part is gone, or an earlier visit of this player had begun to add it.
for (const how of ['the coins stay', 'a part is gone', 'begun on an earlier visit', 'gone at the second try'] as const) {
  const hub = newHub();
  await playAlone(hub, ['1', '2'], { coins: 3 });
  const visit = await signIn(hub);
  const local = visit.page.env.local!;
  const mark = how === 'begun on an earlier visit' ? 'player-1' : null;
  if (mark) local.setItem(`${KEY}:imported-by`, JSON.stringify(mark));
  const offer = await offerOf(visit);
  const copy = local.getItem(KEY)!;
  const lose = (): void => {
    if (mark) local.removeItem(KEY);
    else local.setItem(KEY, JSON.stringify({ run: 1, levels: how === 'a part is gone' ? ['1'] : [], coins: 3 }));
  };
  if (how !== 'gone at the second try') lose();
  else {
    whilePutting(visit, () => {
      hub.player().save(GAME, { run: 1, levels: ['tablet'], coins: 0 });
      lose();
    });
  }
  const before = how === 'gone at the second try' ? ['tablet'] : null;
  assert.equal(await offer.accept(), 'failed', how);
  assert.deepEqual([(cloud(hub) as Save | null)?.levels ?? null, stored(visit, `${KEY}:imported-by`), decided(hub)], [before, mark, 0], how);
  local.setItem(KEY, copy);
  assert.equal(await (await offerOf(await signIn(hub))).accept(), 'imported', how);
  assert.deepEqual([(cloud(hub) as Save).levels, decided(hub)], [['1', '2', ...(before ?? [])], 1], how);
}
// The levels are gone from the device, and the account has them by now: nothing is missing.
{
  const hub = newHub();
  await playAlone(hub, ['1', '2'], { coins: 3 });
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  hub.player().save(GAME, { run: 1, levels: ['1', '2'], coins: 0 });
  visit.page.env.local!.setItem(KEY, JSON.stringify({ run: 1, levels: [], coins: 3 }));
  assert.equal(await offer.accept(), 'imported');
}
// Played on in the meantime, or a new story begun: there is more on the device than the question said, not less.
for (const now of [{ run: 1, levels: ['1', '2', '3'], coins: 3 }, { run: 2, levels: ['1'], coins: 3 }]) {
  const hub = newHub();
  await playAlone(hub, ['1', '2'], { coins: 3 });
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  visit.page.env.local!.setItem(KEY, JSON.stringify(now));
  assert.equal(await offer.accept(), 'imported');
  assert.deepEqual((cloud(hub) as Save).levels, now.levels);
}

// A game whose `normalize(null)` is not its `empty()`: a missing copy is a missing copy all the same.
{
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  const { normalize } = model;
  model.normalize = (raw) => (raw === null ? { ...normalize(raw), run: 0 } : normalize(raw));
  visit.page.env.local!.removeItem(KEY);
  assert.equal(await offer.accept(), 'failed');
  model.normalize = normalize;
  assert.deepEqual([stored(visit, `${KEY}:imported-by`), decided(hub)], [null, 0]);
}

// Another device has put the same levels into the account meanwhile. There is nothing to add, and nothing is missing.
{
  const hub = newHub();
  await playAlone(hub, ['1', '2']);
  const visit = await signIn(hub);
  const offer = await offerOf(visit);
  hub.player().save(GAME, { run: 1, levels: ['1', '2', '3'], coins: 0 });
  assert.equal(await offer.accept(), 'imported');
  assert.deepEqual([visit.store.get().levels, stored(visit, `${KEY}:imported-by`), decided(hub)], [['1', '2', '3'], 'player-1', 1]);
}

// A listener of the game throws at the end of a save. The question and "Add it" wait for that save, and are not its victims.
for (const during of ['the question', 'the yes'] as const) {
  const hub = newHub();
  await playAlone(hub, ['1']);
  const visit = await signIn(hub);
  let offer = during === 'the yes' ? await offerOf(visit) : null;
  visit.store.update((save) => ({ ...save, coins: 3 }));
  const off = visit.store.subscribe(() => {
    if (visit.store.sync() === 'syncing') return;
    off();
    throw new Error("the game's own mistake");
  });
  const saved = assert.rejects(visit.store.flush(), /own mistake/);
  offer ??= await offerOf(visit);
  assert.equal(await offer.accept(), 'imported', during);
  await saved;
  assert.deepEqual([cloud(hub), decided(hub)], [{ run: 1, levels: ['1'], coins: 3 }, 1], during);
}

// The game moves the store on as soon as it hears of the refusal, inside `onError`: Bob's first read is on its way when he
// plays, and all of it ends as synced.
{
  const hub = createMockHub();
  hub.player('ann');
  hub.player('bob');
  const ann = await signIn(hub, { player: 'ann' });
  ann.page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
  await ann.sdk.init(GAME);
  let moved: Promise<void> | null = null;
  const { push } = ann.errors;
  ann.errors.push = (...error) => {
    moved ??= ann.store.attach(ann.sdk, 'bob');
    return push.apply(ann.errors, error);
  };
  const get = ann.sdk.loadSave!;
  ann.sdk.loadSave = async () => {
    ann.sdk.loadSave = get;
    await new Promise((done) => setTimeout(done, 20));
    return get();
  };
  ann.store.update((save) => ({ ...save, coins: 1 }));
  await ann.store.flush();
  ann.store.update((save) => ({ ...save, coins: 7 }));
  await ann.store.flush();
  await moved;
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual([ann.store.owner(), ann.store.sync(), cloud(hub, 'bob')], [{ kind: 'account', playerId: 'bob' }, 'synced', { run: 1, levels: [], coins: 7 }]);
}

// Ann's levels reached her account on an earlier visit that the hub never heard of. Bob signs in on her page while it is
// asked: his one import is not used up.
{
  const hub = createMockHub();
  hub.player('bob');
  await playAlone(hub, ['1']);
  hub.fail('account.import_decide', 'offline');
  assert.equal(await (await offerOf(await signIn(hub, { player: 'ann' }))).accept(), 'pending');
  const ann = await signIn(hub, { player: 'ann' });
  const status = ann.sdk.importStatus!;
  ann.sdk.importStatus = async () => {
    const answer = await status();
    ann.page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
    await ann.sdk.init(GAME);
    return answer;
  };
  assert.equal(await ann.store.importOffer!(), null);
  await playAlone(hub, ['9'], {}, 'tablet');
  await offerOf(await signIn(hub, { player: 'bob', device: 'tablet' }));
}

// Bob signs in between Ann's `init` and her `attach`: nothing of hers goes to his account.
{
  const hub = createMockHub();
  const bobs = { run: 1, levels: ["bob's"], coins: 0 };
  hub.player('ann');
  hub.player('bob').save(GAME, bobs);
  const { store, sdk, page, errors } = await open(hub.page(GAME));
  store.hold();
  page.env.writeHash!(await hub.enter(GAME, { player: 'ann' }));
  const { playerId } = await sdk.init(GAME);
  store.update((save) => ({ ...save, levels: ["ann's"] }));
  page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
  await sdk.init(GAME);
  await store.attach(sdk, playerId);
  assert.deepEqual([store.owner(), store.sync(), store.get().levels], [{ kind: 'account', playerId: 'ann' }, 'error', ["ann's"]]);
  assert.deepEqual([cloud(hub, 'bob'), cloud(hub, 'ann'), (errors[0] as { code?: string }).code], [bobs, null, 'session_closed']);
  await signIn(hub, { player: 'ann' });
  assert.deepEqual(cloud(hub, 'ann'), { run: 1, levels: ["ann's"], coins: 0 }, 'it waited on the device for her');
}

// Another player's ticket comes to the same page, and the game calls `init` before it moves the store on. From then on
// the SDK acts for Bob, so nothing of Ann's store may be saved: not by a save, not by the last one on exit, not by
// "Add it". It stays on the device and goes to Ann's account at her next visit.
for (const how of ['a save', 'a save that is on its way', 'the last save', '"Add it"', '"Add it" that is on its way', '"Add it" that the hub has taken'] as const) {
  const hub = createMockHub();
  hub.player('ann');
  const bobs = { run: 1, levels: ["bob's"], coins: 0 };
  hub.player('bob').save(GAME, bobs);
  await playAlone(hub, ['1']);
  const ann = await signIn(hub, { player: 'ann' });
  const offer = how.startsWith('"Add it"') ? await offerOf(ann) : null;
  const bobArrives = async (): Promise<void> => {
    ann.page.env.writeHash!(await hub.enter(GAME, { player: 'bob' }));
    assert.equal((await ann.sdk.init(GAME)).playerId, 'bob');
  };
  if (!offer) ann.store.update((save) => ({ ...save, levels: ["ann's"] }));
  if (how.endsWith('on its way')) {
    const get = ann.sdk.loadSave!;
    ann.sdk.loadSave = async () => {
      ann.sdk.loadSave = get;
      const save = await get();
      await bobArrives();
      return save;
    };
  } else if (how === '"Add it" that the hub has taken') {
    const put = ann.sdk.writeSave!;
    ann.sdk.writeSave = async (data, opts) => {
      const save = await put(data, opts);
      await bobArrives();
      return save;
    };
  } else {
    await bobArrives();
  }
  if (how === '"Add it" that the hub has taken') {
    assert.equal(await offer!.accept(), 'pending');
    assert.equal(decided(hub), 0, "Bob's own import stays open");
    assert.equal(await (await signIn(hub, { player: 'ann' })).store.importOffer!(), null);
    assert.deepEqual([cloud(hub, 'bob'), cloud(hub, 'ann'), hub.calls('account.import_decide').map((sent) => sent.userId)], [bobs, { run: 1, levels: ['1'], coins: 0 }, ['ann']]);
    continue;
  }
  if (offer) {
    assert.equal(await offer.accept(), 'failed', how);
    assert.equal(stored(ann, `${KEY}:imported-by`), null, how);
  } else if (how === 'the last save') {
    assert.equal(ann.store.flushKeepalive(), false);
    await new Promise((done) => setTimeout(done, 5));
  } else {
    await ann.store.flush();
    assert.deepEqual([ann.store.sync(), ann.errors.map((error) => (error as { code?: string }).code)], ['error', ['session_closed']], how);
  }
  assert.deepEqual([cloud(hub, 'bob'), cloud(hub, 'ann'), hub.calls('save.put').length], [bobs, null, 0], how);
  assert.deepEqual(ann.store.get().levels, offer ? [] : ["ann's"], `${how}: and nothing of Bob's comes to her`);

  // The page goes on: the next tries are refused too, then the game moves the store on, and Bob's saves work. (A page
  // that waits here for itself hangs this test.)
  if (offer) assert.equal(await offer.accept(), 'failed', how);
  await ann.store.flush();
  await ann.store.attach(ann.sdk, 'bob');
  ann.store.update((save) => ({ ...save, coins: 3 }));
  await ann.store.flush();
  assert.deepEqual([ann.store.sync(), cloud(hub, 'bob'), cloud(hub, 'ann')], ['synced', { ...bobs, coins: 3 }, null], `${how}: then Bob plays`);
  hub.player('bob').save(GAME, bobs);

  const next = await signIn(hub, { player: 'ann' });
  if (offer) assert.equal(await (await offerOf(next)).accept(), 'imported', how);
  assert.deepEqual([cloud(hub, 'bob'), cloud(hub, 'ann')], [bobs, { run: 1, levels: [offer ? '1' : "ann's"], coins: 0 }], how);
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

// Two accounts with the question open at the same time, each in its own tab: the first answer takes it.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const [kenji, mika] = [await signIn(hub), await signIn(hub, { player: 'mika' })];
  const [first, second] = [await offerOf(kenji), await offerOf(mika)];
  assert.equal(await first.accept(), 'imported');
  assert.equal(await second.accept(), 'failed');
  assert.deepEqual([mika.store.get().levels, cloud(hub, 'mika'), stored(mika, `${KEY}:imported-by`), decided(hub)], [[], null, 'player-1', 1]);
  await notAsked(hub, mika, 'it is taken');
}
// Also when both press at once.
{
  const hub = newHub();
  await playAlone(hub, ['1']);
  const [kenji, mika] = [await signIn(hub), await signIn(hub, { player: 'mika' })];
  const [first, second] = [await offerOf(kenji), await offerOf(mika)];
  assert.deepEqual((await Promise.all([first.accept(), second.accept()])).sort(), ['failed', 'imported']);
  assert.equal([cloud(hub), cloud(hub, 'mika')].filter(Boolean).length, 1);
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
