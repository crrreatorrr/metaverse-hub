// Parties and trips through the RPCs, on Postgres and with real Coop Battle rooms (docs/contracts/social-travel.md
// §4.4, §5.4 to §5.6, §6.4 to §6.6). The SQL functions alone, with races, are in party.test.ts.
import assert from 'node:assert/strict';
import { plain, presence } from '../unit/harness';
import { freshPg, hubCtx, openGameSession } from './rig';
import { friendCalls, makeFriends, makeParty, newMinute, ok, page, person, plaza, sentTo, socialOn, type PartyView } from './social_kit';

const COOP = 'sproto-coop-battle';
const pg = freshPg('party_rpc', { COOP_AUTHORITATIVE: '1' });
socialOn(pg);
const nk = pg.mod.nk;
const versions = plain((pg.mod.global.CoopMatch as { partyRoom: { versions(): Record<string, string> } }).partyRoom.versions());

type Refused = { error?: string; [more: string]: unknown };
interface Arrival { travelId: string; game: string; room: string; state: string; matchId?: string; code?: string; leaderId: string; seats: { userId: string; name: string }[] }

let count = 0;
const people = (n: number): string[] => Array.from({ length: n }, () => person(pg, `traveller_${(count += 1)}`));
const party = (me: string): PartyView | null => { newMinute(pg); return ok<{ party: PartyView | null }>(plaza(pg, me, 'party.get')).party; };
const set = (me: string, body: Record<string, string>) => plaza<Refused & { party: PartyView }>(pg, me, 'party.set', body);
const travel = (me: string, body: Record<string, unknown> = {}) => plaza<Refused & { party: PartyView }>(pg, me, 'party.travel', { game: COOP, ...body });
const enter = (me: string, id: string, body: Record<string, unknown> = {}) => plaza<Refused & { ticket: string; sessionId: string }>(pg, me, 'portal.enter', { game: COOP, travel: id, ...body });
const arrive = (me: string, sid: string, body: Record<string, unknown> = {}) => page<Refused & { arrival: Arrival | null }>(pg, me, COOP, sid, 'party.arrival', { versions, ...body });
const seats = (view: PartyView | null): Record<string, string> => Object.fromEntries(view!.travel!.seats.map((seat) => [seat.userId, seat.state + (seat.code ? `:${seat.code}` : '')]));
const openSessions = (id: string): string[] => pg.run("SELECT session_id::text AS sid FROM game.game_session WHERE user_id = $1::uuid AND state = 'open'", [id]).map((one) => one.sid!);
const tickets = (id: string): number => Number(pg.run('SELECT count(*) AS n FROM game.auth_ticket WHERE user_id = $1::uuid', [id])[0]!.n);

/** A party with a trip that has just started. */
function trip(size: number): { ids: string[]; id: string } {
  const ids = people(size);
  makeParty(pg, ids);
  return { ids, id: ok<{ party: PartyView }>(travel(ids[0]!)).party.travel!.travelId };
}

// ---------------------------------------------------------------- nobody is in a party without a yes

{
  const [ann, ben, cat] = people(3) as [string, string, string];
  makeFriends(pg, ann, ben);
  makeFriends(pg, ann, cat);
  ok(plaza(pg, ann, 'party.invite', { userId: ben }));
  assert.deepEqual(sentTo(pg, ben).filter(([code]) => code === 1102), [[1102, 'party_invite']]);
  assert.equal(party(ben), null, 'an invite puts nobody in');
  const { inviteId } = ok<{ invites: { inviteId: string }[] }>(plaza(pg, ben, 'party.get')).invites[0]!;
  // Someone else's invite is no invite.
  assert.equal(plaza<Refused>(pg, cat, 'party.respond', { inviteId, accept: true }).error, 'invite_invalid');
  ok(plaza(pg, ben, 'party.respond', { inviteId, accept: true }));
  assert.equal(plaza<Refused>(pg, ben, 'party.respond', { inviteId, accept: true }).error, 'invite_invalid', 'an invite works once');
  assert.deepEqual(party(ann)!.members.map((one) => one.userId), [ann, ben]);
  // Only the leader invites, kicks, opens the party and starts trips.
  makeFriends(pg, ben, cat);
  for (const no of [plaza<Refused>(pg, ben, 'party.invite', { userId: cat }), set(ben, { kick: ann }), set(ben, { open: 'friends' }), set(ben, { leader: ben }), travel(ben)]) assert.equal(no.error, 'not_leader');
  // Joining a friend's party without an invite only works while it is open to friends.
  assert.equal(plaza<Refused>(pg, cat, 'party.join', { friendId: ben }).error, 'invite_invalid');
  ok(set(ann, { open: 'friends' }));
  assert.equal(ok<{ party: PartyView }>(plaza(pg, cat, 'party.join', { friendId: ben })).party.members.length, 3);
  // Kicked: not back through the open door. An invite takes the kick back.
  ok(set(ann, { kick: cat }));
  assert.equal(party(cat), null);
  assert.equal(plaza<Refused>(pg, cat, 'party.join', { friendId: ben }).error, 'invite_invalid');
  ok(plaza(pg, ann, 'party.invite', { userId: cat }));
  assert.equal(ok<{ party: PartyView }>(plaza(pg, cat, 'party.join', { friendId: ben })).party.members.length, 3);
}

// The party ends, or its leader goes to another one: whoever was invited hears it with the next beat.
for (const how of ['leaves', 'accepts another invite'] as const) {
  const [ann, ben, cat] = people(3) as [string, string, string];
  makeFriends(pg, ann, ben);
  makeFriends(pg, ann, cat);
  const waiting = () => { newMinute(pg); return ok<{ invites: number }>(plaza(pg, ben, 'social.beat')).invites; };
  ok(plaza(pg, ann, 'party.invite', { userId: ben }));
  assert.equal(waiting(), 1);
  if (how === 'leaves') ok(plaza(pg, ann, 'party.leave'));
  else {
    ok(plaza(pg, cat, 'party.invite', { userId: ann }));
    const { inviteId } = ok<{ invites: { inviteId: string }[] }>(plaza(pg, ann, 'party.get')).invites[0]!;
    ok(plaza(pg, ann, 'party.respond', { inviteId, accept: true }));
  }
  assert.equal(waiting(), 0, how);
}

// ---------------------------------------------------------------- blocks in a party

{
  const [ann, ben, cat, dan] = people(4) as [string, string, string, string];
  makeParty(pg, [ann, ben, cat]);
  // The blocker leads: the other one is out, with their seat.
  const { travelId } = ok<{ party: PartyView }>(travel(ann)).party.travel!;
  ok(plaza(pg, ann, 'friends.block', { userId: ben }));
  assert.equal(party(ben), null);
  assert.equal(enter(ben, travelId).error, 'not_on_travel');
  // The blocker does not lead: the blocker leaves.
  ok(plaza(pg, cat, 'friends.block', { userId: ann }));
  assert.equal(party(cat), null);
  assert.deepEqual(party(ann)!.members.map((one) => one.userId), [ann]);
  // Nobody joins a party that someone they have a block with is in, whoever blocked, invited or not.
  makeFriends(pg, ann, dan);
  ok(plaza(pg, ann, 'party.invite', { userId: dan }));
  const { inviteId } = ok<{ invites: { inviteId: string }[] }>(plaza(pg, dan, 'party.get')).invites[0]!;
  friendCalls(pg).friendsBlock(ann, 'x', [dan]);
  assert.equal(plaza<Refused>(pg, dan, 'party.respond', { inviteId, accept: true }).error, 'invite_invalid');
  pg.run('DELETE FROM game.party_ask WHERE from_user = $1::uuid', [ann]);
  assert.equal(plaza<Refused>(pg, ann, 'party.invite', { userId: dan }).error, 'not_allowed');
  assert.equal(plaza<Refused>(pg, dan, 'party.invite', { userId: ann }).error, 'not_allowed', 'the same answer for the one who is blocked');
}

// Ann is invited to a party in which Bea has blocked them. Nothing may show Ann that, nor tell Lea.
{
  const [lea, bea, ann] = people(3) as [string, string, string];
  makeParty(pg, [lea, bea]);
  makeFriends(pg, lea, ann);
  const beat = () => { newMinute(pg); return ok<{ invites: number }>(plaza(pg, ann, 'social.beat')).invites; };
  const invites = () => ok<{ invites: unknown[] }>(plaza(pg, ann, 'party.get')).invites.length;
  ok(plaza(pg, lea, 'party.invite', { userId: ann }));
  assert.deepEqual([beat(), invites()], [1, 1]);
  sentTo(pg, ann);
  // One that waits goes away with the block, and the next beat says so.
  ok(plaza(pg, bea, 'friends.block', { userId: ann }));
  assert.deepEqual([beat(), invites()], [0, 0]);
  // A new one is sent as far as Lea knows, and never arrives.
  pg.run('DELETE FROM game.party_ask');
  assert.deepEqual(plain(plaza(pg, lea, 'party.invite', { userId: ann })), { sent: true });
  assert.deepEqual([beat(), invites()], [0, 0]);
  assert.deepEqual(sentTo(pg, ann).filter(([code]) => code === 1102), []);

  // Bea leaves, Ann is invited, Bea comes back: the same.
  ok(plaza(pg, bea, 'party.leave'));
  pg.run('DELETE FROM game.party_ask');
  ok(plaza(pg, lea, 'party.invite', { userId: ann }));
  assert.deepEqual([beat(), invites()], [1, 1]);
  makeFriends(pg, lea, bea);
  ok(plaza(pg, lea, 'party.invite', { userId: bea }));
  const { inviteId } = ok<{ invites: { inviteId: string }[] }>(plaza(pg, bea, 'party.get')).invites[0]!;
  ok(plaza(pg, bea, 'party.respond', { inviteId, accept: true }));
  assert.deepEqual([beat(), invites()], [0, 0]);
}

// The plaza where the leader stands, for a member who opens the plaza after them.
{
  const [ann, ben] = people(2) as [string, string];
  makeParty(pg, [ann, ben]);
  const shard = (who = ben) => (party(who) as PartyView & { leaderShard?: string }).leaderShard;
  assert.equal(shard(), undefined);
  ok(plaza(pg, ann, 'social.beat', { shard: 'match.7' }));
  assert.equal(shard(), 'match.7');
  // Another tab of the leader has no place yet. It says nothing about this one.
  ok(plaza(pg, ann, 'social.beat'));
  assert.equal(shard(), 'match.7');
  ok(plaza(pg, ann, 'social.beat', { shard: 'match 7' }));
  assert.equal(shard(), undefined, 'no match id');
  // In a game the leader stands in no plaza, and a game page has no use for the answer.
  ok(plaza(pg, ann, 'social.beat', { shard: 'match.7' }));
  const sid = openGameSession(pg, ben, 'nobu');
  assert.equal((ok<{ party: { leaderShard?: string } }>(page(pg, ben, 'nobu', sid, 'party.get')).party).leaderShard, undefined);
  ok(page(pg, ann, 'nobu', openGameSession(pg, ann, 'nobu'), 'social.beat'));
  assert.equal(shard(), undefined);
}

// What a page gets when it is invited: the contract's words, which the SDK reads.
{
  const [ann, ben] = people(2) as [string, string];
  makeFriends(pg, ann, ben);
  ok(plaza(pg, ann, 'party.invite', { userId: ben }));
  const told = pg.mod.nk.notifications.find((one) => one.userId === ben && one.code === 1102)! as { content: unknown };
  const [invite] = ok<{ invites: { inviteId: string; partyId: string; from: { userId: string; name: string }; size: number; expiresAt: number }[] }>(plaza(pg, ben, 'party.get')).invites;
  assert.deepEqual(plain(told.content), { inviteId: invite!.inviteId, partyId: invite!.partyId, from: ann, name: invite!.from.name, size: 1, expiresAt: invite!.expiresAt });
}

// ---------------------------------------------------------------- a whole trip of four

{
  const { ids, id } = trip(4);
  const [ann, ben, cat, dan] = ids as [string, string, string, string];
  for (const one of ids) assert.deepEqual(sentTo(pg, one).filter(([code]) => code === 1103), [[1103, 'party_travel']], 'everyone is told, nobody is moved');
  for (const one of ids) assert.deepEqual(openSessions(one), []);
  assert.deepEqual(seats(party(ben)), Object.fromEntries(ids.map((one) => [one, 'held'])));

  // Each takes their own seat. The first page to ask makes the room, and everyone gets that one.
  const sids = ids.map((one) => ok<{ sessionId: string }>(enter(one, id)).sessionId);
  assert.deepEqual(ids.map(openSessions), sids.map((sid) => [sid]));
  assert.deepEqual(Object.values(seats(party(ann))), ['entered', 'entered', 'entered', 'entered']);
  const places = ids.map((one, n) => ok<{ arrival: Arrival }>(arrive(one, sids[n]!)).arrival);
  const matchId = places[0]!.matchId!;
  assert.ok(matchId);
  for (const place of places) {
    assert.deepEqual([place.state, place.matchId, place.travelId, place.room, place.leaderId], ['ready', matchId, id, 'private', ann]);
    assert.deepEqual(place.seats.map((seat) => seat.userId).sort(), [...ids].sort());
  }
  // Again after a reload, and whatever ids the page sends.
  assert.deepEqual(arrive(ben, sids[1]!, { travelId: 'x', userId: ann, matchId: 'other', sid: sids[0] }).arrival, places[1]);
  // The room is for these four.
  const room = pg.mod.driver(matchId);
  const [eve] = people(1) as [string];
  const come = (who: string, sid: string) => plain(room.join([presence(who, 'x', `s-${who.slice(0, 6)}`)], { userId: who, vars: { scope: 'game', game: COOP, sid } })[0]!);
  assert.equal(come(eve, openGameSession(pg, eve, COOP)).accept, false);
  assert.equal(come(ann, sids[0]!).accept, true);
  ok(page(pg, ann, COOP, sids[0]!, 'party.arrived', { travelId: id, ok: true }));
  assert.equal(seats(party(ben))[ann], 'joined');

  // Dan is kicked with an entered seat: their page is told, and the match does not let them in.
  ok(set(ann, { kick: dan }));
  const out = arrive(dan, sids[3]!).arrival!;
  assert.deepEqual([out.state, out.code, out.matchId], ['ended', 'removed', undefined]);
  assert.equal(page<Refused>(pg, dan, COOP, sids[3]!, 'party.arrived', { travelId: id, ok: true }).error, 'not_on_travel');
  assert.equal(enter(dan, id, { confirm: true }).error, 'not_on_travel');
  assert.equal(come(dan, sids[3]!).accept, false);

  // Cat's page says it could not join: the seat is given up, and the others see why.
  ok(page(pg, cat, COOP, sids[2]!, 'party.arrived', { travelId: id, ok: false, code: 'match_full' }));
  assert.equal(seats(party(ann))[cat], 'failed:match_full');
  assert.equal(come(cat, sids[2]!).accept, false);
  // A page cannot answer for someone else.
  assert.equal(page<Refused>(pg, cat, COOP, sids[2]!, 'party.arrived', { travelId: id, ok: true }).error, 'not_on_travel');
  // A code that is none reaches the others as "failed", and no query as it is.
  const words = nk.sqlCalls.length;
  assert.equal(page<Refused>(pg, ben, COOP, sids[1]!, 'party.arrived', { travelId: '88888888-8888-4888-8888-888888888888', ok: false, code: 'a\u0000b' }).error, 'not_on_travel');
  assert.deepEqual(nk.sqlCalls.slice(words).flatMap((one) => one.args.map(String)).filter((arg) => arg.includes('\u0000')), []);

  // Without a code, or with one that is no text, too.
  for (const code of [undefined, null, 7]) {
    pg.run("UPDATE game.party_seat SET state = 'entered', code = '' WHERE travel_id = $1::uuid AND user_id = $2::uuid", [id, cat]);
    ok(page(pg, cat, COOP, sids[2]!, 'party.arrived', { travelId: id, ok: false, code }));
    assert.equal(seats(party(ann))[cat], 'failed:failed', String(code));
  }

  // The leader leaves the party in the middle of the trip. The next one leads, and Ben's seat still counts.
  ok(plaza(pg, ann, 'party.leave'));
  assert.equal(party(ben)!.leaderId, ben);
  assert.deepEqual(arrive(ben, sids[1]!).arrival?.matchId, matchId);
}

// ---------------------------------------------------------------- portal.enter refuses, and nothing has happened

{
  const { ids, id } = trip(2);
  const [ann, ben] = ids as [string, string];
  const [eve] = people(1) as [string];
  const mature = pg.mod.global.GameRegistry as { liveIds(): string[]; get(id: string): { mature: boolean } };
  const adult = mature.liveIds().find((one) => mature.get(one).mature)!;
  const nothing = (who: string, code: string, body: Record<string, unknown>, ctx = hubCtx(who)): void => {
    const before = [openSessions(who), tickets(who), seats(party(ann))];
    newMinute(pg);
    pg.run('DELETE FROM game.portal_attempt WHERE user_id = $1::uuid', [who]);
    assert.equal(pg.mod.call<Refused>('portal.enter', ctx, { game: COOP, travel: id, ...body }).error, code);
    assert.deepEqual([openSessions(who), tickets(who), seats(party(ann))], before, code);
  };
  for (const who of [ann, ben, eve]) openGameSession(pg, who, 'nobu');

  nothing(eve, 'not_on_travel', { confirm: true });
  nothing(ben, 'not_on_travel', { travel: '99999999-9999-4999-8999-999999999999', confirm: true });
  for (const body of [{ travel: 'x' }, { travel: 7 }, { travel: null }, { confirm: 'yes' }, { ranked: true }]) nothing(ben, 'bad_json', body);
  nothing(ben, 'travel_wrong_game', { game: 'nobu', confirm: true });
  nothing(ben, 'mature_required', { game: adult, confirm: true });
  // Ben is in a game. A missing `confirm` is a no.
  nothing(ben, 'in_game', {});
  nothing(ben, 'in_game', { confirm: false });
  // A login from before a password reset.
  pg.run("INSERT INTO game.account_identity (user_id, sessions_valid_after) VALUES ($1::uuid, now()) ON CONFLICT (user_id) DO UPDATE SET sessions_valid_after = now()", [ben]);
  nothing(ben, 'unauthorized', { confirm: true }, { userId: ben, vars: { scope: 'hub', auth_at: '1000' } } as ReturnType<typeof hubCtx>);
  nothing(ben, 'unauthorized', { confirm: true });
  pg.run('UPDATE game.account_identity SET sessions_valid_after = NULL WHERE user_id = $1::uuid', [ben]);

  // Yes closes the old game and opens the new one. A second page has to ask.
  const { sessionId } = ok<{ sessionId: string }>(enter(ben, id, { confirm: true }));
  assert.deepEqual(openSessions(ben), [sessionId]);
  nothing(ben, 'already_travelling', {});
  // Whether a page with the seat still runs, so that nobody loses a run without a question.
  const inUse = () => plain(enter(ben, id)) as { inUse?: boolean };
  assert.equal(inUse().inUse, false, 'no page has used the ticket yet');
  pg.run('UPDATE game.game_session SET ticket_redeemed_at = now() WHERE session_id = $1::uuid', [sessionId]);
  assert.deepEqual(inUse(), { error: 'already_travelling', message: 'already_travelling', inUse: true });
  const again = ok<{ sessionId: string }>(enter(ben, id, { confirm: true })).sessionId;
  assert.deepEqual(openSessions(ben), [again]);
  assert.equal(arrive(ben, sessionId).error, 'session_closed', 'the first page is out');

  // The leader calls it off: a held seat is over, and an entered one without a room too.
  ok(travel(ann, { cancel: true, game: undefined }));
  const after = (who: string, code: string) => assert.equal(enter(who, id, { confirm: true }).error, code);
  after(ann, 'travel_closed');
  after(ben, 'travel_closed');
  assert.deepEqual(openSessions(ben), [again]);
}

// A trip that is closed: a held seat is over, an entered one leads back to a room that still runs.
{
  const { ids, id } = trip(3);
  const [ann, ben, cat] = ids as [string, string, string];
  const sid = ok<{ sessionId: string }>(enter(ben, id)).sessionId;
  const { matchId } = ok<{ arrival: Arrival }>(arrive(ben, sid)).arrival;
  // Only Ben has entered. Once Ann calls the trip off, the room waits for nobody else.
  const waitsFor = () => plain((nk.matches.get(matchId!) as unknown as { state: { roster: string[] } }).state.roster).sort();
  assert.deepEqual(waitsFor(), [...ids].sort());
  ok(travel(ann, { cancel: true, game: undefined }));
  assert.equal(enter(cat, id).error, 'travel_closed');
  assert.deepEqual(waitsFor(), [ben]);
  assert.equal(party(ben)!.travel!.travelId, id, 'offered as "Rejoin"');
  assert.equal(party(cat)!.travel, null);
  const back = ok<{ sessionId: string }>(enter(ben, id, { confirm: true })).sessionId;
  assert.deepEqual([arrive(ben, back).arrival!.state, arrive(ben, back).arrival!.matchId], ['ready', matchId]);
  nk.matches.get(matchId!)!.ended = true;
  assert.equal(enter(ben, id, { confirm: true }).error, 'travel_closed');
  assert.equal(party(ben)!.travel, null);
}

// Someone who was in the room and is out of the party cannot come back to it, so nothing offers that, also when they are
// in the party again. A "Rejoin" would end the game they play now, and then the room would refuse them.
for (const out of ['kicked', 'left'] as const) {
  const { ids, id } = trip(3);
  const [ann, ben, cat] = ids as [string, string, string];
  const sids = [ben, cat].map((one) => ok<{ sessionId: string }>(enter(one, id)).sessionId);
  const { matchId } = ok<{ arrival: Arrival }>(arrive(ben, sids[0]!)).arrival;
  ok(arrive(cat, sids[1]!));
  for (const [n, one] of [ben, cat].entries()) ok(page(pg, one, COOP, sids[n]!, 'party.arrived', { travelId: id, ok: true }));
  assert.deepEqual(seats(party(ann)), { [ann]: 'held', [ben]: 'joined', [cat]: 'joined' });
  if (out === 'kicked') ok(set(ann, { kick: ben }));
  else ok(plaza(pg, ben, 'party.leave'));
  // Whoever is still in the room plays on, and comes back after a lost connection.
  assert.equal(arrive(ben, sids[0]!).arrival!.matchId, matchId, out);
  makeFriends(pg, ann, ben);
  ok(plaza(pg, ann, 'party.invite', { userId: ben }));
  const [invite] = ok<{ invites: { inviteId: string }[] }>(plaza(pg, ben, 'party.get')).invites;
  ok(plaza(pg, ben, 'party.respond', { inviteId: invite!.inviteId, accept: true }));
  assert.equal(seats(party(ben))[ben], 'failed:removed', out);
  assert.equal(plaza<Refused>(pg, ben, 'party.stay', { travelId: id }).error, 'not_on_travel', out);
  const now = openGameSession(pg, ben, 'nobu');
  assert.equal(enter(ben, id, { confirm: true }).error, 'not_on_travel', out);
  assert.deepEqual(openSessions(ben), [now], out);
  // The trip is called off and its room runs on: only for the one who is still on it.
  ok(travel(ann, { cancel: true, game: undefined }));
  assert.deepEqual([party(ben)!.travel, party(cat)!.travel?.travelId], [null, id], out);
  // On a new trip they have a seat like everyone else.
  const next = ok<{ party: PartyView }>(travel(ann)).party.travel!.travelId;
  assert.equal(enter(ben, next, { confirm: true }).error, undefined, out);
}

// A room that does not confirm that someone is out would still let them in. It is told again until it does, or is over.
// Over in both ways: with a new room for the trip, and with the end of a trip that somebody has joined.
for (const [n, fails] of [() => { throw new Error('the match is busy'); }, () => '', () => ''].entries()) {
  const { ids, id } = trip(3);
  const [ann, ben, cat] = ids as [string, string, string];
  const sids = [ann, ben, ...(n === 2 ? [cat] : [])].map((one) => ok<{ sessionId: string }>(enter(one, id)).sessionId);
  const { matchId } = ok<{ arrival: Arrival }>(arrive(ben, sids[1]!)).arrival;
  const come = () => plain(pg.mod.driver(matchId!).join([presence(ben, 'x', `s-${ben.slice(0, 6)}`)], { userId: ben, vars: { scope: 'game', game: COOP, sid: sids[1]! } })[0]!).accept;
  const tell = nk as unknown as { matchSignal(id: string, data: string): string };
  const real = tell.matchSignal;
  let asked = 0;
  tell.matchSignal = () => { asked += 1; return fails(); };
  const due = () => pg.run('SELECT user_id::text AS id FROM game.party_seat WHERE travel_id = $1::uuid AND drop_due', [id]).map((one) => one.id);
  /** A beat after the last look at the time rules has run out. */
  const later = (who: string) => { for (const key of [...nk.localcache.keys()]) if (key.startsWith('soc:swept:')) nk.localcache.delete(key); newMinute(pg); ok(plaza(pg, who, 'social.beat')); };
  ok(set(ann, { kick: ben }));
  assert.deepEqual([asked, due()], [1, [ben]]);
  later(cat);
  assert.deepEqual([asked, due()], [2, [ben]]);
  if (n === 0) {
    tell.matchSignal = real;
    later(cat);
    assert.deepEqual([due(), come()], [[], false]);
    const signals = nk.signals.length;
    later(cat);
    assert.equal(nk.signals.length, signals, 'once it is confirmed, nobody asks again');
  } else {
    if (n === 2) {
      arrive(cat, sids[2]!);
      ok(page(pg, cat, COOP, sids[2]!, 'party.arrived', { travelId: id, ok: true }));
    }
    nk.matches.get(matchId!)!.ended = true;
    later(cat);
    assert.deepEqual(due(), []);
    assert.equal(pg.run("SELECT COALESCE(match_id, 'none') AS room FROM game.party_travel WHERE travel_id = $1::uuid", [id])[0]!.room, n === 2 ? matchId : 'none');
    tell.matchSignal = real;
  }
}

// After the hub has started again, no page has sent a beat. A long run is not closed without a question.
{
  const { ids, id } = trip(2);
  const [, ben] = ids as [string, string];
  const sid = openGameSession(pg, ben, 'nobu');
  pg.run("UPDATE game.game_session SET ticket_redeemed_at = now() - interval '5 hours' WHERE session_id = $1::uuid", [sid]);
  const next = pg.reload();
  assert.equal(next.call<Refused>('portal.enter', hubCtx(ben), { game: COOP, travel: id }).error, 'in_game');
  assert.deepEqual(openSessions(ben), [sid]);
  // By the time that every page has sent one, silence means that nobody plays.
  pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '151 seconds' WHERE name = 'social_boot'");
  assert.equal(next.call<Refused>('portal.enter', hubCtx(ben), { game: COOP, travel: id }).error, undefined);
}

// ---------------------------------------------------------------- who can come

{
  const [ann, ben, cat, eve] = people(4) as [string, string, string, string];
  makeParty(pg, [ann, ben, cat]);
  pg.run("UPDATE game.party_member SET seen_at = now() - interval '200 seconds' WHERE user_id = $1::uuid", [cat]);
  // Someone the leader named and who cannot come. The leader learns who, and only Cat learns why.
  assert.deepEqual(plain(travel(ann, { members: [ben, cat] })), { error: 'members_unavailable', message: 'members_unavailable', userIds: [cat] });
  assert.deepEqual([party(ann)!.blocked, party(ben)!.blocked, party(cat)!.blocked], [undefined, undefined, { game: COOP, code: 'away' }]);
  assert.deepEqual((travel(ann, { members: [eve] }) as { userIds?: string[] }).userIds, [eve]);
  // With nobody named, those who can come go, and nobody has to.
  pg.run("UPDATE game.party_member SET seen_at = now() - interval '200 seconds' WHERE user_id = $1::uuid", [cat]);
  assert.deepEqual(Object.keys(seats(travel(ann).party)).sort(), [ann, ben].sort());
  // "Stay here" gives the seat up.
  const { travelId } = party(ben)!.travel!;
  ok(plaza(pg, ben, 'party.stay', { travelId }));
  assert.equal(seats(party(ann))[ben], 'declined');
  assert.equal(enter(ben, travelId).error, 'travel_closed');
}

// A room needs the page's version to be the server's. The seat says why, until a page with the right one comes.
{
  const { ids, id } = trip(2);
  const [ann, ben] = ids as [string, string];
  const sid = ok<{ sessionId: string }>(enter(ann, id)).sessionId;
  const rooms = nk.matches.size;
  assert.deepEqual(plain(arrive(ann, sid, { versions: { ...versions, protocol: '0' } })), { error: 'version_mismatch', message: 'version_mismatch', want: versions });
  assert.equal(seats(party(ben))[ann], 'entered:version_mismatch');
  assert.equal(nk.matches.size, rooms, 'no room for a page that cannot join it');
  assert.equal(arrive(ann, sid).arrival!.state, 'ready');
  assert.equal(seats(party(ben))[ann], 'entered');
}

// The room cannot be made: the page hears it, the claim is free, and the next try works.
{
  const { ids, id } = trip(2);
  const sid = ok<{ sessionId: string }>(enter(ids[0]!, id)).sessionId;
  const real = nk.matchCreate;
  nk.matchCreate = () => { throw new Error('no room'); };
  assert.equal(arrive(ids[0]!, sid).error, 'room_failed');
  assert.equal(seats(party(ids[1]!))[ids[0]!], 'entered:room_failed');
  nk.matchCreate = real;
  assert.equal(arrive(ids[0]!, sid).arrival!.state, 'ready');
}

// With Coop Battle's own switch off, and in a game without rooms, everyone plays their own run.
{
  pg.run("UPDATE game.server_flags SET state = 'off' WHERE key = 'party_coop_battle'");
  for (const key of [...nk.localcache.keys()]) if (/flag/i.test(key)) nk.localcache.delete(key);
  const { ids, id } = trip(2);
  const sid = ok<{ sessionId: string }>(enter(ids[0]!, id)).sessionId;
  assert.deepEqual([arrive(ids[0]!, sid).arrival!.state, arrive(ids[0]!, sid).arrival!.room], ['solo', 'none']);
}

// Coop Battle's switch goes off while friends are on their way: no new room opens, and a room that runs goes on. The
// leader decides, as at the start of the trip. A switch that cannot be read is no answer: the page asks again.
{
  socialOn(pg);
  const flag = (sql: string) => {
    pg.run(`UPDATE game.server_flags SET ${sql} WHERE key = 'party_coop_battle'`);
    nk.localcache.delete('flag:party_coop_battle');
  };
  const [early, late] = [trip(2), trip(2)];
  const [one, two] = early.ids.map((who) => [who, ok<{ sessionId: string }>(enter(who, early.id)).sessionId] as const);
  // The friend of the second party, not its leader.
  const [, three] = late.ids.map((who) => [who, ok<{ sessionId: string }>(enter(who, late.id)).sessionId] as const);
  const { matchId } = ok<{ arrival: Arrival }>(arrive(...one!)).arrival;
  flag("state = 'off'");
  const rooms = nk.matches.size;
  assert.equal(arrive(...two!).arrival!.matchId, matchId);
  assert.equal(arrive(...three!, { versions: {} }).arrival!.state, 'solo');
  assert.equal(nk.matches.size, rooms);
  flag(`state = 'allowlist', allowlist = '{${late.ids[1]}}'`);
  assert.equal(arrive(...three!).arrival!.state, 'solo', 'on for the friend, off for the leader');
  flag(`state = 'allowlist', allowlist = '{${late.ids[0]}}'`);
  const db = nk as unknown as { sqlQuery(sql: string, args?: unknown[]): unknown };
  const real = db.sqlQuery;
  db.sqlQuery = (sql, args) => {
    if (args?.[0] === 'party_coop_battle') throw new Error('the database is away');
    return real(sql, args);
  };
  assert.equal(arrive(...three!).error, 'rpc_failed');
  // Nor does a trip start as one in which everyone plays alone.
  const next = people(2);
  makeParty(pg, next);
  assert.equal(travel(next[0]!).error, 'rpc_failed');
  db.sqlQuery = real;
  assert.equal(arrive(...three!).arrival!.state, 'ready');
  flag("state = 'on', allowlist = '{}'");
  assert.equal(ok<{ party: PartyView }>(travel(next[0]!)).party.travel!.room, 'private');

  // The switch of parties itself cannot be read. Whoever has a seat learns that and asks again, and whoever came alone plays at once.
  const alone = people(1)[0]!;
  const own = openGameSession(pg, alone, 'sproto-coop-battle');
  for (const key of ['flag:social_friends', 'flag:social_party']) nk.localcache.delete(key);
  db.sqlQuery = (sql, args) => {
    if (args?.[0] === 'social_party') throw new Error('the database is away');
    return real(sql, args);
  };
  assert.deepEqual([arrive(...three!).error, arrive(alone, own)], ['room_failed', { arrival: null }]);
  db.sqlQuery = real;
  assert.equal(arrive(...three!).arrival!.state, 'ready');
}

// An account that is deleted in a trip: gone from the party, the seat and the room, and safe to repeat.
{
  socialOn(pg);
  const { ids, id } = trip(3);
  const [ann, ben, cat] = ids as [string, string, string];
  const sid = ok<{ sessionId: string }>(enter(ben, id)).sessionId;
  const { matchId } = ok<{ arrival: Arrival }>(arrive(ben, sid)).arrival;
  const erase = (pg.mod.global.HubParty as { erase(nk: unknown, logger: unknown, userId: string): void }).erase;
  erase(nk, pg.mod.logger, ann);
  erase(nk, pg.mod.logger, ann);
  assert.deepEqual(party(ben)!.members.map((one) => one.userId), [ben, cat]);
  assert.equal(party(ben)!.leaderId, ben);
  assert.deepEqual(nk.signals.filter((one) => one.matchId === matchId).map((one) => one.data), [`drop:${ann}`]);
  for (const table of ['party_member', 'party_seat', 'social_prefs']) assert.equal(pg.run(`SELECT 1 AS x FROM game.${table} WHERE user_id = $1::uuid`, [ann]).length, 0, table);
}

// The party part of a deletion fails. The note stays until the hourly run has done it, so nobody stays in a party
// after their account is gone.
{
  const { ids } = trip(2);
  const [ann, ben] = ids as [string, string];
  const left = () => [
    pg.run('SELECT (erased_at IS NOT NULL)::text AS done FROM game.account_erase WHERE user_id = $1::uuid', [ben]).map((one) => one.done),
    pg.run('SELECT 1 AS x FROM game.party_member WHERE user_id = $1::uuid', [ben]).length,
  ];
  let away = true;
  nk.onSql((sql) => away && sql.includes('game.social_erase('), () => { throw new Error('the database is away'); });
  pg.mod.before('registerBeforeDeleteAccount', hubCtx(ben), {});
  pg.run('DELETE FROM users WHERE id = $1::uuid', [ben]);
  const after = pg.mod.registered.other.get('registerAfterDeleteAccount') as (ctx: unknown, logger: unknown, nk: unknown) => void;
  after(pg.mod.ctx(hubCtx(ben)), pg.mod.logger, nk);
  assert.deepEqual(left(), [['false'], 1]);
  away = false;
  pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '61 minutes' WHERE name = 'account_erase'");
  pg.run("UPDATE game.account_erase SET asked_at = now() - interval '2 minutes' WHERE user_id = $1::uuid", [ben]);
  ok(plaza(pg, ann, 'portal.enter', { game: 'nobu' }));
  assert.deepEqual(left(), [['true'], 0]);
}

// Nobody loses a party because the hub was away: a boot counts as a sign of life.
{
  const [ann, ben] = people(2) as [string, string];
  makeParty(pg, [ann, ben]);
  pg.run("UPDATE game.party_member SET seen_at = now() - interval '1 hour'");
  const next = pg.reload();
  assert.deepEqual(ok<{ party: PartyView }>(next.call('party.get', hubCtx(ann))).party.members.map((one) => [one.userId, one.state]), [[ann, 'here'], [ben, 'here']]);
}

pg.audit();
console.log('parties and trips on Postgres ok');
