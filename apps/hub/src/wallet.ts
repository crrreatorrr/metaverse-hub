import { TICKETS_PER_VERSE, VERSE_DAILY_CAP } from '@metaverse/hub-sdk';
import { loginRefused } from './auth';
import { WALLETS } from './registry.gen';

/**
 * Hub Wallet (plan item B1): Tickets per game and the exchange to Verse, from the plaza.
 * Pure helpers shared by the menu and the tests. The server (verse.exchange, tickets.balances)
 * decides every amount; this only works out what to offer and keeps retry keys.
 */

/**
 * A wallet's game. Sproto Shooter is no longer a game, but its Ticket wallet stays so those Tickets can
 * still become Verse and pay for pets.
 */
export type WalletGameId = (typeof WALLETS)[number]['id'];

/** The Ticket wallets, in menu order. Matches `HubRpc.WALLET_GAMES` on the server. Sproto Open World and Sproto Racer earn no Tickets and have no row. */
export const WALLET_GAMES: readonly { id: WalletGameId; label: string }[] = WALLETS;

export interface WalletRow {
  game: WalletGameId;
  label: string;
  /** Tickets held in this game's wallet. */
  balance: number;
  /** Verse this game can still give today (UTC). */
  verseCapLeft: number;
}

export interface WalletState {
  rows: WalletRow[];
  verse: number;
  /** False while the server's `hub_exchange` flag is off for this account: balances show, exchange waits. */
  exchangeEnabled: boolean;
}

/** `tickets.balances` answer. Unknown games are dropped; a missing game reads as an empty wallet. */
export interface BalancesAnswer {
  wallets?: { game?: string; balance?: number; verseCapLeft?: number }[];
  verse?: number;
  exchangeEnabled?: boolean;
}

function whole(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

export function walletFromAnswer(answer: BalancesAnswer): WalletState {
  const byGame = new Map((answer.wallets ?? []).map((wallet) => [wallet.game, wallet]));
  return {
    rows: WALLET_GAMES.map(({ id, label }) => {
      const wallet = byGame.get(id);
      return {
        game: id,
        label,
        balance: whole(wallet?.balance, 0),
        verseCapLeft: Math.min(VERSE_DAILY_CAP, whole(wallet?.verseCapLeft, VERSE_DAILY_CAP)),
      };
    }),
    verse: whole(answer.verse, 0),
    // Only an explicit true opens the buttons: an older server or a missing field keeps them closed.
    exchangeEnabled: answer.exchangeEnabled === true,
  };
}

export interface ExchangeOffer {
  /** Tickets to send: the largest multiple of 10 within the balance and today's cap. 0 means no offer. */
  tickets: number;
  verse: number;
  /** Why there is no offer. */
  blocked: 'none' | 'need_tickets' | 'cap';
}

export function exchangeOffer(balance: number, verseCapLeft: number): ExchangeOffer {
  const affordable = Math.floor(Math.max(0, balance) / TICKETS_PER_VERSE);
  const room = Math.max(0, Math.floor(verseCapLeft));
  const verse = Math.min(affordable, room);
  if (verse > 0) return { tickets: verse * TICKETS_PER_VERSE, verse, blocked: 'none' };
  return { tickets: 0, verse: 0, blocked: affordable > 0 ? 'cap' : 'need_tickets' };
}

export function offerLabel(offer: ExchangeOffer): string {
  if (offer.blocked === 'cap') return 'Daily cap reached';
  if (offer.blocked === 'need_tickets') return `Need ${TICKETS_PER_VERSE} Tickets`;
  return `Exchange ${offer.tickets} for ${offer.verse} Verse`;
}

export const WALLET_RATE_LINE = `${TICKETS_PER_VERSE} Tickets = 1 Verse · up to ${VERSE_DAILY_CAP} Verse from each game per day`;
export const WALLET_CLOSED_TEXT = 'Exchanging Tickets in the plaza is not open yet. Your Tickets are safe in each game.';
export const WALLET_CLOSED_LABEL = 'Not open yet';
export const WALLET_OFFLINE_TEXT = 'The wallet needs the hub server. Offline: playing solo.';

/** verse.exchange answer on success. */
export interface ExchangeAnswer {
  verse: number;
  gained?: number;
  ticketsLeft: number;
  verseCapLeft: number;
}

/** Apply a finished exchange to the shown state. */
export function applyExchange(state: WalletState, game: WalletGameId, answer: ExchangeAnswer): WalletState {
  return {
    exchangeEnabled: state.exchangeEnabled,
    verse: whole(answer.verse, state.verse),
    rows: state.rows.map((row) => row.game === game
      ? { ...row, balance: whole(answer.ticketsLeft, row.balance), verseCapLeft: whole(answer.verseCapLeft, row.verseCapLeft) }
      : row),
  };
}

/** Sentence for a refused exchange. `code` is the server's error code. */
export function exchangeErrorText(code: string): string {
  switch (code) {
    case 'exchange_off': return WALLET_CLOSED_TEXT;
    case 'verse_cap': return "That would pass today's Verse cap for this game.";
    case 'insufficient_tickets': return 'Not enough Tickets in that wallet.';
    case 'below_rate': return `It takes ${TICKETS_PER_VERSE} Tickets to make 1 Verse.`;
    case 'rate_limited': return 'Too many requests. Try again in a moment.';
    default: return 'The exchange did not go through. Nothing was taken.';
  }
}

/**
 * Idempotency keys for exchanges. A request keeps its key until the server answers it (success or a
 * refusal), so a retry after a dropped connection replays the same request instead of exchanging twice.
 */
export function createExchangeKeys(newKey: () => string): {
  keyFor(game: WalletGameId, tickets: number): string;
  settle(game: WalletGameId, tickets: number): void;
} {
  const pending = new Map<string, string>();
  const slot = (game: WalletGameId, tickets: number) => `${game}:${tickets}`;
  return {
    keyFor(game, tickets) {
      const at = slot(game, tickets);
      let key = pending.get(at);
      if (!key) {
        key = newKey();
        pending.set(at, key);
      }
      return key;
    },
    settle(game, tickets) {
      pending.delete(slot(game, tickets));
    },
  };
}

/**
 * True when `error` is the server's answer to the request (a refusal in the reply body), so the
 * request is finished and its key can go. A network failure, an HTTP error and a request
 * timeout (the SDK's `timeout`, which has no HTTP status either) are not answers: the server
 * may still apply the request, so the key must stay for a replay.
 */
export function serverAnswered(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, status, name } = error as { code?: unknown; status?: unknown; name?: unknown };
  if (name !== 'HubSdkError' || typeof code !== 'string') return false;
  return status === undefined && code !== 'timeout' && code !== 'rpc_failed';
}

/**
 * Settle the exchange key when the request itself finishes, not when the caller stops waiting.
 * The wallet gives up after a client-side timeout while the request may still land; the key
 * used to stay pending after that late success, so the same amount offered later (another day)
 * replayed the old stored answer instead of exchanging.
 */
export function settleWhenAnswered<T>(
  keys: { settle(game: WalletGameId, tickets: number): void },
  game: WalletGameId,
  tickets: number,
  request: Promise<T>,
): Promise<T> {
  request.then(
    () => keys.settle(game, tickets),
    (error: unknown) => {
      if (serverAnswered(error)) keys.settle(game, tickets);
    },
  );
  return request;
}

/**
 * Which keys have been sent with a request that may have gone through: every one, until the hub turns it
 * down. A refused login turns it down too, although the key then stays for the retry.
 */
export function createOpenSends<T>(): {
  /** Counts a request that goes out with `key`. */
  watch(key: string, request: Promise<T>): Promise<T>;
  has(key: string): boolean;
  /** What the hub has said if one of them did go through. */
  answer(key: string): T | undefined;
} {
  const open = new Map<string, number>();
  const answers = new Map<string, T>();
  const add = (key: string, by: number) => open.set(key, (open.get(key) ?? 0) + by);
  return {
    watch(key, request) {
      add(key, 1);
      request.then(
        (answer) => answers.set(key, answer),
        (error: unknown) => { if (loginRefused(error) || serverAnswered(error)) add(key, -1); },
      );
      return request;
    },
    has: (key) => (open.get(key) ?? 0) > 0,
    answer: (key) => answers.get(key),
  };
}

/** The login was refused, but an earlier send of the same key may have gone through. The key makes a retry safe. */
export function unconfirmedText(what: 'exchange' | 'purchase', renewed: boolean): string {
  return `The hub has not confirmed the ${what} yet. ${renewed ? 'Try' : 'Sign in again, then try'} again. You will not pay twice.`;
}
