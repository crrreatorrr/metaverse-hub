/**
 * Every sentence the player reads about friends, parties and trips. The hub answers with codes
 * (docs/contracts/social-travel.md §4, §4.1, §5.5, §5.6); a code itself never reaches the player.
 * Pure: no DOM.
 */
import type { PartyMember, PartyView, Place, ReportReason, SeatState, TravelView } from '@metaverse/hub-sdk';

export const FALLBACK_TEXT = 'That did not work. Try again in a moment.';
export const SILENT_TEXT = 'The hub is not answering. Try again in a moment.';

/** What an error carries besides its code. */
interface About {
  details: Record<string, unknown>;
  /** ms until the hub takes the same request again. 0 when it did not say. */
  wait: number;
}

function waitText(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 90) return seconds === 1 ? '1 second' : `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 90) return `${minutes} minutes`;
  return `${Math.ceil(minutes / 60)} hours`;
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

const TEXTS: Record<string, string | ((about: About) => string)> = {
  // Any call
  unauthorized: 'Please log in again.',
  wrong_scope: 'This page is out of date. Reload it and try again.',
  not_hub_session: 'This page is out of date. Reload it and try again.',
  session_closed: 'This page is out of date. Reload it and try again.',
  bad_json: 'The hub did not understand that. Reload the page and try again.',
  unsupported: 'This is switched off right now.',
  rate_limited: ({ wait }) => (wait > 0 ? `Not so fast. Try again in ${waitText(wait)}.` : 'Not so fast. Wait a moment and try again.'),
  maintenance: ({ wait }) => (wait > 0 ? `The hub is being updated. Try again in ${waitText(wait)}.` : 'The hub is being updated. Try again soon.'),
  timeout: SILENT_TEXT,
  network: SILENT_TEXT,

  // Friends, blocks and reports
  not_found: 'That player is not there any more.',
  self: 'That is you!',
  sign_in_required: 'Sign up or log in to do that.',
  muted: 'You cannot send friend requests right now.',
  blocked_by_you: 'You blocked this player. Unblock them first.',
  friends_full: 'Your friends list is full. Remove someone first.',
  requests_full: 'Too many of your requests are still waiting. Cancel one first.',
  blocks_full: 'Your block list is full. Unblock someone first.',
  bad_target: 'You cannot report this player.',
  bad_reason: 'Pick a reason first.',

  // Parties
  not_leader: 'Only the party leader can do that.',
  party_full: 'That party is full.',
  not_allowed: 'You cannot invite this player right now.',
  invite_invalid: 'This invite is not open any more.',
  not_in_party: 'You are not in a party any more.',
  bad_game: 'That game is not open.',
  bad_options: 'The party cannot start this game like that.',
  party_too_large: ({ details }) => (count(details.seats) ? `Only ${count(details.seats)} can play this together. Pick who goes.` : 'Your party is too big for this game.'),
  party_too_small: ({ details }) => (count(details.min) > 1 ? `This game needs at least ${count(details.min)} players.` : 'Your party is too small for this game.'),
  members_unavailable: 'Someone you picked cannot come right now.',
  game_unavailable: 'This game is closed right now.',

  // Going there (portal.enter)
  not_on_travel: 'You are not on this trip any more.',
  travel_wrong_game: 'Your party is going somewhere else now.',
  travel_closed: 'This trip is over.',
  already_travelling: 'You are already on this trip. If the game is open in another window, it closes there.',
  in_game: 'You have a game open in another window. That run ends if you go.',
  mature_required: 'This game is for players who are 18 or older.',
  GATE_LOCKED: 'This game is still locked for you.',
};

function field(error: unknown, key: string): unknown {
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>)[key] : undefined;
}

/** The hub's code, or `network` when no answer came at all, or '' for anything else. */
export function codeOf(error: unknown): string {
  const code = field(error, 'code');
  // The gate refusal has arrived both ways (core/launch-errors.ts).
  if (field(error, 'message') === 'GATE_LOCKED') return 'GATE_LOCKED';
  if (typeof code === 'string' && Object.hasOwn(TEXTS, code)) return code;
  const status = field(error, 'status');
  // fetch() rejects with a TypeError when the server cannot be reached; a proxy's page is no JSON.
  if (error instanceof TypeError || error instanceof SyntaxError || (typeof status === 'number' && status >= 500)) return 'network';
  if (status === 401) return 'unauthorized';
  return '';
}

/** True when `code` has its own sentence. */
export const hasText = (code: string): boolean => Object.hasOwn(TEXTS, code);

/** The sentence for a failed call. `here` replaces single sentences where the place says more. */
export function errorText(error: unknown, now: number, here: Record<string, string> = {}): string {
  const code = codeOf(error);
  if (!code) return FALLBACK_TEXT;
  if (Object.hasOwn(here, code)) return here[code]!;
  const text = TEXTS[code]!;
  if (typeof text === 'string') return text;
  const details = field(error, 'details');
  const retryAt = field(error, 'retryAt');
  return text({
    details: typeof details === 'object' && details !== null ? (details as Record<string, unknown>) : {},
    wait: typeof retryAt === 'number' ? Math.max(0, retryAt - now) : 0,
  });
}

// ---------- Where someone is

/** Above places that nobody can check now (link.ts). */
/** Why the trip card does not count down, by where the player is writing. */
export const WAIT_TEXTS = {
  chat: 'This waits until you close the chat.',
  panel: 'This waits until you are done writing.',
  window: 'This waits until you close the window.',
} as const;

export const OLD_TEXTS = {
  silent: 'No news from the hub. This may be old.',
  login: 'Your login has ended. This may be old.',
} as const;

export function placeText(place: Pick<Place, 'where' | 'game'> | undefined, gameName: (id: string) => string | undefined): string {
  if (!place || place.where === 'offline') return 'Offline';
  if (place.where === 'plaza') return 'In the plaza';
  const name = place.game && gameName(place.game);
  return name ? `In ${name}` : 'In a game';
}

// ---------- Seats on a trip

const SEAT_CODES: Record<string, string> = {
  away: 'Was away',
  gate_locked: 'Has not unlocked it yet',
  not_open: 'Cannot play it yet',
  removed: 'Left the party',
  too_late: 'Did not come in time',
  party_too_small: 'Too few players came',
  room_ended: 'The game was over',
  already_in_match: 'Still in another match',
  version_mismatch: 'Has to reload the game',
  room_failed: 'Has to reload the game',
  game_unavailable: 'The game is closed',
};

/** How far a member is. `solo`: the game has no room for a party, so an open page is all there is. */
export function seatText(state: SeatState, code: string | undefined, solo: boolean): string {
  if (state === 'declined') return 'Stays here';
  if (state === 'failed') return (code && SEAT_CODES[code]) || 'Did not get in';
  if (state === 'joined' || (state === 'entered' && solo && !code)) return 'In the game';
  if (state === 'entered') return (code && SEAT_CODES[code]) || 'Loading';
  return 'Getting ready';
}

/** A trip takes players for this long (docs/contracts/social-travel.md §5.5). */
const TRIP_MS = 600_000;
/** Until this long after the last beat of the plaza, the hub still has somebody there who has left it (§5.3). */
const PLACE_MS = 150_000;

/** From then on, "in the plaza" is true of everybody who set out when the trip began. */
export function placesSureAt(travel: TravelView): number {
  return travel.enterBy - TRIP_MS + PLACE_MS;
}

/**
 * What a row of the party says. A seat stays with its player until the trip is over, also when they walk in the
 * plaza again: then it says where they are. Whoever is on the way counts as in the plaza until the game's page
 * reports, so a seat that has only been entered goes by the place once that is not in doubt any more.
 * `here`: the row of the player who reads it, with a seat they can take again.
 */
export function memberText(member: PartyMember, travel: PartyView['travel'], gameName: (id: string) => string | undefined, now: number, here: boolean): string {
  const place = member.state === 'away' ? 'Away' : placeText(member, gameName);
  const seat = travel?.seats.find((one) => one.userId === member.userId);
  if (!seat || !travel) return place;
  const back = seat.state === 'joined' || (seat.state === 'entered' && now >= placesSureAt(travel));
  if (here || (back && member.state !== 'away' && member.where === 'plaza')) return 'In the plaza';
  return seatText(seat.state, seat.code, travel.room === 'none');
}

/** `PartyView.blocked`: why the player cannot come along. The trip may not have started: the leader can still pick again. */
export function blockedText(code: string, game: string): string {
  if (code === 'away') return `You were away when your party picked ${game}.`;
  if (code === 'gate_locked') return `${game} is still locked for you, so you cannot come along.`;
  if (code === 'not_open') return `You cannot play ${game} yet, so you cannot come along.`;
  return `You could not go to ${game} this time.`;
}

// ---------- Refusals of portal.enter (§5.6)

/** What the button of a refusal does. */
export type RefusalAct = 'again' | 'confirm' | 'signIn' | 'mature' | 'party' | 'stay' | 'close';

export interface Refusal {
  yes: string;
  act: RefusalAct;
  /** The second button. `stay` gives the seat back, `close` only closes the card. Absent: no second button. */
  no?: { label: string; act: 'stay' | 'close' };
}

const STAY = { label: 'Stay here', act: 'stay' } as const;
const AGAIN: Refusal = { yes: 'Try again', act: 'again', no: STAY };

const REFUSALS: Record<string, Refusal> = {
  unauthorized: { yes: 'Log in', act: 'signIn', no: STAY },
  mature_required: { yes: 'I am 18 or older', act: 'mature', no: STAY },
  not_on_travel: { yes: 'Show my party', act: 'party', no: { label: 'OK', act: 'close' } },
  travel_wrong_game: { yes: 'Show my party', act: 'party', no: { label: 'OK', act: 'close' } },
  travel_closed: { yes: 'OK', act: 'close' },
  // The seat is in use on another page: "Not now" must not take it away there.
  already_travelling: { yes: 'Rejoin', act: 'confirm', no: { label: 'Not now', act: 'close' } },
  in_game: { yes: 'Leave your game and join', act: 'confirm', no: STAY },
  GATE_LOCKED: { yes: 'Stay here', act: 'stay' },
  unsupported: { yes: 'OK', act: 'close' },
};

/** `rejoin`: the seat was used before, perhaps by a page that still plays. Then no button gives it back. */
export function refusalOf(code: string, rejoin = false): Refusal {
  const refusal = Object.hasOwn(REFUSALS, code) ? REFUSALS[code]! : AGAIN;
  if (!rejoin) return refusal;
  if (refusal.act === 'stay') return { yes: 'OK', act: 'close' };
  return refusal.no?.act === 'stay' ? { ...refusal, no: { label: 'Not now', act: 'close' } } : refusal;
}

// ---------- Reports

export const REPORT_REASONS: readonly { reason: ReportReason; label: string }[] = [
  { reason: 'harassment', label: 'Mean to me or others' },
  { reason: 'hate', label: 'Hate' },
  { reason: 'sexual', label: 'Sexual' },
  { reason: 'spam', label: 'Spam' },
  { reason: 'cheating', label: 'Cheating' },
  { reason: 'name', label: 'Bad name' },
  { reason: 'other', label: 'Something else' },
];
export const REPORT_TEXT_MAX = 512;
