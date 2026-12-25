// A fake hub server for a game's own tests and local play. It answers the RPCs of the agreed
// contracts (docs/contracts), in memory, and the real SDK runs on top of it: the outbox, token
// refresh and error handling a game gets here are the ones it gets live.
//
// It never makes a Ticket of SERVER_ONLY_GAME from a browser call: the live hub refuses those for good.
import { HubSdkError, timeoutError } from '../errors';
import { HUB_FEATURES, type HubFeature } from '../features';
import type { NakamaClient } from '../nakama';
import { createMockRealtimeServer, type MockRealtimeServer } from '../realtime/mock';
import { createSocial } from '../social';
import { memoryKeyValue, type KeyValue } from '../storage';
import { bytesToBase64Url } from '../ticket';
import { canonicalGameId, isRelicId, type GameId, type SaveResult } from '../types';
import { coreRpcs, type CoreHost } from './core';
import { GHOST_BODY_MAX, ghostsArea } from './ghosts';
import { identityArea } from './identity';
import { bossesOf, catalogOf, itemsArea, ownedItems } from './items';
import { refuse, sized } from './refuse';
import { makeFriends, socialArea } from './social';
import type {
  MockArea,
  MockCtx,
  MockEnterOptions,
  MockFailure,
  MockHub,
  MockHubCore,
  MockHubOptions,
  MockNetwork,
  MockOwned,
  MockPage,
  MockPageOptions,
  MockPlayer,
  MockPlaza,
  MockRpc,
  MockScope,
  MockSession,
} from './types';

/** The mock's hub address. Games are on `play.hub.test`, as they are on `play.<domain>` live. */
export const MOCK_HUB_URL = 'https://hub.test/';
const TICKET_MS = 60_000;
const LEASE_MS = 6 * 3_600_000;
const ACCESS_MS = 2 * 3_600_000;
const REFRESH_MS = 7 * 86_400_000;
const FIRST_DEVICE = 'device-1';
/** Hubs made in this page, a `reset` included. It is in every token, so no hub accepts the token of another. */
let hubs = 0;

interface Token {
  userId: string;
  scope: MockScope;
  sid: string | null;
  issuedAt: number;
  expiresAt: number;
  /** Counted, so a revoke refuses exactly the tokens made before it, also within one millisecond. */
  n: number;
}

/** What every tab of one browser shares. */
interface Device {
  local: KeyValue;
  /** In place of the browser's outbox, which holds the real hub's rows. */
  outbox: Map<string, unknown>;
}

interface Account {
  player: MockPlayer;
  owned: MockOwned;
  saves: Map<GameId, SaveResult>;
  revoked: Record<MockScope, number>;
}

function encodeToken(token: Token, session: MockSession | null, hub: number): string {
  const claims = {
    tid: `token-${token.n}`,
    uid: token.userId,
    usn: token.userId,
    vrs: session ? { scope: 'game', game: session.game, sid: session.sid, ranked: session.ranked ? '1' : '0' } : { scope: 'hub' },
    iat: Math.floor(token.issuedAt / 1000),
    exp: Math.floor(token.expiresAt / 1000),
  };
  const part = (value: unknown): string => bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}.mock${hub}`;
}

const unauthenticated = (): HubSdkError => new HubSdkError('auth_failed', '{"code":16,"message":"unauthenticated"}', 401);
const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

export function createMockHub(options: MockHubOptions = {}): MockHub {
  const features: readonly HubFeature[] = options.features ?? HUB_FEATURES;
  const clock = options.now ?? (() => Date.now());
  const areas: readonly MockArea[] = [identityArea, itemsArea, socialArea, ghostsArea];
  const catalog = catalogOf(options.items);
  const mainId = options.player?.id ?? 'player-1';
  const scripts = globalThis as { HubSDK?: { HubSdkError?: typeof HubSdkError } };
  const SdkError = options.HubSdkError ?? scripts.HubSDK?.HubSdkError ?? HubSdkError;

  let number = (hubs += 1);
  let offset = 0;
  let counters = new Map<string, number>();
  let accounts = new Map<string, Account>();
  let sessions: MockSession[] = [];
  let usedTickets = new Set<string>();
  let tokens = new Map<string, Token>();
  let refreshTokens = new Map<string, Token>();
  let states = new Map<string, unknown>();
  let devices = new Map<string, Device>();
  let failures: { rpc: string; how: MockFailure; left: number }[] = [];
  let network: MockNetwork = 'up';
  let log: { rpc: string; userId: string; body: Record<string, unknown> }[] = [];
  let realtime = newRealtime();

  const now = (): number => clock() + offset;

  function newRealtime(): MockRealtimeServer {
    return createMockRealtimeServer({
      now: () => clock() + offset,
      // A socket belongs to the page the player is on: their game while a session is open, else the plaza.
      rpc: ({ userId }, id, body) => {
        const session = core.openSession(userId);
        return dispatch(id, context(userId, session?.redeemedAt ? session : null), (body ?? {}) as Record<string, unknown>);
      },
    });
  }

  function nextId(kind: string): string {
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    return `${kind}-${n}`;
  }

  function account(id: string, given: MockHubOptions['player'] = {}): Account {
    const known = accounts.get(id);
    if (known) return known;
    const seed = id === mainId ? { name: 'Player One', ...options.player } : given;
    const owned: MockOwned = { relics: new Map(), items: new Map() };
    const saves = new Map<GameId, SaveResult>();
    const player: MockPlayer = {
      id,
      name: seed.name ?? id,
      guest: seed.guest ?? false,
      matureOk: seed.matureOk ?? false,
      verse: 0,
      tickets: {},
      get relics() {
        return [...owned.relics.keys()];
      },
      get items() {
        return ownedItems(owned).map((item) => item.id);
      },
      give(itemId) {
        if (isRelicId(itemId)) {
          if (!owned.relics.has(itemId)) owned.relics.set(itemId, now());
          return;
        }
        if (!catalog.has(itemId)) throw new Error(`The hub has no item "${itemId}"`);
        if (!player.items.includes(itemId)) owned.items.set(itemId, { qty: 1, at: now(), from: 'event' });
      },
      befriend(other) {
        const id2 = typeof other === 'string' ? account(other).player.id : other.id;
        makeFriends(core, id, id2);
      },
      save(game, data) {
        const current = saves.get(game) ?? { data: null, updatedAt: 0 };
        if (data === undefined) return copy(current);
        const version = `mock-${Number((current.version ?? 'mock-0').slice(5)) + 1}`;
        const next = { data: copy(data), updatedAt: now(), version };
        saves.set(game, next);
        return copy(next);
      },
    };
    const made: Account = { player, owned, saves, revoked: { hub: 0, game: 0 } };
    accounts.set(id, made);
    return made;
  }

  const playerOf = (id: string = mainId): MockPlayer => account(id).player;

  function end(session: MockSession): void {
    if (session.closedAt !== null) return;
    session.closedAt = now();
    for (const area of areas) area.onSessionClosed?.(core, session);
  }

  const core: MockHubCore = {
    get realtime() {
      return realtime;
    },
    storyBosses: bossesOf(options.storyBosses, catalog),
    catalog,
    now,
    nextId,
    // Parties need the heartbeat of friends, and are off without them.
    has: (feature) => features.includes(feature) && (feature !== 'party.v1' || features.includes('friends.v1')),
    isOff: (feature) => features.length > 0 && !core.has(feature) && areas.some((area) => area.switched?.includes(feature)),
    // The main player is there from the start: others can find them before a test has named them.
    find: (id) => (id === mainId ? account(id) : accounts.get(id))?.player ?? null,
    owned: (id) => account(id).owned,
    players: () => [account(mainId), ...accounts.values()].map((a) => a.player).filter((player, i, all) => all.indexOf(player) === i),
    openSession: (userId) => sessions.find((s) => s.userId === userId && s.closedAt === null) ?? null,
    sessions: (userId) => sessions.filter((s) => s.userId === userId),
    closeSession(session) {
      usedTickets.add(session.ticket);
      end(session);
    },
    revokeTokens(userId, scope) {
      const { revoked } = account(userId);
      const upTo = counters.get('token') ?? 0;
      if (scope !== 'game') revoked.hub = upTo;
      if (scope !== 'hub') revoked.game = upTo;
    },
    notify: (userId, notification) => realtime.notify?.(userId, notification),
    state<T>(area: string, make: () => T): T {
      if (!states.has(area)) states.set(area, make());
      return states.get(area) as T;
    },
  };

  function context(userId: string, session: MockSession | null): MockCtx {
    return { player: playerOf(userId), scope: session ? 'game' : 'hub', game: session?.game ?? null, session, now: now(), hub: core };
  }

  function issue(userId: string, session: MockSession | null): { token: string; refreshToken: string } {
    nextId('token');
    const token: Token = { userId, scope: session ? 'game' : 'hub', sid: session?.sid ?? null, issuedAt: now(), expiresAt: now() + ACCESS_MS, n: counters.get('token')! };
    const access = encodeToken(token, session, number);
    const refreshToken = `refresh-${number}-${token.n}`;
    tokens.set(access, token);
    refreshTokens.set(refreshToken, { ...token, expiresAt: now() + REFRESH_MS });
    return { token: access, refreshToken };
  }

  /** The token's owner, or null when it is unknown, too old or revoked. */
  function check(token: Token | undefined): Token | null {
    if (!token || token.expiresAt <= now()) return null;
    return token.n <= account(token.userId).revoked[token.scope] ? null : token;
  }

  const host: CoreHost = {
    openPortal(ctx, request) {
      for (const area of areas) area.beforePortal?.(ctx, request);
      // As on the hub, a ticket that is still out stays good after this: see `authenticateCustom`.
      for (const session of sessions) if (session.userId === ctx.player.id) end(session);
      const session: MockSession = {
        sid: nextId('sid'),
        userId: ctx.player.id,
        game: request.game,
        ranked: request.ranked,
        ticket: nextId('ticket'),
        openedAt: ctx.now,
        ticketUntil: ctx.now + TICKET_MS,
        leaseUntil: ctx.now + LEASE_MS,
        redeemedAt: null,
        closedAt: null,
        credited: 0,
      };
      sessions.push(session);
      for (const area of areas) area.onPortal?.(ctx, request, session);
      return session;
    },
    profile(ctx) {
      if (!features.length) return {};
      const extra: Record<string, unknown> = { features: features.filter(core.has) };
      for (const area of areas) Object.assign(extra, area.profile?.(ctx));
      return extra;
    },
    grant: (ctx, event) => areas.flatMap((area) => area.onEvent?.(ctx, event) ?? []),
  };
  const base = coreRpcs(host);

  /** The names a failure can be planned for: the functions of all features, on or off, and the three logins. */
  const names = new Set(['*', 'authenticateDevice', 'authenticateCustom', 'sessionRefresh', ...Object.keys(base), ...areas.flatMap((area) => Object.values(area.rpcs).flatMap((rpcs) => Object.keys(rpcs ?? {})))]);
  const groups = new Set([...names].map((name) => name.split('.')[0]!));

  const switchedOff: MockRpc = () => {
    throw refuse('unsupported', 'This is switched off');
  };

  function find(id: string): MockRpc | null {
    if (Object.prototype.hasOwnProperty.call(base, id)) return base[id]!;
    for (const area of areas) {
      for (const [feature, rpcs] of Object.entries(area.rpcs)) {
        if (!rpcs || !Object.prototype.hasOwnProperty.call(rpcs, id)) continue;
        if (core.has(feature)) {
          return (ctx, body) => {
            sized(body, id === 'ghosts.put' ? GHOST_BODY_MAX : undefined);
            return rpcs[id]!(ctx, body);
          };
        }
        if (core.isOff(feature)) return switchedOff;
      }
    }
    return null;
  }

  function dispatch(id: string, ctx: MockCtx, body: Record<string, unknown>): unknown {
    const fn = find(id);
    // Nakama's answer for a function this server does not have: how a new game sees an older hub.
    if (!fn) throw new HubSdkError('rpc_failed', `{"code":5,"message":"RPC function not found: ${id}"}`, 404);
    return copy(fn(ctx, body)) ?? {};
  }

  /** The next planned failure of this call. A refusal is the RPC's own answer, so `admit` lets the caller in first. */
  function takeFailure(rpc: string, admit?: () => void): MockFailure | null {
    const planned = failures.find((f) => f.left > 0 && (f.rpc === rpc || f.rpc === '*'));
    if (!planned) return null;
    const { how } = planned;
    if (how === 'session_closed' || (typeof how === 'object' && how.status === undefined)) admit?.();
    planned.left -= 1;
    return how;
  }

  /** One request, refused with the error class of the SDK copy that asked. */
  async function request<T>(rpc: string, userId: string, body: Record<string, unknown>, run: () => T, admit?: () => void, scope: MockScope = 'game'): Promise<T> {
    try {
      return await answer(rpc, userId, body, run, admit, scope);
    } catch (error) {
      if (SdkError === HubSdkError || !(error instanceof HubSdkError)) throw error;
      throw new SdkError(error.code, error.message, error.status, error.capLeft, error.sessionCapLeft, error.dailyCapLeft, error.details);
    }
  }

  /** The pretend network: a request takes a moment, and may fail as planned. */
  async function answer<T>(rpc: string, userId: string, body: Record<string, unknown>, run: () => T, admit: (() => void) | undefined, scope: MockScope): Promise<T> {
    log.push({ rpc, userId, body: copy(body) });
    const how = network !== 'up' && scope === 'game' ? network : takeFailure(rpc, admit);
    await Promise.resolve();
    if (how === 'timeout') throw timeoutError('Hub request', 15_000);
    if (how === 'offline') throw new TypeError('Failed to fetch');
    if (how === 'session_closed') throw refuse('session_closed');
    if (how && typeof how === 'object') {
      const { error, status, ...details } = how;
      if (status !== undefined) throw new HubSdkError(error, error, status);
      throw refuse(error, error, details);
    }
    if (how === 'lost_answer') {
      try {
        run();
      } catch {
        // A refusal is lost as well.
      }
      throw new TypeError('Failed to fetch');
    }
    return run();
  }

  function deviceOf(id: string): Device {
    const known = devices.get(id) ?? { local: memoryKeyValue(), outbox: new Map() };
    devices.set(id, known);
    return known;
  }

  const client: NakamaClient = {
    get outbox() {
      return deviceOf(FIRST_DEVICE).outbox;
    },

    async authenticateDevice(deviceId) {
      return request('authenticateDevice', '', { deviceId }, () => {
        const userId = `guest-${deviceId}`;
        if (!accounts.has(userId)) account(userId, { guest: true, name: userId });
        return { ...issue(userId, null), userId };
      }, undefined, 'hub');
    },

    async authenticateCustom(id, _create, vars) {
      return request('authenticateCustom', '', { id, ...vars }, () => {
        const session = sessions.find((s) => `t:${s.ticket}` === id);
        // Used, expired, unknown and wrong-game tickets all get the same answer, as from Nakama.
        if (!session || usedTickets.has(session.ticket) || session.ticketUntil <= now()) throw unauthenticated();
        // The hub uses the ticket up before it compares the game.
        usedTickets.add(session.ticket);
        if (session.game !== vars?.game) throw unauthenticated();
        // A newer portal may have closed the session. The login still works, and the first change gets `session_closed`.
        if (session.closedAt === null) session.redeemedAt = now();
        return { ...issue(session.userId, session), userId: session.userId };
      });
    },

    async sessionRefresh(refreshToken) {
      const known = refreshTokens.get(refreshToken);
      return request('sessionRefresh', known?.userId ?? '', {}, () => {
        const token = check(known);
        if (!token) throw unauthenticated();
        return issue(token.userId, sessions.find((s) => s.sid === token.sid) ?? null);
      }, undefined, known?.scope);
    },

    async rpc<T>(id: string, body: object, opts?: { token?: string }): Promise<T> {
      if (!opts?.token) throw new HubSdkError('unauthorized', 'Missing session');
      const known = tokens.get(opts.token);
      const wire = copy(body) as Record<string, unknown>;
      const owner = (): Token => {
        const token = check(known);
        if (!token) throw new HubSdkError('rpc_failed', '{"code":16,"message":"Auth token invalid"}', 401);
        return token;
      };
      const run = (): T => {
        const token = owner();
        return dispatch(id, context(token.userId, sessions.find((s) => s.sid === token.sid) ?? null), wire) as T;
      };
      return request(id, known?.userId ?? '', wire, run, owner, known?.scope);
    },
  };

  function plaza(playerId?: string): MockPlaza {
    const player = playerOf(playerId);
    let login = issue(player.id, null);
    const rpc = async <T = unknown>(id: string, body: object = {}): Promise<T> => {
      // A plaza left open renews its login by itself; a revoked one stays refused.
      const held = tokens.get(login.token);
      if (held && held.expiresAt <= now() && check(refreshTokens.get(login.refreshToken))) login = issue(player.id, null);
      return client.rpc<T>(id, body, { token: login.token });
    };
    let social: MockPlaza['social'] | null = null;
    return {
      player,
      rpc,
      get social() {
        return (social ??= createSocial({ rpc, supports: core.has }));
      },
    };
  }

  function page(game: GameId, opts: MockPageOptions = {}, tab: KeyValue = memoryKeyValue()): MockPage {
    const { local, outbox } = deviceOf(opts.device ?? FIRST_DEVICE);
    const location = { host: `play.${new URL(MOCK_HUB_URL).host}`, pathname: `/${game}/`, search: opts.search ?? '', hash: opts.hash ?? '' };
    const referrer = opts.referrer ?? (/(^#|&)(t|signin)=/.test(location.hash) ? MOCK_HUB_URL : '');
    let gone: string | null = null;
    const replaceUrl = (url: string): void => {
      const next = new URL(url, `https://${location.host}${location.pathname}`);
      location.pathname = next.pathname;
      location.search = next.search;
      location.hash = next.hash;
    };
    const visit = { hubUrl: MOCK_HUB_URL, session: tab, now, referrer, location, replaceUrl };
    return {
      visit,
      env: {
        client: { ...client, outbox },
        hubUrl: MOCK_HUB_URL,
        local,
        session: tab,
        now,
        visit,
        readHash: () => location.hash,
        writeHash: (hash) => {
          location.hash = hash;
        },
        assign: (url) => {
          gone = url;
        },
        releasePointer: () => undefined,
        clearBeforeUnload: () => undefined,
      },
      address: () => `${location.pathname}${location.search}${location.hash}`,
      left: () => gone,
      reload: (fragment) => page(game, { ...opts, search: location.search, hash: fragment ?? location.hash, referrer: undefined }, tab),
    };
  }

  const lowHint = (graphics?: 'high' | 'low'): string => (graphics === 'low' ? '&g=low' : '');

  const hub: MockHub = {
    client,
    get realtime() {
      return realtime;
    },
    player: playerOf,
    page: (game, opts) => page(game, opts),
    plaza,

    async enter(game, opts: MockEnterOptions = {}) {
      const body: Record<string, unknown> = { game, ranked: opts.ranked === true };
      if (opts.travel) {
        delete body.ranked;
        body.travel = opts.travel;
      }
      if (opts.confirm) body.confirm = true;
      const { ticket } = await plaza(opts.player).rpc<{ ticket: string }>('portal.enter', body);
      return `#t=${ticket}${lowHint(opts.graphics)}`;
    },

    async signIn(url, opts = {}) {
      const params = new URLSearchParams(new URL(url, MOCK_HUB_URL).hash.slice(1));
      const game = canonicalGameId(params.get('signin') ?? '');
      const state = params.get('state') ?? '';
      if (!game || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw new Error(`The hub opens the plaza for "${url}": that is no sign-in request`);
      const rest = `&state=${state}${lowHint(opts.graphics)}`;
      if (opts.cancel) return `#signin=cancelled${rest}`;
      const { ticket } = await plaza(opts.player).rpc<{ ticket: string }>('portal.enter', { game, ranked: false });
      return `#t=${ticket}${rest}`;
    },

    fail(rpc, how, times = 1) {
      // A game's own functions, such as `racer.room_create`, are not in the mock, and `sdk.rpc` can call them all the same.
      const group = /^([a-z]\w*)\.[a-z]/.exec(rpc)?.[1];
      if (!names.has(rpc) && (!group || groups.has(group))) throw new Error(`The mock hub has no function "${rpc}", so that failure would never come. Use the hub's name, such as "loadout.equip", or "*"`);
      if (times > 0) failures.push({ rpc, how, left: times });
      else failures = failures.filter((planned) => rpc !== '*' && planned.rpc !== rpc);
    },
    network(state) {
      network = state;
    },
    calls: (rpc) => log.filter((call) => rpc === undefined || call.rpc === rpc),
    now,
    advance(ms) {
      offset += ms;
      for (const area of areas) area.onAdvance?.(core);
    },
    reset() {
      number = hubs += 1;
      offset = 0;
      counters = new Map();
      accounts = new Map();
      sessions = [];
      usedTickets = new Set();
      tokens = new Map();
      refreshTokens = new Map();
      states = new Map();
      devices = new Map();
      failures = [];
      network = 'up';
      log = [];
      realtime = newRealtime();
    },
  };
  return hub;
}

