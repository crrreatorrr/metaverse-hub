/**
 * Friends, parties and travelling together in the plaza (docs/contracts/social-travel.md). The shell makes
 * one of these and tells it who plays (`open`), when the plaza is joined, and when to stop. Until a hub
 * lists `friends.v1` or `party.v1` in `profile.get`, nothing here makes an element, a call or a timer.
 */
import { HubSdkError, createSocial, type GameId, type HubRealtime, type HubSocial, type PartyInvite, type PartyView, type SocialFeature, type SocialPrefs, type SocialTimers, type Unsubscribe } from '@metaverse/hub-sdk';
import { audio } from '../audio';
import { PAD, type PadFrame } from '../core/gamepad';
import { isShortcut } from '../core/plaza-keys';
import { gameInfo } from '../game-list';
import { answerInvite } from './actions';
import { button, el } from './dom';
import { createFresh } from './fresh';
import { createInvites, type Invites } from './invites';
import { createLink } from './link';
import { sayMatureOk } from './mature';
import { createOrder } from './order';
import { createPanel, type Panel } from './panel';
import { createPartyBar, type PartyBar } from './party-bar';
import { createPeople, type People } from './people';
import type { Screens, Tab } from './screens';
import { errorText, placesSureAt } from './texts';
import { createTripCard, isTyping, type TripCard } from './trip';
import type { PlazaSocket, SocialHost, SocialSession } from './types';
import './social.css';

/** The plaza waits this long for the party, which decides about the instance, and for the blocks, which the chat needs. */
const KNOWN_WAIT_MS = 1000;
/** The hub takes one invite a minute for the same person (§4.1). */
const INVITE_AGAIN_MS = 60_000;

const realTimers: SocialTimers = {
  now: () => Date.now(),
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export interface SocialScreens {
  /** Who plays. Ends what an earlier player had. Resolves when the party and the blocks are known, or after a second. */
  open(session: SocialSession): Promise<void>;
  /** Signed out, or another player on this page. */
  close(): void;
  /** The plaza put the player into this instance (`matchId`). The heartbeat tells it from now on. */
  placed(shard: string): void;
  /** The plaza's socket, for news that comes at once. */
  connected(socket: PlazaSocket): void;
  /** The instance the party's leader stands in, for `hub.join`. */
  leaderShard(): string | undefined;
  readonly panelOpen: boolean;
  closePanel(): void;
  /** A key in the plaza. True when it was for these screens. */
  handleKey(event: KeyboardEvent): boolean;
  /** Esc that came as a lost mouse. True when it closed something here. */
  back(): boolean;
  /** Esc in the chat, for the trip card alone: "Stay here", or its second button. False when there is no card to answer. */
  answerTrip(): boolean;
  /** One controller frame. True when these screens took it. */
  pad(frame: Pick<PadFrame, 'pressed' | 'nav'>): boolean;
}

export function createSocialScreens(host: SocialHost): SocialScreens {
  let live: Live | null = null;
  return {
    async open(session) {
      live?.stop();
      live = null;
      const listed = (session.profile as { features?: unknown }).features;
      const has = (feature: SocialFeature): boolean => Array.isArray(listed) && listed.includes(feature);
      if (!has('friends.v1') && !has('party.v1')) return;
      live = createLive(host, session, has);
      await live.known;
    },
    close() {
      live?.stop();
      live = null;
    },
    placed: (shard) => live?.placed(shard),
    connected: (socket) => live?.connected(socket),
    leaderShard: () => live?.leaderShard(),
    get panelOpen() { return live?.panel.open ?? false; },
    closePanel: () => live?.panel.close(),
    handleKey: (event) => live?.handleKey(event) ?? false,
    back: () => live?.back() ?? false,
    answerTrip: () => live?.answerTrip() ?? false,
    pad: (frame) => live?.pad(frame) ?? false,
  };
}

type Live = ReturnType<typeof createLive>;

function createLive(host: SocialHost, session: SocialSession, has: (feature: SocialFeature) => boolean) {
  const timers = host.timers ?? realTimers;
  const { userId: me, rpc } = session;
  const guest = session.username === null;
  let matureOk = (session.profile as { account?: { matureOk?: unknown } }).account?.matureOk === true;
  let stopped = false;

  // The client wants its socket when it is made, and the plaza's comes later.
  let hear: Parameters<HubRealtime['onNotification']>[0] | null = null;
  let offSocket: Unsubscribe | null = null;
  const relay = {
    onNotification(cb: NonNullable<typeof hear>): Unsubscribe {
      hear = cb;
      return () => { hear = null; };
    },
  } as unknown as HubRealtime;
  const link = createLink({
    rpc,
    timers,
    // The bar shows the party with the panel closed. The panel reads its own list again (people.ts).
    again: () => { if (social.party.current) void social.party.get().catch(() => undefined); },
    // The heartbeat ended with the login.
    loginBack: () => { if (!stopped && !guest) beat(); },
    changed: () => paint(),
  });
  const social: HubSocial = createSocial({ rpc: link.rpc, realtime: relay, supports: has, timers });

  /** Where the player stands, once the plaza has a place for them. */
  let shard: string | undefined;
  const beat = (): void => social.start(shard === undefined ? undefined : { shard });

  const visible = (): boolean => document.visibilityState !== 'hidden';
  const gameName = (id: GameId): string => gameInfo(id)?.label ?? 'a game';

  function signIn(): void {
    social.stop();
    session.signIn();
  }

  // ---------- Requests

  const pending = new Set<string>();
  const invitedAt = new Map<string, number>();
  let prefs: SocialPrefs | null = null;
  let prefsError: unknown = null;
  let prefsAsked = false;
  const order = createOrder();

  function loadPrefs(): void {
    if (prefs || prefsAsked) return;
    prefsAsked = true;
    prefsError = null;
    void social.prefs()
      .then((next) => { prefs = next; }, (error: unknown) => { prefsError = error; })
      .finally(() => {
        prefsAsked = false;
        paint();
      });
    paint();
  }

  function tell(words: string, bad = false): void {
    if (panel.open) panel.note(words, bad);
    else host.chat.system(words);
  }

  function act(key: string, run: () => Promise<string | void>, here?: Record<string, string>): void {
    if (pending.has(key)) return;
    pending.add(key);
    paint();
    void run()
      .then(
        (words) => {
          if (stopped || !words) return;
          audio.play('ui_confirm');
          tell(words);
        },
        (error: unknown) => {
          if (stopped) return;
          audio.play('ui_error');
          tell(errorText(error, timers.now(), here), true);
        },
      )
      .finally(() => {
        pending.delete(key);
        if (!stopped) paint();
      });
  }

  /** A question, the panel or a window has just closed. What lay under it is under the finger now. */
  const closed = createFresh(() => timers.now());
  const uncovered = (): boolean => closed.on || (tripCard?.gone ?? false);

  async function ask(question: string, detail: string, yes: string, no: string): Promise<boolean> {
    const from = document.activeElement as HTMLElement | null;
    const fresh = createFresh(() => timers.now());
    fresh.start();
    let answer: boolean;
    // The question opens with the focus on yes. A yes at once was the second press on what was here before: ask again.
    do answer = await host.confirm(question, detail, yes, no);
    while (answer && fresh.on && !stopped);
    closed.start();
    // The dialog took the focus. Give it back to the button that asked, or to the panel around it.
    if (!stopped && panel.open) (from?.isConnected && panel.root.contains(from) ? from : panel.root).focus({ preventScroll: true });
    return answer && !stopped;
  }

  // ---------- The parts

  const tabs: Tab[] = [...(has('friends.v1') ? ['friends' as const] : []), ...(has('party.v1') ? ['party' as const] : []), ...(has('friends.v1') ? ['settings' as const] : [])];
  const people: People | null = has('friends.v1') ? createPeople({ me, social, timers, visible, changed: peopleChanged }) : null;

  const screens: Screens = {
    me,
    guest,
    social,
    people,
    get invites() { return invites; },
    get party() { return social.party.current; },
    old: link.old,
    get moved() { return panel.moved || uncovered(); },
    order,
    get prefs() { return prefs; },
    get prefsError() { return prefsError; },
    loadPrefs,
    now: () => timers.now(),
    gameName,
    get view() { return panel.view; },
    show: (view) => panel.go(view),
    act,
    pending: (key) => pending.has(key),
    confirm: ask,
    signIn,
    close: () => panel.close(),
    justInvited: (userId) => timers.now() - (invitedAt.get(userId) ?? -Infinity) < INVITE_AGAIN_MS,
    noteInvited(userId) {
      invitedAt.set(userId, timers.now());
      const timer = timers.set(paint, INVITE_AGAIN_MS);
      (timer as { unref?: () => void } | null)?.unref?.();
    },
    setPrefs(next) { prefs = next; },
    noteLeft(partyId) {
      if (social.party.current?.partyId === partyId) left = partyId;
    },
    step,
    go: () => withTrip((trip) => tripCard?.go(trip)),
    rejoin: () => withTrip((trip) => tripCard?.rejoin(trip)),
    stay: () => withTrip((trip) => tripCard?.stay(trip)),
    answer: (invite, accept) => answerInvite(screens, invite, accept),
  };

  const panel: Panel = createPanel({
    hud: host.hud,
    tabs,
    screens: () => screens,
    waiting: (tab) => (tab === 'friends' ? people?.requests ?? 0 : tab === 'party' ? invites?.all.length ?? 0 : 0),
    clicked: host.clicked,
    opening: host.clearScreen,
    moved,
  });

  const invites: Invites | null = has('party.v1')
    ? createInvites({
      hud: host.hud,
      timers,
      answer: (invite, accept) => { if (!screens.moved) screens.answer(invite, accept); },
      pending: (invite: PartyInvite) => pending.has(`answer:${invite.inviteId}`),
      covered: () => panel.open,
      changed: paint,
    })
    : null;

  const tripCard: TripCard | null = has('party.v1')
    ? createTripCard({
      host: host.app,
      me,
      party: social.party,
      timers,
      gameName,
      isMature: (id) => gameInfo(id)?.mature === true,
      matureOk: () => matureOk,
      async sayMature() {
        matureOk = await sayMatureOk(rpc);
        if (matureOk && !stopped) host.saidMature?.();
        return matureOk;
      },
      launch: (trip) => (gameInfo(trip.game) ? host.launch(trip) : Promise.resolve(new HubSdkError('bad_game', 'This page does not know the game'))),
      justLeft: host.justLeft,
      mayTakeOver: () => ask('Rejoin here?', 'Your game may still be open in another window. It closes there.', 'Rejoin', 'Not now'),
      visible,
      busy: host.busy,
      typing: () => (host.chat.open ? 'chat' : writing() ? 'panel' : null),
      clicked: host.clicked,
      homeOf: (node) => [panel.root, bar?.root].find((part) => part?.contains(node)) ?? null,
      signIn,
      showParty: () => panel.show('party'),
      releasePointer: host.releasePointer,
      usingPad: host.usingPad,
      // Whoever called it off reads that in the panel.
      calledOff: () => { if (!pending.has('cancel')) host.chat.system('The trip was called off.'); },
      say: (words) => host.chat.system(words),
    })
    : null;

  const bar: PartyBar | null = has('party.v1')
    ? createPartyBar({
      hud: host.hud,
      me,
      gameName: (id) => gameInfo(id as GameId)?.label,
      now: () => timers.now(),
      step,
      uncovered,
      open: () => panel.show('party'),
      chooseGame: () => panel.show('party', { at: 'travel' }),
      go: screens.go,
      rejoin: screens.rejoin,
      old: () => link.old('party'),
      signIn,
    })
    : null;

  // The button in the top bar, and the same one in the menu for a controller, which cannot reach the bar.
  const toggle = el('button', 'hud-btn social-btn');
  toggle.type = 'button';
  toggle.title = 'Friends and party (P)';
  toggle.setAttribute('aria-controls', 'social');
  const badge = el('span', 'social-badge');
  const icon = el('span', 'social-icon');
  icon.setAttribute('aria-hidden', 'true');
  toggle.append(icon, el('span', 'social-btn-text', people ? 'Friends' : 'Party'), badge);
  toggle.addEventListener('click', () => (panel.open ? panel.close() : panel.show()));
  const account = host.hud.querySelector('#account-toggle');
  if (account?.parentElement) account.parentElement.insertBefore(toggle, account);
  else host.hud.append(toggle);
  const menuButton = button(people ? 'Friends' : 'Party', () => {
    panel.show();
    if (host.usingPad()) host.padFocus.move(panel.root, 'down');
  });
  menuButton.className = 'menu-close menu-foot-extra social-menu-btn';
  host.app.querySelector('.menu-foot')?.prepend(menuButton);

  // ---------- Drawing

  function paint(): void {
    if (stopped) return;
    const waiting = (people?.requests ?? 0) + (invites?.all.length ?? 0);
    badge.textContent = String(waiting);
    badge.hidden = waiting === 0;
    toggle.setAttribute('aria-expanded', String(panel.open));
    toggle.setAttribute('aria-label', `${people ? 'Friends and party' : 'Party'}${waiting ? `, ${waiting} new` : ''}`);
    bar?.paint(social.party.current);
    invites?.paint();
    panel.paint();
  }

  /** The panel opened, closed or shows another tab. */
  function moved(): void {
    if (!panel.open) order.forget();
    people?.watch(panel.open);
    if (panel.open && panel.tab === 'settings' && people) loadPrefs();
    paint();
  }

  /** A name or a report in the panel that is not sent yet. The focus may be on another button of the panel, and on a phone nowhere. */
  function writing(): boolean {
    return panel.open && Array.from(panel.root.querySelectorAll<HTMLInputElement>('.social-field')).some((field) => field.value.trim() !== '');
  }

  function peopleChanged(): void {
    if (stopped) return;
    host.chat.setBlocked(people!.blocked);
    paint();
  }

  // ---------- The party

  let inParty = false;
  /** Draws the rows again when a trip is old enough for its members' places to count (texts.ts). */
  let placesTimer: ReturnType<typeof timers.set> | null = null;
  /** The party that the player has left with a block. */
  let left: string | null = null;
  /** The player left by themselves, so nobody has to tell them. */
  const leaving = (): boolean => left !== null || pending.has('leave') || [...pending].some((key) => key.startsWith('block:'));

  function partyChanged(party: PartyView | null): void {
    if (inParty && !party && !leaving()) tell('You are not in the party any more.');
    inParty = party !== null;
    if (party?.partyId !== left) left = null;
    tripCard?.follow(party);
    if (placesTimer !== null) timers.clear(placesTimer);
    const wait = party?.travel ? placesSureAt(party.travel) - timers.now() : 0;
    placesTimer = wait > 0 ? timers.set(paint, wait) : null;
    paint();
  }

  function step(party: PartyView): 'go' | 'rejoin' | null {
    const { travel } = party;
    const seat = travel?.seats.find((one) => one.userId === me);
    if (!travel || !seat || tripCard?.asks(travel.travelId)) return null;
    if (seat.state === 'held') return 'go';
    return seat.state === 'entered' || seat.state === 'joined' ? 'rejoin' : null;
  }

  function withTrip(run: (trip: NonNullable<PartyView['travel']>) => void): void {
    const trip = social.party.current?.travel;
    if (trip) run(trip);
  }

  // ---------- Coming and going

  const offs: Unsubscribe[] = [];
  if (people) {
    host.chat.setBlocked(people.blocked);
    offs.push(social.onFriends(() => people.news()));
    host.chat.onSpeaker((userId, name, line) => {
      if (userId !== me) panel.show('friends', { at: 'person', who: { userId, name, ...(line ? { line } : {}) } });
    });
    people.news();
  }
  if (has('party.v1')) {
    offs.push(
      social.onParty(partyChanged),
      social.onInvite((invite) => invites?.add(invite)),
      social.onInviteGone((inviteId) => invites?.drop((invite) => invite.inviteId === inviteId)),
    );
  }
  const onVisible = (): void => {
    tripCard?.shown(visible());
    if (visible()) people?.shown();
  };
  /** The first look at the party since the player came to this page. A lost one leaves it to the next. */
  const lookForTrip = (): Promise<void> => social.party.get().then(() => tripCard?.settled(), () => undefined);
  const onReturn = (event: Event): void => {
    if (!(event as PageTransitionEvent).persisted) return;
    tripCard?.returned();
    if (tripCard && !guest) void lookForTrip();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onReturn);
  offs.push(() => document.removeEventListener('visibilitychange', onVisible), () => window.removeEventListener('pageshow', onReturn));

  /** The party and the waiting invites, which a guest does not have, and whom the player blocks. */
  const first: Promise<unknown>[] = [
    ...(has('party.v1') && !guest ? [lookForTrip()] : []),
    ...(people ? [people.known] : []),
  ];
  const known = new Promise<void>((done) => {
    const timer = timers.set(done, KNOWN_WAIT_MS);
    void Promise.all(first).then(() => {
      timers.clear(timer);
      done();
    });
  });

  // Before the plaza has a place for the player, and also when it never finds one: without a beat a
  // member turns "Away" with the page open. A guest is in no party.
  if (!guest) beat();

  paint();

  /** The last Esc was for these screens. Held down, it repeats, and must not close one thing after the other. */
  let escTaken = false;

  return {
    known,
    panel,
    placed(name: string) {
      shard = name;
      // Without friends on the hub there is nothing to beat to, and the client makes no call.
      beat();
    },
    connected(socket: PlazaSocket) {
      offSocket?.();
      offSocket = socket.onNotification((note) => hear?.(note));
    },
    leaderShard(): string | undefined {
      const party = social.party.current;
      return party && party.leaderId !== me ? party.leaderShard : undefined;
    },
    // The second of two presses was for the card as well. It must not go on to throw away what is being written.
    answerTrip: () => tripCard !== null && (tripCard.back() || tripCard.gone),
    back(): boolean {
      if (this.answerTrip()) return true;
      if (!panel.open) return false;
      panel.back();
      return true;
    },
    handleKey(event: KeyboardEvent): boolean {
      const escape = event.code === 'Escape' || event.key === 'Escape';
      // Esc that ends a Japanese or Chinese composition belongs to the input method.
      if (escape && !event.isComposing) {
        if (!event.repeat) escTaken = this.back();
        // Held down after it closed what lay over the trip card, it would answer a card that nobody has seen.
        if (escTaken || (event.repeat && tripCard?.up)) {
          event.preventDefault();
          return true;
        }
      }
      // The panel's buttons and fields use their keys themselves. The plaza behind it gets none.
      if (panel.open) return true;
      if (event.code !== 'KeyP' || event.repeat || event.shiftKey || isShortcut(event) || isTyping(event.target) || host.busy()) return false;
      panel.show();
      return true;
    },
    pad(frame: Pick<PadFrame, 'pressed' | 'nav'>): boolean {
      const root = tripCard?.up === 'choice' ? tripCard.root : panel.open ? panel.root : null;
      // B runs, so the banner that counts down has a button of its own.
      if (tripCard?.up === 'count' && frame.pressed(PAD.Y)) return tripCard.back();
      if (!root) return false;
      // B closes what is open, one after the other. The trip card is the last: a seat that is given back is gone.
      if (frame.pressed(PAD.B)) {
        if (!panel.open && !host.windowOpen()) {
          // The second of two presses was for what has just closed.
          if (!closed.on) this.back();
          return true;
        }
        closed.start();
        if (!panel.open) return false;
        panel.back();
      } else if (root === panel.root && frame.pressed(PAD.MENU)) panel.close();
      else {
        if (frame.nav) host.padFocus.move(root, frame.nav);
        if (frame.pressed(PAD.A)) host.padFocus.activate(root);
      }
      return true;
    },
    stop() {
      stopped = true;
      if (placesTimer !== null) timers.clear(placesTimer);
      social.stop();
      link.stop();
      for (const off of offs) off();
      offSocket?.();
      hear = null;
      people?.stop();
      invites?.stop();
      tripCard?.stop();
      bar?.stop();
      panel.stop();
      toggle.remove();
      menuButton.remove();
      host.chat.onSpeaker(null);
      host.chat.setBlocked(new Set());
    },
  };
}
