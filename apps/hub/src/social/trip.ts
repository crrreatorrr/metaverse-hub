/**
 * The party's trip on this page (docs/contracts/social-travel.md §5.6): the banner that counts down and
 * takes the player along, the 18+ question, and a card with a way on for every refusal of `portal.enter`.
 *
 * Four rules hold everywhere here. Only a page whose card can be seen starts by itself. What starts by
 * itself never sends `confirm`, which would end a run in another window. A game for 18+ never starts by
 * itself for a player whose account has not said yes. Nobody is taken back by itself to the game they have
 * just left.
 */
import type { GameId, HubParty, HubSdkError, PartyView, SocialTimers, TravelView } from '@metaverse/hub-sdk';
import { audio } from '../audio';
import { button, byKey, el, redraw } from './dom';
import { createFresh } from './fresh';
import { WAIT_TEXTS, codeOf, errorText, refusalOf, type RefusalAct } from './texts';
import type { PartyLaunch } from './types';

export const COUNT_MS = 3000;
const TICK_MS = 100;
/** The most that one tick counts. After a stall, a sleep or a changed clock the player has seen none of that time. */
const STEP_MS = 250;

type Trip = Pick<TravelView, 'travelId' | 'game' | 'room'>;

interface How {
  /** Ends what is open elsewhere. */
  confirm: boolean;
  /** The seat was used before, perhaps by a page that still plays. No button of a card gives it back then. */
  rejoin: boolean;
}

type Card =
  | { kind: 'count'; trip: Trip; left: number }
  /** The player has just come from this very game: it waits for a press. */
  | { kind: 'back'; trip: Trip }
  | { kind: 'mature'; trip: Trip; how: How; asking: boolean }
  | { kind: 'refused'; trip: Trip; how: How; code: string; text: string }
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
  /** The player has come to this page from this game. */
  justLeft(game: GameId): boolean;
  /** "Rejoin", and the seat may still be in use: may the game close there? */
  mayTakeOver(): Promise<boolean>;
  visible(): boolean;
  /** Another window has the keys, and may lie over the card. */
  busy(): boolean;
  /** Where the player is writing something: the trip waits until they are done, says so, and takes no focus. */
  typing(): Exclude<keyof typeof WAIT_TEXTS, 'window'> | null;
  /** What has the focus got it from a click or a tap. */
  clicked(): boolean;
  /** The part around this button that is drawn again as a whole, with a new button for the old one. */
  homeOf(node: HTMLElement): HTMLElement | null;
  signIn(): void;
  showParty(): void;
  releasePointer(): void;
  usingPad(): boolean;
  /** The trip ended while the card was up. The player is still in the party. */
  calledOff(): void;
  say(text: string): void;
}

export interface TripCard {
  /** The party changed. */
  follow(party: PartyView | null): void;
  /** Takes the player to their seat because they pressed a button. */
  go(trip: Trip): void;
  /** The same for a seat that was used before. Asks before it ends a run that may still be going (§5.6). */
  rejoin(trip: Trip): void;
  /** Gives the seat back. */
  stay(trip: Trip): void;
  /** Esc, or Y on a controller: "Stay here", or the second button. False when no card is up, or it is covered. */
  back(): boolean;
  /** The page is on screen again, or no longer. */
  shown(visible: boolean): void;
  /** The page came back from the browser's cache in the middle of a launch. */
  returned(): void;
  /** The party has been read since the player came to this page: a trip from now on finds them in the plaza. */
  settled(): void;
  /** What the card wants from the player. Null when there is none, or something covers it. */
  readonly up: 'count' | 'choice' | null;
  /** The card went a moment ago, and what lay under it is under the finger now. */
  readonly gone: boolean;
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
  /** The player has only just come to this page. A trip that is open already may lead to the game they have left. */
  let arriving = true;
  let timer: unknown = null;
  let tickedAt = 0;
  /** The page was hidden: is the seat still ours? The countdown waits for the answer. */
  let checking = false;
  /** At the last look, something lay over the card, or the player was typing. */
  let paused = false;
  /** At the last look, a window lay over the card. */
  let covered = false;
  const fresh = createFresh(() => timers.now());
  const gone = createFresh(() => timers.now());
  /** What had the focus before the card took it, and the part of the page around it. */
  let from: HTMLElement | null = null;
  let home: HTMLElement | null = null;
  let stopped = false;
  let secondsNode: HTMLElement | null = null;
  let lineNode: HTMLElement | null = null;
  let keyNode: HTMLElement | null = null;

  const say = (seconds: number): string => String(Math.max(1, seconds));

  // ---------- Drawing

  function show(next: Card | null): void {
    const before = card;
    card = next;
    halt();
    const drawn = next !== null && next.kind !== 'leaving';
    if (!drawn) {
      if (root.contains(document.activeElement)) {
        // With a launch the page goes, or a refusal comes back to this card.
        if (!next && from) (from.isConnected ? from : home && byKey(home, from.dataset.key))?.focus({ preventScroll: true });
        // Nothing took it.
        if (root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      }
      if (!next) from = null;
      if (!root.hidden) gone.start();
      root.hidden = true;
      root.replaceChildren();
      return;
    }
    const opens = root.hidden || before?.kind !== next.kind;
    draw(next);
    if (opens) {
      audio.play(next.kind === 'refused' ? 'ui_error' : 'ui_notify');
      fresh.start();
      covered = options.busy();
      paused = isPaused();
      if (!paused) takeFocus();
    }
    // Nothing tells when the window over the card is gone or the line is sent, so the card looks for it.
    tickSoon();
  }

  /** The press was meant for what was here before: another button, the panel, or a window that has just closed. */
  const tooSoon = (): boolean => fresh.on || (covered && !options.busy());

  const isPaused = (): boolean => options.busy() || options.typing() !== null;

  /** The buttons need the mouse, and the next Tab should reach them. A field is left alone. */
  function takeFocus(): void {
    options.releasePointer();
    const active = document.activeElement as HTMLElement | null;
    if (isTyping(active)) return;
    // Space is Jump on a button that was clicked. After a way back by script it would press it.
    if (active && active !== document.body && !root.contains(active) && !options.clicked()) {
      from = active;
      home = options.homeOf(active);
    }
    root.focus({ preventScroll: true });
  }

  function draw(now: Exclude<Card, { kind: 'leaving' }>): void {
    const name = options.gameName(now.trip.game);
    const title = el('h2', 'guide-title', now.kind === 'refused' ? name : now.kind === 'back' ? `Your party is going to ${name}` : `Going to ${name} with your party`);
    const row = el('div', 'guide-row');
    const parts: HTMLElement[] = [title];
    secondsNode = null;
    lineNode = null;
    keyNode = null;
    root.setAttribute('role', now.kind === 'count' ? 'status' : 'alertdialog');
    root.setAttribute('aria-label', title.textContent ?? '');
    if (now.kind === 'count') {
      const line = el('p', 'trip-line');
      secondsNode = el('span', 'trip-seconds');
      secondsNode.setAttribute('aria-hidden', 'true');
      lineNode = el('span', '');
      line.append(secondsNode, lineNode);
      const no = answer('Stay here', 'no', leave);
      keyNode = el('span', 'trip-key key-help', options.usingPad() ? 'Y' : 'Esc');
      keyNode.setAttribute('aria-hidden', 'true');
      no.append(keyNode);
      count(now);
      row.append(no);
      parts.push(line);
    } else if (now.kind === 'back') {
      parts.push(el('p', 'guide-lede', 'You have just left this game. Do you want to go back with your party?'));
      row.append(answer('Go', 'yes', () => go(now.trip, { confirm: false, rejoin: false })), answer('Stay here', 'no', leave));
    } else if (now.kind === 'mature') {
      parts.push(el('p', 'guide-lede', 'This game is for players who are 18 or older. Do you want to go?'));
      row.append(answer('I am 18 or older', 'yes', () => void sayYes(now), now.asking), answer('Stay here', 'no', leave));
    } else {
      const { yes, act, no } = refusalOf(now.code, now.how.rejoin);
      parts.push(el('p', 'guide-lede', now.text));
      row.append(answer(yes, 'yes', () => doAct(act, now)));
      if (no) row.append(answer(no.label, 'no', leave));
    }
    root.hidden = false;
    redraw(root, [...parts, row]);
  }

  /** The seconds that are left, or why they stand still. */
  function count(now: Card & { kind: 'count' }): void {
    if (!secondsNode || !lineNode || !keyNode) return;
    const busy = options.busy();
    const waits = busy ? 'window' : options.typing();
    secondsNode.hidden = waits !== null;
    secondsNode.textContent = say(Math.ceil(now.left / 1000));
    // The key is for the other window.
    keyNode.hidden = busy;
    const words = waits ? WAIT_TEXTS[waits] : now.trip.room === 'none' ? 'Everyone plays their own run.' : 'Get ready!';
    // The card is read out when it changes, so only a change is written.
    if (lineNode.textContent !== words) lineNode.textContent = words;
  }

  function answer(text: string, kind: 'yes' | 'no', run: () => void, off = false): HTMLButtonElement {
    const node = button(text, () => { if (!tooSoon()) run(); }, { key: kind, off });
    node.className = `guide-close guide-${kind}`;
    return node;
  }

  // ---------- The countdown

  function halt(): void {
    if (timer !== null) timers.clear(timer);
    timer = null;
  }

  function tickSoon(): void {
    tickedAt = timers.now();
    timer = timers.set(tick, TICK_MS);
  }

  function tick(): void {
    timer = null;
    const passed = Math.min(Math.max(0, timers.now() - tickedAt), STEP_MS);
    const over = options.busy();
    if (covered && !over) fresh.start();
    covered = over;
    const was = paused;
    // A card that does not count takes the focus once.
    paused = (was || card?.kind === 'count') && isPaused();
    if (was && !paused) takeFocus();
    if (card?.kind === 'count') {
      // Three whole seconds from the moment the player can look at the card, as after a hidden page.
      if (was || paused) card.left = COUNT_MS;
      else if (options.visible() && !checking) card.left -= passed;
      if (card.left <= 0) return go(card.trip, { confirm: false, rejoin: false });
      count(card);
    }
    tickSoon();
  }

  function open(trip: Trip, back: boolean): void {
    if (options.isMature(trip.game) && !options.matureOk()) show({ kind: 'mature', trip, how: { confirm: false, rejoin: false }, asking: false });
    else show(back ? { kind: 'back', trip } : { kind: 'count', trip, left: COUNT_MS });
  }

  // ---------- What the party says

  function follow(view: PartyView | null): void {
    if (stopped) return;
    const trip = view?.travel ?? null;
    const seat = trip?.seats.find((one) => one.userId === options.me);
    if (card && card.kind !== 'leaving') {
      const same = trip?.travelId === card.trip.travelId;
      const waits = card.kind !== 'refused';
      // A refusal about a trip that is over stays until it is read. A newer trip takes its place.
      if (waits ? !same || (seat?.state !== 'held' && !(card.kind === 'mature' && card.how.rejoin)) : trip !== null && !same) {
        // Another of the player's pages took the seat, or the trip was called off. Without a party the
        // player is told that instead.
        if (waits && view && !trip) options.calledOff();
        show(null);
      }
    }
    if (!card && trip && seat?.state === 'held' && !dealt.has(trip.travelId)) open(trip, arriving && options.justLeft(trip.game));
    if (view) arriving = false;
  }

  // ---------- Going and staying

  function go(trip: Trip, how: How): void {
    if (card?.kind === 'leaving') return;
    dealt.add(trip.travelId);
    const leaving: Card = { kind: 'leaving', trip };
    show(leaving);
    void options.launch({ game: trip.game, travel: trip.travelId, confirm: how.confirm }).then((error) => {
      // Null: the page is on its way to the game.
      if (stopped || error === null || card !== leaving) return;
      const code = codeOf(error);
      if (code === 'already_travelling') {
        if (how.rejoin && !how.confirm) return void takeOver(trip, error);
        how = { ...how, rejoin: true };
      }
      // A yes counts for the one try it was given for. By the next one, another run may be open.
      how = { ...how, confirm: false };
      if (code === 'mature_required') show({ kind: 'mature', trip, how, asking: false });
      else show({ kind: 'refused', trip, how, code, text: errorText(error, timers.now()) });
      // The refusal says that this page's view is old. A newer trip then shows its own banner.
      if (['not_on_travel', 'travel_wrong_game', 'travel_closed'].includes(code)) void party.get().catch(() => undefined);
      else follow(party.current);
    });
  }

  /** The seat was used before. The player is asked, unless the hub is sure that no page plays there any more. */
  async function takeOver(trip: Trip, error: unknown): Promise<void> {
    show(null);
    follow(party.current);
    if (card) return;
    const free = (error as HubSdkError).details?.inUse === false;
    const yes = free || (await options.mayTakeOver());
    // A new trip may have put its own card up meanwhile.
    if (yes && !stopped && !card) go(trip, { confirm: true, rejoin: true });
  }

  async function sayYes(now: Card & { kind: 'mature' }): Promise<void> {
    const asking = { ...now, asking: true };
    show(asking);
    let text = 'You cannot go to this game yet.';
    try {
      if (await options.sayMature()) {
        if (!stopped && card === asking) go(now.trip, now.how);
        return;
      }
    } catch (error) {
      text = errorText(error, timers.now());
      if (!stopped && card === asking) show({ kind: 'refused', trip: now.trip, how: now.how, code: codeOf(error), text });
      return;
    }
    // Trying again would only ask the same hub again: the one way on is to stay.
    if (!stopped && card === asking) show({ kind: 'refused', trip: now.trip, how: now.how, code: 'GATE_LOCKED', text });
  }

  function doAct(act: RefusalAct, now: Card & { kind: 'refused' }): void {
    if (act === 'again') go(now.trip, now.how);
    else if (act === 'confirm') go(now.trip, { ...now.how, confirm: true });
    else if (act === 'stay') stay(now.trip);
    else if (act === 'mature') show({ kind: 'mature', trip: now.trip, how: now.how, asking: false });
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

  /** "Stay here", or the second button. */
  function leave(): void {
    if (!card || card.kind === 'leaving') return;
    if (card.kind !== 'refused') {
      // A question that came from "Rejoin": the seat may be in use on another page and stays there.
      if (card.kind === 'mature' && card.how.rejoin) {
        audio.play('ui_cancel');
        show(null);
      } else stay(card.trip);
      return;
    }
    const { no, act } = refusalOf(card.code, card.how.rejoin);
    if ((no?.act ?? act) === 'stay') stay(card.trip);
    else doAct('close', card);
  }

  /** The keys and the controller belong to the window over the card, so they never answer it unseen. */
  const answerable = (): boolean => card !== null && card.kind !== 'leaving' && !options.busy();

  return {
    follow,
    go: (trip) => go(trip, { confirm: false, rejoin: false }),
    rejoin: (trip) => go(trip, { confirm: false, rejoin: true }),
    stay,
    back() {
      if (!answerable()) return false;
      // An Esc for the panel, when the card has just come up over it, gives no seat back.
      if (!tooSoon()) leave();
      return true;
    },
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
      arriving = true;
      if (card?.kind === 'leaving') show(null);
    },
    settled() { arriving = false; },
    get up() {
      if (!card || !answerable()) return null;
      return card.kind === 'count' ? 'count' : 'choice';
    },
    get gone() { return gone.on; },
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
