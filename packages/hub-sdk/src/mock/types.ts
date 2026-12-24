import type { HubSdkEnv } from '../env';
import type { HubSdkError } from '../errors';
import type { HubFeature } from '../features';
import type { ItemDef } from '../inventory';
import type { NakamaClient } from '../nakama';
import type { MockRealtimeServer } from '../realtime/mock';
import type { HubSocial } from '../social';
import type { GameId, SaveResult } from '../types';
import type { HubVisitEnv } from '../visit';

export type MockScope = 'hub' | 'game';

/** What the mock hub keeps about an account's things. Areas read it; games use `MockPlayer`. */
export interface MockOwned {
  /** Relic id to when it was granted (epoch ms). */
  readonly relics: Map<string, number>;
  readonly items: Map<string, { qty: number; at: number; from: 'event' | 'store' | 'meta' }>;
}

/** One account on the mock hub. The same object is returned every time, so a test can hold on to it. */
export interface MockPlayer {
  readonly id: string;
  name: string;
  guest: boolean;
  /** Has said they are 18 or older. */
  matureOk: boolean;
  verse: number;
  /** Ticket balance per game. */
  readonly tickets: Partial<Record<GameId, number>>;
  /** Everything owned: Relics, starters, and items a Relic or a goal gave. */
  readonly items: readonly string[];
  readonly relics: readonly string[];
  /** Hands over a Relic or an item, as the hub's own server would. The only way to get a Verified item here. */
  give(itemId: string): void;
  /** Makes the two accounts friends. */
  befriend(other: MockPlayer | string): void;
  /** The cloud save of one game; with `data`, replaces it, as another device would. */
  save(game: GameId, data?: Record<string, unknown>): SaveResult;
}

export interface MockSession {
  readonly sid: string;
  readonly userId: string;
  readonly game: GameId;
  readonly ranked: boolean;
  readonly ticket: string;
  /** Epoch ms. The one-time ticket is good for 60 s, the session for 6 h. */
  readonly openedAt: number;
  readonly ticketUntil: number;
  readonly leaseUntil: number;
  redeemedAt: number | null;
  closedAt: number | null;
  /** Tickets credited in this session, for the session cap. */
  credited: number;
}

/** What an area's function gets for one call. The caller is always the token's user, never the body's. */
export interface MockCtx {
  readonly player: MockPlayer;
  readonly scope: MockScope;
  /** The session's game, or null for the plaza. Never taken from the body. */
  readonly game: GameId | null;
  readonly session: MockSession | null;
  /** Epoch ms on the mock's clock. */
  readonly now: number;
  readonly hub: MockHubCore;
}

/** Answers with the RPC's body, or throws `HubSdkError(code)` for a refusal. */
export type MockRpc = (ctx: MockCtx, body: Record<string, unknown>) => unknown;

export interface MockPortalRequest {
  game: GameId;
  ranked: boolean;
  travel?: string;
  confirm: boolean;
}

export interface MockEvent {
  eventId: string;
  data: Record<string, unknown>;
  godMode: boolean;
  /** `reported`: a browser sent it. `verified`: the hub's own server saw it. */
  trust: 'reported' | 'verified';
}

/**
 * One area of the mock. An RPC belongs to a feature. Without the feature the area adds nothing to
 * `profile.get`, and the RPC answers as a hub that does not have it: HTTP 404, or `unsupported` when
 * the feature has a switch on the server and that is off.
 */
export interface MockArea {
  name: string;
  rpcs: Partial<Record<HubFeature, Record<string, MockRpc>>>;
  /** The features of this area that a `game.server_flags` row switches on and off. */
  switched?: readonly HubFeature[];
  /** Fields this area adds to `profile.get`. */
  profile?(ctx: MockCtx): Record<string, unknown>;
  /** Runs before `portal.enter` opens anything. Throw to refuse: nothing has changed yet. */
  beforePortal?(ctx: MockCtx, request: MockPortalRequest): void;
  /** Runs in the same step as the new session, before anyone can see it. */
  onPortal?(ctx: MockCtx, request: MockPortalRequest, session: MockSession): void;
  /** Grants the items an event gives, and returns their ids. Runs once per idempotency key. */
  onEvent?(ctx: MockCtx, event: MockEvent): string[];
  onSessionClosed?(hub: MockHubCore, session: MockSession): void;
  /** Runs when the clock was moved with `advance`. */
  onAdvance?(hub: MockHubCore): void;
}

/** The parts of the fake server the areas share. */
export interface MockHubCore {
  readonly realtime: MockRealtimeServer;
  /** From `MockHubOptions`. */
  readonly storyBosses: readonly MockStoryBoss[];
  /** Every item of this hub, by id: the real catalog and the rows from `MockHubOptions.items`. */
  readonly catalog: ReadonlyMap<string, ItemDef>;
  now(): number;
  /** Counted ids: `sid-1`, `party-2`. The same calls give the same ids. */
  nextId(kind: string): string;
  has(feature: HubFeature): boolean;
  /** This hub was built with the feature, and its switch is off. False on a hub from before 0.17.0. */
  isOff(feature: HubFeature): boolean;
  /** Null when there is no such account. `player()` on the hub makes one; this never does. */
  find(userId: string): MockPlayer | null;
  owned(userId: string): MockOwned;
  players(): readonly MockPlayer[];
  /** The player's open game session, if any. */
  openSession(userId: string): MockSession | null;
  sessions(userId: string): readonly MockSession[];
  closeSession(session: MockSession): void;
  /** Refuses every token this account got before now, as a password reset does. */
  revokeTokens(userId: string, scope?: MockScope): void;
  notify(userId: string, notification: { code: number; subject: string; content: Record<string, unknown> }): void;
  /** One area's own state. Made on first use, dropped by `reset()`. */
  state<T>(area: string, make: () => T): T;
}

export interface MockStoryBoss {
  game: GameId;
  boss: string;
  /** What the win gives besides its Tickets. */
  itemId?: string;
}

/** A catalog row for a test. What is left out: a live look for everyone, with the id as its name. */
export type MockItem = Pick<ItemDef, 'id' | 'uses'> & Partial<ItemDef>;

export interface MockHubOptions {
  /**
   * Default: every feature. `[]` acts as a hub from before 0.17.0: no `features` field, no new functions.
   * In a list with other features, a missing `friends.v1` or `party.v1` is switched off: its functions
   * answer `unsupported`. The functions of any other missing feature are not there (HTTP 404).
   */
  features?: HubFeature[];
  /** Default: `Date.now`. */
  now?: () => number;
  /**
   * Story bosses of Sproto Duel and Sproto Fighter that this mock does not know. One is missing in Duel: its id is
   * the name of a real person, and HPOS10I's copy of the SDK must not have such names. On the hub it pays 20 Tickets
   * and gives `pet_presidential_sproto`.
   */
  storyBosses?: readonly MockStoryBoss[];
  /**
   * Items the hub does not have, for cases no real item covers yet: a perk in your game, or an 18+ item with a use
   * there. `player().give(id)` hands one over. An id that exists, or a slot the game does not have, is refused.
   */
  items?: readonly MockItem[];
  /** The account that `enter` and `page` use when none is named. */
  player?: { id?: string; name?: string; guest?: boolean; matureOk?: boolean };
  /**
   * Only for an SDK copy that is not this module's own: the class its errors must have, or that copy
   * takes a refusal for a lost connection. Default: the page's `HubSDK.HubSdkError`, then this copy's.
   */
  HubSdkError?: typeof HubSdkError;
}

export type MockFailure =
  /** No answer in time; nothing was applied. */
  | 'timeout'
  /** The request never left; nothing was applied. */
  | 'offline'
  /** The hub did the work, then the answer was lost. This is the case that pays a reward twice. */
  | 'lost_answer'
  | 'session_closed'
  | { error: string; status?: number; [detail: string]: unknown };

/** `offline`: no request leaves the page. `lost_answer`: the hub does the work, and every answer is lost. */
export type MockNetwork = 'up' | 'offline' | 'lost_answer';

export interface MockEnterOptions {
  /** Account id. Default: the hub's main player. */
  player?: string;
  ranked?: boolean;
  /** A party trip this visit belongs to. */
  travel?: string;
  /** Leave another open game for this trip. */
  confirm?: boolean;
  /** The plaza's own setting. In `low` it adds `g=low`, which `graphicsHint` reads. */
  graphics?: 'high' | 'low';
}

export interface MockPageOptions {
  /** The page's fragment, for example what `enter` or `signIn` returned. */
  hash?: string;
  search?: string;
  /** Default: the hub, when the fragment brings a ticket. `''` acts as a browser that hides it. */
  referrer?: string;
  /** Pages of one device share their local storage. Default: one device for all. */
  device?: string;
}

/** One browser page of a game, without a browser. `env` goes to `createHubSdk`, `visit` to `beginHubVisit`. */
export interface MockPage {
  readonly env: HubSdkEnv;
  readonly visit: HubVisitEnv;
  /** The page's current address, from the path on. */
  address(): string;
  /** Where the page has navigated to (`exit`, `signIn`), or null while it is still open. */
  left(): string | null;
  /** The same tab loads the page again, at `fragment` when given: its storage is kept. */
  reload(fragment?: string): MockPage;
}

/** The plaza, or any page with a hub login, for the other half of a test. */
export interface MockPlaza {
  readonly player: MockPlayer;
  rpc<T = unknown>(id: string, body?: object): Promise<T>;
  readonly social: HubSocial;
}

export interface MockHub {
  /** Pass to `createHubSdk({ client })`: the real SDK then talks to this hub. */
  readonly client: NakamaClient;
  /** Rooms, matchmaking and notifications for the same accounts. */
  readonly realtime: MockRealtimeServer;
  /** An account, made on first use. Without an id: the main player. */
  player(id?: string): MockPlayer;
  /** Opens a game from the plaza and returns the fragment its page starts with: `#t=…`. */
  enter(game: GameId, opts?: MockEnterOptions): Promise<string>;
  /** A page of `game` in a new tab, at `opts.hash` (for example what `enter` returned). */
  page(game: GameId, opts?: MockPageOptions): MockPage;
  /**
   * Plays the hub's sign-in screen. `url` is where `signIn()` sent the page. Returns the fragment
   * the hub sends the player back with. `player` signs in as that account; `cancel` presses Back.
   */
  signIn(url: string, opts?: { player?: string; cancel?: boolean; graphics?: 'high' | 'low' }): Promise<string>;
  plaza(playerId?: string): MockPlaza;
  /**
   * The next `times` calls to `rpc` (default 1; `*` is any) fail this way. With 0, what was planned for `rpc` so
   * far is cancelled, whatever way it was to fail; `*` cancels everything. A name the mock hub does not have throws:
   * the failure would never come, and the test would pass without testing it.
   */
  fail(rpc: string, how: MockFailure, times?: number): void;
  /**
   * The connection of every game page, until the next change. The plaza and `enter()` still reach the hub, so a test
   * can change something meanwhile. Sockets stay open: `realtime.drop(userId)` cuts one. A planned failure waits.
   */
  network(state: MockNetwork): void;
  calls(rpc?: string): readonly { rpc: string; userId: string; body: Record<string, unknown> }[];
  now(): number;
  /** Moves the hub's clock: sessions end, members go away, invites expire. */
  advance(ms: number): void;
  /** Forgets every account, session and call. */
  reset(): void;
}
