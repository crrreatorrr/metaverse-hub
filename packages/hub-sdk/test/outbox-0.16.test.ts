// All games share one origin, so for months a page with SDK 0.16.1 and a page with 0.17.0 open the same
// browser database and send each other's rewards (§4 of docs/contracts/registry-sdk-touch.md). Here the real
// 0.16.1 classic script and today's source do that, on one fake IndexedDB and one mock hub.
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createMockHub, type MockHub, type MockPage } from '../src/entry/mock';
import * as today from '../src/index';
import type { GameId, HubSdk } from '../src/index';
import { resetOutboxHandle } from '../src/live';
import { askOverHttp, loadSdk, type Version } from './old-sdk';

const globals = globalThis as { indexedDB?: IDBFactory };
const realWarn = console.warn;

/** A new browser and a new hub. Rows that stay queued are expected here, so the SDK's warnings are muted. */
async function inBrowser(test: () => Promise<void>): Promise<void> {
  globals.indexedDB = new IDBFactory();
  resetOutboxHandle();
  console.warn = () => undefined;
  try {
    await test();
  } finally {
    console.warn = realWarn;
    resetOutboxHandle();
    delete globals.indexedDB;
  }
}

/** What the network does to a queued RPC instead of asking the hub. */
type Trouble = { status: number; body: string } | 'offline' | 'silent' | 'lost answer';
const refusal = (error: string): Trouble => ({ status: 200, body: JSON.stringify({ error, message: error }) });
const QUEUED = new Set(['session.event', 'tickets.earn', 'tickets.exchange', 'tickets.spend', 'tickets.sell']);

/** The mock hub over HTTP, with trouble on the way. */
class Line {
  trouble: Trouble | null = null;
  /** Queued RPCs that were sent, by key. */
  sent: string[] = [];

  constructor(readonly hub: MockHub) {}

  readonly fetch: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const token = new Headers(init?.headers).get('Authorization')!.replace('Bearer ', '');
    const rpc = path.startsWith('/v2/rpc/') ? decodeURIComponent(path.slice('/v2/rpc/'.length)) : null;
    const trouble = rpc && QUEUED.has(rpc) ? this.trouble : null;
    if (rpc && QUEUED.has(rpc)) this.sent.push(String(body.key));
    if (trouble === 'offline') throw new TypeError('Failed to fetch');
    if (trouble === 'silent') return new Promise<Response>(() => undefined);
    if (trouble && trouble !== 'lost answer') return new Response(trouble.body, { status: trouble.status });
    const answer = await askOverHttp(this.hub, path, body, token);
    if (trouble === 'lost answer') throw new TypeError('Failed to fetch');
    return answer;
  };
}

interface Tab {
  sdk: HubSdk;
  game: GameId;
  page: MockPage;
}

/** Opens `page` with that SDK version and starts the game, which also sends what is queued. */
async function open(line: Line, version: Version, game: GameId, page: MockPage): Promise<Tab> {
  const { createHubSdk, createNakamaClient } = loadSdk(version);
  const client = createNakamaClient({ serverUrl: 'https://hub.test', serverKey: '', fetchImpl: line.fetch, requestTimeoutMs: 50 });
  const sdk = createHubSdk({ ...page.env, client });
  await sdk.init(game);
  return { sdk, game, page };
}

async function enter(line: Line, version: Version, game: GameId): Promise<Tab> {
  return open(line, version, game, line.hub.page(game, { hash: await line.hub.enter(game) }));
}

const reload = (line: Line, version: Version, tab: Tab): Promise<Tab> => open(line, version, tab.game, tab.page.reload());

interface Row {
  id: string;
  rpc: string;
  body: Record<string, unknown>;
  key: string;
  token: string;
  gameId: string;
}

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** The rows on disk, read without either SDK. */
async function rows(name = 'hub-outbox-scoped'): Promise<Row[]> {
  const db = await done(globals.indexedDB!.open(name));
  try {
    return await done(db.transaction('writes').objectStore('writes').getAll() as IDBRequest<Row[]>);
  } finally {
    db.close();
  }
}

const REWARD = { nobu: 'level_end', 'sproto-arcade': 'arcade_clear' } as const;
type Paying = keyof typeof REWARD;

/** Earns 5 Tickets while the network has `trouble`: the reward stays in the browser. */
async function queueReward(line: Line, tab: Tab, key: string, trouble: Trouble): Promise<Row> {
  line.trouble = trouble;
  await assert.rejects(tab.sdk.earnTickets(5, REWARD[tab.game as Paying], key));
  line.trouble = null;
  const row = (await rows()).find((r) => r.key === key);
  assert.ok(row, `${key} is queued`);
  return row;
}

const versions: Version[] = ['0.16.1', 'today'];
const other = (version: Version): Version => (version === 'today' ? '0.16.1' : 'today');

// --- Both open the same two databases, at version 1, and write the same row. ---
for (const first of versions) {
  await inBrowser(async () => {
    const line = new Line(createMockHub());
    const shapes: Row[] = [];
    for (const version of [first, other(first)]) {
      const tab = await enter(line, version, 'nobu');
      shapes.push(await queueReward(line, tab, `k-${version}`, 'offline'));
      const found = (await globals.indexedDB!.databases()).sort((a, b) => a.name!.localeCompare(b.name!));
      assert.deepEqual(found, [{ name: 'hub-outbox', version: 1 }, { name: 'hub-outbox-scoped', version: 1 }], `${version}, ${first} first`);
      assert.deepEqual(await rows('hub-outbox'), []);
    }
    for (const row of shapes) {
      assert.deepEqual(Object.keys(row).sort(), ['body', 'gameId', 'id', 'key', 'rpc', 'token']);
      assert.equal(row.id, JSON.stringify(['player-1', 'nobu', row.key]));
      assert.deepEqual([row.rpc, row.body, row.gameId], ['tickets.earn', { amount: 5, reason: 'level_end' }, 'nobu']);
    }
  });
}

// --- One version queues a reward of game A, the other one's page of game B delivers it: once, paid once. ---
for (const writer of versions) {
  const carrier = other(writer);

  // B's tab stays open while the player is in A, offline. B loads again, with A's session still open.
  await inBrowser(async () => {
    const line = new Line(createMockHub());
    const b = await enter(line, carrier, 'sproto-arcade');
    const a = await enter(line, writer, 'nobu');
    await queueReward(line, a, 'k1', 'offline');
    assert.equal(line.hub.player().tickets.nobu ?? 0, 0);
    line.sent = [];
    await reload(line, carrier, b);
    assert.deepEqual(await rows(), [], `${carrier} delivers the reward ${writer} queued`);
    assert.equal(line.hub.player().tickets.nobu, 5);
    assert.equal(line.hub.player().tickets['sproto-arcade'] ?? 0, 0, 'on the game it was earned in');
    await reload(line, carrier, b);
    await reload(line, writer, a);
    assert.deepEqual(line.sent, ['k1'], 'sent once');
    assert.equal(line.hub.player().tickets.nobu, 5);
  });

  // The hub paid, but the answer was lost. The player goes on to B, which closes A's session.
  await inBrowser(async () => {
    const line = new Line(createMockHub());
    const a = await enter(line, writer, 'nobu');
    await queueReward(line, a, 'k1', 'lost answer');
    assert.equal(line.hub.player().tickets.nobu, 5);
    line.sent = [];
    await enter(line, carrier, 'sproto-arcade');
    assert.deepEqual(line.sent, ['k1']);
    assert.deepEqual(await rows(), [], `${carrier} clears it with the first answer`);
    assert.equal(line.hub.player().tickets.nobu, 5, 'paid once');
  });

  // Nothing was paid, and A's session is closed: B keeps the row, and A's next visit is paid for it.
  await inBrowser(async () => {
    const line = new Line(createMockHub());
    const a = await enter(line, writer, 'nobu');
    const row = await queueReward(line, a, 'k1', 'offline');
    const b = await enter(line, carrier, 'sproto-arcade');
    assert.deepEqual(await rows(), [row], `${carrier} keeps a row whose session is closed`);
    assert.equal((await b.sdk.earnTickets(5, 'arcade_clear', 'k2')).balance, 5, 'and its own session goes on');
    await enter(line, carrier, 'nobu');
    assert.deepEqual(await rows(), []);
    assert.equal(line.hub.player().tickets.nobu, 5);
  });
}

// --- Every temporary answer of §4.2 leaves the row, on a page of another game and on the game's own. ---
const TEMPORARY: Record<string, Trouble> = {
  rate_limited: refusal('rate_limited'),
  too_soon: refusal('too_soon'),
  maintenance: refusal('maintenance'),
  'HTTP 401': { status: 401, body: '{"code":16,"message":"Auth token invalid"}' },
  'HTTP 404': { status: 404, body: '{"code":5,"message":"RPC function not found"}' },
  'HTTP 429': { status: 429, body: '' },
  'HTTP 500': { status: 500, body: '' },
  'an empty answer': { status: 200, body: '' },
  "the hub's own 500": { status: 200, body: '{"error":"rpc_failed","message":"internal","status":500}' },
  'no answer in time': 'silent',
  'no network': 'offline',
  session_closed: refusal('session_closed'),
  not_game_session: refusal('not_game_session'),
  unauthorized: refusal('unauthorized'),
};
/** After these, 0.16.1 ends its own session in the tab, and the reward waits for the next visit. After a 401 it renews its login. */
const ENDS_SESSION = ['session_closed', 'not_game_session'];

/** A reward of NOBU, queued by today's SDK, meets `trouble` on a 0.16.1 page of `reader`. */
async function meets(trouble: Trouble, reader: Paying): Promise<{ line: Line; tab: Tab; before: Row; after: Row[] }> {
  const line = new Line(createMockHub());
  const b = reader === 'nobu' ? null : await enter(line, '0.16.1', reader);
  const a = await enter(line, 'today', 'nobu');
  const before = await queueReward(line, a, 'k1', 'offline');
  line.sent = [];
  line.trouble = trouble;
  const tab = await reload(line, '0.16.1', b ?? a);
  line.trouble = null;
  assert.ok(line.sent.includes('k1'), 'the row was sent');
  return { line, tab, before, after: await rows() };
}

for (const [name, trouble] of Object.entries(TEMPORARY)) {
  for (const reader of ['sproto-arcade', 'nobu'] as const) {
    await inBrowser(async () => {
      const { line, tab, before, after } = await meets(trouble, reader);
      const label = `${name}, on a 0.16.1 page of ${reader}`;
      assert.deepEqual(after.map(({ id, rpc, body, key, gameId }) => ({ id, rpc, body, key, gameId })), [
        { id: before.id, rpc: before.rpc, body: before.body, key: before.key, gameId: before.gameId },
      ], label);
      assert.equal(line.hub.player().tickets.nobu ?? 0, 0, label);
      const ends = reader === 'nobu' && ENDS_SESSION.includes(name);
      assert.equal(tab.sdk.getSession!() === null, ends, `${label}: ${ends ? 'the session ends in this tab' : 'the session goes on'}`);

      line.sent = [];
      await (ends ? enter(line, '0.16.1', 'nobu') : reload(line, '0.16.1', tab));
      assert.deepEqual([line.sent, await rows()], [['k1'], []], `${label}: delivered later`);
      assert.equal(line.hub.player().tickets.nobu, 5, label);
    });
  }
}

// --- Why §4.3 allows no other code for "later": 0.16.1 takes it for a final refusal, and the reward is gone. ---
for (const code of ['busy', 'feature_off', 'session_superseded']) {
  await inBrowser(async () => {
    const { after } = await meets(refusal(code), 'sproto-arcade');
    assert.deepEqual(after, [], `0.16.1 drops the row on ${code}`);
  });
}

// --- On an old hub the new members say so, and do no harm. ---
await inBrowser(async () => {
  const hub = createMockHub({ features: [] });
  const sdk = today.createHubSdk(hub.page('nobu', { hash: await hub.enter('nobu') }).env);
  const started = await sdk.init('nobu');
  assert.deepEqual([started.features, started.account, started.worn], [undefined, undefined, undefined]);
  for (const feature of ['identity.v1', 'import.v1', 'items.v1', 'rewards.v1', 'friends.v1', 'party.v1']) {
    assert.equal(sdk.supports!(feature), false, feature);
  }
  await assert.rejects(sdk.getInventory!(), (error) => error instanceof today.HubSdkError && error.code === 'unsupported');
  assert.equal(await sdk.importStatus!(), null);
  assert.equal((await sdk.earnTickets(5, 'level_end', 'k1')).balance, 5);
});

console.log('hub-sdk outbox shared with 0.16.1 ok');
