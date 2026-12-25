import assert from 'node:assert/strict';
import {
  HubSdkError,
  createHubSdk,
  createRealtime,
  errorCodeFromMessage,
  memoryKeyValue,
  realtimeFromSdk,
  type MatchCloseReason,
  type MatchData,
  type MatchmakerMatched,
  type RealtimeState,
} from '../src/index';
import { base64ToBytes, bytesToBase64, utf8Decode, utf8Encode } from '../src/realtime/protocol';

type Sent = Record<string, unknown> & { cid?: string };

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  url: string;
  sent: Sent[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Sent);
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
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: 'gone' });
  }
  last(key: string): Sent | undefined {
    return [...this.sent].reverse().find((e) => key in e);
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
    /** Runs the earliest timer (by delay). */
    runNext(): number {
      queue.sort((a, b) => a.ms - b.ms);
      const next = queue.shift();
      if (!next) throw new Error('no timer');
      next.fn();
      return next.ms;
    },
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function jwt(uid: string, usn: string): string {
  return `e30.${Buffer.from(JSON.stringify({ uid, usn })).toString('base64url')}.sig`;
}

async function protocolBasics(): Promise<void> {
  const text = 'héllo ✓ 🐕';
  assert.equal(utf8Decode(base64ToBytes(bytesToBase64(utf8Encode(text)))), text);
  assert.equal(errorCodeFromMessage('Error: room_not_allowed at rtBeforeChannelJoin (index.js:37:199(22))', 'x'), 'room_not_allowed');
  assert.equal(errorCodeFromMessage('chat_muted', 'x'), 'chat_muted');
  assert.equal(errorCodeFromMessage('Some Words', 'x'), 'x');
  assert.equal(errorCodeFromMessage(undefined, 'x'), 'x');
}

async function connectAndMatch(): Promise<void> {
  FakeSocket.all = [];
  const t = fakeTimers();
  const tokens: string[] = [];
  const states: RealtimeState[] = [];
  const rt = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => {
      const tok = jwt('u1', 'alice');
      tokens.push(tok);
      return tok;
    },
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    timers: t.timers,
    requestTimeoutMs: 1000,
    reconnect: { baseDelayMs: 100, maxDelayMs: 1000 },
  });
  rt.onState((s) => states.push(s));
  const connecting = rt.connect();
  await tick();
  const ws = FakeSocket.all[0]!;
  assert.match(ws.url, /^wss:\/\/hub\.test\/ws\?lang=en&status=false&token=/);
  ws.open();
  await connecting;
  assert.equal(rt.state, 'open');
  assert.equal(rt.self?.userId, 'u1');
  assert.equal(rt.self?.username, 'alice');

  // cid correlation: two in flight, answered out of order.
  const a = rt.joinMatch({ matchId: 'm1.node' }, { k: 'v' });
  await tick();
  const joinEnv = ws.last('match_join')!;
  assert.deepEqual(joinEnv.match_join, { match_id: 'm1.node', metadata: { k: 'v' } });
  const rpc = rt.rpc<{ ok: boolean }>('hub.ping', { a: 1 });
  await tick();
  const rpcEnv = ws.last('rpc')!;
  assert.deepEqual(rpcEnv.rpc, { id: 'hub.ping', payload: '{"a":1}' });
  ws.serverSend({ cid: rpcEnv.cid, rpc: { id: 'hub.ping', payload: '{"ok":true}' } });
  assert.deepEqual(await rpc, { ok: true });
  ws.serverSend({
    cid: joinEnv.cid,
    match: {
      match_id: 'm1.node',
      authoritative: true,
      label: '{"kind":"hub"}',
      size: 2,
      presences: [{ user_id: 'u2', session_id: 's2', username: 'bob' }, { user_id: 'u1', session_id: 's1', username: 'alice' }],
      self: { user_id: 'u1', session_id: 's1', username: 'alice' },
    },
  });
  const match = await a;
  assert.equal(match.label, '{"kind":"hub"}');
  assert.deepEqual(match.presences.map((p) => p.userId), ['u2']);
  assert.equal(rt.self?.sessionId, 's1');

  // send(): synchronous enqueue with each encoding.
  const before = ws.sent.length;
  const ret = match.send(1, { x: 1 });
  assert.equal(ret, true, '0.12.0: send reports that the message went out');
  match.send(2, 'hé');
  match.send(3, new Uint8Array([1, 2, 255]), { to: [match.presences[0]!], reliable: false });
  match.send(4);
  assert.equal(ws.sent.length, before + 4, 'send writes to the socket synchronously');
  const [s1, s2, s3, s4] = ws.sent.slice(before).map((e) => e.match_data_send as Record<string, unknown>);
  assert.equal(s1!.op_code, '1');
  assert.equal(utf8Decode(base64ToBytes(String(s1!.data))), '{"x":1}');
  assert.equal(utf8Decode(base64ToBytes(String(s2!.data))), 'hé');
  assert.deepEqual([...base64ToBytes(String(s3!.data))], [1, 2, 255]);
  assert.deepEqual(s3!.presences, [{ user_id: 'u2', session_id: 's2', username: 'bob' }]);
  assert.equal(s3!.reliable, false);
  assert.equal(s4!.data, '');

  const got: MatchData[] = [];
  match.onMessage((m) => got.push(m));
  ws.serverSend({ match_data: { match_id: 'm1.node', op_code: '7', data: bytesToBase64(utf8Encode('{"p":[1]}')), reliable: true } });
  ws.serverSend({ match_data: { match_id: 'm1.node', presence: { user_id: 'u2', session_id: 's2', username: 'bob' }, op_code: '8', data: '' } });
  assert.equal(got[0]!.opCode, 7);
  assert.equal(got[0]!.sender, null);
  assert.deepEqual(got[0]!.json(), { p: [1] });
  assert.equal(got[1]!.sender?.username, 'bob');

  const presenceEvents: number[] = [];
  match.onPresence((e) => presenceEvents.push(e.joins.length - e.leaves.length));
  ws.serverSend({ match_presence_event: { match_id: 'm1.node', joins: [{ user_id: 'u3', session_id: 's3', username: 'cy' }] } });
  ws.serverSend({ match_presence_event: { match_id: 'm1.node', leaves: [{ user_id: 'u2', session_id: 's2', username: 'bob' }] } });
  assert.deepEqual(presenceEvents, [1, -1]);
  assert.deepEqual(match.presences.map((p) => p.userId), ['u3']);

  // Timeout: an unanswered request rejects with rt_timeout.
  const slow = rt.rpc('hub.slow');
  await tick();
  const timeoutMs = t.runNext();
  assert.equal(timeoutMs, 1000);
  await assert.rejects(slow, (e: unknown) => e instanceof HubSdkError && e.code === 'rt_timeout');

  // Error envelopes map to HubSdkError codes.
  const bad = rt.joinChat({ room: 'nope' });
  await tick();
  ws.serverSend({ cid: ws.last('channel_join')!.cid, error: { code: 0, message: 'Error: room_not_allowed at rtBeforeChannelJoin (index.js:37:199(22))' } });
  await assert.rejects(bad, (e: unknown) => e instanceof HubSdkError && e.code === 'room_not_allowed');
  const full = rt.joinMatch({ matchId: 'm2.node' });
  await tick();
  ws.serverSend({ cid: ws.last('match_join')!.cid, error: { code: 5, message: 'full' } });
  await assert.rejects(full, (e: unknown) => e instanceof HubSdkError && e.code === 'match_rejected:full');
  const missing = rt.joinMatch({ matchId: 'm3.node' });
  await tick();
  ws.serverSend({ cid: ws.last('match_join')!.cid, error: { code: 4, message: 'Match not found' } });
  await assert.rejects(missing, (e: unknown) => e instanceof HubSdkError && e.code === 'match_not_found');
  const rpcErr = rt.rpc('hub.join');
  await tick();
  ws.serverSend({ cid: ws.last('rpc')!.cid, rpc: { id: 'hub.join', payload: '{"error":"wrong_scope","message":"wrong_scope"}' } });
  await assert.rejects(rpcErr, (e: unknown) => e instanceof HubSdkError && e.code === 'wrong_scope' && e.status === undefined);
  // 0.15.0: the hub's answer for a server failure reads as the HTTP 500 it replaces (SRV-017).
  const rpcFailed = rt.rpc('hub.join');
  await tick();
  ws.serverSend({ cid: ws.last('rpc')!.cid, rpc: { id: 'hub.join', payload: '{"error":"rpc_failed","message":"internal","status":500}' } });
  await assert.rejects(rpcFailed, (e: unknown) => e instanceof HubSdkError && e.code === 'rpc_failed' && e.status === 500 && e.retryable);
  const loose: string[] = [];
  rt.onError((e) => loose.push(e.code));
  ws.serverSend({ error: { code: 3, message: 'Error: chat_muted at x' } });
  assert.deepEqual(loose, ['chat_muted']);

  // Matchmaker.
  const matched: MatchmakerMatched[] = [];
  rt.onMatchmakerMatched((m) => matched.push(m));
  const add = rt.addMatchmaker({ query: '+properties.game:sproto', minCount: 2, maxCount: 2, stringProperties: { game: 'sproto' } });
  await tick();
  const mmEnv = ws.last('matchmaker_add')!;
  assert.deepEqual(mmEnv.matchmaker_add, { query: '+properties.game:sproto', min_count: 2, max_count: 2, string_properties: { game: 'sproto' }, numeric_properties: {} });
  ws.serverSend({ cid: mmEnv.cid, matchmaker_ticket: { ticket: 'T1' } });
  const { ticket } = await add;
  assert.equal(ticket, 'T1');

  // Reconnect: drop the socket with a pending request and live match/channel/ticket.
  const chat = rt.joinChat({ room: 'hub.1' });
  await tick();
  ws.serverSend({ cid: ws.last('channel_join')!.cid, channel: { id: '2...hub.1', presences: [], self: { user_id: 'u1', session_id: 's1', username: 'alice' } } });
  const channel = await chat;
  assert.equal(channel.id, '2...hub.1');
  const rejoined: number[] = [];
  const closes: MatchCloseReason[] = [];
  match.onRejoin(() => rejoined.push(1));
  match.onClose((r) => closes.push(r));
  const inflight = rt.rpc('hub.inflight');
  await tick();
  const tokenCount = tokens.length;
  ws.drop();
  await assert.rejects(inflight, (e: unknown) => e instanceof HubSdkError && e.code === 'rt_disconnected');
  assert.equal(rt.state, 'reconnecting');
  const backoff = t.runNext();
  assert.ok(backoff >= 0 && backoff <= 100, `first backoff ${backoff} within base`);
  await tick();
  assert.equal(tokens.length, tokenCount + 1, 'getToken is called again before reconnecting');
  const ws2 = FakeSocket.all[1]!;
  ws2.open();
  await tick();
  // 0.12.0: 'open' waits for the re-joins; the match reads 'reconnecting' meanwhile.
  assert.equal(rt.state, 'reconnecting');
  assert.equal(match.state, 'reconnecting');
  const rejoin = ws2.last('match_join')!;
  assert.deepEqual(rejoin.match_join, { match_id: 'm1.node', metadata: { k: 'v' } });
  ws2.serverSend({ match_presence_event: { match_id: 'm1.node', joins: [{ user_id: 'u7', session_id: 'u7', username: 'u7' }] } });
  ws2.serverSend({ cid: rejoin.cid, match: { match_id: 'm1.node', presences: [], self: { user_id: 'u1', session_id: 's9', username: 'alice' } } });
  ws2.serverSend({ match_presence_event: { match_id: 'm1.node', joins: [{ user_id: 'u8', session_id: 'u8', username: 'u8' }] } });
  await tick();
  assert.deepEqual(rejoined, [1]);
  assert.equal(match.self.sessionId, 's9');
  assert.deepEqual(match.presences.map((one) => one.userId), ['u7', 'u8'], 'who came around the reply to the re-join is there');
  const chatRejoin = ws2.last('channel_join')!;
  assert.deepEqual(chatRejoin.channel_join, { target: 'hub.1', type: 1, persistence: true, hidden: false });
  ws2.serverSend({ cid: chatRejoin.cid, channel: { id: '2...hub.1', presences: [] } });
  await tick();
  const mmRe = ws2.last('matchmaker_add')!;
  ws2.serverSend({ cid: mmRe.cid, matchmaker_ticket: { ticket: 'T2' } });
  await tick();
  assert.equal(rt.state, 'open', 'open once matches, channels and tickets are restored');
  assert.equal(match.state, 'open');
  ws2.serverSend({ matchmaker_matched: { ticket: 'T2', match_id: 'arena.node', users: [], self: { presence: { user_id: 'u1' } } } });
  assert.equal(matched[0]!.ticket, 'T1', 'matched maps the re-added ticket back to the original');
  assert.equal(matched[0]!.matchId, 'arena.node');
  assert.equal(matched[0]!.token, null);

  // A second drop where the rejoin fails closes the handle with rejoin_failed.
  const add2 = rt.addMatchmaker({ query: '*', minCount: 2, maxCount: 2 });
  await tick();
  ws2.serverSend({ cid: ws2.last('matchmaker_add')!.cid, matchmaker_ticket: { ticket: 'T3' } });
  await add2;
  ws2.drop();
  const second = t.runNext();
  assert.ok(second <= 200, `second backoff ${second} within base*2`);
  await tick();
  const ws3 = FakeSocket.all[2]!;
  ws3.open();
  await tick();
  ws3.serverSend({ cid: ws3.last('match_join')!.cid, error: { code: 4, message: 'Match not found' } });
  await tick();
  assert.deepEqual(closes, ['rejoin_failed']);
  await tick();
  ws3.serverSend({ cid: ws3.last('channel_join')!.cid, channel: { id: '2...hub.1', presences: [] } });
  await tick();
  ws3.serverSend({ cid: ws3.last('matchmaker_add')!.cid, matchmaker_ticket: { ticket: 'T4' } });
  await tick();
  const removing = rt.removeMatchmaker('T3');
  await tick();
  const rm = ws3.last('matchmaker_remove')!;
  assert.deepEqual(rm.matchmaker_remove, { ticket: 'T4' }, 'removeMatchmaker(original) removes the current server ticket');
  ws3.serverSend({ cid: rm.cid });
  await removing;

  // disconnect() closes for good: no reconnect timer.
  rt.disconnect();
  assert.equal(rt.state, 'closed');
  assert.equal(t.queue.length, 0);
  assert.ok(states.includes('reconnecting'));
  await tick();
  assert.equal(FakeSocket.all.length, 3, 'no new socket after disconnect()');
}

async function chatHistory(): Promise<void> {
  FakeSocket.all = [];
  const pages: string[] = [];
  const rt = createRealtime({
    serverUrl: 'http://hub.test',
    getToken: () => jwt('u1', 'alice'),
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      pages.push(String(url));
      assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${jwt('u1', 'alice')}`);
      const cursor = new URL(String(url)).searchParams.get('cursor');
      const msg = (id: string) => ({ channel_id: '2...hub.1', message_id: id, sender_id: 'u2', username: 'bob', content: '{"text":"hi","color":"red"}', create_time: '2026-11-04T10:00:00Z', persistent: true });
      return new Response(JSON.stringify(cursor ? { messages: [msg('m1')] } : { messages: [msg('m3'), msg('m2')], next_cursor: 'c1' }));
    }) as typeof fetch,
  });
  const p = rt.connect();
  await tick();
  FakeSocket.all[0]!.open();
  await p;
  const join = rt.joinChat({ room: 'hub.1' });
  await tick();
  const ws = FakeSocket.all[0]!;
  ws.serverSend({ cid: ws.last('channel_join')!.cid, channel: { id: '2...hub.1', presences: [{ user_id: 'u2', session_id: 's2', username: 'bob' }] } });
  const channel = await join;
  assert.equal(channel.presences.length, 1);
  const first = await channel.history({ limit: 2 });
  assert.match(pages[0]!, /^http:\/\/hub\.test\/v2\/channel\/2\.\.\.hub\.1\?limit=2&forward=false$/);
  assert.deepEqual(first.messages.map((m) => m.messageId), ['m3', 'm2']);
  assert.equal(first.messages[0]!.content.color, 'red');
  assert.equal(first.messages[0]!.createdAt, Date.parse('2026-11-04T10:00:00Z'));
  assert.equal(first.cursor, 'c1');
  const second = await channel.history({ limit: 2, cursor: first.cursor });
  assert.equal(second.cursor, null);
  const sending = channel.send({ text: 'yo', color: 'cyan' });
  await tick();
  const send = ws.last('channel_message_send')!;
  assert.deepEqual(send.channel_message_send, { channel_id: '2...hub.1', content: '{"text":"yo","color":"cyan"}' });
  ws.serverSend({ cid: send.cid, channel_message_ack: { channel_id: '2...hub.1', message_id: 'm4' } });
  assert.deepEqual(await sending, { messageId: 'm4' });
  const seen: string[] = [];
  channel.onMessage((m) => seen.push(m.content.text));
  ws.serverSend({ channel_message: { channel_id: '2...hub.1', message_id: 'm4', sender_id: 'u1', username: 'alice', content: '{"text":"yo"}' } });
  assert.deepEqual(seen, ['yo']);
  rt.disconnect();
}

/** Nakama may send a match's first messages (from matchJoin) before the join reply. */
async function earlyMatchData(): Promise<void> {
  FakeSocket.all = [];
  const rt = createRealtime({ serverUrl: 'http://hub.test', getToken: () => jwt('u1', 'a'), WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket });
  const p = rt.connect();
  await tick();
  const ws = FakeSocket.all[0]!;
  ws.open();
  await p;
  const joining = rt.joinMatch({ matchId: 'm9.node' });
  await tick();
  ws.serverSend({ match_data: { match_id: 'm9.node', op_code: '2', data: bytesToBase64(utf8Encode('{"snap":1}')) } });
  ws.serverSend({ cid: ws.last('match_join')!.cid, match: { match_id: 'm9.node', presences: [], self: { user_id: 'u1', session_id: 's1' } } });
  const match = await joining;
  await tick();
  const got: unknown[] = [];
  match.onMessage((m) => got.push(m.json()));
  assert.deepEqual(got, [{ snap: 1 }]);
  rt.disconnect();
}

/** Presence events around a join: before its reply, and right behind it, while joinMatch has not run on yet. */
async function earlyPresence(): Promise<void> {
  FakeSocket.all = [];
  const rt = createRealtime({ serverUrl: 'http://hub.test', getToken: () => jwt('u1', 'a'), WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket });
  const p = rt.connect();
  await tick();
  const ws = FakeSocket.all[0]!;
  ws.open();
  await p;
  const who = (n: number) => ({ user_id: `u${n}`, session_id: `s${n}`, username: `p${n}` });
  const event = (joins: number[], leaves: number[] = []) => ws.serverSend({ match_presence_event: { match_id: 'm9.node', joins: joins.map(who), leaves: leaves.map(who) } });
  const joining = rt.joinMatch({ matchId: 'm9.node' });
  await tick();
  event([2]);
  // No await from here on: a socket can hand over several messages before any promise goes on.
  ws.serverSend({ cid: ws.last('match_join')!.cid, match: { match_id: 'm9.node', presences: [who(1), who(3)], self: who(1) } });
  event([1, 4]);
  event([5], [3]);
  ws.serverSend({ match_data: { match_id: 'm9.node', op_code: '2', data: bytesToBase64(utf8Encode('{"snap":1}')) } });
  const match = await joining;
  assert.deepEqual(match.presences.map((one) => one.userId).sort(), ['u2', 'u4', 'u5']);
  const got: unknown[] = [];
  match.onMessage((m) => got.push(m.json()));
  assert.deepEqual(got, [{ snap: 1 }]);
  // The match is over, or the server has removed the page, before joinMatch has run on: no handle that looks open.
  for (const last of [{ match_ended: { match_id: 'm8.node' } }, { match_presence_event: { match_id: 'm8.node', leaves: [who(1)] } }]) {
    const over = rt.joinMatch({ matchId: 'm8.node' });
    await tick();
    ws.serverSend({ cid: ws.last('match_join')!.cid, match: { match_id: 'm8.node', presences: [], self: who(1) } });
    ws.serverSend(last);
    await assert.rejects(over, (error: { code?: string }) => error.code === 'match_ended');
  }
  rt.disconnect();
}

async function noReconnectWhenDisabled(): Promise<void> {
  FakeSocket.all = [];
  const t = fakeTimers();
  const rt = createRealtime({
    serverUrl: 'http://hub.test',
    getToken: () => jwt('u1', 'a'),
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    timers: t.timers,
    reconnect: false,
  });
  const p = rt.connect();
  await tick();
  FakeSocket.all[0]!.open();
  await p;
  FakeSocket.all[0]!.drop();
  assert.equal(rt.state, 'closed');
  assert.equal(t.queue.length, 0);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A realtime client whose getToken() calls each wait for a test-controlled answer. */
function deferredTokenClient(reconnect: false | { baseDelayMs: number; maxDelayMs: number } = false) {
  FakeSocket.all = [];
  const t = fakeTimers();
  const asks: ReturnType<typeof deferred<string>>[] = [];
  const states: RealtimeState[] = [];
  const rt = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => {
      const d = deferred<string>();
      asks.push(d);
      return d.promise;
    },
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    timers: t.timers,
    reconnect,
  });
  rt.onState((s) => states.push(s));
  return { rt, t, asks, states };
}

// HUB-W-1-07a: disconnect() while connect() waits for getToken() must not leave a zombie socket.
async function disconnectDuringGetToken(): Promise<void> {
  const { rt, asks, states } = deferredTokenClient();
  const connecting = rt.connect();
  const settled = connecting.then(() => 'resolved', (e: unknown) => e);
  await tick();
  assert.equal(asks.length, 1);
  rt.disconnect();
  assert.equal(rt.state, 'closed');
  asks[0]!.resolve(jwt('u1', 'a'));
  const outcome = await settled;
  assert.ok(outcome instanceof HubSdkError && outcome.code === 'rt_closed', `connect rejects rt_closed, got ${String(outcome)}`);
  await tick();
  assert.equal(FakeSocket.all.length, 0, 'disconnect_during_get_token_creates_no_socket');
  assert.equal(rt.state, 'closed', 'disconnect_during_get_token_stays_closed');
  assert.ok(!states.includes('open'), 'no open after disconnect');
  assert.equal(rt.self, null);
}

// A connect() after that disconnect() starts fresh: the stale attempt neither wins nor clobbers it.
async function reconnectAfterAbortedConnect(): Promise<void> {
  const { rt, asks } = deferredTokenClient();
  const first = rt.connect();
  const firstOutcome = first.then(() => 'resolved', (e: unknown) => e);
  await tick();
  rt.disconnect();
  const second = rt.connect();
  assert.notEqual(second, first, 'connect after disconnect is a new attempt');
  await tick();
  assert.equal(asks.length, 2);
  asks[1]!.resolve(jwt('u2', 'b'));
  await tick();
  assert.equal(FakeSocket.all.length, 1);
  FakeSocket.all[0]!.open();
  await second;
  assert.equal(rt.state, 'open');
  // The stale token answer arrives late: no second socket, the live one stays open.
  asks[0]!.resolve(jwt('u1', 'a'));
  const outcome = await firstOutcome;
  assert.ok(outcome instanceof HubSdkError && outcome.code === 'rt_closed');
  await tick();
  assert.equal(FakeSocket.all.length, 1, 'stale getToken creates no socket');
  assert.equal(rt.state, 'open', 'stale attempt does not close the live connection');
  assert.equal(rt.self?.userId, 'u2');
  rt.disconnect();
}

// The reconnect timer path: disconnect() while the retry waits for getToken().
async function disconnectDuringReconnectGetToken(): Promise<void> {
  const { rt, t, asks, states } = deferredTokenClient({ baseDelayMs: 100, maxDelayMs: 1000 });
  const p = rt.connect();
  await tick();
  asks[0]!.resolve(jwt('u1', 'a'));
  await tick();
  FakeSocket.all[0]!.open();
  await p;
  FakeSocket.all[0]!.drop();
  assert.equal(rt.state, 'reconnecting');
  t.runNext();
  await tick();
  assert.equal(asks.length, 2, 'the retry asks for a token');
  rt.disconnect();
  asks[1]!.resolve(jwt('u1', 'a'));
  await tick();
  await tick();
  assert.equal(FakeSocket.all.length, 1, 'reconnect_after_disconnect_creates_no_socket');
  assert.equal(rt.state, 'closed');
  assert.equal(states.filter((s) => s === 'open').length, 1, 'open fired only for the first connection');
  assert.equal(t.queue.length, 0, 'no further retry is scheduled');
}

// disconnect() while the socket is still opening: a late onopen must not mark it open.
async function disconnectWhileSocketOpening(): Promise<void> {
  const { rt, asks, states } = deferredTokenClient();
  const p = rt.connect();
  const outcome = p.then(() => 'resolved', (e: unknown) => e);
  await tick();
  asks[0]!.resolve(jwt('u1', 'a'));
  await tick();
  const ws = FakeSocket.all[0]!;
  // A socket whose close() does not report back synchronously, as in a browser.
  ws.close = function close() {
    this.readyState = 2;
  };
  rt.disconnect();
  ws.open();
  const result = await outcome;
  assert.ok(result instanceof HubSdkError && result.code === 'rt_closed');
  assert.equal(rt.state, 'closed');
  assert.ok(!states.includes('open'), 'late onopen does not emit open');
  assert.equal(ws.readyState, 2, 'the opening socket was closed');
}

// Review: a getToken() that never answers must not leave connect() pending after disconnect().
async function disconnectWhileGetTokenHangs(): Promise<void> {
  const { rt, asks } = deferredTokenClient();
  const settled = rt.connect().then(() => 'resolved', (e: unknown) => e);
  await tick();
  assert.equal(asks.length, 1);
  rt.disconnect();
  const outcome = await Promise.race([settled, new Promise((resolve) => setTimeout(() => resolve('pending'), 50))]);
  assert.ok(outcome instanceof HubSdkError && outcome.code === 'rt_closed', `hung_get_token_connect_rejects_on_disconnect, got ${String(outcome)}`);
  assert.equal(rt.state, 'closed');
  assert.equal(FakeSocket.all.length, 0);
}

// Review: a state listener that calls connect() on 'connecting' joins the same attempt.
async function reentrantConnectFromListener(): Promise<void> {
  const { rt, asks } = deferredTokenClient();
  const inner: Promise<void>[] = [];
  rt.onState((s) => {
    if (s === 'connecting') inner.push(rt.connect());
  });
  const outer = rt.connect();
  assert.equal(inner.length, 1);
  assert.equal(inner[0], outer, 'reentrant_connect_returns_the_same_attempt');
  await tick();
  assert.equal(asks.length, 1, 'one attempt asks for one token');
  asks[0]!.resolve(jwt('u1', 'a'));
  await tick();
  assert.equal(FakeSocket.all.length, 1);
  FakeSocket.all[0]!.open();
  await outer;
  await inner[0];
  assert.equal(rt.state, 'open');
  rt.disconnect();
}

// HUB-46: a connection that dies without a close is noticed by an unanswered ping, then reconnected.
async function heartbeat(): Promise<void> {
  FakeSocket.all = [];
  const t = fakeTimers();
  const rt = createRealtime({
    serverUrl: 'https://hub.test',
    getToken: () => jwt('u1', 'a'),
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
    timers: t.timers,
    requestTimeoutMs: 500,
    reconnect: { baseDelayMs: 100, maxDelayMs: 100 },
    heartbeat: { intervalMs: 2000 },
  });
  const connecting = rt.connect();
  await tick();
  const ws = FakeSocket.all[0]!;
  ws.open();
  await connecting;
  const pings = () => ws.sent.filter((e) => 'ping' in e).length;

  ws.serverSend({ notifications: { notifications: [] } });
  assert.equal(t.runNext(), 2000);
  assert.equal(pings(), 0, 'a busy socket is not pinged');
  assert.equal(t.runNext(), 2000);
  assert.deepEqual(ws.last('ping'), { cid: 'hb', ping: {} });
  ws.serverSend({ cid: 'hb', pong: {} });
  assert.equal(t.runNext(), 500);
  assert.equal(rt.state, 'open', 'answered');

  assert.equal(t.runNext(), 2000);
  assert.equal(pings(), 2);
  assert.equal(t.runNext(), 500);
  assert.equal(rt.state, 'open', 'one last moment for messages that already arrived');
  assert.equal(t.runNext(), 1000);
  assert.equal(rt.state, 'reconnecting');
  assert.equal(ws.readyState, 3, 'the dead socket was closed');
  t.runNext();
  await tick();
  FakeSocket.all[1]!.open();
  await tick();
  assert.equal(rt.state, 'open');
  rt.disconnect();
  assert.equal(t.queue.length, 0, 'no timer is left');
}

/** A clock for the timers and for `now`, and a server that can be reached or not. Its sockets answer by themselves. */
function world() {
  let time = 0;
  let id = 0;
  const queue: { id: number; at: number; fn: () => void }[] = [];
  const timers = {
    setTimeout: ((fn: () => void, ms = 0) => {
      id += 1;
      queue.push({ id, at: time + ms, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout,
    clearTimeout: ((handle: unknown) => {
      const i = queue.findIndex((t) => t.id === handle);
      if (i >= 0) queue.splice(i, 1);
    }) as unknown as typeof clearTimeout,
  };
  /** 'up' answers in 50 ms, 'down' refuses in 5 ms, 'silent' never answers. */
  const net = { state: 'up' as 'up' | 'down' | 'silent' };
  const live = new Set<FakeSocket>();
  /** When each socket was asked for. */
  const tries: number[] = [];
  class NetSocket extends FakeSocket {
    constructor(url: string) {
      super(url);
      tries.push(time);
      const { state } = net;
      if (state === 'silent') return;
      timers.setTimeout(() => {
        if (this.readyState !== 0) return;
        if (state === 'down') return this.drop();
        live.add(this);
        this.open();
      }, state === 'up' ? 50 : 5);
    }
    override send(data: string): void {
      super.send(data);
      const { cid, match_join: join } = this.sent.at(-1) as Sent & { match_join?: { match_id: string } };
      if (join) timers.setTimeout(() => this.serverSend({ cid, match: { match_id: join.match_id, presences: [], self: { user_id: 'u1', session_id: 's', username: 'a' } } }), 50);
    }
  }
  return {
    net,
    tries,
    queue,
    now: () => time,
    cut(state: 'down' | 'silent') {
      net.state = state;
      for (const ws of live) ws.drop();
      live.clear();
    },
    async until(end: number): Promise<void> {
      for (;;) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        queue.sort((a, b) => a.at - b.at || a.id - b.id);
        if (!queue.length || queue[0]!.at > end) break;
        const next = queue.shift()!;
        time = next.at;
        next.fn();
      }
      time = end;
    },
    /** A player with a seat, and when the seat was theirs again or was given up. */
    async player(reconnect?: { maxDelayMs?: number; giveUpAfterMs?: number }) {
      const rt = createRealtime({
        serverUrl: 'https://hub.test',
        getToken: () => jwt('u1', 'a'),
        WebSocketImpl: NetSocket as unknown as new (url: string) => WebSocket,
        timers,
        now: () => time,
        heartbeat: false,
        reconnect,
      });
      const seat = { rt, backAt: null as number | null, lostAt: null as number | null };
      const joining = rt.connect().then(() => rt.joinMatch({ matchId: 'm1' }));
      await this.until(time + 200);
      const match = await joining;
      match.onRejoin(() => { seat.backAt = time; });
      match.onClose(() => { seat.lostAt = time; });
      return seat;
    },
  };
}

async function withRandom(next: () => number, run: () => Promise<void>): Promise<void> {
  const random = Math.random;
  Math.random = next;
  try {
    await run();
  } finally {
    Math.random = random;
  }
}

/** The same numbers in every run. */
function numbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a * 16807) % 2147483647;
    return a / 2147483647;
  };
}

/** Browser events for the page, which Node has not. `count` is how many listen to 'online'. */
async function withPageEvents(run: (page: { online(): void; readonly count: number }) => Promise<void>): Promise<void> {
  const page = globalThis as unknown as Record<string, unknown>;
  const listening = new Set<() => void>();
  page.addEventListener = (type: string, fn: () => void) => { if (type === 'online') listening.add(fn); };
  page.removeEventListener = (type: string, fn: () => void) => { if (type === 'online') listening.delete(fn); };
  try {
    await run({ online: () => [...listening].forEach((fn) => fn()), get count() { return listening.size; } });
  } finally {
    delete page.addEventListener;
    delete page.removeEventListener;
  }
}

// A server holds a seat for 15 s. The network is back inside that time, and so is the player, whatever the pauses are.
async function backInTime(): Promise<void> {
  const chances: [string, () => () => number][] = [['longest', () => () => 0.9999], ['middle', () => () => 0.5]];
  for (let seed = 1; seed <= 20; seed += 1) chances.push([`seed ${seed}`, () => numbers(seed * 7919)]);
  for (const [name, random] of chances) {
    for (const back of [1, 5, 9, 11, 13, 14]) {
      await withRandom(random(), async () => {
        const w = world();
        const seat = await w.player({ giveUpAfterMs: 15_000 });
        const start = w.now();
        w.cut('down');
        await w.until(start + back * 1000);
        w.net.state = 'up';
        await w.until(start + 20_000);
        assert.equal(seat.lostAt, null, `back after ${back} s, ${name}: the seat is kept`);
        assert.ok(seat.backAt! - start < 15_000, `back after ${back} s, ${name}: at ${seat.backAt! - start} ms`);
        seat.rt.disconnect();
      });
    }
  }
}

// A network that stays away: the seat is given up when its time is over. Never before, because Coop Battle reads a match
// that closes early as a restart of the server.
async function givesUpOnTime(): Promise<void> {
  for (const random of [() => 0.9999, () => 0.5, numbers(5)]) {
    await withRandom(random, async () => {
      const w = world();
      const seat = await w.player({ giveUpAfterMs: 15_000 });
      const start = w.now();
      w.cut('down');
      await w.until(start + 40_000);
      const away = seat.lostAt! - start;
      assert.ok(away >= 15_000 && away <= 15_300, `given up after ${away} ms`);
      const tries = w.tries.length - 1;
      assert.ok(tries >= 5 && tries < 60, `${tries} tries`);
      assert.equal(seat.rt.state, 'closed');
      assert.equal(w.queue.length, 0, 'no timer is left');
    });
  }
}

// Without giveUpAfterMs the pauses are as they were: they double up to 15 s, and nothing gives up.
async function pausesWithoutLimit(): Promise<void> {
  await withRandom(() => 1, async () => {
    const w = world();
    const seat = await w.player();
    const start = w.now();
    w.cut('down');
    await w.until(start + 70_000);
    // Each refusal takes 5 ms.
    assert.deepEqual(w.tries.slice(1).map((at, i) => at - start - i * 5), [500, 1500, 3500, 7500, 15_500, 30_500, 45_500, 60_500]);
    assert.equal(seat.rt.state, 'reconnecting');
    seat.rt.disconnect();
  });
}

// A restart of the server cuts everybody at once. They all come back in time, and not in the same moment.
async function spreadAfterRestart(): Promise<void> {
  await withRandom(numbers(42), async () => {
    await withPageEvents(async () => {
      const w = world();
      const seats = [];
      for (let i = 0; i < 100; i += 1) seats.push(await w.player({ giveUpAfterMs: 15_000 }));
      const start = w.now();
      w.cut('down');
      await w.until(start + 11_000);
      w.net.state = 'up';
      const before = w.tries.length;
      await w.until(start + 20_000);
      assert.equal(seats.filter((seat) => seat.lostAt === null && seat.backAt! - start < 15_000).length, 100, 'everybody is back in time');
      const back = w.tries.slice(before);
      assert.equal(back.length, 100, 'one try each');
      const busiest = Math.max(...back.map((at) => back.filter((other) => other >= at && other < at + 100).length));
      assert.ok(busiest <= 25, `${busiest} of 100 players in one tenth of a second`);
      for (const { rt } of seats) rt.disconnect();
    });
  });
}

// The browser says that it is online again: a try at once, also in place of one that hangs, and one listener at most.
async function onlineAgain(): Promise<void> {
  await withRandom(() => 0.9999, async () => {
    await withPageEvents(async (page) => {
      for (const reconnect of [undefined, { giveUpAfterMs: 60_000 }]) {
        const w = world();
        const seat = await w.player(reconnect);
        assert.equal(page.count, 0, 'nobody listens while connected');
        const start = w.now();
        w.cut('down');
        assert.equal(page.count, 1);
        await w.until(start + 20_000);
        assert.equal(page.count, 1, 'one listener after many tries');
        w.net.state = 'up';
        const before = w.tries.length;
        page.online();
        await w.until(start + 20_100);
        assert.equal(seat.backAt, start + 20_100);
        assert.equal(page.count, 0, 'the listener is gone');
        await w.until(start + 60_000);
        assert.equal(w.tries.length, before + 1, 'the pause that was cut short brings no second try');
        assert.equal(seat.rt.state, 'open');

        // The try that hangs is replaced. When its own time is up, the new connection stays.
        const again = w.now();
        w.cut('silent');
        await w.until(again + 1000);
        const hanging = FakeSocket.all.at(-1)!;
        assert.equal(hanging.readyState, 0);
        w.net.state = 'up';
        page.online();
        assert.equal(hanging.readyState, 3, 'the hanging try is closed');
        await tick();
        page.online();
        await w.until(again + 1200);
        assert.equal(seat.rt.state, 'open');
        page.online();
        await w.until(again + 40_000);
        assert.equal(seat.rt.state, 'open');
        assert.equal(seat.lostAt, null);

        // Closed by the game, or given up.
        w.cut('down');
        assert.equal(page.count, 1);
        seat.rt.disconnect();
        assert.equal(page.count, 0);
        const tries = w.tries.length;
        page.online();
        await w.until(again + 80_000);
        assert.equal(w.tries.length, tries, 'no try after disconnect()');
      }
      const w = world();
      await w.player({ giveUpAfterMs: 15_000 });
      w.cut('down');
      await w.until(w.now() + 20_000);
      assert.equal(page.count, 0, 'nobody listens after giving up');
    });
  });
}

// The token of a replaced try hangs until its own time is up. That does not close the socket of the new one.
async function overtakenTokenLeavesNewSocket(): Promise<void> {
  await withPageEvents(async (page) => {
    const { rt, t, asks } = deferredTokenClient({ baseDelayMs: 100, maxDelayMs: 100 });
    const connecting = rt.connect();
    await tick();
    asks[0]!.resolve(jwt('u1', 'a'));
    await tick();
    FakeSocket.all[0]!.open();
    await connecting;
    FakeSocket.all[0]!.drop();
    t.runNext();
    await tick();
    assert.equal(asks.length, 2, 'this one hangs');
    const old = t.queue.find((timer) => timer.ms === 15_000)!;
    page.online();
    await tick();
    asks[2]!.resolve(jwt('u1', 'a'));
    await tick();
    assert.equal(FakeSocket.all.length, 2);
    old.fn();
    await tick();
    FakeSocket.all[1]!.open();
    await tick();
    assert.equal(rt.state, 'open');
    rt.disconnect();
  });
}

async function fromSdk(): Promise<void> {
  const sdk = createHubSdk({ local: memoryKeyValue(), session: memoryKeyValue(), readHash: () => '' });
  await sdk.init('nobu');
  assert.equal(realtimeFromSdk(sdk), null, 'standalone has no realtime');
}

await protocolBasics();
await connectAndMatch();
await chatHistory();
await earlyMatchData();
await earlyPresence();
await noReconnectWhenDisabled();
await disconnectDuringGetToken();
await reconnectAfterAbortedConnect();
await disconnectDuringReconnectGetToken();
await disconnectWhileSocketOpening();
await disconnectWhileGetTokenHangs();
await reentrantConnectFromListener();
await heartbeat();
await backInTime();
await givesUpOnTime();
await pausesWithoutLimit();
await spreadAfterRestart();
await onlineAgain();
await overtakenTokenLeavesNewSocket();
await fromSdk();
console.log('hub-sdk realtime tests ok');
