/** Invites to a party: a small card in the corner that never stops the player, and the same list for the panel. */
import type { PartyInvite, SocialTimers } from '@metaverse/hub-sdk';
import { audio } from '../audio';
import { button, el, redraw } from './dom';

/** An invite lives this long (§5.4). A computer's clock may be wrong, so no invite is kept longer. */
const LIFE_MS = 10 * 60_000;
/** The next invite takes the place of the one before. Nobody means its buttons who presses sooner than this. */
const FRESH_MS = 400;

export interface Invites {
  readonly all: readonly PartyInvite[];
  add(invite: PartyInvite): void;
  /** Answered, refused by the hub, or from somebody the player has just blocked. */
  drop(match: (invite: PartyInvite) => boolean): void;
  /** Draw again: a request went out or came back. */
  paint(): void;
  stop(): void;
}

export interface InviteOptions {
  hud: HTMLElement;
  timers: SocialTimers;
  answer(invite: PartyInvite, accept: boolean): void;
  pending(invite: PartyInvite): boolean;
  /** The panel shows them already. */
  covered(): boolean;
  changed(): void;
}

export const inviteText = (invite: PartyInvite): string => `${invite.from.name || 'A friend'} invites you to a party`;
export const sizeText = (size: number): string => (size === 1 ? '1 player so far' : `${size} players so far`);

export function createInvites(options: InviteOptions): Invites {
  const { timers } = options;
  let all: PartyInvite[] = [];
  const ends = new Map<string, unknown>();
  /** The invite on the card, and since when. */
  let front: string | undefined;
  let frontAt = 0;
  const card = el('section', 'guide-card social-card invite-card');
  card.hidden = true;
  card.setAttribute('role', 'status');
  card.tabIndex = -1;
  options.hud.append(card);

  function paint(): void {
    const invite = all[0];
    card.hidden = !invite || options.covered();
    if (!invite || card.hidden) {
      front = undefined;
      return card.replaceChildren();
    }
    if (front !== invite.inviteId) {
      front = invite.inviteId;
      frontAt = timers.now();
    }
    const off = options.pending(invite);
    const row = el('div', 'guide-row');
    const answer = (accept: boolean): void => {
      const passed = timers.now() - frontAt;
      // A clock that was set back says nothing.
      if (passed < 0 || passed >= FRESH_MS) options.answer(invite, accept);
    };
    // With the id in the key, the focus does not go from an answered invite to the buttons of the next one.
    const yes = button('Accept', () => answer(true), { key: `yes:${invite.inviteId}`, off });
    const no = button('Not now', () => answer(false), { key: `no:${invite.inviteId}`, off });
    yes.className = 'guide-close guide-yes';
    no.className = 'guide-close guide-no';
    row.append(yes, no);
    const more = all.length > 1 ? `  ·  ${all.length - 1} more` : '';
    redraw(card, [el('h2', 'guide-title', 'Party'), el('p', 'invite-from', inviteText(invite)), el('p', 'guide-lede', sizeText(invite.size) + more), row]);
  }

  function drop(match: (invite: PartyInvite) => boolean): void {
    const gone = all.filter(match);
    if (!gone.length) return;
    for (const { inviteId } of gone) {
      timers.clear(ends.get(inviteId));
      ends.delete(inviteId);
    }
    all = all.filter((invite) => !gone.includes(invite));
    paint();
    options.changed();
  }

  return {
    get all() { return all; },
    add(invite) {
      // One per person and party: a newer one takes the place of the older.
      drop((old) => old.partyId === invite.partyId);
      const left = invite.expiresAt - timers.now();
      all = [...all, invite];
      ends.set(invite.inviteId, timers.set(() => drop((one) => one.inviteId === invite.inviteId), left > 0 && left < LIFE_MS ? left : LIFE_MS));
      paint();
      if (!card.hidden) audio.play('ui_notify');
      options.changed();
    },
    drop,
    paint,
    stop() {
      for (const timer of ends.values()) timers.clear(timer);
      ends.clear();
      all = [];
      card.remove();
    },
  };
}
