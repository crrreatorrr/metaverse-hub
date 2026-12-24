/**
 * The party while walking around: who is in it, who is away, and how far everyone is on a trip. A press
 * opens the panel, which holds everything else. By touch only the head and the next step are shown.
 */
import type { PartyView } from '@metaverse/hub-sdk';
import { button, el, redraw } from './dom';
import type { Old } from './link';
import { OLD_TEXTS, placeText, seatText } from './texts';

export interface PartyBar {
  readonly root: HTMLElement;
  paint(party: PartyView | null): void;
  stop(): void;
}

export interface PartyBarOptions {
  hud: HTMLElement;
  me: string;
  gameName(id: string): string | undefined;
  /** Where the player's own seat waits, if it does and no card asks about it. */
  step(party: PartyView): 'go' | 'rejoin' | null;
  open(): void;
  chooseGame(): void;
  /** Something that lay over the bar has just gone: a press now was for that. */
  uncovered(): boolean;
  go(): void;
  rejoin(): void;
  /** Why the places may be old, or null when they are current. */
  old(): Old | null;
  signIn(): void;
}

/** One line under places that may be old, so that nothing moves when it comes. With the way on when only a login helps. */
export function oldLine(old: Old | null, signIn: () => void): HTMLElement[] {
  if (!old) return [];
  const line = el('div', 'social-old');
  line.append(el('span', 'social-old-text', OLD_TEXTS[old]));
  if (old === 'login') line.append(button('Log in', signIn, { key: 'login' }));
  return [line];
}

export function leaderMark(): HTMLElement {
  const mark = el('span', 'party-star', '★');
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', 'Leader');
  return mark;
}

export function createPartyBar(options: PartyBarOptions): PartyBar {
  const root = el('section', 'party-bar');
  root.hidden = true;
  // The focus stays here when the button that had it is not drawn again.
  root.tabIndex = -1;
  root.setAttribute('aria-label', 'Your party');
  options.hud.append(root);
  const meant = (run: () => void) => (): void => { if (!options.uncovered()) run(); };

  return {
    root,
    paint(party) {
      root.hidden = party === null;
      if (!party) return root.replaceChildren();
      const head = button(`Party ${party.members.length}/${party.max}`, meant(options.open), { key: 'head', label: `Your party: ${party.members.length} of ${party.max}. Open the party screen` });
      head.className = 'party-head';
      const list = el('ul', 'party-members');
      const { travel } = party;
      for (const member of party.members) {
        const item = el('li', `party-member ${member.state}${member.leader ? ' leader' : ''}`);
        const seat = travel?.seats.find((one) => one.userId === member.userId);
        const status = seat && travel ? seatText(seat.state, seat.code, travel.room === 'none') : member.state === 'away' ? 'Away' : placeText(member, options.gameName);
        if (member.leader) item.append(leaderMark());
        item.append(el('span', 'party-name', member.name || 'Player'), el('span', 'party-status', status));
        list.append(item);
      }
      const nodes: HTMLElement[] = [head, list];
      const step = options.step(party);
      if (step === 'go') nodes.push(button('Join trip', meant(options.go), { key: 'step' }));
      else if (step === 'rejoin') nodes.push(button('Rejoin', meant(options.rejoin), { key: 'step' }));
      else if (party.leaderId === options.me && !travel) nodes.push(button('Travel', meant(options.chooseGame), { key: 'travel', label: 'Travel: pick a game for your party' }));
      nodes.push(...oldLine(options.old(), meant(options.signIn)));
      redraw(root, nodes);
    },
    stop() {
      root.remove();
    },
  };
}
