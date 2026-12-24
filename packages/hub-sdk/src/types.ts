import type { HubFeature } from './features';
import type { EquipInput, EquipResponse, Inventory, Look } from './inventory';
import type { HubSessionState } from './sessionState';
import type { SignInOptions } from './visit';
import type { FeedbackAccess, FeedbackSubmission } from './feedback';
import { BoardId as BOARDS, GAME_IDS, GAME_RELICS } from './registry.gen.js';

// The games, their Relics and their boards come from registry/games.json (docs/CONTRACTS.md).
export { GAME_IDS };
export type GameId = (typeof GAME_IDS)[number];

/** Earn-once relics. The primary key on the server is (user, relic). */
export const RELIC_IDS = [
  'hpos10i_core',
  'genesis_shard',
  'cones_tip',
  'tinubu_crown',
  'tidebreaker_belt',
  'breakwater_coin',
  'marina_anchor',
  'dragon_scale',
] as const;
export type RelicId = (typeof RELIC_IDS)[number];

/**
 * The four Relics that make the Four Lights. The Tidebreaker Belt (Sproto Fighter), the Breakwater
 * Coin (Sproto Arcade), the Marina Anchor (Sproto Coop Battle) and the Dragon Scale (no game grants
 * it now; accounts that earned it keep it) are Relics too, but they do not count toward the Four
 * Lights, the Hall of Champions or the Four Lights pet.
 */
export const FOUR_LIGHTS_RELIC_IDS = ['hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown'] as const;

/** Each game's Relic. Partial: a game id with no entry cannot grant a Relic. */
export const RELIC_BY_GAME: Partial<Record<GameId, RelicId>> = GAME_RELICS;

/**
 * Nakama leaderboard ids. Sort direction matches the architecture:
 * times are ascending best, XP and meta are set, Sproto wins increment.
 */
export const BoardId = BOARDS;
export type BoardId = (typeof BoardId)[keyof typeof BoardId];

export const BOARD_IDS: readonly BoardId[] = Object.values(BoardId);

/** 10 Tickets = 1 Verse. At most 50 Verse per game per day. */
export const TICKETS_PER_VERSE = 10;
export const VERSE_DAILY_CAP = 50;

/** Mock-only daily earn cap. The real per-event caps arrive with the Go module. */
export const MOCK_TICKET_EARN_CAP = 1000;

/** Portal tickets are single-use and short-lived. */
export const MOCK_TICKET_TTL_SECONDS = 60;

/**
 * One hub gate as `init()` may show it. `unlocked` is cosmetic.
 * The server does not send the missing item ids, and this type has nowhere to put them.
 */
export interface HubGateView {
  gateId: string;
  unlocked: boolean;
  actionType: string;
  /** Allowlisted realm id or session/zone key. Never a URL. */
  target: string | null;
  lockedHintPool: string | null;
}

export interface InitResult {
  playerId: string;
  ranked: boolean;
  relics: RelicId[];
  /**
   * Relic ids the server reports that this SDK version does not know (0.9.0), for example a
   * Relic from a newer hub release. Absent when there are none. Re-vendor the SDK to type them.
   */
  otherRelics?: string[];
  /** Resolved effects for this game only. Empty until the server ships the matrix. */
  effects: Record<string, number | boolean | string>;
  ticketsCapLeft: number;
  /** Nakama server clock at this response, epoch milliseconds. */
  serverTime: number;
  /**
   * Owned union from the server (starters, relic-derived, item_owned, keepsake-derived).
   * Omitted when this response did not come from `profile.get`.
   */
  items?: string[];
  /**
   * The items that a waiting reward has just brought (0.17.0): this `init` sent it.
   * `announceEarned(sdk, init, show, init.newItems ?? [])` tells the player. Absent when there are none. They are in
   * `items` too, unless `items` is missing or empty. A Relic is in `relics` only.
   *
   * After a lost answer it can name an item that the page before has shown already, when the game did not call
   * `reportGoal` again there. An item whose reward was `too_soon`, and goes out later in the visit, is never in it.
   */
  newItems?: string[];
  /**
   * Per-gate unlocked bools. Omitted when this response did not come from `profile.get`.
   * Never includes the server's missing-item list.
   */
  gates?: HubGateView[];
  /** What this hub can do (0.17.0). Absent from an older server and standalone. Ask `supports()`. */
  features?: string[];
  /** Who is signed in (0.17.0). Absent from an older server and standalone. */
  account?: HubAccountView;
  /**
   * Slot to item id: what this player wears here (0.17.0). Absent from an older server and standalone, and when
   * `init` gets no answer after an `equipItem`.
   */
  worn?: Look;
  /** Rewards from earlier play that still wait on this device for this player and game (0.17.0). Absent when there are none. */
  waiting?: number;
}

export interface HubAccountView {
  /** The account name, or null for a guest. */
  name: string | null;
  guest: boolean;
  /** The player has said they are 18 or older. */
  matureOk: boolean;
}

/** Stored once per game on the account. "Not mine" is never stored there, only on the device. */
export type ImportDecision = 'imported';

export interface ImportStatus {
  decision: ImportDecision | null;
  /** Shown in the question, so a player on a shared computer sees whose account it is. */
  accountName: string;
}

export interface EarnResult {
  balance: number;
  capped: boolean;
  /**
   * `false` when nothing was sent because there is no live hub session (standalone play, 0.12.0),
   * with `reason: 'no_session'` and `balance: 0`. Absent on a server answer: the Tickets were
   * recorded (check `capped`). Older SDKs answered `{ balance: 0, capped: false }` with no flag.
   */
  ok?: false;
  reason?: 'no_session';
}

/** Options for `earnTickets` and `reportEvent` (0.12.0). */
export interface EarnOptions {
  /**
   * The run was played in God Mode. Sent as `godMode: true` in the request body; with the server
   * flag `trust_godmode_tickets` on, the server pays no Tickets for it (`tickets.earn` refuses with
   * `god_mode`; `session.event` still grants Relics but pays `tickets: 0`). Omitted or false sends
   * nothing extra, so the request is the same as from an older SDK.
   */
  godMode?: boolean;
}

export interface ExchangeResult {
  /** Verse wallet balance after the exchange. */
  verse: number;
  ticketsLeft: number;
  /** Ticket wallet after the exchange. Same number as ticketsLeft. */
  balance: number;
  /** `noop`: there is no hub session, and nothing was exchanged. */
  receiptId: string;
  /** Verse this game can still earn today. Omitted by older servers. */
  verseCapLeft?: number;
}

export interface SpendResult {
  shop_id: string;
  item_id: string;
  packs: number;
  units: number;
  spent: number;
  balance: number;
}

export interface SellResult {
  shop_id: string;
  item_id: string;
  packs: number;
  units: number;
  credited: number;
  balance: number;
}

export interface TicketBalanceResult {
  balance: number;
  /** Tickets this session can still credit before `session_ticket_cap`. */
  sessionCapLeft: number;
  /** Tickets this game can still credit today before `daily_ticket_cap`. */
  dailyCapLeft: number;
  /** Nakama server clock at this response, epoch milliseconds. */
  serverTime: number;
}

export interface EventResult {
  granted?: RelicId;
  /**
   * Tickets the server credited for this event (0.7.1), for example 20 for a story boss in
   * Sproto Duel or Sproto Fighter. Absent when the event paid nothing (most events, a boss
   * already paid today, a cap), in a standalone or mock session, and from a server that does
   * not send it. A replayed key returns the stored answer, so the same number comes back
   * without a second credit: show it, do not add it to a balance; read `getBalance` for that.
   * From 0.12.0 servers also send `tickets: 0` when the event has a Ticket rule that paid nothing
   * this time (already paid today, a cap, God Mode with `trust_godmode_tickets`).
   */
  tickets?: number;
  /**
   * Cosmetic items (pets) this event granted, from the live server (migration 0030). `[]` when
   * none; absent from a standalone session or an older server. Returned by `reportEvent` since 0.9.0.
   */
  granted_items?: string[];
  /** A Relic the server granted that this SDK version does not know (0.9.0). `granted` stays unset. */
  grantedOther?: string;
}

/** Nakama session from `redeemTicket`. The HTTP key is not involved. */
export interface RedeemedSession {
  token: string;
  refreshToken: string;
}

/**
 * Surface the games call. Outside a redeemed ticket the methods no-op so a
 * game still runs standalone. HPOS10I reaches the same object through
 * `JavaScriptBridge.get_interface("hubSdk")` once `installHubSdk` has run.
 */
export interface HubSdk {
  /**
   * Read `#t=` from the page hash, strip it immediately, and exchange it for a
   * Nakama session using the server key only (`authenticateCustom`, create=false).
   */
  redeemTicket(input: { game: GameId }): Promise<RedeemedSession>;
  init(gameId: GameId): Promise<InitResult>;
  /** `opts.godMode` (0.12.0): see `EarnOptions`. */
  reportEvent(eventId: string, data: object, key: string, opts?: EarnOptions): Promise<EventResult>;
  /**
   * The server decides eligibility (ranked gate, god mode, bounds) and answers with a
   * `ScoreResult`. Errors throw `HubSdkError` (`session_closed`, `not_game_session`,
   * `bad_board`, `bad_score`, `bad_variant`, `implausible_score`, `rate_limited`).
   * Standalone (no session) resolves with nothing.
   */
  submitScore(boardId: string, value: number, meta?: object): Promise<ScoreResult | void>;
  /**
   * Credit Tickets. With no live session it resolves `{ ok: false, reason: 'no_session', balance: 0,
   * capped: false }` and sends nothing (0.12.0). `opts.godMode` (0.12.0): see `EarnOptions`.
   * A `too_soon` refusal (the session is younger than the server's minimum) stays queued and
   * rejects with `HubSdkError` `too_soon` (`retryable`, `retryAt` when the server names one):
   * call again with the same key later, or the next `init` sends it.
   */
  earnTickets(amount: number, reason: string, key: string, opts?: EarnOptions): Promise<EarnResult>;
  exchange(tickets: number, key: string): Promise<ExchangeResult>;
  /** Buy `packs` from `shopId` at the server price per pack. The caller mints `key` once. */
  spendTickets(shopId: string, itemId: string, packs: number, key: string): Promise<SpendResult>;
  /** Sell `packs` back to `shopId` at the server sell price per pack. The caller mints `key` once. */
  sellItem(shopId: string, itemId: string, packs: number, key: string): Promise<SellResult>;
  getTicketBalance(): Promise<TicketBalanceResult>;
  /**
   * Close the session and go back to the hub (`#from=<game>`). Does nothing standalone. From 0.16.0
   * it also goes back when the session ended mid-visit (its refresh was refused).
   */
  exit(reason?: string): void;
  /**
   * Run `callback` at the start of `exit()`, while the session is still open (0.16.0). A progress
   * store attached to this SDK uses it to send its last save. Returns an unsubscribe function.
   */
  onBeforeExit?(callback: () => void): () => void;
  /** The live game session, or null standalone. Optional so older doubles still typecheck. */
  getSession?(): HubSessionInfo | null;
  /** Refresh via /v2/account/session/refresh when within 5 min of expiry; null when standalone. */
  refreshSession?(): Promise<HubSessionInfo | null>;
  /** Public board read (leaderboard.top). Works for any session. */
  getLeaderboard?(boardId: BoardId, opts?: { variant?: string; limit?: number }): Promise<LeaderboardTop>;
  /** This game's cloud save (`save.get`). Standalone resolves `{ data: null, updatedAt: 0 }`. */
  loadSave?(): Promise<SaveResult>;
  /**
   * Replace this game's cloud save (`save.put`). Errors throw `HubSdkError`
   * (`bad_save`, `save_too_large`). Standalone resolves `{ data: null, updatedAt: 0 }`.
   *
   * `ifVersion` (0.13.0) is the `version` this copy was based on (`''` when the load found no
   * save). The server then refuses the write with `save_conflict` when the save changed since;
   * the error's `details` carry the current `data`, `updatedAt` and `version`. Without it the
   * write replaces the save unconditionally, as before. A session that ended mid-visit (its
   * refresh was refused) rejects with `session_closed` (0.13.0) instead of resolving as a no-op.
   */
  writeSave?(data: Record<string, unknown>, opts?: { keepalive?: boolean; ifVersion?: string }): Promise<SaveResult>;
  /**
   * May this player send in-game feedback (`feedback.can`)? Signed-in hub accounts only:
   * standalone play answers `{ ok: false, reason: 'standalone' }`, a guest `sign_in_required`.
   */
  feedbackAccess?(): Promise<FeedbackAccess>;
  /**
   * Send one feedback note (`feedback.submit`) and get its id, e.g. `COOP-0042`. Errors throw
   * `HubSdkError` (`standalone`, `sign_in_required`, `rate_limited`, `empty`, `bad_image`).
   */
  submitFeedback?(input: FeedbackSubmission): Promise<{ id: string }>;

  // --- 0.17.0. Every member below is optional, so an older test double still typechecks. ---

  /** Does this hub have `feature`? False before `init`, standalone and on an older server. Never throws. */
  supports?(feature: HubFeature): boolean;
  /**
   * One RPC on this session, with the SDK's own token refresh. Rejects with `no_session` standalone.
   * It is never queued: rewards go through `reportEvent` and `earnTickets`, which survive a lost answer.
   */
  rpc?<T = unknown>(id: string, body?: object): Promise<T>;
  /** Goes to the hub to sign in and comes back to this page. Works standalone, as a guest and after an ending. */
  signIn?(gameId: GameId, opts?: SignInOptions): void;
  sessionState?(): HubSessionState;
  /** Fires on every change. Returns an unsubscribe function. */
  onSessionState?(listener: (state: HubSessionState) => void): () => void;
  /** Stores the 18+ answer on the account. Rejects with `no_session` standalone. */
  setMatureOk?(ok: boolean): Promise<{ matureOk: boolean }>;
  /** For the progress store. Null when it cannot tell (older server, offline, guest, unverified visit): do not ask. */
  importStatus?(): Promise<ImportStatus | null>;
  recordImport?(decision: ImportDecision): Promise<void>;
  /** The item catalog and what this account owns and wears. Standalone resolves an empty inventory. */
  getInventory?(): Promise<Inventory>;
  /** Puts an item in a slot, or empties it. `ok: false` carries the reason and the stored row. */
  equipItem?(input: EquipInput): Promise<EquipResponse>;
}

/**
 * One cloud save per player per game (`save.get` / `save.put`). The server stores the
 * object as given after checking it is a JSON object of at most `SAVE_MAX_BYTES`.
 * A save never grants Relics, Tickets or items.
 */
export interface SaveResult {
  /** The stored object, or null when this player has no save for this game. */
  data: Record<string, unknown> | null;
  /** Epoch ms of the last write, 0 when there is no save. */
  updatedAt: number;
  /**
   * The stored save's version, for `writeSave(data, { ifVersion })` (0.13.0). Absent when there
   * is no save, and from servers older than this hub release.
   */
  version?: string;
}

/** Largest save the server accepts, in bytes of its JSON text. */
export const SAVE_MAX_BYTES = 16384;

/** Game session handed to realtime (`realtimeFromSdk`). */
export interface HubSessionInfo {
  token: string;
  playerId: string;
  game: GameId;
  ranked: boolean;
  /** Epoch ms from the JWT `exp` claim. */
  expiresAt: number;
}

/** `score.submit` answer. `reason` explains `accepted:false`. */
export interface ScoreResult {
  accepted: boolean;
  posted?: boolean;
  value?: number;
  order?: 'asc' | 'desc';
  /** `guest`: HPOS10I's open board needs an account. */
  reason?: 'god_mode' | 'server_board' | 'unranked' | 'guest';
}

export interface LeaderboardRow { userId: string; name: string; value: number; rank: number }

/** `leaderboard.top` answer: top rows plus the caller's own row. */
export interface LeaderboardTop {
  boardId: string;
  variant: string;
  order: 'asc' | 'desc';
  rows: LeaderboardRow[];
  me: LeaderboardRow | null;
}

/** The one act HPOS10I's board takes, in seconds. The same numbers as `server/modules/src/leaderboard.ts`. */
export const HPOS_ACT_TIME = { zone: 'z1_retro_rush_hills', act: 1, least: 23, most: 1800 } as const;

/** NOBU time-trial floors per Classic level, versioned layout or Chapter 2 level, integer ms (Contract C13). */
export const NOBU_TRIAL_FLOOR_MS: Readonly<Record<'1' | '2' | '3' | '1v2' | '2v2' | '3v2' | '4' | '6' | '5', number>> = {
  '1': 15000, '2': 15000, '3': 12000,
  '1v2': 25700, '2v2': 26000, '3v2': 20600,
  '4': 24000, '6': 30000, '5': 21000,
};
/** NOBU time-trial ceiling, integer ms. */
export const NOBU_TRIAL_CEIL_MS = 1_800_000;

export function isGameId(value: string): value is GameId {
  return (GAME_IDS as readonly string[]).includes(value);
}

/** True when `value` is a stored game id. */
export function canonicalGameId(value: string): GameId | null {
  return isGameId(value) ? value : null;
}

export function isRelicId(value: string): value is RelicId {
  return (RELIC_IDS as readonly string[]).includes(value);
}

export function isBoardId(value: string): value is BoardId {
  return (BOARD_IDS as readonly string[]).includes(value);
}

declare global {
  interface Window {
    hubSdk?: HubSdk;
  }
}
