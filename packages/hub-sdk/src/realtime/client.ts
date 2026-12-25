import { HubSdkError, bodyStatus, errorDetails, timeoutError } from '../errors';
import type { HubSdk } from '../types';
import { createFriends } from './friends';
import {
  bytesToBase64,
  base64ToBytes,
  channelJoinBody,
  chatMessageFromWire,
  encodePayload,
  errorFromEnvelope,
  labelFromWire,
  matchmakerUserFromWire,
  opCodeFromWire,
  presenceFromWire,
  presenceToWire,
  timeFromWire,
  utf8Decode,
  type Envelope,
  type WireChannelMessage,
} from './protocol';
import type {
  ChatChannel,
  ChatContent,
  ChatMessage,
  ChatTarget,
  HubRealtime,
  MatchCloseReason,
  MatchData,
  MatchHandle,
  MatchListing,
  MatchmakerMatched,
  MatchmakerRequest,
  RealtimeNotification,
  RealtimeOptions,
  RealtimePresence,
  RealtimeState,
  Unsubscribe,
} from './types';

type Listener<A extends unknown[]> = (...args: A) => void;

class Emitter<A extends unknown[]> {
  private readonly list = new Set<Listener<A>>();
  on(cb: Listener<A>): Unsubscribe {
    this.list.add(cb);
    return () => {
      this.list.delete(cb);
    };
  }
  get size(): number {
    return this.list.size;
  }
  emit(...args: A): void {
    for (const cb of [...this.list]) {
      try {
        cb(...args);
      } catch (error) {
        // A throwing subscriber must not break delivery to the others.
        console.error('[hub-sdk realtime] listener failed', error);
      }
    }
  }
  clear(): void {
    this.list.clear();
  }
}

interface Pending {
  resolve: (env: Envelope) => void;
  reject: (error: HubSdkError) => void;
  timer: ReturnType<typeof setTimeout>;
  kind: 'match_join' | 'other';
}

interface MatchEntry {
  matchId: string;
  label: string | null;
  self: RealtimePresence;
  presences: RealtimePresence[];
  metadata: Record<string, string> | undefined;
  message: Emitter<[MatchData]>;
  /** Messages that arrived before the first onMessage subscriber (flushed to it). */
  early: MatchData[];
  presence: Emitter<[{ joins: RealtimePresence[]; leaves: RealtimePresence[] }]>;
  rejoin: Emitter<[]>;
  close: Emitter<[MatchCloseReason]>;
  closed: boolean;
  /** Sends made with `{ queue: true }` while the socket was down, flushed after the re-join (0.12.0). */
  queued: Record<string, unknown>[];
  /**
   * True once restore() re-joined this match after the latest drop: the match is live again
   * (its onRejoin handlers may send) before the whole socket reports 'open'.
   */
  rejoined: boolean;
  /** True while restore() waits for the reply to its re-join. */
  rejoining: boolean;
}

/** Most sends one match keeps for the re-join; older ones are dropped first. */
const MATCH_QUEUE_MAX = 256;

interface ChannelEntry {
  id: string;
  target: ChatTarget;
  persistence: boolean;
  hidden: boolean;
  presences: RealtimePresence[];
  message: Emitter<[ChatMessage]>;
  presence: Emitter<[{ joins: RealtimePresence[]; leaves: RealtimePresence[] }]>;
  closed: boolean;
}

interface MatchmakerEntry {
  original: string;
  current: string;
  request: MatchmakerRequest;
}

const CONNECTING = 0;
const OPEN = 1;
/** After an unanswered ping: a page that was frozen gets this long to deliver what already arrived. */
const HEARTBEAT_GRACE_MS = 1000;

function samePresence(a: RealtimePresence, b: RealtimePresence): boolean {
  return a.userId === b.userId && a.sessionId === b.sessionId;
}

function matchData(matchId: string, opCode: number, data: Uint8Array, sender: RealtimePresence | null, reliable: boolean): MatchData {
  let text: string | null = null;
  return {
    matchId,
    opCode,
    data,
    sender,
    reliable,
    text() {
      if (text === null) text = utf8Decode(data);
      return text;
    },
    json<T = unknown>(): T {
      return JSON.parse(this.text()) as T;
    },
  };
}

/** userId and username from the Nakama JWT; sessionId is filled by the first join. */
function presenceFromToken(token: string): RealtimePresence {
  try {
    const part = token.split('.')[1] ?? '';
    const json = JSON.parse(utf8Decode(base64ToBytes(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')))) as { uid?: string; usn?: string };
    return { userId: json.uid ?? '', sessionId: '', username: json.usn ?? '' };
  } catch {
    return { userId: '', sessionId: '', username: '' };
  }
}

function matchmakerBody(req: MatchmakerRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    query: req.query,
    min_count: req.minCount,
    max_count: req.maxCount,
    string_properties: req.stringProperties ?? {},
    numeric_properties: req.numericProperties ?? {},
  };
  if (req.countMultiple) body.count_multiple = req.countMultiple;
  return body;
}

/**
 * Dependency-free Nakama realtime client (WebSocket + JSON protocol). It reconnects
 * with jittered backoff, re-joins matches and channels, and re-adds matchmaker tickets.
 */
export function createRealtime(options: RealtimeOptions): HubRealtime {
  const timers = options.timers ?? { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis) };
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  const openTimeoutMs = options.openTimeoutMs ?? 15_000;
  const now = options.now ?? (() => Date.now());
  const reconnectCfg = options.reconnect === false ? null : {
    maxAttempts: options.reconnect?.maxAttempts ?? Infinity,
    baseDelayMs: options.reconnect?.baseDelayMs ?? 500,
    maxDelayMs: options.reconnect?.maxDelayMs ?? 15_000,
    giveUpAfterMs: options.reconnect?.giveUpAfterMs ?? Infinity,
  };

  const heartbeatMs = options.heartbeat === false ? 0 : options.heartbeat?.intervalMs ?? 10_000;

  let state: RealtimeState = 'idle';
  let self: RealtimePresence | null = null;
  let socket: WebSocket | null = null;
  let cid = 0;
  let attempt = 0;
  let wanted = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting: Promise<void> | null = null;
  /** True while a reconnect re-joins matches and channels: requests may go out, state is not 'open' yet. */
  let restoring = false;
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  /** Something arrived on the socket since the last heartbeat check. */
  let heard = false;
  /** When the current outage began (first 'reconnecting'), for `reconnect.giveUpAfterMs`. */
  let downSince = 0;
  /**
   * Connection generation. connect() and disconnect() bump it. Every await in
   * openSocket/establish/restore re-checks it, so an attempt that a disconnect()
   * (or a newer connect()) overtook closes what it made and never reports 'open'.
   */
  let generation = 0;
  /** Rejects the caller-facing promise of the connect() in flight, even while getToken() hangs. */
  let abortConnect: (() => void) | null = null;

  function isCurrent(gen: number): boolean {
    return gen === generation && wanted;
  }

  function superseded(): HubSdkError {
    return new HubSdkError('rt_closed', 'Realtime connection was closed');
  }

  const pending = new Map<string, Pending>();
  /** What came for a match before `use` had its join reply, by match id, in order. */
  const orphans = new Map<string, Envelope[]>();
  let joinsInFlight = 0;

  /**
   * Joins, and hands the reply to `use`. The join counts as in flight until `use` is done: a socket can hand
   * over the reply and what follows it before any promise goes on.
   */
  async function joinRequest<T>(body: Record<string, unknown>, use: (env: Envelope) => T): Promise<T> {
    joinsInFlight += 1;
    try {
      return use(await request({ match_join: body }, 'match_join'));
    } finally {
      joinsInFlight -= 1;
      if (joinsInFlight === 0) orphans.clear();
    }
  }

  function holdOrphan(matchId: string | undefined, env: Envelope): void {
    if (joinsInFlight === 0 || !matchId) return;
    const held = orphans.get(matchId) ?? [];
    if (held.length < 256) held.push(env);
    orphans.set(matchId, held);
  }

  /** The match is there now: what was held for it goes the usual way. */
  function replayOrphans(matchId: string): void {
    const held = orphans.get(matchId) ?? [];
    orphans.delete(matchId);
    for (const env of held) onEnvelope(env);
  }
  const matches = new Map<string, MatchEntry>();
  const channels = new Map<string, ChannelEntry>();
  const matchmaker = new Map<string, MatchmakerEntry>();

  const stateEvents = new Emitter<[RealtimeState, { attempt: number; code?: number; reason?: string }]>();
  const matchedEvents = new Emitter<[MatchmakerMatched]>();
  const notificationEvents = new Emitter<[RealtimeNotification]>();
  const errorEvents = new Emitter<[HubSdkError]>();

  function setState(next: RealtimeState, info: { code?: number; reason?: string } = {}): void {
    if (state === next) return;
    state = next;
    // Only a browser has this event. Adding or removing the same listener twice does nothing.
    const page = globalThis as Partial<Pick<Window, 'addEventListener' | 'removeEventListener'>>;
    if (next === 'reconnecting') page.addEventListener?.('online', onOnline);
    else page.removeEventListener?.('online', onOnline);
    stateEvents.emit(next, { attempt, ...info });
  }

  function httpBase(): string {
    if (options.serverUrl) return options.serverUrl.replace(/\/$/, '');
    if (typeof location !== 'undefined') return location.origin;
    throw new HubSdkError('no_server', 'serverUrl is required outside a browser');
  }

  function wsUrl(token: string): string {
    const base = httpBase().replace(/^http/, 'ws');
    return `${base}/ws?lang=en&status=${options.appearOnline === true}&token=${encodeURIComponent(token)}`;
  }

  function rawSend(env: Record<string, unknown>): void {
    if (!socket || socket.readyState !== OPEN) throw new HubSdkError('rt_closed', 'Realtime socket is not open');
    socket.send(JSON.stringify(env));
  }

  function request(env: Record<string, unknown>, kind: Pending['kind'] = 'other'): Promise<Envelope> {
    if (!socket || socket.readyState !== OPEN || (state !== 'open' && !restoring)) {
      return Promise.reject(new HubSdkError(state === 'reconnecting' ? 'rt_disconnected' : 'rt_closed', 'Realtime socket is not open'));
    }
    cid += 1;
    const id = String(cid);
    return new Promise<Envelope>((resolve, reject) => {
      const timer = timers.setTimeout(() => {
        pending.delete(id);
        reject(new HubSdkError('rt_timeout', 'Realtime request timed out'));
      }, requestTimeoutMs);
      pending.set(id, { resolve, reject, timer, kind });
      try {
        rawSend({ cid: id, ...env });
      } catch (error) {
        timers.clearTimeout(timer);
        pending.delete(id);
        reject(error instanceof HubSdkError ? error : new HubSdkError('rt_closed', String(error)));
      }
    });
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer !== null) timers.clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  }

  /**
   * Nakama pings the socket too, but a browser does not show those pings to the page, and the
   * server's own close cannot reach a client that lost its network. One timer per check, and a ping
   * only after a silent interval, so a busy match sends none.
   */
  function heartbeat(ws: WebSocket): void {
    stopHeartbeat();
    if (!heartbeatMs) return;
    const after = (ms: number, run: () => void): void => {
      heartbeatTimer = timers.setTimeout(() => {
        heartbeatTimer = null;
        if (socket === ws) run();
      }, ms);
      // Do not hold a Node test process open.
      (heartbeatTimer as { unref?: () => void }).unref?.();
    };
    const orElse = (run: () => void) => (): void => (heard ? heartbeat(ws) : run());
    heard = false;
    after(heartbeatMs, orElse(() => {
      try {
        // Not a tracked request: the pong (or an error from a server without ping) only counts as heard.
        rawSend({ cid: 'hb', ping: {} });
      } catch {
        // Closing already: its close event, or this check, ends it.
      }
      after(requestTimeoutMs, orElse(() => {
        after(HEARTBEAT_GRACE_MS, orElse(() => {
          handleClose(ws, 4000, 'heartbeat timeout');
          try {
            ws.close(4000, 'heartbeat timeout');
          } catch {
            // Already closed.
          }
        }));
      }));
    }));
  }

  function rejectPending(code: string): void {
    for (const [id, p] of pending) {
      timers.clearTimeout(p.timer);
      pending.delete(id);
      p.reject(new HubSdkError(code, 'Realtime socket closed'));
    }
  }

  function closeMatch(entry: MatchEntry, reason: MatchCloseReason): void {
    if (entry.closed) return;
    entry.closed = true;
    matches.delete(entry.matchId);
    entry.close.emit(reason);
    entry.message.clear();
    entry.presence.clear();
    entry.rejoin.clear();
    entry.close.clear();
    entry.queued.length = 0;
  }

  function onEnvelope(env: Envelope): void {
    if (env.cid) {
      const p = pending.get(env.cid);
      if (p) {
        pending.delete(env.cid);
        timers.clearTimeout(p.timer);
        if (env.error) p.reject(errorFromEnvelope(env.error, p.kind));
        else p.resolve(env);
      }
      return;
    }
    if (env.error) {
      errorEvents.emit(errorFromEnvelope(env.error));
      return;
    }
    if (env.match_data) {
      const d = env.match_data;
      const entry = matches.get(d.match_id ?? '');
      const sender = d.presence && d.presence.user_id ? presenceFromWire(d.presence) : null;
      const bytes = d.data ? base64ToBytes(d.data) : new Uint8Array(0);
      if (!entry) {
        // Nakama can deliver a match's first messages (sent from matchJoin) before the
        // join reply. Hold them briefly; joinMatch hands them to the new handle.
        holdOrphan(d.match_id, env);
        return;
      }
      const msg = matchData(entry.matchId, opCodeFromWire(d.op_code), bytes, sender, d.reliable !== false);
      if (entry.message.size === 0) {
        if (entry.early.length < 256) entry.early.push(msg);
      } else {
        entry.message.emit(msg);
      }
      return;
    }
    if (env.match_presence_event) {
      const e = env.match_presence_event;
      const entry = matches.get(e.match_id ?? '');
      // The reply's list replaces the one of before a re-join, so what comes ahead of it goes on top of it.
      if (!entry || entry.rejoining) {
        holdOrphan(e.match_id, env);
        return;
      }
      const joins = (e.joins ?? []).map(presenceFromWire).filter((p) => !samePresence(p, entry.self));
      const leavesAll = (e.leaves ?? []).map(presenceFromWire);
      if (leavesAll.some((p) => samePresence(p, entry.self))) {
        closeMatch(entry, 'kicked');
        return;
      }
      for (const p of joins) if (!entry.presences.some((q) => samePresence(p, q))) entry.presences.push(p);
      entry.presences = entry.presences.filter((q) => !leavesAll.some((p) => samePresence(p, q)));
      entry.presence.emit({ joins, leaves: leavesAll });
      return;
    }
    if (env.match_ended) {
      const entry = matches.get(env.match_ended.match_id ?? '');
      if (entry) closeMatch(entry, 'ended');
      else holdOrphan(env.match_ended.match_id, env);
      return;
    }
    if (env.matchmaker_matched) {
      const m = env.matchmaker_matched;
      let ticket = m.ticket ?? '';
      for (const entry of matchmaker.values()) {
        if (entry.current === ticket) {
          ticket = entry.original;
          matchmaker.delete(entry.original);
          break;
        }
      }
      matchedEvents.emit({
        ticket,
        matchId: m.match_id || null,
        token: m.token || null,
        self: matchmakerUserFromWire(m.self),
        users: (m.users ?? []).map(matchmakerUserFromWire),
      });
      return;
    }
    if (env.channel_message) {
      const msg = chatMessageFromWire(env.channel_message);
      const entry = channels.get(msg.channelId);
      if (entry) entry.message.emit(msg);
      return;
    }
    if (env.channel_presence_event) {
      const e = env.channel_presence_event;
      const entry = channels.get(e.channel_id ?? '');
      if (!entry) return;
      const joins = (e.joins ?? []).map(presenceFromWire);
      const leaves = (e.leaves ?? []).map(presenceFromWire);
      for (const p of joins) if (!entry.presences.some((q) => samePresence(p, q))) entry.presences.push(p);
      entry.presences = entry.presences.filter((q) => !leaves.some((p) => samePresence(p, q)));
      entry.presence.emit({ joins, leaves });
      return;
    }
    if (env.notifications) {
      for (const n of env.notifications.notifications ?? []) {
        let content: unknown = n.content;
        try {
          content = n.content ? JSON.parse(n.content) : null;
        } catch {
          // Leave content as the raw string.
        }
        notificationEvents.emit({
          id: n.id ?? '',
          subject: n.subject ?? '',
          code: typeof n.code === 'number' ? n.code : Number(n.code ?? 0),
          content,
          senderId: n.sender_id ?? '',
          persistent: n.persistent === true,
          createdAt: timeFromWire(n.create_time),
        });
      }
    }
  }

  /** getToken() plus the socket open, under one `openTimeoutMs` (0.12.0): a hung step fails the attempt. */
  async function openSocket(gen: number): Promise<void> {
    if (!openTimeoutMs || !Number.isFinite(openTimeoutMs)) return openSocketNow(gen);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const attemptPromise = openSocketNow(gen, () => expired);
    try {
      await Promise.race([
        attemptPromise,
        new Promise<never>((_, reject) => {
          timer = timers.setTimeout(() => {
            expired = true;
            reject(timeoutError('Realtime connect', openTimeoutMs));
          }, openTimeoutMs);
        }),
      ]);
    } catch (error) {
      if (expired) attemptPromise.catch(() => undefined);
      // An attempt that was overtaken leaves the newer one's socket alone.
      if (expired && isCurrent(gen)) {
        // Close whatever the late attempt opens; it must never become the live socket.
        const ws = socket;
        if (ws && ws.readyState !== OPEN) {
          socket = null;
          try {
            ws.close(1000, 'connect timeout');
          } catch {
            // Already closed.
          }
        }
      }
      throw error;
    } finally {
      if (timer !== undefined) timers.clearTimeout(timer);
    }
  }

  async function openSocketNow(gen: number, abandoned: () => boolean = () => false): Promise<void> {
    const token = await options.getToken();
    if (!isCurrent(gen) || abandoned()) throw superseded();
    const Impl = options.WebSocketImpl ?? (globalThis as { WebSocket?: new (url: string) => WebSocket }).WebSocket;
    if (!Impl) throw new HubSdkError('rt_unavailable', 'WebSocket is not available');
    const ws = new Impl(wsUrl(token));
    socket = ws;
    await new Promise<void>((resolve, reject) => {
      let opened = false;
      ws.onopen = () => {
        opened = true;
        resolve();
      };
      ws.onerror = () => {
        if (!opened) reject(new HubSdkError('rt_connect_failed', 'Realtime socket failed to open'));
      };
      ws.onclose = (event: CloseEvent) => {
        if (!opened) {
          reject(new HubSdkError('rt_connect_failed', `Realtime socket closed (${event.code})`));
          return;
        }
        handleClose(ws, event.code, event.reason);
      };
      ws.onmessage = (event: MessageEvent) => {
        if (socket !== ws) return;
        heard = true;
        let env: Envelope;
        try {
          env = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)) as Envelope;
        } catch {
          return;
        }
        onEnvelope(env);
      };
    });
    if (!isCurrent(gen) || socket !== ws || abandoned()) {
      // disconnect() ran (or the open timed out) while the socket was opening. Close it here: nothing else will.
      if (socket === ws) socket = null;
      try {
        ws.close(1000, 'client disconnect');
      } catch {
        // Already closed.
      }
      throw superseded();
    }
    self = presenceFromToken(token);
  }

  async function restore(gen: number): Promise<void> {
    for (const entry of [...matches.values()]) {
      if (entry.closed) continue;
      try {
        entry.rejoining = true;
        await joinRequest({ match_id: entry.matchId, metadata: entry.metadata ?? {} }, (env) => {
          if (!isCurrent(gen)) throw superseded();
          const m = env.match ?? {};
          entry.self = presenceFromWire(m.self);
          if (entry.self.sessionId) self = entry.self;
          entry.label = labelFromWire(m.label);
          entry.presences = (m.presences ?? []).map(presenceFromWire).filter((p) => !samePresence(p, entry.self));
          entry.rejoining = false;
          replayOrphans(entry.matchId);
        }).finally(() => { entry.rejoining = false; });
        if (entry.closed) continue;
        // Sends queued while the socket was down go out in order, before onRejoin (0.12.0).
        // A send that throws (the socket dropped again) stays queued for the next re-join.
        while (entry.queued.length) {
          rawSend({ match_data_send: entry.queued[0] });
          entry.queued.shift();
        }
        entry.rejoined = true;
        entry.rejoin.emit();
      } catch (error) {
        if (error instanceof HubSdkError && (error.code === 'rt_disconnected' || error.code === 'rt_closed')) throw error;
        closeMatch(entry, 'rejoin_failed');
      }
    }
    for (const entry of [...channels.values()]) {
      try {
        const env = await request({ channel_join: channelJoinBody(entry.target, entry.persistence, entry.hidden) });
        if (!isCurrent(gen)) throw superseded();
        entry.presences = (env.channel?.presences ?? []).map(presenceFromWire);
        if (env.channel?.self?.session_id) self = presenceFromWire(env.channel.self);
      } catch (error) {
        if (error instanceof HubSdkError && (error.code === 'rt_disconnected' || error.code === 'rt_closed')) throw error;
        errorEvents.emit(error instanceof HubSdkError ? error : new HubSdkError('rt_error', String(error)));
      }
    }
    for (const entry of [...matchmaker.values()]) {
      try {
        const env = await request({ matchmaker_add: matchmakerBody(entry.request) });
        if (!isCurrent(gen)) throw superseded();
        entry.current = env.matchmaker_ticket?.ticket ?? entry.current;
      } catch (error) {
        if (error instanceof HubSdkError && (error.code === 'rt_disconnected' || error.code === 'rt_closed')) throw error;
        matchmaker.delete(entry.original);
        errorEvents.emit(error instanceof HubSdkError ? error : new HubSdkError('rt_error', String(error)));
      }
    }
  }

  /**
   * A reconnect reports 'open' only after restore() has re-joined matches and channels (0.12.0), so
   * a game that resyncs on 'open' finds its matches live. restore()'s own requests pass the 'open'
   * check through the `restoring` flag.
   */
  async function establish(isReconnect: boolean, gen: number): Promise<void> {
    if (!isCurrent(gen)) throw superseded();
    await openSocket(gen);
    if (!isCurrent(gen)) throw superseded();
    if (isReconnect) {
      restoring = true;
      try {
        await restore(gen);
      } finally {
        restoring = false;
      }
      if (!isCurrent(gen)) throw superseded();
    }
    attempt = 0;
    downSince = 0;
    if (socket) heartbeat(socket);
    setState('open');
  }

  /** One try to come back. It runs after its pause, or at once when the browser is online again. */
  function reconnect(): void {
    reconnectTimer = null;
    if (!wanted) return;
    const gen = generation;
    establish(true, gen).catch((error: unknown) => {
      // disconnect() or a newer attempt owns the state now.
      if (!isCurrent(gen)) return;
      // restore() lost the socket mid-way: the close handler already scheduled the next try.
      if (reconnectTimer || (socket && socket.readyState === OPEN)) return;
      socket = null;
      scheduleReconnect(undefined, error instanceof Error ? error.message : String(error));
    });
  }

  function onOnline(): void {
    // Connected already, and re-joining. When that fails, its close plans the next try.
    if (socket && socket.readyState !== CONNECTING) return;
    if (reconnectTimer) {
      timers.clearTimeout(reconnectTimer);
    } else {
      // A try that began without a network can hang until openTimeoutMs. A new one takes its place.
      generation += 1;
      const ws = socket;
      socket = null;
      ws?.close(1000, 'online again');
    }
    reconnect();
  }

  function scheduleReconnect(code?: number, reason?: string): void {
    if (!downSince) downSince = now();
    const left = reconnectCfg ? reconnectCfg.giveUpAfterMs - (now() - downSince) : 0;
    if (!reconnectCfg || !wanted || attempt >= reconnectCfg.maxAttempts || left <= 0) {
      wanted = false;
      downSince = 0;
      restoring = false;
      setState('closed', { code, reason });
      for (const entry of [...matches.values()]) closeMatch(entry, 'rejoin_failed');
      return;
    }
    for (const entry of matches.values()) entry.rejoined = false;
    setState('reconnecting', { code, reason });
    const hundredth = reconnectCfg.giveUpAfterMs / 100;
    if (left < hundredth) {
      // Too short for a try. The end comes a little late and never early: a game takes an early one for something else.
      reconnectTimer = timers.setTimeout(() => {
        reconnectTimer = null;
        if (wanted) scheduleReconnect(code, reason);
      }, left + hundredth);
      return;
    }
    // At most half of the time that is left, so a try follows in time whenever the network is back. Every pause is
    // random, the last ones too: a restart of the server cuts all players in the same moment.
    const limit = Math.min(reconnectCfg.maxDelayMs, reconnectCfg.baseDelayMs * 2 ** attempt, left / 2);
    attempt += 1;
    reconnectTimer = timers.setTimeout(reconnect, limit * Math.random());
  }

  function handleClose(ws: WebSocket, code: number, reason: string): void {
    if (socket !== ws) return;
    socket = null;
    stopHeartbeat();
    rejectPending('rt_disconnected');
    if (!wanted) {
      setState('closed', { code, reason });
      return;
    }
    scheduleReconnect(code, reason);
  }

  function matchHandle(entry: MatchEntry): MatchHandle {
    return {
      get matchId() { return entry.matchId; },
      get label() { return entry.label; },
      get self() { return entry.self; },
      get presences() { return entry.presences; },
      get state() {
        if (entry.closed) return 'closed';
        return state === 'open' || entry.rejoined ? 'open' : 'reconnecting';
      },
      send(opCode, data, opts) {
        if (entry.closed) return false;
        const live = !!socket && socket.readyState === OPEN && (state === 'open' || entry.rejoined);
        if (!live && !opts?.queue) return false;
        const body: Record<string, unknown> = {
          match_id: entry.matchId,
          op_code: String(opCode),
          data: bytesToBase64(encodePayload(data)),
        };
        if (opts?.to) body.presences = opts.to.map(presenceToWire);
        if (opts?.reliable === false) body.reliable = false;
        else body.reliable = true;
        if (!live) {
          entry.queued.push(body);
          if (entry.queued.length > MATCH_QUEUE_MAX) entry.queued.shift();
          return true;
        }
        try {
          socket!.send(JSON.stringify({ match_data_send: body }));
          return true;
        } catch {
          return false;
        }
      },
      onMessage(cb) {
        const off = entry.message.on(cb);
        if (entry.early.length) {
          const early = entry.early.splice(0);
          for (const msg of early) entry.message.emit(msg);
        }
        return off;
      },
      onPresence: (cb) => entry.presence.on(cb),
      onRejoin: (cb) => entry.rejoin.on(cb),
      onClose: (cb) => entry.close.on(cb),
      async leave() {
        if (entry.closed) return;
        try {
          if (state === 'open') await request({ match_leave: { match_id: entry.matchId } });
        } catch {
          // The server drops the presence when the socket goes anyway.
        } finally {
          closeMatch(entry, 'left');
        }
      },
    };
  }

  function channelHandle(entry: ChannelEntry): ChatChannel {
    return {
      get id() { return entry.id; },
      get target() { return entry.target; },
      get presences() { return entry.presences; },
      async send(content) {
        const body: ChatContent = typeof content === 'string' ? { text: content } : content;
        const env = await request({ channel_message_send: { channel_id: entry.id, content: JSON.stringify(body) } });
        return { messageId: env.channel_message_ack?.message_id ?? '' };
      },
      async history(opts) {
        const params = new URLSearchParams({ limit: String(Math.max(1, Math.min(100, opts?.limit ?? 30))), forward: 'false' });
        if (opts?.cursor) params.set('cursor', opts.cursor);
        const body = await rest<{ messages?: WireChannelMessage[]; next_cursor?: string }>(
          `/v2/channel/${encodeURIComponent(entry.id)}?${params}`,
        );
        return {
          messages: (body.messages ?? []).map(chatMessageFromWire),
          cursor: body.next_cursor ? body.next_cursor : null,
        };
      },
      onMessage: (cb) => entry.message.on(cb),
      onPresence: (cb) => entry.presence.on(cb),
      async leave() {
        if (entry.closed) return;
        entry.closed = true;
        channels.delete(entry.id);
        try {
          if (state === 'open') await request({ channel_leave: { channel_id: entry.id } });
        } catch {
          // Ignore: the channel is gone for this client either way.
        }
        entry.message.clear();
        entry.presence.clear();
      },
    };
  }

  async function rest<T>(path: string): Promise<T> {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    // A fresh token per read (HUB-022): the connect-time one lapses after 2 h on a socket that never reconnects.
    const token = await options.getToken();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let response: Response;
    let text: string;
    try {
      ({ response, text } = await Promise.race([
        (async () => {
          const res = await fetchImpl(`${httpBase()}${path}`, {
            headers: { Authorization: `Bearer ${token}` },
            ...(controller ? { signal: controller.signal } : {}),
          });
          return { response: res, text: await res.text() };
        })(),
        new Promise<never>((_, reject) => {
          // Same budget as socket requests (0.12.0); a hung listing or history read rejects.
          timer = timers.setTimeout(() => {
            controller?.abort();
            reject(timeoutError('Realtime REST request', requestTimeoutMs));
          }, requestTimeoutMs);
        }),
      ]));
    } finally {
      if (timer !== undefined) timers.clearTimeout(timer);
    }
    if (!response.ok) throw new HubSdkError('rest_failed', text || `HTTP ${response.status}`, response.status);
    return (text ? JSON.parse(text) : {}) as T;
  }

  async function ensureOpen(): Promise<void> {
    if (state === 'open') return;
    if (state === 'idle' || state === 'closed') await api.connect();
    else if (connecting) await connecting;
    if ((state as RealtimeState) !== 'open') throw new HubSdkError('rt_disconnected', 'Realtime socket is not open');
  }

  // `api.friends.add` says no more than in 0.16.1. `social.friends.add` has the state.
  const friends = createFriends((id, body) => api.rpc(id, body));
  const api: HubRealtime = {
    get state() { return state; },
    get self() { return self; },

    connect() {
      if (state === 'open') return Promise.resolve();
      if (connecting) return connecting;
      if (state === 'reconnecting') {
        return new Promise<void>((resolve, reject) => {
          const off = stateEvents.on((next) => {
            if (next === 'open') {
              off();
              resolve();
            } else if (next === 'closed') {
              off();
              reject(new HubSdkError('rt_closed', 'Realtime socket closed'));
            }
          });
        });
      }
      wanted = true;
      attempt = 0;
      generation += 1;
      const gen = generation;
      let abort!: () => void;
      const aborted = new Promise<never>((_, reject) => {
        abort = () => reject(superseded());
      });
      abortConnect = abort;
      // Starts after 'connecting' is announced and `connecting` is set, so a state
      // listener that calls connect() joins this attempt instead of replacing it.
      const attemptPromise: Promise<void> = Promise.race([
        Promise.resolve().then(() => establish(false, gen)),
        aborted,
      ])
        .catch((error: unknown) => {
          // Overtaken by disconnect() or a newer connect(): leave their state alone.
          if (!isCurrent(gen)) throw superseded();
          socket = null;
          wanted = false;
          setState('closed', { reason: error instanceof Error ? error.message : String(error) });
          throw error instanceof HubSdkError ? error : new HubSdkError('rt_connect_failed', String(error));
        })
        .finally(() => {
          if (connecting === attemptPromise) connecting = null;
          if (abortConnect === abort) abortConnect = null;
        });
      connecting = attemptPromise;
      setState('connecting');
      return attemptPromise;
    },

    disconnect() {
      wanted = false;
      generation += 1;
      // A connect() still in flight now rejects with rt_closed, even if getToken() never
      // answers; the next connect() starts fresh.
      connecting = null;
      if (abortConnect) {
        const abort = abortConnect;
        abortConnect = null;
        abort();
      }
      if (reconnectTimer) {
        timers.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const ws = socket;
      socket = null;
      stopHeartbeat();
      rejectPending('rt_closed');
      for (const entry of [...matches.values()]) closeMatch(entry, 'left');
      for (const entry of [...channels.values()]) {
        entry.closed = true;
        entry.message.clear();
        entry.presence.clear();
      }
      channels.clear();
      matchmaker.clear();
      if (ws) {
        try {
          ws.close(1000, 'client disconnect');
        } catch {
          // Already closed.
        }
      }
      setState('closed', { code: 1000, reason: 'client disconnect' });
    },

    onState: (cb) => stateEvents.on(cb),

    async joinMatch(target, metadata) {
      await ensureOpen();
      const body: Record<string, unknown> = 'matchId' in target ? { match_id: target.matchId } : { token: target.token };
      if (metadata) body.metadata = metadata;
      return joinRequest(body, (env) => {
        const m = env.match ?? {};
        const matchId = m.match_id ?? ('matchId' in target ? target.matchId : '');
        const existing = matches.get(matchId);
        if (existing) closeMatch(existing, 'left');
        const me = presenceFromWire(m.self);
        if (me.sessionId) self = me;
        const entry: MatchEntry = {
          matchId,
          label: labelFromWire(m.label),
          self: me,
          presences: (m.presences ?? []).map(presenceFromWire).filter((p) => !samePresence(p, me)),
          metadata,
          message: new Emitter(),
          early: [],
          presence: new Emitter(),
          rejoin: new Emitter(),
          close: new Emitter(),
          closed: false,
          queued: [],
          rejoined: false,
          rejoining: false,
        };
        matches.set(matchId, entry);
        replayOrphans(matchId);
        // Nobody could hear its onClose: the page gets no handle of a match that is over already.
        if (entry.closed) throw new HubSdkError('match_ended', 'The match ended before the join was done');
        return matchHandle(entry);
      });
    },

    async listMatches(query) {
      const params = new URLSearchParams({ authoritative: 'true', limit: String(query?.limit ?? 100) });
      if (query?.label !== undefined) params.set('label', query.label);
      if (query?.query !== undefined) params.set('query', query.query);
      if (query?.minSize !== undefined) params.set('min_size', String(query.minSize));
      if (query?.maxSize !== undefined) params.set('max_size', String(query.maxSize));
      const body = await rest<{ matches?: { match_id?: string; size?: number; label?: string | { value?: string } | null; authoritative?: boolean }[] }>(
        `/v2/match?${params}`,
      );
      return (body.matches ?? []).map((m): MatchListing => ({
        matchId: m.match_id ?? '',
        size: typeof m.size === 'number' ? m.size : Number(m.size ?? 0),
        label: labelFromWire(m.label),
        authoritative: m.authoritative !== false,
      }));
    },

    async joinMatchByQuery(query) {
      const list = await api.listMatches(query);
      const max = query.maxSize;
      const open = list.filter((m) => max === undefined || m.size < max);
      if (!open.length) return null;
      open.sort((a, b) => (query.pick === 'fullest' ? b.size - a.size : a.size - b.size));
      return api.joinMatch({ matchId: open[0]!.matchId });
    },

    async joinViaRpc(rpcId, body, metadata) {
      const placed = await api.rpc<{ matchId?: string; match_id?: string }>(rpcId, body ?? {});
      const matchId = placed.matchId ?? placed.match_id;
      if (!matchId) throw new HubSdkError('match_not_found', `${rpcId} returned no matchId`);
      return api.joinMatch({ matchId }, metadata);
    },

    async addMatchmaker(req) {
      await ensureOpen();
      const env = await request({ matchmaker_add: matchmakerBody(req) });
      const ticket = env.matchmaker_ticket?.ticket ?? '';
      matchmaker.set(ticket, { original: ticket, current: ticket, request: { ...req } });
      return { ticket };
    },

    async removeMatchmaker(ticket) {
      const entry = matchmaker.get(ticket);
      matchmaker.delete(ticket);
      if (state !== 'open') return;
      await request({ matchmaker_remove: { ticket: entry?.current ?? ticket } });
    },

    onMatchmakerMatched: (cb) => matchedEvents.on(cb),

    async joinChat(target, opts) {
      await ensureOpen();
      const persistence = opts?.persistence ?? true;
      const hidden = opts?.hidden ?? false;
      const env = await request({ channel_join: channelJoinBody(target, persistence, hidden) });
      const c = env.channel ?? {};
      const id = c.id ?? '';
      if (c.self?.session_id) self = presenceFromWire(c.self);
      const existing = channels.get(id);
      if (existing) return channelHandle(existing);
      const entry: ChannelEntry = {
        id,
        target,
        persistence,
        hidden,
        presences: (c.presences ?? []).map(presenceFromWire),
        message: new Emitter(),
        presence: new Emitter(),
        closed: false,
      };
      channels.set(id, entry);
      return channelHandle(entry);
    },

    async rpc<T = unknown>(id: string, body?: object): Promise<T> {
      await ensureOpen();
      const env = await request({ rpc: { id, payload: JSON.stringify(body ?? {}) } });
      const raw = env.rpc?.payload ?? '';
      const parsed = (raw ? JSON.parse(raw) : {}) as T & { error?: string; message?: string };
      if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string') {
        // Extra fields (retryAt, caps) ride on `details` (0.12.0).
        throw new HubSdkError(parsed.error, parsed.message || parsed.error, bodyStatus(parsed), undefined, undefined, undefined, errorDetails(parsed));
      }
      return parsed;
    },

    onNotification: (cb) => notificationEvents.on(cb),
    onError: (cb) => errorEvents.on(cb),
    friends: { ...friends, add: async (target) => void (await friends.add(target)) },
  };

  return api;
}

/** null when the SDK has no live session (standalone / mock without session), so games keep running offline. */
export function realtimeFromSdk(sdk: HubSdk, options?: Omit<RealtimeOptions, 'getToken'>): HubRealtime | null {
  if (!sdk.getSession || !sdk.getSession()) return null;
  return createRealtime({
    ...options,
    getToken: async () => {
      const s = sdk.getSession?.();
      if (!s) throw new HubSdkError('no_session', 'No hub session');
      if (s.expiresAt && s.expiresAt - Date.now() < 300_000 && sdk.refreshSession) {
        const fresh = await sdk.refreshSession();
        if (!fresh) throw new HubSdkError('no_session', 'No hub session');
        return fresh.token;
      }
      return s.token;
    },
  });
}
