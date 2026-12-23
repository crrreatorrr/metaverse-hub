/**
 * The party while walking around: who is in it, who is away, and how far everyone is on a trip. A press
 * opens the panel, which holds everything else. By touch only the head and the next step are shown.
 */
import type { PartyView } from '@metaverse/hub-sdk';
import { button, el, redraw } from './dom';
import { placeText, seatText } from './texts';

export interface PartyBar {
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
  go(): void;
  rejoin(): void;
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
  root.setAttribute('aria-label', 'Your party');
  options.hud.append(root);

  return {
    paint(party) {
      root.hidden = party === null;
      if (!party) return root.replaceChildren();
      const head = button(`Party ${party.members.length}/${party.max}`, options.open, { key: 'head', label: `Your party: ${party.members.length} of ${party.max}. Open the party screen` });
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
      if (step === 'go') nodes.push(button('Go to the game', options.go, { key: 'step' }));
      else if (step === 'rejoin') nodes.push(button('Rejoin', options.rejoin, { key: 'step' }));
      else if (party.leaderId === options.me && !travel) nodes.push(button('Travel', options.chooseGame, { key: 'travel', label: 'Travel: pick a game for your party' }));
      redraw(root, nodes);
    },
    stop() {
      root.remove();
    },
  };
}
