// A Coop Battle team that travels as a party, as four real players do: friends, invites, the trip from the
// plaza, and the one room the hub has made for them.
import { COOP_SEATS } from './plan';
import type { CoopPin } from './bots';
import { TRIP } from './meter';
import { fault, Link, mayPass, tell, type Field, type Player, type Trip, type Visit } from './player';
import { openPlaza, type PlazaStay } from './plaza';

/** With every push lost, the beats still bring a team together in this time. */
const GATHER_MS = 150_000;
/** The plaza counts down before it takes the party along (apps/hub/src/social/trip.ts). */
const COUNT_MS = 3000;
/** How a game page asks for its room (packages/hub-sdk/src/social.ts). */
const ARRIVAL_GIVE_UP_MS = 30_000;
const ARRIVAL_RETRY_MS = 2000;
const LOOK_MS = 100;

export interface Seat { player: Player; visit: Visit; link: Link }
/** A seat with the room it goes to, and for a party the trip that brought it there. */
export interface Placed extends Seat { matchId: string; travelId?: string }

/** The hub takes 30 trips an hour from one leader. A team that has made them all uses a room code meanwhile. */
const MOST_WAIT_MS = 60_000;

/** Every second team sets out from the plaza for each match, starting with the first team. The others stay in the game, as before. */
export function setsOut(players: readonly Player[]): boolean {
  return players.length > 1 && Math.floor((players[0]!.number - 1) / COOP_SEATS) % 2 === 0;
}

/** Whether a team that sets out can travel as a party now. */
export function isParty(players: readonly Player[]): boolean {
  return setsOut(players) && players.every((player) => player.features.has('parties')) && players[0]!.delay('party.travel') < MOST_WAIT_MS;
}

/** The same way without a party, each for itself. So a run without parties has the same plaza and the same matches. */
export async function passPlaza(player: Player, game: string): Promise<void> {
  const stay = await openPlaza(player);
  await player.field.stop.sleep(COUNT_MS);
  stay.bye(game);
  await stay.close();
}

/** Something that had to happen on the way and did not. */
class Missing extends Error {}

async function until(field: Field, what: string, ready: () => boolean): Promise<void> {
  const from = performance.now();
  while (!ready()) {
    if (field.stop.reason !== null) throw new Missing('the test ends');
    if (performance.now() - from > GATHER_MS) throw new Missing(`${what}: not within ${GATHER_MS / 1000} s`);
    await field.stop.sleep(LOOK_MS);
  }
}

/** All of them, also when one fails: nobody may still be on the way when the team starts over. */
export async function all<T>(work: readonly Promise<T>[]): Promise<T[]> {
  const done = await Promise.allSettled(work);
  const failed = done.find((row) => row.status === 'rejected');
  if (failed) throw failed.reason;
  return done.map((row) => (row as PromiseFulfilledResult<T>).value);
}

/** One error for a trip that failed, whatever stopped it. A request that failed is in the report as well. */
function apart(field: Field, error: unknown): Error {
  if (!(error instanceof Missing)) tell(field, error);
  if (field.stop.reason === null) field.seen.apart += 1;
  return fault(field, TRIP, `the team did not end up in one room${error instanceof Missing ? ` (${error.message})` : ''}`);
}

/** Everybody in the leader's party. The first player leads; the others are its friends. */
async function gather(field: Field, stays: readonly (PlazaStay & { player: Player })[]): Promise<PlazaStay> {
  const [first, ...others] = stays;
  await until(field, 'the party is known', () => stays.every(({ page }) => page.partyKnown));
  const inside = (id: string): boolean => !!first!.page.party?.members.some(({ userId }) => userId === id);
  await all(others.map(async ({ player, page }) => {
    if (inside(player.userId)) return;
    await until(field, 'friends', () => first!.page.friends.some((row) => row.userId === player.userId && row.state === 0));
    await first!.page.invite(player.userId);
    let inviteId = '';
    await until(field, 'the invite', () => {
      inviteId = [...page.invites].find(([, invite]) => invite.from === first!.player.userId)?.[0] ?? '';
      return !!inviteId;
    });
    await page.accept(inviteId);
  }));
  await until(field, 'everybody in the party', () => others.every(({ player }) => inside(player.userId)));
  // Whoever has been away for long has lost the lead.
  return stays.find(({ player }) => player.userId === first!.page.party!.leaderId)!;
}

/** Asks for the party's room until the hub names it. */
async function arrive(seat: Seat, versions: CoopPin): Promise<Placed> {
  const { player, visit } = seat;
  const giveUpAt = performance.now() + ARRIVAL_GIVE_UP_MS;
  for (;;) {
    let wait = ARRIVAL_RETRY_MS;
    try {
      const { arrival } = await player.rpc<{ arrival: { travelId: string; state: string; matchId?: string; code?: string; retryMs?: number } | null }>(
        'party.arrival', { versions: { protocol: String(versions.protocol), fingerprint: versions.fingerprint } }, visit.token,
      );
      if (arrival?.state === 'ready' && arrival.matchId) return { ...seat, matchId: arrival.matchId, travelId: arrival.travelId };
      if (arrival?.state !== 'wait') throw new Missing(`no room: ${arrival ? [arrival.state, arrival.code].filter(Boolean).join(' ') : 'the hub knows no trip'}`);
      wait = arrival.retryMs ?? ARRIVAL_RETRY_MS;
    } catch (error) {
      if (!mayPass(error)) throw error;
    }
    if (player.field.stop.reason !== null) throw new Missing('the test ends');
    if (performance.now() + wait > giveUpAt) throw new Missing(`no room after ${ARRIVAL_GIVE_UP_MS / 1000} s`);
    await player.field.stop.sleep(wait);
  }
}

/**
 * Brings the whole team from the plaza to its room. Null when this hub opens no rooms for parties: then the
 * team needs a room code. `versionsOf` is what a real game page knows by itself.
 */
export async function travelAsParty(field: Field, players: readonly Player[], game: string, versionsOf: (link: Link) => Promise<CoopPin>): Promise<Placed[] | null> {
  const stays: (PlazaStay & { player: Player })[] = [];
  const seats: Seat[] = [];
  try {
    await all(players.map(async (player, i) => {
      if (i) field.friends.plan(players[0]!.userId, player.userId);
      const stay = await openPlaza(player, { panel: true, ask: () => (i ? [players[0]!] : []) });
      stays[i] = { ...stay, player };
    }));
    const { page } = await gather(field, stays);
    await page.change('party.travel', { game });
    const trip = page.party?.travel as Trip;
    const opened = trip.room !== 'none';
    field.offered.room(players[0]!.name, opened);
    if (!opened) {
      await page.change('party.travel', { cancel: true });
      await Promise.all(stays.map((stay) => stay.close()));
      return null;
    }
    return await all(stays.map(async (stay, i) => {
      await until(field, 'the trip', () => stay.page.party?.travel?.travelId === trip.travelId);
      await field.stop.sleep(COUNT_MS);
      stay.bye(game);
      const visit = await stay.player.enter(game, trip.travelId);
      await stay.close();
      const link = new Link(stay.player, () => visit.token, () => stay.player.ledger!.entries.push({ type: 'gap', game, why: 'its connection dropped during a match' }));
      const seat = (seats[i] = { player: stay.player, visit, link });
      await link.open();
      return arrive(seat, await versionsOf(link));
    }));
  } catch (error) {
    await Promise.all(stays.filter(Boolean).map((stay) => stay.close()));
    for (const seat of seats.filter(Boolean)) seat.link.close();
    await Promise.allSettled(seats.filter(Boolean).map(({ player, visit }) => player.leave(visit)));
    throw apart(field, error);
  }
}

/** Everybody takes a place with `sit`, or has tried to when this fails. A party must come to one room. */
export async function sitTogether(field: Field, seats: readonly Placed[], sit: (seat: Placed) => Promise<void>): Promise<void> {
  if (!seats[0]!.travelId) return void await all(seats.map(sit));
  try {
    const rooms = new Set(seats.map(({ matchId }) => matchId)).size;
    if (rooms > 1) throw new Missing(`${rooms} different rooms`);
    await all(seats.map(sit));
    field.seen.together += 1;
  } catch (error) {
    throw apart(field, error);
  }
}
