/** What the panel shows: friends, party, settings, one player, a report, and where the party goes. */
import type { PartyInvite, PartyMember, SocialFriend } from '@metaverse/hub-sdk';
import { GAME_LIST, gameInfo } from '../game-list';
import { addByName, befriend, block, cancelTravel, handOver, invite, joinFriend, kick, leaveParty, setOpen, travel, unblock, unfriend } from './actions';
import { button, el, type ButtonOptions } from './dom';
import { createFresh } from './fresh';
import { inviteText, sizeText } from './invites';
import type { Old } from './link';
import { leaderMark } from './party-bar';
import { leads, memberOf, type Screens, type Someone, type Tab, type View } from './screens';
import { REPORT_REASONS, REPORT_TEXT_MAX, blockedText, errorText, placeText, seatText } from './texts';

type At<K extends View['at']> = Extract<View, { at: K }>;

const someone = (row: SocialFriend): Someone => ({ userId: row.userId, name: row.username || 'Player' });
const nameOf = (c: Screens) => (id: string): string | undefined => gameInfo(id as never) && c.gameName(id as never);

function part(title: string, ...nodes: (Node | null)[]): HTMLElement {
  const node = el('section', 'social-part');
  node.append(el('h3', 'social-label', title), ...nodes.filter((node): node is Node => node !== null));
  return node;
}

const text = (words: string, look = ''): HTMLElement => el('p', `social-text ${look}`.trim(), words);

/** A button in the panel's list. One pressed just after the buttons changed places was meant for another. */
const press = (c: Screens, words: string, run: () => void, options: ButtonOptions): HTMLButtonElement =>
  button(words, () => { if (!c.moved) run(); }, options);

function personRow(c: Screens, who: Someone, status: string, buttons: HTMLElement[], look = '', mark = false): HTMLElement {
  const item = el('li', `social-row ${look}`.trim());
  const names = el('span', 'social-who');
  const name = el('span', 'social-name', who.name);
  if (mark) name.prepend(leaderMark());
  names.append(name, el('span', 'social-place', status));
  item.append(names, ...buttons);
  if (who.userId !== c.me) item.append(press(c, 'More', () => c.show({ at: 'person', who }), { key: `more:${who.userId}`, look: 'quiet', label: `More about ${who.name}` }));
  return item;
}

function list(rows: HTMLElement[]): HTMLElement {
  const node = el('ul', 'social-list');
  node.append(...rows);
  return node;
}

/** A button for one person: its key and its spoken name carry who it is for. */
function forWho(c: Screens, words: string, act: string, who: Someone, run: () => void, options: ButtonOptions = {}): HTMLButtonElement {
  const key = `${act}:${who.userId}`;
  return press(c, words, run, { key, label: `${words}: ${who.name}`, off: c.pending(key), ...options });
}

function inviteButton(c: Screens, who: Someone): HTMLButtonElement | null {
  // Only the leader invites. Without a party, the first invite makes one.
  if (!c.invites || c.guest || (c.party && !leads(c)) || memberOf(c.party, who.userId)) return null;
  const sent = c.justInvited(who.userId);
  return forWho(c, sent ? 'Invited' : 'Invite', 'invite', who, () => invite(c, who), sent ? { off: true } : {});
}

function guestPart(c: Screens): HTMLElement {
  return part(
    'Play with friends',
    text('Sign up to add friends and play in a party. You stay the same player and keep everything you have.'),
    press(c, 'Sign up or log in', () => c.signIn(), { key: 'sign' }),
  );
}

// ---------- Friends

const ORDER = { game: 0, plaza: 1, offline: 2 } as const;
const byPlace = (a: SocialFriend, b: SocialFriend): number =>
  ORDER[a.place?.where ?? 'offline'] - ORDER[b.place?.where ?? 'offline'] || a.username.localeCompare(b.username);
const idOf = (row: SocialFriend): string => row.userId;

/** In order once for each time the panel opens. After that everybody keeps their row, and who is new comes last. */
function inPlace(c: Screens, name: string, friends: SocialFriend[]): SocialFriend[] {
  const { rows, late } = c.order.arrange(name, friends, idOf, c.people!.fresh);
  return [...rows, ...late];
}

/** Whether the places on this screen may be old. A login that is over is said everywhere: nothing goes through any more. */
export function oldOf(c: Screens, tab: Tab, view: View): Old | null {
  if (c.guest) return null;
  const friends = c.people?.loaded ? c.old('friends') : null;
  const shown = view.at === 'person'
    ? (c.people?.of(view.who.userId)?.state === 0 ? friends : memberOf(c.party, view.who.userId) ? c.old('party') : null)
    : view.at !== 'main' || tab === 'settings' ? null : tab === 'friends' ? friends : (c.party ? c.old('party') : null) ?? (invitesFriends(c) ? friends : null);
  return shown ?? (c.old('friends') === 'login' ? 'login' : null);
}

/** Instead of a list that is not here yet: why. With a login that is over the panel says so by itself. */
function unread(c: Screens, loading: string): Node[] {
  const { failure } = c.people!;
  return c.old('friends') === 'login' ? [] : [text(failure ? errorText(failure, c.now()) : loading, 'soft')];
}

export function friendsView(c: Screens, form: HTMLElement): Node[] {
  const people = c.people!;
  if (c.guest) return [guestPart(c)];
  const nodes: Node[] = [form];
  if (!people.loaded) return [...nodes, ...unread(c, 'Looking for your friends…')];
  const of = (state: SocialFriend['state']): SocialFriend[] => people.rows.filter((row) => row.state === state);
  const received = c.order.arrange('received', of(2), idOf, people.fresh);
  const sent = inPlace(c, 'sent', of(1));
  const friends = inPlace(c, 'friends', of(0).sort(byPlace));
  const asks = (rows: SocialFriend[]): Node[] => (rows.length ? [part('They want to be friends', list(rows.map((row) => {
    const who = someone(row);
    return personRow(c, who, 'Sent you a request', [
      forWho(c, 'Accept', 'add', who, () => befriend(c, who)),
      forWho(c, 'No', 'remove', who, () => unfriend(c, who), { look: 'quiet', label: `Say no: ${who.name}` }),
    ], 'asks');
  })))] : []);
  nodes.push(...asks(received.rows));
  nodes.push(part(friends.length ? `Friends (${friends.length})` : 'Friends', friends.length
    ? list(friends.map((row) => {
      const who = someone(row);
      const join = c.invites && row.place?.joinable ? forWho(c, 'Join party', 'join', who, () => joinFriend(c, who)) : null;
      const ask = join ? null : inviteButton(c, who);
      return personRow(c, who, placeText(row.place, nameOf(c)), [join, ask].filter((node): node is HTMLButtonElement => node !== null), row.place?.where ?? 'offline');
    }))
    : text('No friends here yet. Add somebody by their name, or tap a name in the chat.', 'soft')));
  if (sent.length) {
    nodes.push(part('Waiting for an answer', list(sent.map((row) => {
      const who = someone(row);
      return personRow(c, who, 'You sent a request', [forWho(c, 'Take back', 'remove', who, () => unfriend(c, who), { look: 'quiet' })], 'sent');
    }))));
  }
  // One that came while the panel is open: on top it would push the row away that is just being tapped.
  nodes.push(...asks(received.late));
  return nodes;
}

/** The field keeps what is typed while the list around it is drawn again. */
export function addForm(c: () => Screens): HTMLElement {
  const form = el('form', 'social-add');
  const field = el('input', 'social-field');
  field.type = 'text';
  field.maxLength = 40;
  field.autocomplete = 'off';
  field.spellcheck = false;
  field.enterKeyHint = 'send';
  field.placeholder = 'Exact username';
  field.setAttribute('autocapitalize', 'none');
  field.setAttribute('aria-label', 'Add a friend by their exact username');
  field.dataset.key = 'add-field';
  const send = button('Add', () => undefined, { key: 'add' });
  send.type = 'submit';
  form.append(field, send);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    addByName(c(), field.value, () => { field.value = ''; });
  });
  return form;
}

// ---------- Party

export function partyView(c: Screens): Node[] {
  if (c.guest) return [guestPart(c)];
  const waiting = c.order.arrange('invites', c.invites!.all, (one) => one.inviteId);
  // As with the requests: an invite that comes while the panel is open goes below the rest.
  return [...invitePart(c, waiting.rows), ...partyParts(c), ...invitePart(c, waiting.late)];
}

function invitePart(c: Screens, invites: PartyInvite[]): Node[] {
  if (!invites.length) return [];
  return [part('Invites', list(invites.map((one) => {
    const item = el('li', 'social-row asks');
    const names = el('span', 'social-who');
    names.append(el('span', 'social-name', inviteText(one)), el('span', 'social-place', sizeText(one.size)));
    const off = c.pending(`answer:${one.inviteId}`);
    item.append(
      names,
      press(c, 'Accept', () => c.answer(one, true), { key: `yes:${one.inviteId}`, off, label: `Accept: ${inviteText(one)}` }),
      press(c, 'Not now', () => c.answer(one, false), { key: `no:${one.inviteId}`, off, look: 'quiet', label: `Not now: ${inviteText(one)}` }),
    );
    return item;
  })))];
}

function partyParts(c: Screens): Node[] {
  const { party } = c;
  const nodes: Node[] = [];
  if (!party) {
    nodes.push(part('Party', text('You are not in a party. Invite a friend and play together.', 'soft')), ...friendsToInvite(c));
    return nodes;
  }

  const lead = leads(c);
  if (party.blocked) nodes.push(text(blockedText(party.blocked.code, c.gameName(party.blocked.game)), 'warn'));

  const trip = party.travel;
  const step = c.step(party);
  const mine = trip?.seats.find((seat) => seat.userId === c.me);
  const row = el('div', 'social-buttons');
  if (step === 'go') row.append(press(c, 'Go to the game', () => c.go(), { key: 'step' }));
  if (step === 'rejoin') row.append(press(c, 'Rejoin', () => c.rejoin(), { key: 'step' }));
  if (mine?.state === 'held') row.append(press(c, 'Stay here', () => c.stay(), { key: 'stay', look: 'quiet' }));
  if (lead) row.append(press(c, trip ? 'Another game' : 'Travel', () => c.show({ at: 'travel' }), { key: 'travel', look: trip ? 'quiet' : 'main', off: c.pending('travel') }));
  if (lead && trip) row.append(press(c, 'Call it off', () => cancelTravel(c), { key: 'cancel', look: 'danger', off: c.pending('cancel') }));
  if (trip) nodes.push(part(`Trip to ${c.gameName(trip.game)}`, trip.room === 'none' ? text('Everyone plays their own run.', 'soft') : null, row));
  else if (lead) nodes.push(row);

  const memberRow = (member: PartyMember): HTMLElement => {
    const who: Someone = { userId: member.userId, name: member.name || 'Player' };
    const seat = trip?.seats.find((one) => one.userId === member.userId);
    const place = member.state === 'away' ? 'Away' : placeText(member, nameOf(c));
    const status = seat && trip ? seatText(seat.state, seat.code, trip.room === 'none') : trip ? `${place}  ·  not on this trip` : place;
    return personRow(c, who, member.userId === c.me ? `You  ·  ${status}` : status, [], member.state, member.leader);
  };
  nodes.push(part(`Party (${party.members.length} of ${party.max})`, list(party.members.map(memberRow))));

  if (lead) {
    const open = party.open === 'friends';
    nodes.push(part('Who can join', choices(c, [
      { words: 'Only with an invite', on: !open, run: () => setOpen(c, 'invite') },
      { words: 'My friends', on: open, run: () => setOpen(c, 'friends') },
    ], 'open', c.pending('open'))), ...(invitesFriends(c) ? friendsToInvite(c) : []));
  } else {
    nodes.push(text(party.open === 'friends' ? 'Friends of the leader can join. The leader picks the games.' : 'The leader invites friends and picks the games.', 'soft'));
  }
  nodes.push(press(c, 'Leave the party', () => leaveParty(c), { key: 'leave', look: 'danger', off: c.pending('leave') }));
  return nodes;
}

/** The party screen has the friends on it as well. */
const invitesFriends = (c: Screens): boolean => !c.party || (leads(c) && c.party.members.length < c.party.max);

function friendsToInvite(c: Screens): Node[] {
  if (!c.people) return [];
  const friends = inPlace(c, 'invite', c.people.rows.filter((row) => row.state === 0 && !memberOf(c.party, row.userId)).sort(byPlace));
  if (!friends.length) return c.people.loaded && !c.people.rows.some((row) => row.state === 0) ? [text('Your friends show up here once you have some.', 'soft')] : [];
  return [part('Invite a friend', list(friends.map((row) => {
    const who = someone(row);
    const ask = inviteButton(c, who);
    return personRow(c, who, placeText(row.place, nameOf(c)), ask ? [ask] : [], row.place?.where ?? 'offline');
  })))];
}

function choices(c: Screens, rows: { words: string; on: boolean; run: () => void }[], key: string, off: boolean): HTMLElement {
  const group = el('div', 'social-choices');
  group.setAttribute('role', 'group');
  rows.forEach(({ words, on, run }, index) => group.append(press(c, words, () => { if (!on) run(); }, { key: `${key}:${index}`, look: 'quiet', pressed: on, off })));
  return group;
}

// ---------- Settings

export function settingsView(c: Screens): Node[] {
  const { prefs } = c;
  const people = c.people!;
  const nodes: Node[] = [];
  if (!prefs) {
    // With a login that is over the panel offers a new one, and trying again would not help.
    if (c.prefsError) nodes.push(text(errorText(c.prefsError, c.now()), 'soft'), ...(c.old('friends') === 'login' ? [] : [press(c, 'Try again', () => c.loadPrefs(), { key: 'again' })]));
    else nodes.push(text('Loading your settings…', 'soft'));
  } else {
    const set = (key: 'presence' | 'invites', value: 'friends' | 'nobody'): void => c.act(key, async () => {
      c.setPrefs(await c.social.setPrefs({ [key]: value }));
      return 'Saved.';
    });
    const who = (key: 'presence' | 'invites'): HTMLElement => choices(c, [
      // `everyone` is stored for later and means the same as friends today (§5.3).
      { words: 'Friends', on: prefs[key] !== 'nobody', run: () => set(key, 'friends') },
      { words: 'Nobody', on: prefs[key] === 'nobody', run: () => set(key, 'nobody') },
    ], key, c.pending(key));
    nodes.push(part('Who sees where you are', who('presence'), text('People in your party always see where you are.', 'soft')));
    if (c.invites) nodes.push(part('Who can invite you to a party', who('invites')));
  }
  const blocked = inPlace(c, 'blocked', people.rows.filter((row) => row.state === 3));
  const known: Node[] = blocked.length ? [list(blocked.map((row) => {
    const one = someone(row);
    return personRow(c, one, 'Blocked', [forWho(c, 'Unblock', 'unblock', one, () => unblock(c, one), { look: 'quiet' })], 'offline');
  }))] : [];
  // Before the first list there are only those whom the player has blocked just now.
  if (!people.loaded) known.push(...unread(c, 'Looking for the players you blocked…'));
  else if (!known.length) known.push(text('You have not blocked anybody.', 'soft'));
  if (known.length) nodes.push(part('Blocked players', ...known));
  return nodes;
}

// ---------- One player

export function personView(c: Screens, { who }: At<'person'>): Node[] {
  const { userId } = who;
  const row = c.people?.of(userId);
  const member = memberOf(c.party, userId);
  const state = row?.state;
  const buttons: (HTMLElement | null)[] = [];
  const place = state === 0 ? placeText(row!.place, nameOf(c)) : member ? (member.state === 'away' ? 'Away' : placeText(member, nameOf(c))) : null;
  const relation = state === 0 ? 'Your friend' : state === 1 ? 'You sent a request' : state === 2 ? 'Wants to be your friend' : state === 3 ? 'You blocked this player' : null;

  if (c.people && !c.guest && state !== 3) {
    if (state === undefined) buttons.push(forWho(c, 'Add friend', 'add', who, () => befriend(c, who)));
    if (state === 2) buttons.push(forWho(c, 'Accept request', 'add', who, () => befriend(c, who)));
  }
  if (state === 0) {
    if (c.invites && row!.place?.joinable) buttons.push(forWho(c, 'Join party', 'join', who, () => joinFriend(c, who)));
    buttons.push(inviteButton(c, who));
  }
  if (member && leads(c)) {
    buttons.push(
      forWho(c, 'Make leader', 'lead', who, () => handOver(c, who), { look: 'quiet' }),
      forWho(c, 'Remove from party', 'kick', who, () => kick(c, who), { look: 'quiet' }),
    );
  }
  if (c.people) {
    if (state === 0) buttons.push(forWho(c, 'Remove friend', 'remove', who, () => unfriend(c, who), { look: 'quiet' }));
    if (state === 1) buttons.push(forWho(c, 'Take back request', 'remove', who, () => unfriend(c, who), { look: 'quiet' }));
    if (state === 2) buttons.push(forWho(c, 'Say no', 'remove', who, () => unfriend(c, who), { look: 'quiet' }));
    buttons.push(state === 3
      ? forWho(c, 'Unblock', 'unblock', who, () => unblock(c, who), { look: 'quiet' })
      : forWho(c, 'Block', 'block', who, () => block(c, who), { look: 'danger' }));
    buttons.push(forWho(c, 'Report', 'report', who, () => c.show({ at: 'report', who }), { look: 'danger' }));
  }
  const column = el('div', 'social-column');
  column.append(...buttons.filter((node): node is HTMLElement => node !== null));
  return [
    text([relation, place].filter(Boolean).join('  ·  ') || 'A player in the plaza', 'soft'),
    column,
  ];
}

// ---------- A report

export interface ReportDraft {
  reason: string | null;
  field: HTMLTextAreaElement;
}

export function reportDraft(): ReportDraft {
  const field = el('textarea', 'social-field social-story');
  field.maxLength = REPORT_TEXT_MAX;
  field.rows = 3;
  field.placeholder = 'What happened? (You can leave this empty.)';
  field.setAttribute('aria-label', 'What happened');
  field.dataset.key = 'story';
  return { reason: null, field };
}

export function reportView(c: Screens, view: At<'report'>, draft: ReportDraft, repaint: () => void): Node[] {
  const { who } = view;
  const group = el('div', 'social-choices wrap');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Reason');
  for (const { reason, label } of REPORT_REASONS) {
    group.append(press(c, label, () => { draft.reason = reason; repaint(); }, { key: `reason:${reason}`, look: 'quiet', pressed: draft.reason === reason }));
  }
  const send = press(c, 'Send report', () => c.act('report', async () => {
    const reason = REPORT_REASONS.find((one) => one.reason === draft.reason)?.reason;
    if (!reason) return 'Pick a reason first.';
    const words = draft.field.value.trim();
    await c.social.report({ userId: who.userId, reason, ...(words ? { text: words } : {}), ...(who.line ?? {}) });
    // Only from here: the player may have gone somewhere else meanwhile.
    if (c.view === view) c.show({ at: 'person', who });
    // Nothing more is promised: nobody is assigned to read reports yet (§4.3).
    return 'Report sent.';
  }), { key: 'send', off: c.pending('report') });
  return [part('What is wrong?', group), draft.field, send];
}

// ---------- Where the party goes

export function travelView(c: Screens): Node[] {
  const off = c.pending('travel');
  return [
    text('Pick a game. Everyone in the party who is here goes with you.', 'soft'),
    list(GAME_LIST.map((game) => {
      const item = el('li', 'social-row social-game');
      item.style.setProperty('--accent', game.color);
      const names = el('span', 'social-who');
      names.append(el('span', 'social-name', game.label), el('span', 'social-place', game.mature ? `${game.blurb}  ·  18+, everyone is asked first` : game.blurb));
      item.append(names, press(c, 'Go', () => travel(c, game.id), { key: `go:${game.id}`, label: `Go to ${game.label}`, off }));
      return item;
    })),
  ];
}

export function pickView(c: Screens, view: At<'pick'>): Node[] {
  const { game, seats, chosen, cannot } = view;
  const others = (c.party?.members ?? []).filter((member) => member.userId !== c.me);
  const places = Math.max(0, seats - 1);
  const going = others.filter((member) => chosen.has(member.userId)).map((member) => member.userId);
  const rows = others.map((member) => {
    const on = chosen.has(member.userId);
    const stuck = member.state === 'away' || cannot.has(member.userId);
    // With room for one, a pick takes the place of the last one.
    const full = !on && places !== 1 && going.length >= places;
    const toggle = (): void => {
      if (view.last?.userId === member.userId && view.last.fresh.on) return;
      const fresh = createFresh(c.now);
      fresh.start();
      const next = new Set(chosen);
      if (!next.delete(member.userId)) {
        if (places === 1) next.clear();
        next.add(member.userId);
      }
      c.show({ ...view, chosen: next, last: { userId: member.userId, fresh } });
    };
    const item = el('li', 'social-row');
    const names = el('span', 'social-who');
    names.append(el('span', 'social-name', member.name || 'Player'), el('span', 'social-place', cannot.has(member.userId) ? 'Cannot come right now' : member.state === 'away' ? 'Away' : on ? 'Comes with you' : 'Stays here'));
    item.append(names, press(c, on ? 'Going' : 'Pick', toggle, { key: `pick:${member.userId}`, look: on ? 'main' : 'quiet', pressed: on, off: stuck || full, label: `${member.name} comes along` }));
    return item;
  });
  return [
    text(places < others.length ? `${c.gameName(game)} has room for ${seats}. Pick ${places === 1 ? 'one friend' : `up to ${places} friends`} to take along.` : `Pick who comes along to ${c.gameName(game)}.`, 'soft'),
    list(rows),
    press(c, going.length ? `Go with ${going.length === 1 ? '1 friend' : `${going.length} friends`}` : 'Go alone', () => travel(c, game, going, seats), { key: 'pick-go', off: c.pending('travel') }),
  ];
}
