/**
 * The party's trip on this page (docs/contracts/social-travel.md §5.6): the banner that counts down and
 * takes the player along, the 18+ question, and a card with a way on for every refusal of `portal.enter`.
 *
 * Three rules hold everywhere here. Only the visible page starts by itself. What starts by itself never
 * sends `confirm`, which would end a run in another window. A game for 18+ never starts by itself for a
 * player whose account has not said yes.
 */
import type { GameId, HubParty, PartyView, SocialTimers, TravelView } from '@metaverse/hub-sdk';
import { audio } from '../audio';
import { button, el, redraw } from './dom';
import { codeOf, errorText, refusalOf, type RefusalAct } from './texts';
import type { PartyLaunch } from './types';

export const COUNT_MS = 3000;
const TICK_MS = 100;

type Trip = Pick<TravelView, 'travelId' | 'game' | 'room'>;

type Card =
  | { kind: 'count'; trip: Trip; left: number }
  | { kind: 'mature'; trip: Trip; confirm: boolean; asking: boolean }
  | { kind: 'refused'; trip: Trip; confirm: boolean; code: string; text: string }
  /** The launch is on its way. The plaza's own wipe covers the page. */
  | { kind: 'leaving'; trip: Trip };

export interface TripOptions {
  host: HTMLElement;
  me: string;
  party: HubParty;
  timers: SocialTimers;
  gameName(id: GameId): string;
  isMature(id: GameId): boolean;
  /** The account has said that it is 18 or older. */
  matureOk(): boolean;
  /** Says so now. False: this hub cannot store it. */
  sayMature(): Promise<boolean>;
  launch(trip: PartyLaunch): Promise<unknown>;
  visible(): boolean;
  busy(): boolean;
  signIn(): void;
  showParty(): void;
  releasePointer(): void;
  usingPad(): boolean;
  say(text: string): void;
}

export interface TripCard {
  /** The party changed. */
  follow(party: PartyView | null): void;
  /** Takes the player to their seat because they pressed a button. `confirm` ends what is open elsewhere. */
  go(trip: Trip, confirm: boolean): void;
  /** Gives the seat back. */
  stay(trip: Trip): void;
  /** Esc, or Y on a controller: "Stay here", or the second button. False when no card is up. */
  back(): boolean;
  /** The page is on screen again, or no longer. */
  shown(visible: boolean): void;
  /** The page came back from the browser's cache in the middle of a launch. */
  returned(): void;
  readonly up: 'count' | 'choice' | null;
  /** The banner is already asking about this trip. */
  asks(travelId: string): boolean;
  readonly root: HTMLElement;
  stop(): void;
}

export function createTripCard(options: TripOptions): TripCard {
  const { party, timers } = options;
  const root = el('section', 'guide-card social-card trip-card');
  root.hidden = true;
  root.tabIndex = -1;
  options.host.append(root);

  let card: Card | null = null;
  /** Trips the player has answered, or that this page has tried to start. They never start by themselves again. */
  const dealt = new Set<string>();
  let timer: unknown = null;
  let tickedAt = 0;
  /** The page was hidden: is the seat still ours? The countdown waits for the answer. */
  let checking = false;
  let stopped = false;
  let secondsNode: HTMLElement | null = null;

  const say = (seconds: number): string => String(Math.max(1, seconds));

  // ---------- Drawing

  function show(next: Card | null): void {
    const before = card;
    card = next;
    if (next?.kind !== 'count') halt();
    const drawn = next !== null && next.kind !== 'leaving';
    if (!drawn) {
      if (root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      root.hidden = true;
      root.replaceChildren();
      return;
    }
    const opens = root.hidden || before?.kind !== next.kind;
    draw(next);
    if (!opens) return;
    audio.play(next.kind === 'refused' ? 'ui_error' : 'ui_notify');
    // The buttons need the mouse, and the next Tab should reach them. A line being typed is left alone.
    options.releasePointer();
    if (!isTyping(document.activeElement)) root.focus({ preventScroll: true });
  }

  function draw(now: Exclude<Card, { kind: 'leaving' }>): void {
    const name = options.gameName(now.trip.game);
    const title = el('h2', 'guide-title', now.kind === 'refused' ? name : `Going to ${name} with your party`);
    const row = el('div', 'guide-row');
    const parts: HTMLElement[] = [title];
    secondsNode = null;
    root.setAttribute('role', now.kind === 'count' ? 'status' : 'alertdialog');
    root.setAttribute('aria-label', title.textContent ?? '');
    if (now.kind === 'count') {
      const line = el('p', 'trip-line');
      secondsNode = el('span', 'trip-seconds', say(Math.ceil(now.left / 1000)));
      secondsNode.setAttribute('aria-hidden', 'true');
      line.append(secondsNode, el('span', '', now.trip.room === 'none' ? 'Everyone plays their own run.' : 'Get ready!'));
      const no = answer('Stay here', 'no', () => back());
      const key = el('span', 'trip-key key-help', options.usingPad() ? 'Y' : 'Esc');
      key.setAttribute('aria-hidden', 'true');
      no.append(key);
      row.append(no);
      parts.push(line);
    } else if (now.kind === 'mature') {
      parts.push(el('p', 'guide-lede', 'This game is for players who are 18 or older. Do you want to go?'));
      row.append(answer('I am 18 or older', 'yes', () => void sayYes(now), now.asking), answer('Stay here', 'no', () => back()));
    } else {
      const { yes, act, no } = refusalOf(now.code);
      parts.push(el('p', 'guide-lede', now.text));
      row.append(answer(yes, 'yes', () => doAct(act, now)));
      if (no) row.append(answer(no.label, 'no', () => back()));
    }
    root.hidden = false;
    redraw(root, [...parts, row]);
  }

  function answer(text: string, kind: 'yes' | 'no', run: () => void, off = false): HTMLButtonElement {
    const node = button(text, run, { key: kind, off });
    node.className = `guide-close guide-${kind}`;
    return node;
  }

  // ---------- The countdown

  function halt(): void {
    if (timer !== null) timers.clear(timer);
    timer = null;
  }

  function tick(): void {
    timer = null;
    if (card?.kind !== 'count') return;
    const now = timers.now();
    const passed = now - tickedAt;
    tickedAt = now;
    const runs = options.visible() && !options.busy() && !checking;
    if (runs) card.left -= passed;
    if (card.left <= 0) return go(card.trip, false);
    if (secondsNode) secondsNode.textContent = say(Math.ceil(card.left / 1000));
    timer = timers.set(tick, TICK_MS);
  }

  function open(trip: Trip): void {
    if (options.isMature(trip.game) && !options.matureOk()) return show({ kind: 'mature', trip, confirm: false, asking: false });
    show({ kind: 'count', trip, left: COUNT_MS });
    tickedAt = timers.now();
    timer = timers.set(tick, TICK_MS);
  }

  // ---------- What the party says

  function follow(view: PartyView | null): void {
    if (stopped) return;
    const trip = view?.travel ?? null;
    const seat = trip?.seats.find((one) => one.userId === options.me);
    if (card && card.kind !== 'leaving') {
      const same = trip?.travelId === card.trip.travelId;
      const waits = card.kind === 'count' || card.kind === 'mature';
      // A refusal about a trip that is over stays until it is read. A newer trip takes its place.
      if (waits ? !same || (seat?.state !== 'held' && !(card.kind === 'mature' && card.confirm)) : trip !== null && !same) {
        // Another of the player's pages took the seat, or the trip was called off.
        if (waits && !same && !trip) options.say('The trip was called off.');
        show(null);
      }
    }
    if (!card && trip && seat?.state === 'held' && !dealt.has(trip.travelId)) open(trip);
  }

  // ---------- Going and staying

  function go(trip: Trip, confirm: boolean): void {
    if (card?.kind === 'leaving') return;
    dealt.add(trip.travelId);
    const leaving: Card = { kind: 'leaving', trip };
    show(leaving);
    void options.launch({ game: trip.game, travel: trip.travelId, confirm }).then((error) => {
      // Null: the page is on its way to the game.
      if (stopped || error === null || card !== leaving) return;
      const code = codeOf(error);
      if (code === 'mature_required') show({ kind: 'mature', trip, confirm, asking: false });
      else show({ kind: 'refused', trip, confirm, code, text: errorText(error, timers.now()) });
      // The refusal says that this page's view is old. A newer trip then shows its own banner.
      if (['not_on_travel', 'travel_wrong_game', 'travel_closed'].includes(code)) void party.get().catch(() => undefined);
      else follow(party.current);
    });
  }

  async function sayYes(now: Card & { kind: 'mature' }): Promise<void> {
    const asking = { ...now, asking: true };
    show(asking);
    let text = 'You cannot go to this game yet.';
    try {
      if (await options.sayMature()) {
        if (!stopped && card === asking) go(now.trip, now.confirm);
        return;
      }
    } catch (error) {
      text = errorText(error, timers.now());
      if (!stopped && card === asking) show({ kind: 'refused', trip: now.trip, confirm: now.confirm, code: codeOf(error), text });
      return;
    }
    // Trying again would only ask the same hub again: the one way on is to stay.
    if (!stopped && card === asking) show({ kind: 'refused', trip: now.trip, confirm: now.confirm, code: 'GATE_LOCKED', text });
  }

  function doAct(act: RefusalAct, now: Card & { kind: 'refused' }): void {
    if (act === 'again') go(now.trip, now.confirm);
    else if (act === 'confirm') go(now.trip, true);
    else if (act === 'stay') stay(now.trip);
    else if (act === 'mature') show({ kind: 'mature', trip: now.trip, confirm: now.confirm, asking: false });
    else {
      audio.play('ui_close');
      show(null);
      if (act === 'signIn') options.signIn();
      if (act === 'party') options.showParty();
      if (act !== 'signIn') follow(party.current);
    }
  }

  function stay(trip: Trip): void {
    dealt.add(trip.travelId);
    if (card?.trip.travelId === trip.travelId) {
      audio.play('ui_cancel');
      show(null);
    }
    void party.stay(trip.travelId).catch((error: unknown) => {
      // The seat was gone already.
      if (stopped || codeOf(error) === 'not_on_travel') return;
      options.say('You stay here, but your party could not be told.');
    });
  }

  function back(): boolean {
    if (!card || card.kind === 'leaving') return false;
    if (card.kind !== 'refused') {
      // A question that came from "Rejoin": the seat is in use on another page and stays there.
      if (card.kind === 'mature' && card.confirm) {
        audio.play('ui_cancel');
        show(null);
      } else stay(card.trip);
      return true;
    }
    const { no, act } = refusalOf(card.code);
    if ((no?.act ?? act) === 'stay') stay(card.trip);
    else doAct('close', card);
    return true;
  }

  return {
    follow,
    go,
    stay,
    back,
    shown(visible) {
      if (card?.kind !== 'count') return;
      // Three whole seconds from the moment the player looks, and only if the seat is still waiting.
      card.left = COUNT_MS;
      if (!visible) return;
      checking = true;
      void party.get().catch(() => undefined).then(() => {
        checking = false;
        tickedAt = timers.now();
      });
    },
    returned() {
      if (card?.kind === 'leaving') show(null);
    },
    get up() {
      if (!card || card.kind === 'leaving') return null;
      return card.kind === 'count' ? 'count' : 'choice';
    },
    asks: (travelId) => card?.trip.travelId === travelId,
    root,
    stop() {
      stopped = true;
      show(null);
      root.remove();
    },
  };
}

export function isTyping(target: unknown): boolean {
  const node = target as (HTMLElement & { type?: string }) | null;
  const tag = node?.tagName?.toLowerCase();
  if (tag === 'textarea' || tag === 'select' || node?.isContentEditable) return true;
  return tag === 'input' && !/^(?:button|checkbox|radio|range|submit)$/.test(node?.type ?? '');
}
