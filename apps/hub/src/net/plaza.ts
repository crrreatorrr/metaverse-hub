import type { RealmId } from '../core/realm-id';
// Plaza connection: realtime socket, hub.join placement, the shard's match and
// its pose stream. Remote state goes into a RemoteWorld; rendering is remotes.ts.
import { HubSdkError, createRealtime, type HubRealtime, type MatchHandle } from '@metaverse/hub-sdk';
import { createRemoteWorld, type RemoteWorld } from './remoteWorld';
import { OP, TICK_RATE, encodePose, parseDelta, parseRoster, parseSnapshot, samePose, type EmoteEvent } from './protocol';

export function sessionMatchKey(realm: RealmId): string {
  return realm === 'plaza' ? 'hub:plaza:match' : `hub:plaza:match:${realm}`;
}
const SEND_EVERY_MS = 1000 / TICK_RATE;
const KEEPALIVE_MS = 1000;

/** Backoff before the n-th retry (0-based) of a failed placement or first connection. */
export const PLAZA_RETRY_MS = [2000, 5000, 10000, 20000, 30000, 60000] as const;

export function plazaRetryDelay(n: number): number {
  return PLAZA_RETRY_MS[Math.max(0, Math.min(PLAZA_RETRY_MS.length - 1, Math.floor(n)))]!;
}

export type PlazaStatus = 'connecting' | 'online' | 'reconnecting' | 'offline' | 'elsewhere' | 'waiting';

export interface PlazaOptions {
  realm: RealmId;
  /** Injectable wait (the rate-limit window and the re-placement backoff) for deterministic tests. */
  wait?: (ms: number) => Promise<void>;
  getToken: () => string | Promise<string>;
  serverUrl?: string;
  /** Injected realtime (tests, mock server). */
  realtime?: HubRealtime;
  /** Store to fill; created when omitted. */
  world?: RemoteWorld;
  onStatus?: (status: PlazaStatus, detail: string) => void;
  /** New shard joined (first join and every re-placement). */
  onShard?: (info: { matchId: string; shard: number; room: string }) => void;
  now?: () => number;
  /** The instance to ask for instead of this tab's last one: where the party's leader stands. */
  prefer?: () => string | undefined;
}

export interface Plaza {
  readonly realtime: HubRealtime;
  readonly world: RemoteWorld;
  readonly matchId: string | null;
  readonly shard: number;
  readonly room: string;
  /** Call every frame; sends at most 10/s when the pose changed, plus a 1 Hz keepalive. */
  sendPose(x: number, y: number, z: number, yaw: number, anim: number): void;
  /** `name` is the display name from Edit avatar; '' shows the account name. */
  profile(look: { character: string; staff: string; pet: string | null; name?: string }): void;
  emote(e: string): void;
  /** Tell the shard where this player is heading, before window.location changes. */
  travel(game: string): void;
  onEmote(cb: (e: EmoteEvent) => void): () => void;
  close(): void;
}

function readLast(realm: RealmId): string | undefined {
  try {
    return sessionStorage.getItem(sessionMatchKey(realm)) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeLast(realm: RealmId, id: string): void {
  try {
    sessionStorage.setItem(sessionMatchKey(realm), id);
  } catch {
    // Private mode: the next visit is placed fresh.
  }
}

export async function connectPlaza(opts: PlazaOptions): Promise<Plaza> {
  const now = opts.now ?? (() => performance.now());
  const rt = opts.realtime ?? createRealtime({ serverUrl: opts.serverUrl ?? '', getToken: opts.getToken });
  const world = opts.world ?? createRemoteWorld();
  const emoteListeners = new Set<(e: EmoteEvent) => void>();
  let match: MatchHandle | null = null;
  let shard = 0;
  let room = '';
  let closed = false;
  /** A newer tab of this account took the slot. This page stays out until it is reloaded. */
  let replaced = false;
  let lastSent: number[] | null = null;
  let lastSentAt = -Infinity;
  let lastProfile = '';
  let profileSentAt = -Infinity;
  let profilePending = false;
  const PROFILE_EVERY_MS = 2100;
  function flushProfile(): void {
    if (!match || !profilePending || now() - profileSentAt < PROFILE_EVERY_MS) return;
    profilePending = false;
    profileSentAt = now();
    match.send(OP.PROFILE, lastProfile);
  }
  let placing: Promise<void> | null = null;
  const status = (s: PlazaStatus, detail = '') => opts.onStatus?.(s, detail);
  const wait = opts.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** Set once the first placement worked: later failures retry here instead of giving up. */
  let started = false;
  let retries = 0;
  let retrying = false;

  /**
   * Re-place with backoff until a shard takes us or the plaza closes. A failed re-placement after
   * a match ended used to leave the player alone in the plaza for good.
   */
  function placeLater(): void {
    if (closed || replaced || match || retrying || !started) return;
    retrying = true;
    const delay = plazaRetryDelay(retries);
    retries += 1;
    void wait(delay).then(() => {
      retrying = false;
      if (closed || replaced || match) return;
      void replace();
    });
  }

  function replace(): Promise<void> {
    return place().then(
      () => {
        retries = 0;
      },
      () => placeLater(),
    );
  }

  /** Do not fight the newer tab: leave the match here too, or the client re-joins it on a reconnect. */
  function standDown(handle: MatchHandle): void {
    if (match !== handle || closed) return;
    replaced = true;
    match = null;
    void handle.leave();
    world.clear();
    status('elsewhere', 'The plaza is open in another tab. Reload this page to come back here.');
  }

  rt.onState((state) => {
    if (closed || replaced) return;
    if (state === 'reconnecting') status('reconnecting', 'Reconnecting to the plaza…');
    else if (state === 'open' && match) status('online', '');
    // Back online with no match (a placement failed while the socket was down): place again.
    else if (state === 'open' && started && !placing) void replace();
    else if (state === 'closed') status('offline', 'Plaza offline');
  });

  function wire(handle: MatchHandle): void {
    handle.onMessage((msg) => {
      if (msg.opCode === OP.REPLACED) {
        standDown(handle);
        return;
      }
      if (match !== handle) return;
      let body: unknown;
      try {
        body = msg.json();
      } catch {
        return;
      }
      if (msg.opCode === OP.SNAPSHOT) {
        const s = parseSnapshot(body);
        if (s) {
          world.applySnapshot(s, now());
          lastSent = null;
          if (lastProfile) profilePending = true;
        }
      } else if (msg.opCode === OP.DELTA) {
        const d = parseDelta(body);
        if (d) world.applyDelta(d, now());
      } else if (msg.opCode === OP.ROSTER) {
        const r = parseRoster(body);
        if (r) world.applyRoster(r);
      } else if (msg.opCode === OP.EMOTE) {
        const e = body as EmoteEvent;
        if (e && typeof e.s === 'number' && typeof e.e === 'string') for (const cb of emoteListeners) cb(e);
      }
    });
    handle.onRejoin(() => status('online', ''));
    handle.onClose((reason) => {
      if (match !== handle || closed) return;
      if (reason === 'kicked') {
        standDown(handle);
        return;
      }
      match = null;
      world.clear();
      if (reason === 'left') return;
      void replace();
    });
  }

  async function placeOnce(): Promise<void> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const prefer = attempt === 0 ? opts.prefer?.() ?? readLast(opts.realm) : undefined;
      try {
        const placed = await rt.rpc<{ matchId: string; shard: number; room: string }>('hub.join', { ...(prefer ? { prefer } : {}), ...(opts.realm === 'plaza' ? {} : { realm: opts.realm }) });
        const handle = await rt.joinMatch({ matchId: placed.matchId });
        match = handle;
        shard = placed.shard;
        room = placed.room;
        writeLast(opts.realm, placed.matchId);
        wire(handle);
        // The first messages arrive inside wire(): the slot may be gone already.
        if (match !== handle) return;
        status('online', '');
        opts.onShard?.({ matchId: placed.matchId, shard, room });
        return;
      } catch (error) {
        lastError = error;
        if (error instanceof HubSdkError && error.code === 'rate_limited') {
          status('waiting', 'Too fast: wait a minute…');
          await wait(60000);
          if (closed) return;
          attempt -= 1;
          continue;
        }
        // A full or vanished shard: ask again without the preference.
        if (error instanceof HubSdkError && (error.code.startsWith('match_rejected') || error.code === 'match_not_found')) continue;
        throw error;
      }
    }
    throw lastError ?? new HubSdkError('match_not_found', 'No plaza shard');
  }

  function place(): Promise<void> {
    if (!placing) {
      placing = placeOnce()
        .catch((error: unknown) => {
          // The error's own words are for developers. Every failure here is tried again (placeLater, or the caller).
          console.error('[plaza] no place', error);
          status('offline', 'Plaza offline. Trying again…');
          throw error;
        })
        .finally(() => {
          placing = null;
        });
    }
    return placing;
  }

  status('connecting', 'Joining the plaza…');
  try {
    await rt.connect();
    await place();
  } catch (error) {
    // The caller retries the whole connection; do not leave this socket behind.
    closed = true;
    if (!opts.realtime) rt.disconnect();
    throw error;
  }
  started = true;

  return {
    realtime: rt,
    world,
    get matchId() { return match?.matchId ?? null; },
    get shard() { return shard; },
    get room() { return room; },
    sendPose(x, y, z, yaw, anim) {
      if (!match) return;
      flushProfile();
      const t = now();
      if (t - lastSentAt < SEND_EVERY_MS) return;
      const body = encodePose(x, y, z, yaw, anim);
      if (samePose(lastSent, body) && t - lastSentAt < KEEPALIVE_MS) return;
      lastSent = body;
      lastSentAt = t;
      match.send(OP.POSE, body);
    },
    profile(look) {
      lastProfile = JSON.stringify({ character: look.character, staff: look.staff, pet: look.pet ?? '', name: look.name ?? '' });
      profilePending = true;
      flushProfile();
    },
    emote(e) {
      match?.send(OP.EMOTE, { e });
    },
    travel(game) {
      match?.send(OP.TRAVEL, { game });
    },
    onEmote(cb) {
      emoteListeners.add(cb);
      return () => {
        emoteListeners.delete(cb);
      };
    },
    close() {
      closed = true;
      rt.disconnect();
    },
  };
}
