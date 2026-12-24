import type { GameId, HubSocial, PartyInvite, PartyMember, PartyView, SocialPrefs } from '@metaverse/hub-sdk';
import type { Fresh } from './fresh';
import type { Invites } from './invites';
import type { Old, Places } from './link';
import type { Order } from './order';
import type { People } from './people';

export type Tab = 'friends' | 'party' | 'settings';

/** A player as the plaza knows them. `line`: the chat line their name was picked from, for a report. */
export interface Someone {
  userId: string;
  name: string;
  line?: { messageId: string; channelId: string };
}

export type View =
  | { at: 'main' }
  | { at: 'person'; who: Someone }
  | { at: 'report'; who: Someone }
  | { at: 'travel' }
  /** Who goes: the party is too big for the game, or somebody cannot come. */
  | { at: 'pick'; game: GameId; seats: number; chosen: ReadonlySet<string>; cannot: ReadonlySet<string>; /** The last pick, for the second press of a double tap. */ last?: { userId: string; fresh: Fresh } };

/** What the parts of the panel share. */
export interface Screens {
  readonly me: string;
  readonly guest: boolean;
  readonly social: HubSocial;
  /** Null when the hub has no friends. */
  readonly people: People | null;
  /** Null when the hub has no parties. */
  readonly invites: Invites | null;
  readonly party: PartyView | null;
  /** Why the places of the friends or of the party may be old, or null when they are current. */
  old(places: Places): Old | null;
  /** The buttons have just changed places, another screen came up, or what lay over them has closed: a second tap was for the first button. */
  readonly moved: boolean;
  /** Where the rows stand while the panel is open. */
  readonly order: Order;
  readonly prefs: SocialPrefs | null;
  /** Why the settings could not be read. Null while they are on their way. */
  readonly prefsError: unknown;
  loadPrefs(): void;
  now(): number;
  gameName(id: GameId): string;
  /** What the panel shows now. */
  readonly view: View;
  show(view: View): void;
  /** Runs one request. While it is out, `pending(key)` is true and the same key does nothing. `here`: texts for this place. */
  act(key: string, run: () => Promise<string | void>, here?: Record<string, string>): void;
  pending(key: string): boolean;
  confirm(question: string, detail: string, yes: string, no: string): Promise<boolean>;
  signIn(): void;
  close(): void;
  /** Invited less than a minute ago: the hub takes no second one yet (§4.1). */
  justInvited(userId: string): boolean;
  noteInvited(userId: string): void;
  setPrefs(prefs: SocialPrefs): void;
  /** An own action has just ended the player's place in this party. Its news may come later than the answer. */
  noteLeft(partyId: string): void;
  /** The own seat waits, or has been used on another page. */
  step(party: PartyView): 'go' | 'rejoin' | null;
  go(): void;
  rejoin(): void;
  stay(): void;
  answer(invite: PartyInvite, accept: boolean): void;
}

export const memberOf = (party: PartyView | null, userId: string): PartyMember | undefined => party?.members.find((member) => member.userId === userId);
export const leads = (c: Pick<Screens, 'party' | 'me'>): boolean => c.party?.leaderId === c.me;
