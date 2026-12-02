// 0.12.0: request timeouts, error details, no-session earn, godMode, too_soon kept queued,
// a stable device id with blocked storage, and the realtime send/open/reconnect signals.
import assert from 'node:assert/strict';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  HubSdkError,
  createHubSdk,
  createNakamaClient,
  createRealtime,
  getOrCreateDeviceId,
  memoryKeyValue,
  type KeyValue,
  type MatchCloseReason,
  type NakamaClient,
  type RealtimeState,
} from '../src/index';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function fakeJwt(userId: string, vars?: Record<string, string>): string {
  const payload: { uid: string; vrs?: Record<string, string> } = { uid: userId };
  if (vars) payload.vrs = vars;
  return `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
}

function hungFetch(log: { aborted: number; calls: number }): typeof fetch {
  return ((_url: string, init?: RequestInit) => {
    log.calls += 1;
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        log.aborted += 1;
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  }) as unknown as typeof fetch;
}

function jsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

async function nakamaTimeouts(): Promise<void> {
  assert.equal(DEFAULT_REQUEST_TIMEOUT_MS, 15000);
  const log = { aborted: 0, calls: 0 };
  const client = createNakamaClient({ serverUrl: 'https://hub.test', fetchImpl: hungFetch(log), requestTimeoutMs: 30 });
  const started = Date.now();
  await assert.rejects(client.rpc('profile.get', {}, { token: 't' }), (error: unknown) => {
    assert.ok(error instanceof HubSdkError);
    assert.equal(error.code, 'timeout');
    assert.equal(error.status, undefined);
    assert.equal(error.retryable, true);
    assert.deepEqual(error.details, { timeoutMs: 30 });
    return true;
  });
  assert.ok(Date.now() - started < 2000, 'the hung request gives up after the timeout');
  assert.equal(log.aborted, 1, 'the fetch is aborted');
  await assert.rejects(client.authenticateCustom!('t:x', false), (e: unknown) => e instanceof HubSdkError && e.code === 'timeout');
  await assert.rejects(client.sessionRefresh!('r'), (e: unknown) => e instanceof HubSdkError && e.code === 'timeout');
  // A per-call override, and 0 = no timeout (feedback uploads).
  await assert.rejects(client.rpc('x', {}, { token: 't', timeoutMs: 10 }), (e: unknown) => e instanceof HubSdkError && e.code === 'timeout');
  let settled = false;
  void client.rpc('feedback.submit', {}, { token: 't', timeoutMs: 0 }).finally(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(settled, false, 'timeoutMs: 0 never times out');
}

async function errorDetails(): Promise<void> {
  const exchange = createNakamaClient({
    serverUrl: 'https://hub.test',
    fetchImpl: jsonFetch({ error: 'verse_cap', message: 'verse_cap', verseCapLeft: 3 }),
  });
  await assert.rejects(exchange.rpc('tickets.exchange', {}, { token: 't' }), (error: unknown) => {
    assert.ok(error instanceof HubSdkError);
    assert.equal(error.code, 'verse_cap');
    assert.deepEqual(error.details, { verseCapLeft: 3 });
    assert.equal(error.retryable, false);
    return true;
  });
  const cap = createNakamaClient({
    serverUrl: 'https://hub.test',
    fetchImpl: jsonFetch({ error: 'session_ticket_cap', message: 'cap', capLeft: 4, relic_granted: true, tickets: 0 }),
  });
  await assert.rejects(cap.rpc('session.event', {}, { token: 't' }), (error: unknown) => {
    assert.ok(error instanceof HubSdkError);
    assert.equal(error.capLeft, 4);
    assert.equal(error.sessionCapLeft, 4);
    assert.equal(error.details?.relic_granted, true);
    assert.equal(error.details?.tickets, 0);
    return true;
  });
  const soon = createNakamaClient({ serverUrl: 'https://hub.test', fetchImpl: jsonFetch({ error: 'too_soon', message: 'wait', retryAt: 1_800_000_000 }) });
  await assert.rejects(soon.rpc('tickets.earn', {}, { token: 't' }), (error: unknown) => {
    assert.ok(error instanceof HubSdkError);
    assert.equal(error.retryable, true);
    assert.equal(error.retryAt, 1_800_000_000_000, 'retryAt in seconds reads as ms');
    return true;
  });
  const http = createNakamaClient({ serverUrl: 'https://hub.test', fetchImpl: jsonFetch({ code: 14, message: 'unavailable' }, 503) });
  await assert.rejects(http.rpc('x', {}, { token: 't' }), (error: unknown) => {
    assert.ok(error instanceof HubSdkError);
    assert.equal(error.status, 503);
    assert.equal(error.retryable, true);
    assert.deepEqual(error.details, { code: 14 });
    return true;
  });
  assert.equal(new HubSdkError('bad_amount', 'x').details, undefined);
}

/** A live SDK on a scripted client, signed in to `game` through a `#t=` ticket. */
async function liveSession(game: 'nobu' | 'sproto', rpc: NakamaClient['rpc'], sid = 'sid-12') {
  const token = fakeJwt('user-12', { sid, ranked: '0', scope: 'game', game });
  const client: NakamaClient = {
    async authenticateDevice() {
      return { token: 'hub', userId: 'user-12' };
    },
    async authenticateCustom() {
      return { token, refreshToken: 'r', userId: 'user-12' };
    },
    rpc,
  };
  let hash = '#t=ticket';
  const sdk = createHubSdk({
    client,
    hubUrl: '/hub/',
    local: memoryKeyValue(),
    session: memoryKeyValue(),
    readHash: () => hash,
    writeHash: (next) => {
      hash = next;
    },
    assign: () => undefined,
  });
  await sdk.init(game);
  return sdk;
}

async function earnSignals(): Promise<void> {
  // No session: an explicit result, nothing sent (mock and live).
  const mock = createHubSdk({ local: memoryKeyValue(), session: memoryKeyValue(), readHash: () => '' });
  await mock.init('nobu');
  assert.deepEqual(await mock.earnTickets(5, 'win', 'ns-1'), { balance: 0, capped: false, ok: false, reason: 'no_session' });
  const sent: { id: string; body: Record<string, unknown>; opts?: { timeoutMs?: number } }[] = [];
  const offline = createHubSdk({
    client: {
      async authenticateDevice() {
        return { token: 'hub', userId: 'u' };
      },
      async rpc<T>(id: string, body: object): Promise<T> {
        sent.push({ id, body: body as Record<string, unknown> });
        return {} as T;
      },
    },
    local: memoryKeyValue(),
    session: memoryKeyValue(),
    readHash: () => '',
  });
  await offline.init('nobu');
  const none = await offline.earnTickets(5, 'win', 'ns-2');
  assert.equal(none.ok, false);
  assert.equal(none.reason, 'no_session');
  assert.equal(sent.filter((c) => c.id === 'tickets.earn').length, 0);

  // godMode goes in the body only when true; feedback uploads have no timeout.
  const live = await liveSession('sproto', async <T>(id: string, body: object, opts?: { timeoutMs?: number }): Promise<T> => {
    sent.push({ id, body: body as Record<string, unknown>, opts });
    if (id === 'profile.get') return { relics: [], ticketsCapLeft: 100 } as T;
    if (id === 'tickets.earn') return { balance: 7, capped: false } as T;
    if (id === 'session.event') return { tickets: 0 } as T;
    if (id === 'feedback.submit') return { id: 'SPROTO-0001' } as T;
    throw new Error(`unexpected rpc ${id}`);
  });
  assert.deepEqual(await live.earnTickets(7, 'win', 'gm-1'), { balance: 7, capped: false });
  await live.earnTickets(7, 'win', 'gm-2', { godMode: true });
  await live.earnTickets(7, 'win', 'gm-3', { godMode: false });
  const earns = sent.filter((c) => c.id === 'tickets.earn');
  assert.deepEqual(earns.map((c) => c.body.godMode), [undefined, true, undefined]);
  assert.equal('godMode' in earns[0]!.body, false, 'an ordinary earn has the old body');
  assert.deepEqual(await live.reportEvent('sproto.boss_defeated', { boss: 'tinubu' }, 'ev-gm', { godMode: true }), { tickets: 0 });
  assert.equal(sent.find((c) => c.id === 'session.event')!.body.godMode, true);
  await live.submitFeedback!({ categories: ['bug'], note: 'n', image: '', context: {} } as never);
  assert.equal(sent.find((c) => c.id === 'feedback.submit')!.opts?.timeoutMs, 0);
}

async function tooSoonStaysQueued(): Promise<void> {
  let refuse = true;
  const earns: string[] = [];
  const sdk = await liveSession('nobu', async <T>(id: string, body: object): Promise<T> => {
    if (id === 'profile.get') return { relics: [], ticketsCapLeft: 100 } as T;
    if (id === 'tickets.earn') {
      earns.push((body as { key: string }).key);
      if (refuse) throw new HubSdkError('too_soon', 'This session is too new', undefined, undefined, undefined, undefined, { retryAt: 1_800_000_000_000 });
      return { balance: 10, capped: false } as T;
    }
    throw new Error(`unexpected rpc ${id}`);
  }, 'sid-soon');
  await assert.rejects(sdk.earnTickets(10, 'level_end', 'soon-1'), (e: unknown) => e instanceof HubSdkError && e.code === 'too_soon' && e.retryable && e.retryAt === 1_800_000_000_000);
  refuse = false;
  // The same key retries the queued row (a final refusal would have been dropped and resent as new).
  assert.deepEqual(await sdk.earnTickets(10, 'level_end', 'soon-1'), { balance: 10, capped: false });
  assert.deepEqual(earns, ['soon-1', 'soon-1']);
}

async function timeoutStopsDrain(): Promise<void> {
  // Queue three rows on a server that hangs, then init again: the drain stops at the first timeout.
  let hang = false;
  const earnCalls: string[] = [];
  const rpc = async <T>(id: string, body: object): Promise<T> => {
    if (id === 'profile.get') return { relics: [], ticketsCapLeft: 100 } as T;
    if (id === 'tickets.earn') {
      earnCalls.push((body as { key: string }).key);
      if (hang) throw new HubSdkError('timeout', 'Hub request timed out after 15000 ms', undefined, undefined, undefined, undefined, { timeoutMs: 15000 });
      return { balance: 1, capped: false } as T;
    }
    throw new Error(`unexpected rpc ${id}`);
  };
  hang = true;
  const sdk = await liveSession('nobu', rpc, 'sid-drain');
  for (const key of ['dr-1', 'dr-2', 'dr-3']) {
    await assert.rejects(sdk.earnTickets(1, 'level_end', key), (e: unknown) => e instanceof HubSdkError && e.code === 'timeout');
  }
  earnCalls.length = 0;
  const again = await liveSession('nobu', rpc, 'sid-drain');
  assert.equal(earnCalls.filter((k) => k.startsWith('dr-')).length, 1, 'one timeout ends the drain; the rest wait');
  hang = false;
  earnCalls.length = 0;
  await again.init('nobu');
  assert.deepEqual(earnCalls.filter((k) => k.startsWith('dr-')).sort(), ['dr-1', 'dr-2', 'dr-3'], 'timed-out rows stayed queued');
}

async function stableDeviceId(): Promise<void> {
  const blocked: KeyValue = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('SecurityError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  const a = getOrCreateDeviceId(blocked);
  assert.equal(getOrCreateDeviceId(blocked), a, 'blocked storage keeps one id for the page');
  const full: KeyValue = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  assert.equal(getOrCreateDeviceId(full), getOrCreateDeviceId(full), 'a store that drops writes keeps one id');
  // Without a window (node), the default store is one shared fallback, not a new map per call.
  assert.equal(getOrCreateDeviceId(), getOrCreateDeviceId());
}

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(code = 1000, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  serverSend(env: object): void {
    this.onmessage?.({ data: JSON.stringify(env) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: 'gone' });
  }
  last(key: string): (Record<string, unknown> & { cid?: string }) | undefined {
    return [...this.sent].reverse().find((e) => key in e) as (Record<string, unknown> & { cid?: string }) | undefined;
  }
}

function fakeTimers() {
  let id = 0;
  const queue: { id: number; fn: () => void; ms: number }[] = [];
  return {
    queue,
    timers: {
      setTimeout: ((fn: () => void, ms?: number) => {
        id += 1;
        queue.push({ id, fn, ms: ms ?? 0 });
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as unknown as typeof setTimeout,
      clearTimeout: ((handle: unknown) => {
        const i = queue.findIndex((t) => t.id === (handle as number));
        if (i >= 0) queue.splice(i, 1);
      }) as unknown as typeof clearTimeout,
    },
    runNext(): number {
      queue.sort((a, b) => a.ms - b.ms);
      const next = queue.shift();
      if (!next) throw new Error('no timer');
      next.fn();
      return next.ms;
    },
    run(ms: number): void {
      const i = queue.findIndex((t) => t.ms === ms);
      if (i < 0) throw new Error(`no ${ms} ms timer`);
      const [next] = queue.splice(i, 1);
      next!.fn();
    },
  };
}

async function joined(clock?: { now: number }, reconnect: { baseDelayMs: number; maxDelayMs: number; giveUpAfterMs?: number } = { baseDelayMs: 100, maxDelayMs: 100 }) {
  FakeSocket.all = [];
  const t = fakeTimers();
  const states: RealtimeState[] = [];
  const rt = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => fakeJwt('u1'),
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    timers: t.timers,
    requestTimeoutMs: 1000,
    openTimeoutMs: 5000,
    reconnect,
    ...(clock ? { now: () => clock.now } : {}),
  });
  rt.onState((s) => states.push(s));
  const connecting = rt.connect();
  await tick();
  FakeSocket.all[0]!.open();
  await connecting;
  const joining = rt.joinMatch({ matchId: 'm1' });
  await tick();
  const ws = FakeSocket.all[0]!;
  ws.serverSend({ cid: ws.last('match_join')!.cid, match: { match_id: 'm1', presences: [], self: { user_id: 'u1', session_id: 's1', username: 'a' } } });
  const match = await joining;
  return { rt, t, states, match, ws };
}

async function realtimeSendAndOpen(): Promise<void> {
  const { rt, t, states, match, ws } = await joined();
  assert.equal(match.state, 'open');
  assert.equal(match.send(1, { a: 1 }), true);
  const order: string[] = [];
  let rejoinSend: boolean | undefined;
  match.onRejoin(() => {
    order.push('rejoin');
    // A game asks for a resync from onRejoin: the match is back, so this must go out.
    rejoinSend = match.send(9, { resync: true });
  });
  rt.onState((s) => {
    if (s === 'open') order.push('open');
  });
  ws.drop();
  assert.equal(rt.state, 'reconnecting');
  assert.equal(match.state, 'reconnecting');
  assert.equal(match.send(2, { dropped: true }), false, 'a send while reconnecting reports the drop');
  assert.equal(match.send(3, { kept: 1 }, { queue: true }), true, 'queue: true keeps it');
  assert.equal(match.send(3, { kept: 2 }, { queue: true }), true);
  t.runNext();
  await tick();
  const ws2 = FakeSocket.all[1]!;
  ws2.open();
  await tick();
  assert.equal(rt.state, 'reconnecting', 'not open until the match re-joined');
  // Requests from restore still go out while the state is reconnecting.
  const rejoin = ws2.last('match_join')!;
  assert.ok(rejoin);
  assert.equal(ws2.sent.filter((e) => 'match_data_send' in e).length, 0, 'queued sends wait for the re-join');
  ws2.serverSend({ cid: rejoin.cid, match: { match_id: 'm1', presences: [], self: { user_id: 'u1', session_id: 's2', username: 'a' } } });
  await tick();
  const flushed = ws2.sent.filter((e) => 'match_data_send' in e).map((e) => (e.match_data_send as { op_code: string; data: string }));
  assert.deepEqual(flushed.map((b) => Buffer.from(b.data, 'base64').toString()), ['{"kept":1}', '{"kept":2}', '{"resync":true}']);
  assert.equal(rejoinSend, true, 'a send from onRejoin is sent, not dropped');
  assert.deepEqual(order, ['rejoin', 'open'], 'queued sends and onRejoin come before the state reads open');
  assert.equal(rt.state, 'open');
  assert.ok(states.includes('reconnecting'));
  // A closed match drops sends.
  const leaving = match.leave();
  await tick();
  ws2.serverSend({ cid: ws2.last('match_leave')!.cid });
  await leaving;
  assert.equal(match.state, 'closed');
  assert.equal(match.send(1, {}), false);
  rt.disconnect();
}

async function realtimeGiveUp(): Promise<void> {
  const clock = { now: 1_000 };
  const { rt, t, match, ws } = await joined(clock, { baseDelayMs: 100, maxDelayMs: 100, giveUpAfterMs: 15_000 });
  const closes: MatchCloseReason[] = [];
  match.onClose((r) => closes.push(r));
  match.send(1, {}, { queue: true });
  ws.drop();
  assert.equal(rt.state, 'reconnecting');
  // Each attempt fails to open; after 15 s of outage the client gives up.
  for (let i = 0; i < 3; i += 1) {
    t.runNext();
    await tick();
    clock.now += 6_000;
    FakeSocket.all.at(-1)!.drop();
    await tick();
  }
  assert.equal(rt.state, 'closed', 'giveUpAfterMs ends the outage');
  assert.deepEqual(closes, ['rejoin_failed']);
  assert.equal(match.state, 'closed');
}

async function realtimeOpenTimeout(): Promise<void> {
  FakeSocket.all = [];
  const t = fakeTimers();
  const rt = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => new Promise<string>(() => undefined),
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    timers: t.timers,
    openTimeoutMs: 5000,
    reconnect: false,
  });
  const connecting = rt.connect();
  await tick();
  t.run(5000);
  await assert.rejects(connecting, (e: unknown) => e instanceof HubSdkError && e.code === 'timeout');
  assert.equal(rt.state, 'closed');

  // A socket that never opens is closed by the timeout.
  const t2 = fakeTimers();
  FakeSocket.all = [];
  const rt2 = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => fakeJwt('u1'),
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    timers: t2.timers,
    openTimeoutMs: 5000,
    reconnect: false,
  });
  const c2 = rt2.connect();
  await tick();
  const ws = FakeSocket.all[0]!;
  t2.run(5000);
  await assert.rejects(c2, (e: unknown) => e instanceof HubSdkError && e.code === 'timeout');
  assert.equal(ws.readyState, 3, 'the half-open socket is closed');
  ws.open();
  await tick();
  assert.equal(rt2.state, 'closed', 'a late open does not revive it');
}

async function realtimeRestTimeout(): Promise<void> {
  const log = { aborted: 0, calls: 0 };
  const rt = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => fakeJwt('u1'),
    fetchImpl: hungFetch(log),
    requestTimeoutMs: 30,
  });
  await assert.rejects(rt.listMatches(), (e: unknown) => e instanceof HubSdkError && e.code === 'timeout');
  assert.equal(log.aborted, 1);
}

async function realtimeRpcDetails(): Promise<void> {
  const { rt, ws } = await joined();
  const call = rt.rpc('coop.place', {});
  await tick();
  const env = ws.last('rpc')!;
  ws.serverSend({ cid: env.cid, rpc: { id: 'coop.place', payload: JSON.stringify({ error: 'maintenance', message: 'Maintenance', retryAt: 1_800_000_000_000 }) } });
  await assert.rejects(call, (e: unknown) => e instanceof HubSdkError && e.code === 'maintenance' && e.retryable && e.retryAt === 1_800_000_000_000);
  rt.disconnect();
}

await nakamaTimeouts();
await errorDetails();
await earnSignals();
await tooSoonStaysQueued();
await timeoutStopsDrain();
await stableDeviceId();
await realtimeSendAndOpen();
await realtimeGiveUp();
await realtimeOpenTimeout();
await realtimeRestTimeout();
await realtimeRpcDetails();
console.log('hub-sdk 0.12.0 tests ok');
