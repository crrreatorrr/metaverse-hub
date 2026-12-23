// 0.16.0: rewards go out when IndexedDB cannot be used (HUB-06), exit() works after the session died
// (HUB-39) and lets a store send its last save (HUB-42), a ticket survives a lost answer (HUB-40),
// newer Relics show on a ticket launch (HUB-44), another player's queued event never shows as this
// player's Relic (HUB-47), and the mock refuses what the hub refuses (HUB-45).
// 0.16.1: an IndexedDB that never answers, an empty 200, and an unsynced mark storage cannot hold (HPOS10I HUB-2).
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import {
  HubEvent,
  HubSdkError,
  createHubSdk,
  createProgressStore,
  memoryKeyValue,
  mintMockTicket,
  type GameId,
  type KeyValue,
  type NakamaClient,
  createNakamaClient,
} from '../src/index';
import type { NakamaRpcOptions } from '../src/nakama';
import { HUB_OUTBOX_DB, resetOutboxHandle } from '../src/live';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const NOW = Date.parse('2026-12-21T12:00:00Z');
const isCode = (code: string) => (error: unknown) => error instanceof HubSdkError && error.code === code;
const offline = () => new TypeError('Failed to fetch');
/** What Nakama answers for any refused ticket: used, expired or unknown. */
const refused = () => new HubSdkError('auth_failed', '{"code":16,"message":"unauthenticated"}', 401);

function jwt(userId: string, sid: string, expMs?: number, game: GameId = 'nobu'): string {
  const payload = { uid: userId, vrs: { sid, ranked: '0', scope: 'game', game }, ...(expMs ? { exp: Math.floor(expMs / 1000) } : {}) };
  return `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
}

interface Call {
  id: string;
  body: Record<string, unknown>;
  opts?: NakamaRpcOptions;
}

/** A page with a live SDK. `redeem` and `answer` stand in for the server; an Error they return is thrown. */
function page(options: {
  hash?: string;
  session?: KeyValue;
  now?: () => number;
  redeem?: (ticket: string) => string | Error;
  answer?: (call: Call) => unknown;
}) {
  const calls: Call[] = [];
  const redeemed: string[] = [];
  const assigned: string[] = [];
  const state = { hash: options.hash ?? '#t=ticket' };
  const session = options.session ?? memoryKeyValue();
  const client: NakamaClient = {
    async authenticateDevice() {
      throw new Error('not used');
    },
    async authenticateCustom(id) {
      redeemed.push(id.slice(2));
      const token = options.redeem ? options.redeem(id.slice(2)) : jwt('user-1', 'sid-1');
      if (token instanceof Error) throw token;
      return { token, refreshToken: 'refresh', userId: 'user-1' };
    },
    async sessionRefresh() {
      throw new HubSdkError('auth_failed', 'Refresh token invalid', 401);
    },
    async rpc<T>(id: string, body: object, opts?: NakamaRpcOptions): Promise<T> {
      const call = { id, body: body as Record<string, unknown>, opts };
      calls.push(call);
      const answer = options.answer?.(call);
      if (answer instanceof Error) throw answer;
      if (answer !== undefined) return answer as T;
      if (id === 'profile.get') return { relics: [], ticketsCapLeft: 5 } as T;
      if (id === 'tickets.earn') return { balance: 5, capped: false } as T;
      if (id === 'tickets.exchange') return { verse: 1, ticketsLeft: 0, balance: 0, receiptId: 'r', verseCapLeft: 49 } as T;
      if (id === 'save.get') return { data: null, updatedAt: 0 } as T;
      if (id === 'save.put') return { data: call.body.data, updatedAt: 1, version: 'v1' } as T;
      return {} as T;
    },
  };
  const sdk = createHubSdk({
    client,
    session,
    hubUrl: '/hub/',
    local: memoryKeyValue(),
    now: options.now ?? (() => NOW),
    readHash: () => state.hash,
    writeHash: (next) => {
      state.hash = next;
    },
    assign: (url) => assigned.push(url),
  });
  return { sdk, client, calls, redeemed, assigned, state, session, of: (id: string) => calls.filter((c) => c.id === id) };
}

async function withIndexedDb(value: unknown, run: () => Promise<void>): Promise<void> {
  const globals = globalThis as { indexedDB?: unknown };
  const warn = console.warn;
  console.warn = () => undefined;
  globals.indexedDB = value;
  resetOutboxHandle();
  try {
    await run();
  } finally {
    resetOutboxHandle();
    delete globals.indexedDB;
    console.warn = warn;
  }
}

/** An IndexedDB whose open always fails (blocked site data, a full disk). */
const brokenIndexedDb = {
  open() {
    const request: { error?: Error; onerror?: () => void } = {};
    setTimeout(() => {
      request.error = new Error('storage blocked');
      request.onerror?.();
    }, 0);
    return request;
  },
};

/** HUB-06: with IndexedDB refusing to open, rewards are sent, and a lost answer retries under the same key and body. */
async function rewardsWithoutIndexedDb(): Promise<void> {
  await withIndexedDb(brokenIndexedDb, async () => {
    let down = false;
    const p = page({ answer: (call) => (down && call.id === 'tickets.earn' ? offline() : undefined) });
    await p.sdk.init('nobu');
    await p.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'idb-event');
    assert.deepEqual(await p.sdk.earnTickets(5, 'level_end', 'idb-earn'), { balance: 5, capped: false });
    assert.equal((await p.sdk.exchange(10, 'idb-exchange')).verse, 1);
    assert.deepEqual([p.of('session.event').length, p.of('tickets.earn').length, p.of('tickets.exchange').length], [1, 1, 1]);

    down = true;
    await assert.rejects(p.sdk.earnTickets(7, 'level_end', 'idb-lost'), TypeError);
    down = false;
    p.calls.length = 0;
    await p.sdk.init('nobu');
    assert.deepEqual(p.of('tickets.earn').map((c) => c.body), [{ amount: 7, reason: 'level_end', key: 'idb-lost' }], 'only the unanswered write, unchanged');
    p.calls.length = 0;
    await p.sdk.init('nobu');
    assert.equal(p.of('tickets.earn').length, 0, 'delivered once, then gone');
  });
}

/** HUB-06: IndexedDB fails for one write and works again: one row, one key, whichever store holds it. */
async function indexedDbComesBack(): Promise<void> {
  const factory = new IDBFactory();
  let broken = false;
  const flaky = { open: (name: string, version?: number) => (broken ? brokenIndexedDb.open() : factory.open(name, version)) };
  await withIndexedDb(flaky, async () => {
    let down = true;
    const answer = (call: Call) => (down && call.id === 'tickets.earn' ? offline() : undefined);
    const p = page({ answer });
    await p.sdk.init('nobu');
    await assert.rejects(p.sdk.earnTickets(3, 'level_end', 'flaky-1'), TypeError); // stored in IndexedDB
    broken = true;
    resetOutboxHandle();
    await assert.rejects(p.sdk.earnTickets(3, 'level_end', 'flaky-1'), TypeError); // now also held in memory
    await assert.rejects(p.sdk.earnTickets(4, 'level_end', 'flaky-2'), TypeError); // memory only
    broken = false;
    down = false;
    p.calls.length = 0;
    await p.sdk.init('nobu');
    assert.deepEqual(p.of('tickets.earn').map((c) => [c.body.key, c.body.amount]).sort(), [['flaky-1', 3], ['flaky-2', 4]]);
    // A reload (memory lost) finds nothing left to send.
    p.calls.length = 0;
    await p.sdk.init('nobu');
    assert.equal(p.of('tickets.earn').length, 0);
  });
}

/** HUB-06: a 0.12.0 row that could only be copied to memory keeps its durable copy until it was delivered. */
async function legacyRowStaysDurable(): Promise<void> {
  const factory = new IDBFactory();
  const token = jwt('user-1', 'sid-old');
  const store = <T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      const open = factory.open(HUB_OUTBOX_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('writes', { keyPath: 'key' });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const request = run(open.result.transaction('writes', mode).objectStore('writes'));
        request.onsuccess = () => {
          open.result.close();
          resolve(request.result);
        };
      };
    });
  await store('readwrite', (s) => s.put({ rpc: 'tickets.earn', body: { amount: 6, reason: 'level_end' }, key: 'old-1', token, gameId: 'nobu' }));
  const onlyLegacy = { open: (name: string, version?: number) => (name === HUB_OUTBOX_DB ? factory.open(name, version) : brokenIndexedDb.open()) };
  await withIndexedDb(onlyLegacy, async () => {
    const p = page({ answer: (call) => (call.id === 'tickets.earn' ? offline() : undefined) });
    await p.sdk.init('nobu');
    assert.deepEqual(p.of('tickets.earn').map((c) => c.body.key), ['old-1']);
  });
  assert.equal((await store('readonly', (s) => s.getAll())).length, 1, 'the undelivered row was not deleted');
}

/** HUB-47: B's init delivers A's queued event on A's token; the Relic it grants is A's, not B's. */
async function foreignGrant(): Promise<void> {
  let down = true;
  const answer = (call: Call) => {
    if (call.id !== 'session.event') return undefined;
    return down ? offline() : { granted: 'cones_tip' };
  };
  const a = page({ answer, redeem: () => jwt('user-a', 'sid-a') });
  await a.sdk.init('nobu');
  await assert.rejects(a.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'a-cone'), TypeError);
  down = false;
  const b = page({ answer, redeem: () => jwt('user-b', 'sid-b') });
  const profile = await b.sdk.init('nobu');
  assert.deepEqual(b.of('session.event').map((c) => c.opts?.token), [jwt('user-a', 'sid-a')], "sent once, on A's token");
  assert.deepEqual(profile.relics, []);
}

/** HUB-39: the session died mid-visit; exit() still goes back to the hub, once, and sends nothing. */
async function exitAfterSessionEnded(): Promise<void> {
  let now = NOW;
  const p = page({ now: () => now, redeem: () => jwt('user-1', 'sid-1', NOW + 7_200_000) });
  await p.sdk.init('nobu');
  now += 3 * 3_600_000;
  await assert.rejects(p.sdk.getTicketBalance(), isCode('session_closed'));
  p.sdk.exit('return');
  p.sdk.exit('return');
  assert.deepEqual(p.assigned, ['/hub/#from=nobu']);
  assert.equal(p.of('session.close').length, 0);

  const alone = page({ hash: '' });
  await alone.sdk.init('nobu');
  alone.sdk.exit('return');
  assert.deepEqual(alone.assigned, [], 'standalone exit still does nothing');
}

/** HUB-42: exit() before the game's own pagehide flush still sends the last progress, before the close. */
async function exitSendsLastSave(): Promise<void> {
  const p = page({});
  await p.sdk.init('nobu');
  const store = createProgressStore<{ n: number }>({
    key: 'exit',
    storage: memoryKeyValue(),
    pushDelayMs: 60_000,
    model: { empty: () => ({ n: 0 }), normalize: (v) => ({ n: Number((v as { n?: unknown } | null)?.n) || 0 }), merge: (a, b) => ({ n: Math.max(a.n, b.n) }) },
  });
  await store.attach(p.sdk, 'user-1');
  p.calls.length = 0;
  store.update(() => ({ n: 7 }));
  p.sdk.exit('return');
  store.flushKeepalive(); // the game's pagehide handler
  await tick();
  assert.deepEqual(p.calls.map((c) => c.id), ['save.put', 'session.close']);
  assert.deepEqual(p.calls[0]!.body, { data: { n: 7 }, ifVersion: '' });
  assert.equal(p.calls[0]!.opts?.keepalive, true);
  store.release();
}

/** HUB-40: an unanswered redeem puts the ticket back for a retry; an answered refusal does not. */
async function ticketSurvivesLostAnswer(): Promise<void> {
  for (const lost of [offline(), new HubSdkError('timeout', 'slow'), new HubSdkError('auth_failed', 'bad gateway', 502)]) {
    let fail: Error | null = lost;
    const p = page({ hash: '#from=hub&t=once', redeem: () => fail ?? jwt('user-1', 'sid-1') });
    await assert.rejects(p.sdk.init('nobu'), (e: unknown) => e === lost);
    assert.equal(new URLSearchParams(p.state.hash.slice(1)).get('t'), 'once');
    assert.equal(new URLSearchParams(p.state.hash.slice(1)).get('from'), 'hub');
    fail = null;
    assert.equal((await p.sdk.init('nobu')).playerId, 'user-1');
    assert.equal(p.state.hash, '#from=hub');
    assert.deepEqual(p.redeemed, ['once', 'once']);
  }
  const p = page({ redeem: refused });
  await assert.rejects(p.sdk.init('nobu'), isCode('auth_failed'));
  assert.equal(p.state.hash, '', 'a refused ticket is gone');
}

/** HUB-40: a used ticket resumes the session this tab holds, in the same init. */
async function usedTicketResumes(): Promise<void> {
  const session = memoryKeyValue();
  await page({ hash: '#t=mine', session }).sdk.init('nobu');
  // The wire answer does not say "used": only the ticket that opened the session counts.
  const again = page({ hash: '#t=mine', session, redeem: refused });
  assert.equal((await again.sdk.init('nobu')).playerId, 'user-1');
  assert.ok(again.sdk.getSession!());
  const named = page({ hash: '#t=older', session, redeem: () => new HubSdkError('ticket_used', 'used') });
  assert.equal((await named.sdk.init('nobu')).playerId, 'user-1');
  // Another ticket refused with the same 401 may be another player's: it does not open this session.
  const other = page({ hash: '#t=other', session, redeem: refused });
  await assert.rejects(other.sdk.init('nobu'), isCode('auth_failed'));
  assert.equal(other.sdk.getSession!(), null);
  // The held session is dead as well: the refusal stands.
  const dead = page({ hash: '#t=mine', session, redeem: refused, answer: (call) => (call.id === 'profile.get' ? new HubSdkError('session_closed', 'closed') : undefined) });
  await assert.rejects(dead.sdk.init('nobu'), isCode('auth_failed'));
}

/** HUB-44: a Relic newer than this SDK is listed on the ticket launch, and offline after a reload. */
async function newerRelicOnLaunch(): Promise<void> {
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    const session = memoryKeyValue();
    const launch = await page({ session, answer: (call) => (call.id === 'profile.get' ? { relics: ['cones_tip', 'relic_of_2027'] } : undefined) }).sdk.init('nobu');
    assert.deepEqual([launch.relics, launch.otherRelics], [['cones_tip'], ['relic_of_2027']]);
    const reload = await page({ hash: '', session, answer: (call) => (call.id === 'profile.get' ? offline() : undefined) }).sdk.init('nobu');
    assert.deepEqual(reload.otherRelics, ['relic_of_2027']);
  } finally {
    console.warn = warn;
  }
}

/** HUB-45: the mock refuses what the hub refuses. */
async function mockRefusals(): Promise<void> {
  const local = memoryKeyValue();
  const session = memoryKeyValue();
  let hash = '';
  const assigned: string[] = [];
  const sdk = createHubSdk({
    useMock: true,
    local,
    session,
    now: () => NOW,
    readHash: () => hash,
    writeHash: (next) => {
      hash = next;
    },
    assign: (url) => assigned.push(url),
  });
  const launch = async (game: GameId, jti: string, player = 'p1') => {
    hash = `#t=${await mintMockTicket({ game, playerId: player, now: NOW, jti })}`;
    return sdk.init(game);
  };

  hash = '#from=hub&t=garbage';
  await assert.rejects(sdk.init('nobu'), isCode('ticket_invalid'));
  assert.equal(hash, '#from=hub', 'a bad ticket leaves the address');

  await launch('nobu', 'one');
  await launch('nobu', 'one');
  assert.equal(sdk.getSession!()?.playerId, 'p1', 'a used ticket resumes the held session');

  // Saves: compare-and-set.
  const first = await sdk.writeSave!({ a: 1 }, { ifVersion: '' });
  assert.ok(first.version);
  await assert.rejects(sdk.writeSave!({ a: 2 }, { ifVersion: 'wrong' }), (e: unknown) => {
    assert.ok(e instanceof HubSdkError && e.code === 'save_conflict');
    assert.deepEqual(e.details, { data: { a: 1 }, updatedAt: NOW, version: first.version });
    return true;
  });
  const second = await sdk.writeSave!({ a: 2 }, { ifVersion: first.version });
  assert.notEqual(second.version, first.version);
  assert.deepEqual(await sdk.loadSave!(), second);
  await sdk.writeSave!({ a: 3 });

  // Earns: known reasons only, at most the rule's amount, all of it or nothing.
  await assert.rejects(sdk.earnTickets(5, 'not_a_reason', 'm1'), isCode('unknown_reason'));
  await assert.rejects(sdk.earnTickets(5, 'constructor', 'm1'), isCode('unknown_reason'));
  await assert.rejects(sdk.earnTickets(5, 'srv_win', 'm1'), isCode('server_reason'));
  await assert.rejects(sdk.earnTickets(500, 'level_end', 'm1'), isCode('amount_over_rule'));
  await assert.rejects(sdk.earnTickets(0.5, 'level_end', 'm1'), isCode('bad_amount'));
  assert.deepEqual(await sdk.earnTickets(20, 'level_end', 'm1'), { balance: 20, capped: false }, 'a refusal does not use up the key');
  await launch('sproto', 'two');
  await assert.rejects(sdk.earnTickets(20, 'win', 'm2'), isCode('amount_over_rule'));
  await launch('sproto-arcade', 'three');
  for (let clear = 0; clear < 9; clear += 1) await sdk.earnTickets(20, 'arcade_clear', `m3-${clear}`);
  await sdk.earnTickets(10, 'arcade_clear', 'm3');
  await assert.rejects(sdk.earnTickets(20, 'arcade_clear', 'm4'), (e: unknown) => e instanceof HubSdkError && e.code === 'session_ticket_cap' && e.capLeft === 10);
  assert.equal((await sdk.getTicketBalance()).balance, 190);

  let ran = 0;
  sdk.onBeforeExit!(() => {
    assert.ok(sdk.getSession!(), 'the session is still open');
    ran += 1;
  });
  sdk.exit();
  assert.equal(ran, 1);
  assert.equal(assigned.length, 1);
}

/** 0.16.1: IndexedDB that neither opens nor fails holds nothing back, and is used again once it answers. */
async function rewardsWithSilentIndexedDb(): Promise<void> {
  const factory = new IDBFactory();
  const waiting: (() => void)[] = [];
  let silent = true;
  const slow = {
    open(name: string, version?: number) {
      if (!silent) return factory.open(name, version);
      const request: { result?: IDBDatabase; onsuccess?: () => void; onupgradeneeded?: () => void } = {};
      waiting.push(() => {
        const real = factory.open(name, version);
        real.onupgradeneeded = () => {
          request.result = real.result;
          request.onupgradeneeded?.();
        };
        real.onsuccess = () => {
          request.result = real.result;
          request.onsuccess?.();
        };
      });
      return request;
    },
  };
  await withIndexedDb(slow, async () => {
    const p = page({});
    const started = Date.now();
    await p.sdk.init('nobu');
    await p.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'silent-event');
    assert.deepEqual(await p.sdk.earnTickets(5, 'level_end', 'silent-earn'), { balance: 5, capped: false });
    assert.ok(Date.now() - started < 3500, `one wait, not one per write (${Date.now() - started} ms)`);
    assert.deepEqual([p.of('session.event').length, p.of('tickets.earn').length], [1, 1]);

    // The database answers late: the next unsent write is durable again.
    silent = false;
    for (const answer of waiting) answer();
    for (let i = 0; i < 20; i += 1) await tick();
    const down = page({ answer: (call) => (call.id === 'tickets.earn' ? offline() : undefined) });
    await down.sdk.init('nobu');
    await assert.rejects(down.sdk.earnTickets(6, 'level_end', 'silent-later'), TypeError);
    const rows = await new Promise<{ key: string }[]>((resolve, reject) => {
      const open = factory.open('hub-outbox-scoped', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const all = open.result.transaction('writes').objectStore('writes').getAll();
        all.onsuccess = () => resolve(all.result as { key: string }[]);
      };
    });
    assert.deepEqual(rows.map((row) => row.key), ['silent-later']);
  });
}

/** 0.16.1: a 200 with no body is not a delivery: the event stays queued and goes out again. */
async function emptyAnswerStaysQueued(): Promise<void> {
  let empty = true;
  const sent: string[] = [];
  const http = createNakamaClient({
    serverUrl: 'http://hub.test',
    fetchImpl: async (_url, init) => {
      sent.push((JSON.parse(String(init?.body)) as { key: string }).key);
      return new Response(empty ? '' : JSON.stringify({ granted: 'cones_tip' }), { status: 200 });
    },
  });
  const p = page({});
  const { client } = p;
  const rpc = client.rpc.bind(client);
  client.rpc = ((id: string, body: object, opts?: NakamaRpcOptions) => (id === 'session.event' ? http.rpc(id, body, opts) : rpc(id, body, opts))) as NakamaClient['rpc'];
  await p.sdk.init('nobu');
  await assert.rejects(p.sdk.reportEvent(HubEvent.NobuBossDefeated, { boss: 'cone' }, 'empty-1'), (e: unknown) => isCode('rpc_failed')(e) && (e as HubSdkError).retryable);
  empty = false;
  assert.deepEqual((await p.sdk.init('nobu')).relics, ['cones_tip'], 'delivered by the next init');
  assert.deepEqual(sent, ['empty-1', 'empty-1']);
}

/** 0.16.1: with storage full or absent, the last save still goes out on exit. */
async function lastSaveWithoutStorage(): Promise<void> {
  const full: KeyValue = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => undefined,
  };
  for (const storage of [full, null]) {
    const p = page({});
    await p.sdk.init('nobu');
    const store = createProgressStore<{ n: number }>({
      key: 'full',
      storage,
      pushDelayMs: 60_000,
      model: { empty: () => ({ n: 0 }), normalize: (v) => ({ n: Number((v as { n?: unknown } | null)?.n) || 0 }), merge: (a, b) => ({ n: Math.max(a.n, b.n) }) },
    });
    await store.attach(p.sdk, 'user-1');
    p.calls.length = 0;
    store.update(() => ({ n: 3 }));
    p.sdk.exit('return');
    await tick();
    assert.deepEqual(p.of('save.put').map((c) => c.body.data), [{ n: 3 }], storage ? 'full storage' : 'no storage');
    store.release();
  }
}

/**
 * docs/CONTRACTS.md, section 2: which answers leave a queued write in the outbox. The server may not answer a
 * refusal that can pass later with any other code. `session_superseded` is the one difference with the copy that
 * games have: 0.16.1 deletes the row (outbox-0.16.test.ts), from 0.17.0 a reward waits for the next session.
 * The row goes out twice, from its own game and from the next game the player opens, before it can pass.
 */
async function queuedWriteCodes(): Promise<void> {
  const answered = (code: string, status?: number) => new HubSdkError(code, code, status);
  const keeps = [
    ...['rate_limited', 'too_soon', 'maintenance', 'session_closed', 'session_superseded', 'not_game_session', 'unauthorized', 'rpc_failed'].map((code) => answered(code)),
    ...[400, 401, 403, 404, 408, 429, 500, 503].map((status) => answered('rpc_failed', status)),
  ];
  const deletes = ['amount_over_rule', 'daily_ticket_cap', 'feature_off', 'online_off', 'busy'].map((code) => answered(code));
  for (const [refusal, kept] of [...keeps.map((e) => [e, true] as const), ...deletes.map((e) => [e, false] as const)]) {
    const name = `${refusal.code} ${refusal.status ?? ''}`.trim();
    await withIndexedDb(new IDBFactory(), async () => {
      const answer = (call: Call) => (call.id === 'tickets.earn' ? refusal : undefined);
      const own = page({ answer });
      await own.sdk.init('nobu');
      await assert.rejects(own.sdk.earnTickets(5, 'level_end', 'queued-1'), (e: unknown) => e instanceof HubSdkError, name);
      const other = page({ redeem: () => jwt('user-1', 'sid-2', undefined, 'hpos10i'), answer });
      await other.sdk.init('hpos10i');
      const back = page({ redeem: () => jwt('user-1', 'sid-3') });
      await back.sdk.init('nobu');
      const sent = (p: typeof own) => p.of('tickets.earn').map((c) => c.body);
      const row = kept ? [{ amount: 5, reason: 'level_end', key: 'queued-1' }] : [];
      assert.deepEqual(sent(other), row, `${name}: the next game ${kept ? 'sends the row' : 'finds no row'}`);
      assert.deepEqual(sent(back), row, `${name}: the row is ${kept ? 'still queued' : 'gone'}`);
    });
  }
}

await rewardsWithoutIndexedDb();
await rewardsWithSilentIndexedDb();
await emptyAnswerStaysQueued();
await lastSaveWithoutStorage();
await indexedDbComesBack();
await legacyRowStaysDurable();
await foreignGrant();
await exitAfterSessionEnded();
await exitSendsLastSave();
await ticketSurvivesLostAnswer();
await usedTicketResumes();
await newerRelicOnLaunch();
await mockRefusals();
await queuedWriteCodes();
console.log('hub-sdk 0.16 tests ok');
