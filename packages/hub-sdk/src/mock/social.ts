// Friends, blocks, presence, parties and party travel on the mock hub (docs/contracts/social-travel.md).
//
// The sizes, times and per-person rules are the server's (§8). Left out: calls per minute, the gates and
// 18+ answers of games other than SERVER_ONLY_GAME, maintenance, the `drop` message to a room, Nakama's
// own notifications, a place known only from a socket, and that a login is refused here after its
// `account.sign_out`. For a refusal that needs one of those, use `hub.fail`.
import { SERVER_ONLY_GAME } from '../earnRules';
import type { FriendState } from '../realtime/types';
import type { PartyArrival, PartyInvite, PartyView, Place, ReportReason, RoomKind, SeatState, SocialFriend, SocialPrefs, TravelView } from '../social';
import { canonicalGameId, type GameId } from '../types';
import { createMockHub } from './hub';
import { refuse, sized, text } from './refuse';
import type { MockArea, MockCtx, MockHub, MockHubCore, MockPage, MockPortalRequest, MockRpc, MockSession } from './types';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const FRIENDS_MAX = 200;
const REQUESTS_MAX = 50;
const BLOCKS_MAX = 500;
const RECEIVED_SHOWN = 100;
const BODY_MAX = 4096;
const ASK_AGAIN = 24 * HOUR;
const ASKS_PER_HOUR = 10;
const PARTY_MAX = 6;
const INVITE_TTL = 10 * MINUTE;
const INVITE_AGAIN = MINUTE;
const INVITE_AFTER_NO = 10 * MINUTE;
const ENTER_BY = 10 * MINUTE;
const OPTIONS_BYTES = 256;
const ROOMS_PER_TRIP = 3;
const CLAIM = 10 * SECOND;
const BEAT = 45 * SECOND;
const AWAY = 150 * SECOND;
const DROP = 30 * MINUTE;
const DROP_IN_GAME = 2 * HOUR;
const IN_USE = 2 * HOUR;
const PARTY_OF_ONE = 30 * MINUTE;
const SEAT_CODE = /^[a-z0-9_]{1,40}$/;
const REASONS: readonly ReportReason[] = ['harassment', 'hate', 'sexual', 'spam', 'cheating', 'name', 'other'];
const PREFS: { [K in keyof SocialPrefs]: readonly SocialPrefs[K][] } = {
  presence: ['everyone', 'friends', 'nobody'],
  invites: ['friends', 'nobody'],
  dms: ['friends', 'nobody'],
};

/** A game's room for a party (§7). All of them are switched on here; the live hub turns them on one by one. */
interface Room {
  kind: RoomKind;
  /** The name of the game's match on the server. */
  match: string;
  min: number;
  seats: number;
  /** What `versions` must have in it. */
  versions?: readonly string[];
  options?: Record<string, (value: unknown) => boolean>;
}

/** Each row is as the server's adapter for that game (server/test/unit/mock_rooms.test.ts). */
export const ROOMS: Partial<Record<GameId, Room>> = {
  'sproto-coop-battle': { kind: 'private', match: 'sproto_coop', min: 1, seats: 4, versions: ['protocol', 'fingerprint'] },
  'sproto-racer': { kind: 'private', match: 'sproto_racer', min: 2, seats: 6, versions: ['version', 'simVersion'] },
  'sproto-fighter': { kind: 'private', match: 'sproto_duel', min: 2, seats: 2, versions: ['sim'] },
  sproto: { kind: 'private', match: 'sproto_arena', min: 2, seats: 2, versions: ['v'] },
  'sproto-arcade': { kind: 'private', match: 'sproto_arcade_coop', min: 2, seats: 2, versions: ['v'], options: { level: (n) => Number.isInteger(n) && Number(n) >= 1 && Number(n) <= 14 } },
  [SERVER_ONLY_GAME]: { kind: 'world', match: 'pb_world', min: 1, seats: 6, versions: ['proto', 'sim'] },
};
const NO_ROOM: Room = { kind: 'none', match: '', min: 1, seats: PARTY_MAX };

const isMature = (game: GameId): boolean => game === SERVER_ONLY_GAME;

interface Person {
  prefs: SocialPrefs;
  friends: Set<string>;
  /** Own requests that wait. */
  sent: Set<string>;
  /** Own requests to someone who had blocked this person: shown as waiting, never delivered. */
  hidden: Set<string>;
  blocks: Set<string>;
  /** When this person last sent each person a new request. */
  asked: Map<string, number>;
  /** When this person last invited each person, and when that person said no. */
  invited: Map<string, { at: number; refusedAt: number }>;
  plaza: { at: number; shard?: string } | null;
  play: { at: number; game: GameId; sid: string } | null;
  /** The last game session that sent a beat. */
  beatSid: string | null;
}

interface Member {
  id: string;
  seenAt: number;
  blocked?: { game: GameId; code: string };
}

interface Party {
  id: string;
  rev: number;
  leader: string;
  open: PartyView['open'];
  /** The longest-standing first. */
  members: Member[];
  kicked: Set<string>;
  invites: Map<string, { from: string; to: string; expiresAt: number }>;
  changedAt: number;
}

interface Seat {
  state: SeatState;
  code: string;
  sid: string | null;
}

interface Trip {
  id: string;
  party: string;
  leader: string;
  game: GameId;
  room: RoomKind;
  min: number;
  options: Record<string, string | number>;
  /** The versions of the first page that asked. On the live hub, the server's own. */
  versions: Record<string, string> | null;
  matchId: string | null;
  rooms: number;
  creatingAt: number | null;
  enterBy: number;
  closedAt: number | null;
  closedCode: string;
  seats: Map<string, Seat>;
}

function createServer(hub: MockHubCore) {
  const people = new Map<string, Person>();
  const parties = new Map<string, Party>();
  /** The newest last. */
  const trips: Trip[] = [];
  const reports: Record<string, unknown>[] = [];
  let world: string | null = null;

  function person(id: string): Person {
    let found = people.get(id);
    if (!found) {
      found = {
        prefs: { presence: 'friends', invites: 'friends', dms: 'friends' },
        friends: new Set(),
        sent: new Set(),
        hidden: new Set(),
        blocks: new Set(),
        asked: new Map(),
        invited: new Map(),
        plaza: null,
        play: null,
        beatSid: null,
      };
      people.set(id, found);
    }
    return found;
  }

  const nameOf = (id: string): string => hub.find(id)?.name ?? '';
  const blocked = (a: string, b: string): boolean => person(a).blocks.has(b) || person(b).blocks.has(a);
  /** Somebody in the party has blocked this person, or the other way round. */
  const blockedIn = (party: Party, id: string): boolean => party.members.some((member) => blocked(member.id, id));
  const askedAt = (from: string, to: string): number => person(from).asked.get(to) ?? 0;
  /** The newest first. */
  const requestsTo = (id: string): string[] =>
    [...people.keys()].filter((other) => person(other).sent.has(id)).reverse().sort((a, b) => askedAt(b, id) - askedAt(a, id));
  const friendsChanged = (...ids: string[]): void => ids.forEach((id) => hub.notify(id, { code: 1104, subject: 'friends_changed', content: {} }));
  const isAlive = (matchId: string | null): boolean => matchId !== null && hub.realtime.matchesByLabel().some((match) => match.matchId === matchId);

  // --- Friends (§4.2) ---

  function befriend(a: string, b: string): void {
    for (const [me, other] of [[a, b], [b, a]] as const) {
      person(me).friends.add(other);
      person(me).sent.delete(other);
      person(me).hidden.delete(other);
    }
  }

  function addFriend(me: string, other: string): FriendState {
    const mine = person(me);
    if (mine.friends.has(other)) return 0;
    // Their request comes before one of the caller's that a block swallowed earlier. So does one that a block of the
    // caller's swallowed, once that is lifted: both want this, and anything else would show that there was a block.
    if (person(other).sent.has(me) || (person(other).hidden.has(me) && !blocked(me, other))) {
      if (mine.friends.size + mine.sent.size + mine.hidden.size >= FRIENDS_MAX) throw refuse('friends_full');
      befriend(me, other);
      friendsChanged(me, other);
      return 0;
    }
    if (mine.sent.has(other) || mine.hidden.has(other)) return 1;
    if (mine.blocks.has(other)) throw refuse('blocked_by_you');

    const now = hub.now();
    const before = mine.asked.get(other);
    if (before !== undefined && now - before < ASK_AGAIN) throw refuse('rate_limited', undefined, { retryAt: before + ASK_AGAIN });
    const lastHour = [...mine.asked.values()].filter((at) => now - at < HOUR).sort((a, b) => a - b);
    if (lastHour.length >= ASKS_PER_HOUR) throw refuse('rate_limited', undefined, { retryAt: lastHour[0]! + HOUR });
    if (mine.sent.size + mine.hidden.size >= REQUESTS_MAX) throw refuse('requests_full');
    if (mine.friends.size + mine.sent.size + mine.hidden.size >= FRIENDS_MAX) throw refuse('friends_full');
    mine.asked.set(other, now);
    // Someone who was blocked must not notice it: to them, the request waits like any other.
    if (person(other).blocks.has(me)) mine.hidden.add(other);
    else {
      mine.sent.add(other);
      friendsChanged(other);
    }
    friendsChanged(me);
    return 1;
  }

  function removeFriend(ctx: MockCtx, other: string): void {
    const me = ctx.player.id;
    const mine = person(me);
    const theirs = person(other);
    if (mine.friends.has(other)) {
      if (ctx.scope !== 'hub') throw refuse('wrong_scope');
      mine.friends.delete(other);
      theirs.friends.delete(me);
    } else if (mine.blocks.has(other)) {
      throw refuse('not_found');
    } else if (mine.hidden.delete(other) || (!mine.sent.delete(other) && !theirs.sent.delete(me))) {
      // A hidden request, or nothing at all: only the caller hears of it.
      return friendsChanged(me);
    }
    friendsChanged(me, other);
  }

  function block(me: string, other: string): void {
    const mine = person(me);
    const theirs = person(other);
    if (!mine.blocks.has(other) && mine.blocks.size >= BLOCKS_MAX) throw refuse('blocks_full');
    mine.blocks.add(other);
    // For the other person this looks like a removal, and nothing more. They know of a request that reached them, and not of a hidden one.
    const noticed = [theirs.friends.delete(me), theirs.sent.delete(me), mine.sent.has(other)].includes(true);
    for (const list of [mine.friends, mine.sent, mine.hidden]) list.delete(other);
    friendsChanged(me, ...(noticed ? [other] : []));

    for (const party of parties.values()) {
      for (const [id, invite] of party.invites) {
        // Also an invite from somebody else, into a party that the other one is in: it could not be accepted.
        if (blocked(invite.from, invite.to) || blockedIn(party, invite.to)) party.invites.delete(id);
      }
    }
    const party = partyOf(me);
    if (party?.members.some((member) => member.id === other)) leave(party, party.leader === me ? other : me);
  }

  // --- Where someone is (§5.3) ---

  const fresh = (beat: { at: number } | null): boolean => beat !== null && hub.now() - beat.at < AWAY;

  /** Where in the plaza the last beats came from. One without a place does not change it. */
  function shardOf(id: string): string | undefined {
    const { play, plaza } = person(id);
    return fresh(plaza) && !fresh(play) ? plaza!.shard : undefined;
  }

  function placeOf(id: string, viewer: string): Pick<Place, 'where' | 'game'> {
    const { play, plaza } = person(id);
    if (fresh(play)) {
      const { game } = play!;
      return isMature(game) && !hub.find(viewer)?.matureOk ? { where: 'game' } : { where: 'game', game };
    }
    return { where: fresh(plaza) ? 'plaza' : 'offline' };
  }

  /** The party that `viewer` could join through this friend without an invite. */
  function openPartyOf(friend: string, viewer: string): Party | null {
    const party = partyOf(friend);
    if (!party || party.open !== 'friends' || person(friend).prefs.presence === 'nobody') return null;
    if (!person(viewer).friends.has(friend) || !person(viewer).friends.has(party.leader)) return null;
    if (party.kicked.has(viewer) || blockedIn(party, viewer)) return null;
    return party;
  }

  function friendsOf(viewer: string, state?: FriendState): SocialFriend[] {
    const mine = person(viewer);
    const row = (userId: string, as: FriendState): SocialFriend => ({ userId, username: nameOf(userId), online: false, state: as });
    const friends = [...mine.friends].reverse().map((id): SocialFriend => {
      const shown = person(id).prefs.presence === 'nobody' ? ({ where: 'offline' } as const) : placeOf(id, viewer);
      const party = openPartyOf(id, viewer);
      const joinable = party !== null && party.members.length < PARTY_MAX && partyOf(viewer) !== party && !hub.find(viewer)?.guest;
      return { ...row(id, 0), online: shown.where !== 'offline', place: { ...shown, joinable } };
    });
    const waiting = [...mine.sent, ...mine.hidden].reverse().sort((a, b) => askedAt(viewer, b) - askedAt(viewer, a));
    // The newest first, in each part.
    const all = [
      ...friends,
      ...waiting.map((id) => row(id, 1)),
      ...requestsTo(viewer).slice(0, RECEIVED_SHOWN).map((id) => row(id, 2)),
      ...[...mine.blocks].reverse().map((id) => row(id, 3)),
    ];
    return state === undefined ? all : all.filter((friend) => friend.state === state);
  }

  // --- Party life (§5.4) ---

  const here = (member: Member): boolean => hub.now() - member.seenAt < AWAY;
  const memberOf = (party: Party, id: string): Member | undefined => party.members.find((member) => member.id === id);
  const openTrip = (party: string): Trip | undefined => trips.find((trip) => trip.party === party && trip.closedAt === null);

  function partyOf(id: string): Party | null {
    for (const party of parties.values()) if (memberOf(party, id)) return party;
    return null;
  }

  /** Every change of what a party shows ends here: a new `rev`, and a push to everyone it concerns. */
  function changed(party: Party, ...also: string[]): void {
    party.rev += 1;
    party.changedAt = hub.now();
    for (const id of new Set([...party.members.map((member) => member.id), ...also])) {
      hub.notify(id, { code: 1101, subject: 'party_changed', content: { partyId: party.id, rev: party.rev } });
    }
  }

  function makeParty(leader: string): Party {
    const party: Party = { id: hub.nextId('party'), rev: 1, leader, open: 'invite', members: [], kicked: new Set(), invites: new Map(), changedAt: hub.now() };
    party.members.push({ id: leader, seenAt: hub.now() });
    parties.set(party.id, party);
    return party;
  }

  function handOver(party: Party): boolean {
    const leader = memberOf(party, party.leader);
    if (leader && here(leader)) return false;
    const next = party.members.find(here) ?? (leader ? undefined : party.members[0]);
    if (!next) return false;
    party.leader = next.id;
    return true;
  }

  /** Takes someone out. Their seats go too, in every trip of this party whose room may still run. */
  function takeOut(party: Party, id: string): void {
    party.members = party.members.filter((member) => member.id !== id);
    for (const trip of trips) {
      const seat = trip.party === party.id ? trip.seats.get(id) : undefined;
      if (!seat || seat.state === 'failed' || seat.state === 'declined') continue;
      // Whoever is in the room stays `joined` for their page, and plays on. The seat leads nowhere any more.
      Object.assign(seat, { state: seat.state === 'joined' ? 'joined' : 'failed', code: 'removed' });
    }
    handOver(party);
    checkTrip(party.id);
    if (!party.members.length) end(party);
  }

  function leave(party: Party, id: string): void {
    takeOut(party, id);
    changed(party, id);
  }

  function end(party: Party): void {
    const trip = openTrip(party.id);
    if (trip) close(trip);
    parties.delete(party.id);
  }

  /** The rules that depend on time. The live hub applies them at a beat and before every change. */
  function sweep(party: Party): void {
    const now = hub.now();
    const before = party.members.map((member) => member.id);
    for (const { id, seenAt } of [...party.members]) {
      const redeemedAt = hub.openSession(id)?.redeemedAt ?? null;
      const inGame = redeemedAt !== null && now - redeemedAt < DROP_IN_GAME;
      if (now - seenAt >= DROP && !inGame) takeOut(party, id);
    }
    for (const [id, invite] of party.invites) if (now >= invite.expiresAt) party.invites.delete(id);
    // Someone dropped just now is a change too, so only a party that was one person already closes.
    if (before.length === 1 && party.members.length === 1 && !party.invites.size && now - party.changedAt >= PARTY_OF_ONE) {
      party.members = [];
      end(party);
    }
    const trip = openTrip(party.id);
    const tripOver = trip?.matchId && !isAlive(trip.matchId) ? roomGone(trip) === 'ended' : false;
    const news = [handOver(party), checkTrip(party.id), tripOver, before.length !== party.members.length];
    if (news.includes(true)) changed(party, ...before);
  }

  /** The caller's party after the rules of time, or null. */
  function current(id: string): Party | null {
    const party = partyOf(id);
    if (party) sweep(party);
    return partyOf(id);
  }

  function lead(id: string): Party {
    const party = current(id);
    if (!party) throw refuse('not_in_party');
    if (party.leader !== id) throw refuse('not_leader');
    return party;
  }

  function viewOf(party: Party, ctx: MockCtx): PartyView {
    const me = ctx.player.id;
    const mayRejoin = (one: Trip): boolean => {
      const seat = one.seats.get(me);
      return one.party === party.id && !!seat && ['entered', 'joined'].includes(seat.state) && seat.code !== 'removed' && isAlive(one.matchId);
    };
    const trip = openTrip(party.id) ?? trips.filter(mayRejoin).pop();
    const plaza = person(party.leader).plaza;
    const leaderShard = ctx.scope === 'hub' && placeOf(party.leader, me).where === 'plaza' ? plaza?.shard : undefined;
    const mine = memberOf(party, me)?.blocked;
    return {
      partyId: party.id,
      rev: party.rev,
      leaderId: party.leader,
      open: party.open,
      max: PARTY_MAX,
      members: party.members.map((member) => ({
        userId: member.id,
        name: nameOf(member.id),
        leader: member.id === party.leader,
        state: here(member) ? 'here' : 'away',
        ...placeOf(member.id, me),
      })),
      travel: trip ? travelView(trip) : null,
      ...(leaderShard ? { leaderShard } : {}),
      ...(mine ? { blocked: mine } : {}),
    };
  }

  function travelView(trip: Trip): TravelView {
    return {
      travelId: trip.id,
      game: trip.game,
      room: trip.room,
      enterBy: trip.enterBy,
      seats: [...trip.seats].map(([userId, { state, code }]) => ({ userId, state: code === 'removed' ? 'failed' : state, ...(code ? { code } : {}) })),
    };
  }

  // --- Invites and joining (§4.4) ---

  function invitesOf(id: string): PartyInvite[] {
    for (const party of parties.values()) sweep(party);
    return [...parties.values()].flatMap((party) =>
      [...party.invites]
        .filter(([, invite]) => invite.to === id)
        .map(([inviteId, invite]) => ({ inviteId, partyId: party.id, from: { userId: invite.from, name: nameOf(invite.from) }, size: party.members.length, expiresAt: invite.expiresAt })),
    );
  }

  function invite(me: string, other: string): void {
    const now = hub.now();
    const last = person(me).invited.get(other);
    const again = last ? Math.max(last.at + INVITE_AGAIN, last.refusedAt + INVITE_AFTER_NO) : 0;
    if (now < again) throw refuse('rate_limited', undefined, { retryAt: again });
    const mine = current(me);
    if (mine && mine.leader !== me) throw refuse('not_leader');
    if (mine && mine.members.length >= PARTY_MAX) throw refuse('party_full');
    if (!person(me).friends.has(other)) throw refuse('not_allowed');
    const party = mine ?? makeParty(me);
    person(me).invited.set(other, { at: now, refusedAt: -INVITE_AFTER_NO });
    party.kicked.delete(other);
    if (!mine) changed(party);
    // The answer is the same either way, so nobody learns that a friend takes no invites, or of a block.
    if (memberOf(party, other) || person(other).prefs.invites === 'nobody' || blockedIn(party, other)) return;
    for (const [id, old] of party.invites) if (old.to === other) party.invites.delete(id);
    const inviteId = hub.nextId('invite');
    party.invites.set(inviteId, { from: me, to: other, expiresAt: now + INVITE_TTL });
    const { from, ...rest } = invitesOf(other).find((one) => one.inviteId === inviteId)!;
    hub.notify(other, { code: 1102, subject: 'party_invite', content: { ...rest, from: from.userId, name: from.name } });
  }

  /** Every refusal comes before the old party is left. */
  function join(me: string, party: Party): Party {
    if (memberOf(party, me)) return party;
    if (blockedIn(party, me)) throw refuse('invite_invalid');
    if (party.members.length >= PARTY_MAX) throw refuse('party_full');
    const old = partyOf(me);
    if (old) leave(old, me);
    party.members.push({ id: me, seenAt: hub.now() });
    for (const [id, open] of party.invites) if (open.to === me || blocked(open.to, me)) party.invites.delete(id);
    changed(party);
    return party;
  }

  function respond(me: string, inviteId: string, accept: boolean): void {
    const party = [...parties.values()].find((one) => one.invites.has(inviteId));
    if (party) sweep(party);
    const found = party?.invites.get(inviteId);
    if (!party || found?.to !== me) throw refuse('invite_invalid');
    if (accept) join(me, party);
    else {
      party.invites.delete(inviteId);
      const asked = person(found.from).invited.get(me);
      if (asked) asked.refusedAt = hub.now();
    }
  }

  // --- Trips (§5.5, §5.6) ---

  const isLive = (seat: Seat, trip: Trip): boolean =>
    seat.state === 'joined' || (seat.state === 'entered' && (seat.code === '' || hub.now() < trip.enterBy)) || (seat.state === 'held' && trip.closedAt === null && hub.now() < trip.enterBy);
  const roster = (trip: Trip): string[] => [...trip.seats].filter(([, seat]) => isLive(seat, trip)).map(([id]) => id);

  function close(trip: Trip, code = ''): void {
    trip.closedAt = hub.now();
    trip.closedCode = code;
  }

  function checkTrip(party: string): boolean {
    const trip = openTrip(party);
    if (!trip) return false;
    const late = hub.now() >= trip.enterBy;
    const lapsed = [...trip.seats.values()].filter((seat) => late && seat.state === 'held');
    for (const seat of lapsed) Object.assign(seat, { state: 'failed', code: 'too_late' });
    const live = roster(trip).length;
    if (trip.matchId === null && live < trip.min) close(trip, 'party_too_small');
    else if (live === 0 || (late && (trip.matchId === null || trip.room !== 'private'))) close(trip);
    return lapsed.length > 0 || trip.closedAt !== null;
  }

  /** The match of a trip is gone. `retry`: another room may be made. */
  function roomGone(trip: Trip): 'retry' | 'ended' {
    if (trip.closedAt !== null) return 'ended';
    const someoneWasIn = [...trip.seats.values()].some((seat) => seat.state === 'joined');
    if (trip.rooms >= ROOMS_PER_TRIP || hub.now() >= trip.enterBy || someoneWasIn) {
      close(trip);
      return 'ended';
    }
    trip.matchId = null;
    trip.creatingAt = null;
    return 'retry';
  }

  function travel(me: string, body: Record<string, unknown>): Party {
    const party = lead(me);
    if (body.cancel === true) {
      const trip = openTrip(party.id);
      if (trip) {
        close(trip);
        changed(party);
      }
      return party;
    }
    const game = canonicalGameId(text(body, 'game'));
    if (!game) throw refuse('bad_game', 'Unknown game');
    const room = ROOMS[game] ?? NO_ROOM;
    const options = (body.options ?? {}) as Trip['options'];
    if (typeof options !== 'object' || options === null || Array.isArray(options)) throw refuse('bad_options');
    const known = (key: string): boolean => Object.prototype.hasOwnProperty.call(room.options ?? {}, key) && room.options![key]!(options[key]);
    if (JSON.stringify(options).length > OPTIONS_BYTES || !Object.keys(options).every(known)) throw refuse('bad_options');

    const named = body.members;
    if (named !== undefined && !(Array.isArray(named) && named.every((id) => typeof id === 'string'))) throw refuse('bad_json');
    const asked = named ? new Set<string>([me, ...named]) : new Set(party.members.map((member) => member.id));
    const can = party.members.filter((member) => asked.has(member.id) && (member.id === me || here(member))).map((member) => member.id);
    const cannot = [...asked].filter((id) => !can.includes(id));
    if (named && cannot.length) {
      // The leader learns who, never why. The reason is in that member's own view.
      const away = party.members.filter((member) => cannot.includes(member.id) && member.blocked?.game !== game);
      for (const member of away) member.blocked = { game, code: 'away' };
      if (away.length) changed(party);
      throw refuse('members_unavailable', undefined, { userIds: cannot });
    }
    if (can.length > room.seats) throw refuse('party_too_large', undefined, { seats: room.seats, size: can.length });
    if (can.length < room.min) throw refuse('party_too_small', undefined, { min: room.min });

    const old = openTrip(party.id);
    if (old) close(old);
    const trip: Trip = {
      id: hub.nextId('travel'),
      party: party.id,
      leader: me,
      game,
      room: room.kind,
      min: room.min,
      options,
      versions: null,
      matchId: null,
      rooms: 0,
      creatingAt: null,
      enterBy: hub.now() + ENTER_BY,
      closedAt: null,
      closedCode: '',
      seats: new Map(can.map((id) => [id, { state: 'held', code: '', sid: null }])),
    };
    trips.push(trip);
    for (const member of party.members) member.blocked = cannot.includes(member.id) ? { game, code: 'away' } : undefined;
    changed(party);
    const content = { partyId: party.id, travelId: trip.id, game, enterBy: trip.enterBy };
    for (const id of can) hub.notify(id, { code: 1103, subject: 'party_travel', content });
    return party;
  }

  function tripChanged(trip: Trip): void {
    checkTrip(trip.party);
    const party = parties.get(trip.party);
    if (party) changed(party);
  }

  function stay(me: string, travelId: string): void {
    const trip = trips.find((one) => one.id === travelId);
    const seat = trip?.seats.get(me);
    if (!trip || !seat || seat.code === 'removed') throw refuse('not_on_travel');
    if (seat.state !== 'held' && seat.state !== 'entered') return;
    Object.assign(seat, { state: 'declined', code: '' });
    tripChanged(trip);
  }

  /** May this account enter the trip? Throws before anything has changed (§6.4). */
  function mayEnter(ctx: MockCtx, { game, travel: travelId, confirm }: MockPortalRequest): void {
    const me = ctx.player.id;
    if (isMature(game) && !ctx.player.matureOk) throw refuse('mature_required');
    const trip = trips.find((one) => one.id === travelId);
    const seat = trip?.seats.get(me);
    if (!trip || !seat || seat.code === 'removed') throw refuse('not_on_travel');
    if (trip.game !== game) throw refuse('travel_wrong_game');
    if (seat.state === 'failed' || seat.state === 'declined') throw refuse('travel_closed');
    const open = trip.closedAt === null && hub.now() < trip.enterBy;
    if (!open && (seat.state === 'held' || !isAlive(trip.matchId))) throw refuse('travel_closed');
    if (confirm) return;
    const used = sessionInUse(ctx);
    if (used !== null && used !== seat.sid) throw refuse('in_game');
    if (seat.state !== 'held') throw refuse('already_travelling', undefined, { inUse: used !== null });
  }

  /** The player's open game, unless its page has stopped sending beats. */
  function sessionInUse(ctx: MockCtx): string | null {
    const session = hub.openSession(ctx.player.id);
    if (!session || session.redeemedAt === null) return null;
    const { play, beatSid } = person(ctx.player.id);
    const beats = play !== null && play.sid === session.sid && ctx.now - play.at < AWAY;
    const mayPlay = beatSid !== session.sid && ctx.now - session.redeemedAt < IN_USE;
    return beats || mayPlay ? session.sid : null;
  }

  function enter(ctx: MockCtx, request: MockPortalRequest, session: MockSession): void {
    const mine = person(ctx.player.id);
    mine.play = null;
    mine.beatSid = null;
    const trip = request.travel ? trips.find((one) => one.id === request.travel) : undefined;
    const seat = trip?.seats.get(ctx.player.id);
    if (!trip || !seat) return;
    Object.assign(seat, { sid: session.sid, code: '', state: seat.state === 'joined' ? 'joined' : 'entered' });
    const party = parties.get(trip.party);
    if (party) changed(party);
  }

  /** The seat that is bound to the caller's own session. */
  function mySeat(ctx: MockCtx): { trip: Trip; seat: Seat } | null {
    for (const trip of trips) {
      const seat = trip.seats.get(ctx.player.id);
      if (seat && seat.sid === ctx.session!.sid) return { trip, seat };
    }
    return null;
  }

  function openRoom(trip: Trip): string {
    if (trip.room === 'world' && isAlive(world)) return world!;
    const going = roster(trip);
    const strings = Object.fromEntries(Object.entries(trip.options).map(([key, value]) => [key, String(value)]));
    const names = JSON.stringify(Object.fromEntries(going.map((id) => [id, nameOf(id)])));
    const who = JSON.stringify(going);
    const params = { ...strings, party: '1', private: '1', code: '', leader: trip.leader, names, roster: who, players: who, waitS: '60', joinS: '120' };
    let matchId: string;
    try {
      matchId = hub.realtime.createMatch(ROOMS[trip.game]!.match, params);
    } catch (error) {
      // The test has no match of this game on the mock server: a plain relay room will do.
      if ((error as { code?: unknown }).code !== 'match_not_found') throw error;
      matchId = hub.realtime.createMatch();
    }
    if (trip.room === 'world') world = matchId;
    return matchId;
  }

  function setCode(trip: Trip, seat: Seat, code: string): void {
    // Joined is final: only leaving the party still marks it.
    if (seat.state !== 'entered') return;
    if (seat.code === code) return;
    seat.code = code;
    tripChanged(trip);
  }

  function arrival(ctx: MockCtx, versions: Record<string, unknown>): PartyArrival | null {
    const mine = mySeat(ctx);
    if (!mine || mine.seat.state === 'declined') return null;
    const { trip, seat } = mine;
    const answer = (state: PartyArrival['state'], more: Partial<PartyArrival> = {}): PartyArrival => ({
      travelId: trip.id,
      game: trip.game,
      room: trip.room,
      state,
      ...more,
      leaderId: trip.leader,
      seats: roster(trip).map((userId) => ({ userId, name: nameOf(userId) })),
      options: trip.options,
    });
    if (seat.state === 'failed') return answer('ended', { code: seat.code });
    if (trip.room === 'none') return answer('solo');

    const needed = ROOMS[trip.game]?.versions ?? [];
    const want = trip.versions ?? Object.fromEntries(needed.map((key) => [key, versions[key] ?? 'set by the server']));
    if ([...needed, ...Object.keys(want)].some((key) => typeof versions[key] !== 'string' || versions[key] !== want[key])) {
      setCode(trip, seat, 'version_mismatch');
      throw refuse('version_mismatch', 'This page is out of date', { want });
    }
    trip.versions ??= Object.fromEntries(Object.entries(versions).map(([key, value]) => [key, String(value)]));
    setCode(trip, seat, '');

    for (;;) {
      if (checkTrip(trip.party)) tripChanged(trip);
      if (trip.matchId !== null) {
        if (isAlive(trip.matchId)) return answer('ready', { matchId: trip.matchId });
        if (roomGone(trip) === 'ended') return answer('ended', { code: 'room_ended' });
      }
      if (trip.closedAt !== null) {
        if (trip.closedCode) return answer('ended', { code: trip.closedCode });
        return trip.rooms > 0 ? answer('ended', { code: 'room_ended' }) : null;
      }
      const age = trip.creatingAt === null ? CLAIM : hub.now() - trip.creatingAt;
      if (age < CLAIM) return answer('wait', { retryMs: age < 5 * SECOND ? 500 : 2000 });
      try {
        trip.matchId = openRoom(trip);
      } catch {
        trip.creatingAt = null;
        setCode(trip, seat, 'room_failed');
        throw refuse('room_failed');
      }
      trip.rooms += 1;
      trip.creatingAt = null;
    }
  }

  function arrived(ctx: MockCtx, body: Record<string, unknown>): void {
    const mine = mySeat(ctx);
    if (!mine || mine.trip.id !== body.travelId || (mine.seat.state !== 'entered' && mine.seat.state !== 'joined')) throw refuse('not_on_travel');
    const { trip, seat } = mine;
    if (seat.state === 'joined') return;
    // A kick does not take a joined seat away, so nobody may be in a room that does not exist.
    if (body.ok === true && trip.matchId === null) throw refuse('not_on_travel');
    const code = SEAT_CODE.test(text(body, 'code')) ? text(body, 'code') : 'failed';
    if (body.ok === true) Object.assign(seat, { state: 'joined', code: '' });
    else Object.assign(seat, { state: code === 'version_mismatch' || code === 'room_failed' ? 'entered' : 'failed', code });
    tripChanged(trip);
  }

  return {
    person, shardOf, reports, trips, partyOf, current, makeParty, befriend, addFriend, removeFriend, block, friendsOf, openPartyOf, requestsTo,
    viewOf, invitesOf, invite, join, respond, lead, leave, handOver, changed, memberOf, travel, stay, mayEnter, enter, arrival, arrived,
    sweepAll: () => [...parties.values()].forEach(sweep),
  };
}

type Server = ReturnType<typeof createServer>;

const serverOf = (hub: MockHubCore): Server => hub.state('social', () => createServer(hub));

// --- Who may call (§4) ---

/** Plaza and game pages. A game page's session must still be open. */
const any = (run: MockRpc): MockRpc => (ctx, body) => {
  if (ctx.session && ctx.session.closedAt !== null) throw refuse('session_closed');
  sized(body, BODY_MAX);
  return run(ctx, body);
};
const plazaOnly = (run: MockRpc): MockRpc => {
  const checked = any(run);
  return (ctx, body) => {
    if (ctx.scope !== 'hub') throw refuse('wrong_scope');
    return checked(ctx, body);
  };
};
const gameOnly = (run: MockRpc): MockRpc => {
  const checked = any(run);
  return (ctx, body) => {
    if (ctx.scope !== 'game') throw refuse('wrong_scope');
    return checked(ctx, body);
  };
};

function signedIn(ctx: MockCtx): void {
  if (ctx.player.guest) throw refuse('sign_in_required');
}

/** The account, invite or trip a body names. */
function otherIn(body: Record<string, unknown>, key = 'userId'): string {
  const id = body[key];
  if (typeof id !== 'string' || !id) throw refuse('bad_json', `${key} is required`);
  return id;
}

/** Another account that exists. */
function contact(ctx: MockCtx, body: Record<string, unknown>): string {
  const id = otherIn(body);
  if (id === ctx.player.id) throw refuse('self');
  if (!ctx.hub.find(id)) throw refuse('not_found');
  return id;
}

const friendRpcs: Record<string, MockRpc> = {
  'friends.list': any((ctx, body) => {
    const { state } = body;
    if (state !== undefined && ![0, 1, 2, 3].includes(state as number)) throw refuse('bad_json');
    return { friends: serverOf(ctx.hub).friendsOf(ctx.player.id, state as FriendState | undefined) };
  }),

  'friends.add': any((ctx, body) => {
    if ((body.userId === undefined) === (body.username === undefined)) throw refuse('bad_json', 'userId or username');
    if (body.username !== undefined && ctx.scope !== 'hub') throw refuse('wrong_scope');
    signedIn(ctx);
    const named = body.username === undefined ? undefined : ctx.hub.players().find((player) => player.name === body.username);
    const id = body.username === undefined ? otherIn(body) : named?.id;
    if (id === ctx.player.id) throw refuse('self');
    const other = id === undefined ? null : ctx.hub.find(id);
    if (!other || other.guest) throw refuse('not_found');
    return { state: serverOf(ctx.hub).addFriend(ctx.player.id, other.id) };
  }),

  'friends.remove': any((ctx, body) => {
    serverOf(ctx.hub).removeFriend(ctx, otherIn(body));
    return { ok: true };
  }),

  'friends.block': any((ctx, body) => {
    serverOf(ctx.hub).block(ctx.player.id, contact(ctx, body));
    return { ok: true };
  }),

  'friends.unblock': plazaOnly((ctx, body) => {
    if (!serverOf(ctx.hub).person(ctx.player.id).blocks.delete(otherIn(body))) throw refuse('not_found');
    ctx.hub.notify(ctx.player.id, { code: 1104, subject: 'friends_changed', content: {} });
    return { ok: true };
  }),

  'social.beat': any((ctx, body) => {
    const server = serverOf(ctx.hub);
    const me = ctx.player.id;
    const mine = server.person(me);
    if (body.shard !== undefined && typeof body.shard !== 'string') throw refuse('bad_json');
    if (ctx.session) {
      mine.play = { at: ctx.now, game: ctx.session.game, sid: ctx.session.sid };
      mine.beatSid = ctx.session.sid;
    } else {
      const shard = body.shard === undefined ? server.shardOf(me) : (body.shard as string);
      mine.plaza = { at: ctx.now, ...(shard ? { shard } : {}) };
    }
    const joined = server.partyOf(me);
    if (joined) server.memberOf(joined, me)!.seenAt = ctx.now;
    const parties = ctx.hub.has('party.v1');
    const party = parties ? server.current(me) : null;
    return {
      rev: party?.rev ?? 0,
      party: party ? server.viewOf(party, ctx) : null,
      invites: parties ? server.invitesOf(me).length : 0,
      requests: server.requestsTo(me).length,
      nextMs: BEAT,
    };
  }),

  'social.prefs': any((ctx, body) => {
    const { prefs } = serverOf(ctx.hub).person(ctx.player.id);
    if (body.set === undefined) return prefs;
    if (ctx.scope !== 'hub') throw refuse('wrong_scope');
    const patch = body.set as Record<string, unknown> | null;
    const known = (key: string): boolean => Object.prototype.hasOwnProperty.call(PREFS, key) && (PREFS[key as keyof SocialPrefs] as readonly unknown[]).includes(patch![key]);
    if (!patch || typeof patch !== 'object' || !Object.keys(patch).every(known)) throw refuse('bad_json');
    return Object.assign(prefs, patch);
  }),

  'social.report': any((ctx, body) => {
    const target = text(body, 'userId');
    if (target === ctx.player.id || !ctx.hub.find(target)) throw refuse('bad_target');
    if (!REASONS.includes(body.reason as ReportReason)) throw refuse('bad_reason');
    serverOf(ctx.hub).reports.push({ from: ctx.player.id, ...body });
    return { ok: true };
  }),
};

const partyRpcs: Record<string, MockRpc> = {
  'party.get': any((ctx) => {
    const server = serverOf(ctx.hub);
    const party = server.current(ctx.player.id);
    return { party: party ? server.viewOf(party, ctx) : null, invites: server.invitesOf(ctx.player.id) };
  }),

  'party.invite': plazaOnly((ctx, body) => {
    signedIn(ctx);
    serverOf(ctx.hub).invite(ctx.player.id, otherIn(body));
    return { sent: true };
  }),

  'party.respond': any((ctx, body) => {
    signedIn(ctx);
    if (typeof body.accept !== 'boolean') throw refuse('bad_json');
    const server = serverOf(ctx.hub);
    server.respond(ctx.player.id, otherIn(body, 'inviteId'), body.accept);
    const party = server.current(ctx.player.id);
    return { party: party ? server.viewOf(party, ctx) : null };
  }),

  'party.join': plazaOnly((ctx, body) => {
    signedIn(ctx);
    const server = serverOf(ctx.hub);
    server.sweepAll();
    const friend = otherIn(body, 'friendId');
    const theirs = server.partyOf(friend);
    const party = theirs && server.memberOf(theirs, ctx.player.id) ? theirs : server.openPartyOf(friend, ctx.player.id);
    if (!party) throw refuse('invite_invalid');
    return { party: server.viewOf(server.join(ctx.player.id, party), ctx) };
  }),

  'party.leave': any((ctx) => {
    const server = serverOf(ctx.hub);
    const party = server.partyOf(ctx.player.id);
    if (party) server.leave(party, ctx.player.id);
    return { ok: true };
  }),

  'party.set': plazaOnly((ctx, body) => {
    const keys = Object.keys(body);
    const value = body[keys[0] ?? ''];
    const valid = keys[0] === 'open' ? value === 'invite' || value === 'friends' : (keys[0] === 'kick' || keys[0] === 'leader') && typeof value === 'string';
    if (keys.length !== 1 || !valid) throw refuse('bad_json');
    const server = serverOf(ctx.hub);
    const party = server.lead(ctx.player.id);
    if (keys[0] === 'open') {
      party.open = value as PartyView['open'];
      server.changed(party);
    } else if (value !== ctx.player.id && server.memberOf(party, value as string)) {
      if (keys[0] === 'kick') {
        party.kicked.add(value as string);
        server.leave(party, value as string);
      } else {
        party.leader = value as string;
        server.changed(party);
      }
    }
    return { party: server.viewOf(party, ctx) };
  }),

  'party.travel': plazaOnly((ctx, body) => {
    const server = serverOf(ctx.hub);
    return { party: server.viewOf(server.travel(ctx.player.id, body), ctx) };
  }),

  'party.stay': any((ctx, body) => {
    serverOf(ctx.hub).stay(ctx.player.id, otherIn(body, 'travelId'));
    return { ok: true };
  }),

  'party.arrival': gameOnly((ctx, body) => {
    const versions = body.versions ?? {};
    if (typeof versions !== 'object' || Array.isArray(versions)) throw refuse('bad_json');
    return { arrival: serverOf(ctx.hub).arrival(ctx, versions as Record<string, unknown>) };
  }),

  'party.arrived': gameOnly((ctx, body) => {
    if (typeof body.ok !== 'boolean') throw refuse('bad_json');
    otherIn(body, 'travelId');
    serverOf(ctx.hub).arrived(ctx, body);
    return { ok: true };
  }),
};

/** Friends, blocks, presence, parties and travel. */
export const socialArea: MockArea = {
  name: 'social',
  rpcs: { 'friends.v1': friendRpcs, 'party.v1': partyRpcs },
  switched: ['friends.v1', 'party.v1'],
  beforePortal(ctx, request) {
    if (request.travel) serverOf(ctx.hub).mayEnter(ctx, request);
  },
  onPortal(ctx, request, session) {
    serverOf(ctx.hub).enter(ctx, request, session);
  },
  onSessionClosed(hub, session) {
    const mine = serverOf(hub).person(session.userId);
    if (mine.play?.sid === session.sid) mine.play = null;
  },
  onAdvance(hub) {
    serverOf(hub).sweepAll();
  },
};

// --- For tests ---

/** The server behind a hub. A test only holds the hub, and `befriend` is the one call that reaches further. */
const cores = new WeakMap<MockHubCore['realtime'], MockHubCore>();

export function makeFriends(hub: MockHubCore, a: string, b: string): void {
  cores.set(hub.realtime, hub);
  if (a !== b) serverOf(hub).befriend(a, b);
}

function behind(hub: MockHub): Server {
  const me = hub.player();
  me.befriend(me);
  return serverOf(cores.get(hub.realtime)!);
}

/** This area's keys of a sample's `given` (§11). `player` and `friend` are put in place before. */
export interface SocialGiven {
  others?: Record<string, { asked?: boolean; blocksYou?: boolean; blockedByYou?: boolean }>;
  party?: { leader: string; members: string[]; open?: PartyView['open'] };
}

export function seedSocial(hub: MockHub, given: SocialGiven): void {
  const server = behind(hub);
  const me = hub.player().id;
  for (const [id, other] of Object.entries(given.others ?? {})) {
    hub.player(id);
    if (other.asked) server.person(id).sent.add(me);
    if (other.blocksYou) server.block(id, me);
    if (other.blockedByYou) server.block(me, id);
  }
  if (!given.party) return;
  const { leader, members, open = 'invite' } = given.party;
  const party = server.makeParty(hub.player(leader).id);
  party.open = open;
  for (const id of members) if (id !== leader) server.join(hub.player(id).id, party);
}

export interface MockArrival {
  hub: MockHub;
  /** The first member's page, just opened: `createHubSdk(page.env)`, `init`, then `runPartyArrival`. */
  page: MockPage;
  /** The pages of the other members, each on a device of its own. */
  others: MockPage[];
  travelId: string;
}

/**
 * A party that has just travelled to `game`, for a game's own tests. The first page that asks opens the
 * room: the match the test registered under the server's name for it, or else a plain relay room.
 * `state` is what the first page is told: `wait` for the first 10 s, `solo` as if the game had no room
 * for parties, `ended` as if the room is over.
 */
export async function mockArrival(options: { game: GameId; size: number; state?: PartyArrival['state'] }): Promise<MockArrival> {
  const { game, size, state = 'ready' } = options;
  const hub = createMockHub();
  const server = behind(hub);
  const ids = Array.from({ length: size }, (_, i) => `player-${i + 1}`);
  ids.forEach((id, i) => Object.assign(hub.player(id), { name: `Player ${i + 1}`, matureOk: true }));
  seedSocial(hub, { party: { leader: ids[0]!, members: ids } });

  const { party } = await hub.plaza().rpc<{ party: PartyView }>('party.travel', { game });
  const trip = server.trips.find((one) => one.id === party.travel!.travelId)!;
  if (state === 'solo') trip.room = 'none';
  const pages: MockPage[] = [];
  for (const id of ids) pages.push(hub.page(game, { hash: await hub.enter(game, { player: id, travel: trip.id }), device: id }));
  if (state === 'wait') trip.creatingAt = hub.now();
  if (state === 'ended') Object.assign(trip, { matchId: 'over', rooms: ROOMS_PER_TRIP });
  return { hub, page: pages[0]!, others: pages.slice(1), travelId: trip.id };
}
