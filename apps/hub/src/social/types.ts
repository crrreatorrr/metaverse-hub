import type { GameId, HubRealtime, SocialTimers } from '@metaverse/hub-sdk';
import type { Chat } from '../chat';
import type { PadFocus } from '../core/pad-focus';

/** One hub RPC with the player's own token. Rejects with `HubSdkError`. */
export type HubRpc = <T>(id: string, body: object) => Promise<T>;

/** The signed-in player, and what their hub can do. */
export interface SocialSession {
  userId: string;
  /** Null for a guest, who cannot have friends or be in a party (§5.2). */
  username: string | null;
  /** The answer of `profile.get`. Only `features` and `account.matureOk` are read. */
  profile: object;
  rpc: HubRpc;
  /** To the login screen, as the Account panel's button does. */
  signIn(): void;
}

export interface PartyLaunch {
  game: GameId;
  travel: string;
  /** Only ever true after the player pressed a button that says what it ends. */
  confirm: boolean;
}

/** What a party trip adds to `portal.enter`. `confirm` is only there when the player asked for it. */
export function tripFields(trip?: PartyLaunch): { travel?: string; confirm?: true } {
  return trip ? { travel: trip.travel, ...(trip.confirm ? { confirm: true as const } : {}) } : {};
}

/** What the plaza around the screens supplies. */
export interface SocialHost {
  app: HTMLElement;
  hud: HTMLElement;
  chat: Pick<Chat, 'open' | 'setBlocked' | 'onSpeaker' | 'system'>;
  /** The plaza's own yes / no dialog. */
  confirm(question: string, detail: string, yes: string, no: string): Promise<boolean>;
  /** Enters a game with the party, as a normal launch does. Resolves with the error, or null when the page is leaving. */
  launch(trip: PartyLaunch): Promise<unknown>;
  /** The player has come to this page from this game: with a "Return to Hub", or back in the browser. */
  justLeft(game: GameId): boolean;
  /** The player said yes to the 18+ question here, and the account has it: the portals need not ask again. */
  saidMature?(): void;
  /** Something lies over the trip card (cover.ts): its countdown waits, and the keys are not for it. */
  busy(): boolean;
  /** The chat, the menu, the Account panel or a card of the guide is open. B on a controller closes that before it answers the trip card. */
  windowOpen(): boolean;
  /** What has the focus got it from a click or a tap. The plaza's keys pass such a button by. */
  clicked(): boolean;
  /** Before the panel opens: let go of the keys and the mouse, and close what is in its place. */
  clearScreen(): void;
  releasePointer(): void;
  padFocus: PadFocus;
  usingPad(): boolean;
  timers?: SocialTimers;
}

export type PlazaSocket = Pick<HubRealtime, 'onNotification'>;
