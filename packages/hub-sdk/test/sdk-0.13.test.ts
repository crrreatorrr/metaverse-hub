// 0.13.0: save integrity. Game RPCs refresh an expiring session (HUB-001), realtime REST reads
// use a fresh token (HUB-022), the outbox keeps each player's and game's rows apart (HUB-003) and
// keeps `maintenance` refusals queued (HUB-008), and saves carry the compare-and-set version (SRV-006).
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { HubSdkError, createHubSdk, createRealtime, memoryKeyValue, type HubSdk, type KeyValue, type NakamaClient } from '../src/index';
import type { NakamaRpcOptions } from '../src/nakama';
import { HUB_OUTBOX_DB, resetOutboxHandle } from '../src/live';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const NOW = Date.parse('2026-12-08T12:00:00Z');

function jwt(userId: string, vars: Record<string, string> | null, expSeconds?: number): string {
  const payload: { uid: string; vrs?: Record<string, string>; exp?: number } = { uid: userId };
  if (vars) payload.vrs = vars;
  if (expSeconds !== undefined) payload.exp = expSeconds;
  return `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
}

function expOf(token: string): number {
  return (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { exp?: number }).exp ?? Infinity;
}

const unauthorized = () => new HubSdkError('rpc_failed', '{"code":16,"message":"Auth token invalid"}', 401);

interface Call {
  id: string;
  body: Record<string, unknown>;
  opts?: NakamaRpcOptions;
}

/**
 * A live SDK signed in through a ticket, on a server that accepts only the newest access token.
 * `refresh` answers /v2/account/session/refresh.
 */
async function signedIn(opts: {
  user?: string;
  game?: 'nobu' | 'sproto' | 'hpos10i';
  sid?: string;
  clock: { now: number };
  expSeconds: number;
  refresh?: (refreshToken: string) => Promise<{ token: string; refreshToken: string }>;
  answer?: (call: Call) => unknown;
  session?: KeyValue;
}) {
  const user = opts.user ?? 'user-13';
  const game = opts.game ?? 'nobu';
  const vars = { sid: opts.sid ?? 'sid-13', ranked: '0', scope: 'game', game };
  let valid = jwt(user, vars, opts.expSeconds);
  const calls: Call[] = [];
  const refreshes: string[] = [];
  let generation = 0;
  const client: NakamaClient = {
    async authenticateDevice() {
      return { token: 'hub', userId: user };
    },
    async authenticateCustom() {
      return { token: valid, refreshToken: 'refresh-0', userId: user };
    },
    async sessionRefresh(refreshToken) {
      refreshes.push(refreshToken);
      if (opts.refresh) {
        const fresh = await opts.refresh(refreshToken);
        valid = fresh.token;
        return fresh;
      }
      generation += 1;
      valid = jwt(user, vars, opts.expSeconds + 7200 * generation);
      return { token: valid, refreshToken: `refresh-${generation}` };
    },
    async rpc<T>(id: string, body: object, rpcOpts?: NakamaRpcOptions): Promise<T> {
      calls.push({ id, body: body as Record<string, unknown>, opts: rpcOpts });
      // Nakama refuses an expired JWT, and (in this double) any token but the newest one.
      if (rpcOpts?.token !== valid || expOf(valid) * 1000 <= opts.clock.now) throw unauthorized();
      if (id === 'profile.get') return { relics: [], ticketsCapLeft: 100 } as T;
      const answer = opts.answer?.({ id, body: body as Record<string, unknown>, opts: rpcOpts });
      if (answer instanceof Error) throw answer;
      if (answer !== undefined) return answer as T;
      if (id === 'save.get') return { data: { level: 1 }, updatedAt: 5, version: 'v1' } as T;
      if (id === 'save.put') return { data: (body as { data: unknown }).data, updatedAt: 6, version: 'v2' } as T;
      if (id === 'tickets.earn') return { balance: 3, capped: false } as T;
      if (id === 'score.submit') return { accepted: true } as T;
      if (id === 'feedback.can') return { username: 'kai' } as T;
      if (id === 'leaderboard.top') return { boardId: 'nobu_trial_time', variant: '', order: 'asc', rows: [], me: null } as T;
      if (id === 'tickets.balance') return { balance: 3, sessionCapLeft: 1, dailyCapLeft: 1, serverTime: 1 } as T;
      return {} as T;
    },
  };
  let hash = '#t=ticket';
  const sdk = createHubSdk({
    client,
    hubUrl: '/hub/',
    local: memoryKeyValue(),
    session: opts.session ?? memoryKeyValue(),
    now: () => opts.clock.now,
    readHash: () => hash,
    writeHash: (next) => {
      hash = next;
    },
    assign: () => undefined,
  });
  await sdk.init(game);
  return { sdk, calls, refreshes, token: () => valid };
}

/** HUB-001: with the clock past the 2 h access token, every game RPC refreshes once and goes through. */
async function refreshBeforeExpiry(): Promise<void> {
  const clock = { now: NOW };
  const exp = Math.floor(NOW / 1000) + 7200;
  const { sdk, calls, refreshes, token } = await signedIn({ clock, expSeconds: exp, sid: 'sid-exp' });
  clock.now = exp * 1000 + 1000;
  const result = await sdk.writeSave!({ level: 2 });
  assert.equal(result.version, 'v2', 'save.put answers carry the version');
  assert.deepEqual(refreshes, ['refresh-0'], 'one refresh, before the put');
  assert.equal(calls.filter((c) => c.id === 'save.put' && c.opts?.token !== token()).length, 0, 'the put never went out on the dead token');
  assert.equal((await sdk.loadSave!()).version, 'v1');
  await sdk.submitScore('nobu_trial_time', 30000, { level: '1' });
  assert.deepEqual(await sdk.earnTickets(3, 'level_end', 'exp-earn-1'), { balance: 3, capped: false });
  assert.deepEqual(await sdk.feedbackAccess!(), { ok: true, username: 'kai' });
  await sdk.getLeaderboard!('nobu_trial_time');
  assert.equal((await sdk.getTicketBalance()).balance, 3);
  assert.equal(refreshes.length, 1, 'the refreshed token serves every later call');
  assert.equal(sdk.getSession!()?.token, token());
}

/** HUB-001: a 401 while the clock still says the token is good (clock skew, revoked JWT) refreshes once and retries. */
async function refreshOn401(): Promise<void> {
  const clock = { now: NOW };
  const exp = Math.floor(NOW / 1000) + 7200;
  let first = true;
  const { sdk, calls, refreshes } = await signedIn({
    clock,
    expSeconds: exp,
    sid: 'sid-401',
    answer: (call) => {
      if (call.id === 'save.put' && first) {
        first = false;
        return unauthorized();
      }
      return undefined;
    },
  });
  await sdk.writeSave!({ level: 3 });
  assert.equal(refreshes.length, 1);
  assert.equal(calls.filter((c) => c.id === 'save.put').length, 2, 'the put was retried once after the refresh');
  assert.equal((await sdk.feedbackAccess!()).ok, true);
}

/** HUB-001: a refused refresh ends the session: saves reject `session_closed` instead of quietly doing nothing. */
async function refreshRefused(): Promise<void> {
  const clock = { now: NOW };
  const exp = Math.floor(NOW / 1000) + 7200;
  const { sdk } = await signedIn({
    clock,
    expSeconds: exp,
    sid: 'sid-refused',
    refresh: async () => {
      throw new HubSdkError('auth_failed', 'Refresh token invalid', 401);
    },
  });
  clock.now = exp * 1000 + 1000;
  await assert.rejects(sdk.writeSave!({ level: 4 }), (e: unknown) => e instanceof HubSdkError && e.code === 'session_closed');
  assert.equal(sdk.getSession!(), null);
  await assert.rejects(sdk.writeSave!({ level: 4 }), (e: unknown) => e instanceof HubSdkError && e.code === 'session_closed', 'a later save does not report success');
  await assert.rejects(sdk.loadSave!(), (e: unknown) => e instanceof HubSdkError && e.code === 'session_closed');
}

/** HUB-001: a page-exit keepalive save cannot wait for a refresh, so the token is refreshed ahead, 10 minutes before expiry. */
async function refreshAhead(): Promise<void> {
  const clock = { now: NOW };
  const exp = Math.floor(NOW / 1000) + 600 + 1; // 10 min + 1 s left at init, so the renewal timer fires soon
  clock.now = exp * 1000 - 600_000 - 30;
  const { sdk, refreshes, token } = await signedIn({ clock, expSeconds: exp, sid: 'sid-ahead' });
  assert.equal(refreshes.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(refreshes.length, 1, 'refreshed without any RPC');
  assert.equal(sdk.getSession!()?.token, token());
  sdk.exit();
}

/** SRV-006: writeSave sends `ifVersion` only when asked, and a refusal keeps the server's copy on `details`. */
async function saveVersions(): Promise<void> {
  const clock = { now: NOW };
  const exp = Math.floor(NOW / 1000) + 7200;
  const { sdk, calls } = await signedIn({
    clock,
    expSeconds: exp,
    sid: 'sid-cas',
    answer: (call) => {
      if (call.id === 'save.put' && call.body.ifVersion === 'old') {
        return new HubSdkError('save_conflict', 'changed', undefined, undefined, undefined, undefined, { data: { level: 9 }, updatedAt: 8, version: 'v9' });
      }
      return undefined;
    },
  });
  await sdk.writeSave!({ level: 1 });
  assert.deepEqual(calls.at(-1)!.body, { data: { level: 1 } }, 'no ifVersion: the same body as 0.12.0');
  await sdk.writeSave!({ level: 1 }, { ifVersion: '' });
  assert.deepEqual(calls.at(-1)!.body, { data: { level: 1 }, ifVersion: '' });
  await assert.rejects(sdk.writeSave!({ level: 1 }, { ifVersion: 'old', keepalive: true }), (e: unknown) => {
    assert.ok(e instanceof HubSdkError);
    assert.equal(e.code, 'save_conflict');
    assert.deepEqual(e.details, { data: { level: 9 }, updatedAt: 8, version: 'v9' });
    return true;
  });
  assert.equal(calls.at(-1)!.opts?.keepalive, true);
}

/** HUB-022: realtime REST reads ask for a token per request instead of reusing the connect-time one. */
async function realtimeRestToken(): Promise<void> {
  class Socket {
    readyState = 0;
    onopen: ((e: unknown) => void) | null = null;
    onclose: ((e: { code: number; reason: string }) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    static last: Socket | null = null;
    constructor(readonly url: string) {
      Socket.last = this;
    }
    send(): void {}
    close(): void {
      this.readyState = 3;
    }
  }
  let n = 0;
  const auth: string[] = [];
  const rt = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => jwt('u1', null, 2_000_000_000 + ++n),
    WebSocketImpl: Socket as unknown as new (url: string) => WebSocket,
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      auth.push(String((init?.headers as Record<string, string>).Authorization));
      return new Response(JSON.stringify({ matches: [] }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  const connecting = rt.connect();
  await tick();
  Socket.last!.readyState = 1;
  Socket.last!.onopen?.({});
  await connecting;
  await rt.listMatches();
  await rt.listMatches();
  assert.equal(new Set(auth).size, 2, 'each read used the token getToken returned for it');
  assert.ok(!auth.includes(`Bearer ${jwt('u1', null, 2_000_000_001)}`), 'the connect-time token was not reused');
  rt.disconnect();
}

/** HUB-003: two players (or two games) on one origin with the same idempotency key keep separate outbox rows. */
async function outboxScoped(): Promise<void> {
  const clock = { now: NOW };
  const exp = Math.floor(NOW / 1000) + 7200;
  let aOnline = false;
  const a = await signedIn({
    user: 'user-a',
    clock,
    expSeconds: exp,
    sid: 'sid-a',
    answer: (call) => (call.id === 'tickets.earn' ? (aOnline ? { balance: 100, capped: false } : new HubSdkError('rpc_failed', 'offline', 503)) : undefined),
  });
  await assert.rejects(a.sdk.earnTickets(5, 'level_end', 'shared-key'));
  const b = await signedIn({
    user: 'user-b',
    clock,
    expSeconds: exp,
    sid: 'sid-b',
    answer: (call) => (call.id === 'tickets.earn' ? { balance: 7, capped: false } : undefined),
  });
  assert.deepEqual(await b.sdk.earnTickets(2, 'level_end', 'shared-key'), { balance: 7, capped: false }, "B gets its own answer, not A's");
  // B's init may still try A's queued row on A's own token; it is never sent on B's.
  const sentByB = b.calls.filter((c) => c.id === 'tickets.earn' && c.opts?.token === b.token());
  assert.equal(sentByB.length, 1, "B's earn went out once, on B's token");
  assert.equal(sentByB[0]!.body.amount, 2);

  // Same player, another game, same key: its own row too.
  const other = await signedIn({
    user: 'user-a',
    game: 'hpos10i',
    clock,
    expSeconds: exp,
    sid: 'sid-a2',
    answer: (call) => (call.id === 'tickets.earn' ? { balance: 9, capped: false } : undefined),
  });
  assert.deepEqual(await other.sdk.earnTickets(4, 'act_clear', 'shared-key'), { balance: 9, capped: false });
  assert.equal(other.calls.filter((c) => c.id === 'tickets.earn').at(-1)!.body.amount, 4);

  // A's row is still queued for A and goes out on A's next init.
  aOnline = true;
  a.calls.length = 0;
  await a.sdk.init('nobu');
  const resent = a.calls.filter((c) => c.id === 'tickets.earn');
  assert.equal(resent.length, 1);
  assert.equal(resent[0]!.body.amount, 5);
  assert.equal(resent[0]!.body.key, 'shared-key', 'the idempotency key on the wire is unchanged');
}

/** HUB-008: `maintenance` is retryable, so the outbox keeps the row and the next init sends it. */
async function maintenanceStaysQueued(): Promise<void> {
  const clock = { now: NOW };
  const exp = Math.floor(NOW / 1000) + 7200;
  let maintenance = true;
  const { sdk, calls } = await signedIn({
    clock,
    expSeconds: exp,
    sid: 'sid-maint',
    answer: (call) => (call.id === 'tickets.earn' ? (maintenance ? new HubSdkError('maintenance', 'Back soon') : { balance: 1, capped: false }) : undefined),
  });
  await assert.rejects(sdk.earnTickets(1, 'level_end', 'maint-1'), (e: unknown) => e instanceof HubSdkError && e.code === 'maintenance');
  maintenance = false;
  calls.length = 0;
  await sdk.init('nobu');
  assert.deepEqual(
    calls.filter((c) => c.id === 'tickets.earn').map((c) => c.body.key),
    ['maint-1'],
    'the queued row was kept and drained',
  );
}

/** HUB-003: rows a 0.12.0 SDK left in the old `hub-outbox` database are still delivered, under their own key. */
async function legacyOutboxMigrates(): Promise<void> {
  const factory = new IDBFactory();
  const globals = globalThis as { indexedDB?: unknown };
  globals.indexedDB = factory;
  resetOutboxHandle();
  try {
    const clock = { now: NOW };
    const exp = Math.floor(NOW / 1000) + 7200;
    // What a 0.12.0 SDK stored: keyPath "key", no owner fields.
    const legacyToken = jwt('user-l', { sid: 'sid-old', ranked: '0', scope: 'game', game: 'nobu' }, exp);
    await new Promise<void>((resolve, reject) => {
      const open = factory.open(HUB_OUTBOX_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('writes', { keyPath: 'key' });
      open.onsuccess = () => {
        const tx = open.result.transaction('writes', 'readwrite');
        tx.objectStore('writes').put({ rpc: 'tickets.earn', body: { amount: 6, reason: 'level_end' }, key: 'legacy-1', token: legacyToken, gameId: 'nobu' });
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
    const { sdk, calls, token } = await signedIn({ user: 'user-l', clock, expSeconds: exp, sid: 'sid-new' });
    const sent = calls.filter((c) => c.id === 'tickets.earn');
    assert.equal(sent.length, 1, 'the legacy row was drained');
    assert.equal(sent[0]!.body.key, 'legacy-1');
    assert.equal(sent[0]!.opts?.token, token(), "moved onto the same player's live session");
    calls.length = 0;
    await sdk.init('nobu');
    assert.equal(calls.filter((c) => c.id === 'tickets.earn').length, 0, 'delivered once, then gone');
    void (sdk as HubSdk);
  } finally {
    resetOutboxHandle();
    delete globals.indexedDB;
  }
}

await refreshBeforeExpiry();
await refreshOn401();
await refreshRefused();
await refreshAhead();
await saveVersions();
await realtimeRestToken();
await outboxScoped();
await maintenanceStaysQueued();
await legacyOutboxMigrates();
console.log('hub-sdk 0.13.0 tests ok');
