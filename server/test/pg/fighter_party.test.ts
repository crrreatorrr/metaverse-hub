// Two friends of a party travel into one Sproto Fighter room: the RPCs of the trip on Postgres, with the real
// duel match (docs/contracts/social-travel.md §5.6, §5.7, §7). The rules of a trip in general are in
// party_rpc.test.ts. What the room does by itself is in server/test/games/fighter_party.test.ts.
import assert from 'node:assert/strict';
import { createSocial, HubSdkError, runPartyArrival } from '../../../packages/hub-sdk/src/index.ts';
import { plain, presence } from '../unit/harness';
import { freshPg } from './rig';
import { makeParty, newMinute, ok, page, person, plaza, socialOn, type PartyView } from './social_kit';

const GAME = 'sproto-fighter';
const OP = { hello: 1, start: 2, outcome: 6, cancel: 7 };
const pg = freshPg('fighter_party');
socialOn(pg);
const nk = pg.mod.nk;
const sim = String(pg.mod.global.SPROTO_SIM_VERSION);

type Refused = { error?: string; [more: string]: unknown };
interface Arrival { state: string; room: string; matchId?: string; code?: string; leaderId: string; seats: { userId: string }[] }
interface Duel { phase: string; players: string[]; wager: boolean; outcome: { reason: string } | null }

let made = 0;
const people = (n: number): string[] => Array.from({ length: n }, () => person(pg, `fighter_${(made += 1)}`));
const party = (me: string): PartyView | null => { newMinute(pg); return ok<{ party: PartyView | null }>(plaza(pg, me, 'party.get')).party; };
const travel = (me: string, body: Record<string, unknown> = {}) => plaza<Refused & { party: PartyView }>(pg, me, 'party.travel', { game: GAME, ...body });
const seats = (view: PartyView | null): Record<string, string> => Object.fromEntries((view?.travel?.seats ?? []).map((seat) => [seat.userId, seat.state + (seat.code ? `:${seat.code}` : '')]));
const refusedBy = (answer: Refused) => { const { message: _message, ...rest } = plain(answer) as Refused; return rest; };
const enter = (me: string, id: string, body: Record<string, unknown> = {}) => plaza<Refused & { sessionId: string }>(pg, me, 'portal.enter', { game: GAME, travel: id, ...body });
const arrive = (me: string, sid: string, versions: Record<string, string> = { sim }) => page<Refused & { arrival: Arrival | null }>(pg, me, GAME, sid, 'party.arrival', { versions });
const arrived = (me: string, sid: string, travelId: string) => ok(page(pg, me, GAME, sid, 'party.arrived', { travelId, ok: true }));
const forgetSwitches = () => { for (const key of [...nk.localcache.keys()]) if (key.startsWith('flag:')) nk.localcache.delete(key); };
/** The owner's line from docs/social.md. */
const switchOn = () => {
  pg.run("INSERT INTO game.server_flags (key, state) VALUES ('party_fighter', 'on') ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now()");
  forgetSwitches();
};

/** Two friends who have both left the plaza. */
function trip(): { ann: string; ben: string; id: string; sids: Record<string, string> } {
  // Ann leads. Ben's id sorts first, as in the list of who travels.
  const [ben, ann] = people(2) as [string, string];
  makeParty(pg, [ann, ben]);
  const id = ok<{ party: PartyView }>(travel(ann)).party.travel!.travelId;
  const sids = Object.fromEntries([ann, ben].map((who) => [who, ok<{ sessionId: string }>(enter(who, id)).sessionId]));
  return { ann, ben, id, sids };
}
/** The room of that trip, with its pages in it. */
function inRoom(...who: ('ann' | 'ben')[]) {
  const t = trip();
  const { matchId } = ok<{ arrival: Arrival }>(arrive(t.ben, t.sids[t.ben]!)).arrival;
  const m = pg.mod.driver(matchId!);
  const come = (me: string, socket = 'a') => {
    const one = presence(me, `name ${me.slice(-3)}`, `${me.slice(-5)}-${socket}`);
    return { one, answer: plain(m.join([one], { userId: me, vars: { scope: 'game', game: GAME, sid: t.sids[me] ?? '' } })[0]!) };
  };
  const hello = (one: ReturnType<typeof come>['one']) => ({ sender: one, opCode: OP.hello, data: { fighter: 'rivet', stage: 'ranch', sim } });
  const there: Record<string, ReturnType<typeof come>['one']> = {};
  for (const name of who) {
    const { one, answer } = come(t[name]);
    assert.deepEqual(answer, { accept: true });
    arrived(t[name], t.sids[t[name]]!, t.id);
    there[name] = one;
  }
  const state = () => m.state as Duel;
  const cancelled = () => m.dispatcher.sent<{ reason: string }>(OP.cancel).map(({ body, to }) => [body.reason, ...(to ?? []).map((p) => p.userId)]);
  return { ...t, matchId: matchId!, m, come, hello, there, state, cancelled };
}

// ---- the switch has no row, and that is off: the game opens for everyone, and no room is promised
{
  assert.deepEqual(pg.run("SELECT 1 AS x FROM game.server_flags WHERE key = 'party_fighter'"), []);
  const [ann, ben, cat] = people(3) as [string, string, string];
  makeParty(pg, [ann, ben, cat]);
  const { travel: open } = ok<{ party: PartyView }>(travel(ann)).party;
  assert.deepEqual([open!.room, open!.seats.length], ['none', 3], 'as before this room existed');
  const sid = ok<{ sessionId: string }>(enter(ann, open!.travelId)).sessionId;
  const matches = nk.matches.size;
  assert.equal(arrive(ann, sid).arrival!.state, 'solo');
  assert.equal(nk.matches.size, matches);

  // Only this switch: Coop Battle's is on all the time.
  switchOn();
  assert.deepEqual(refusedBy(travel(ann)), { error: 'party_too_large', seats: 2, size: 3 });
  const two = ok<{ party: PartyView }>(travel(ann, { members: [cat] })).party.travel!;
  assert.deepEqual([two.room, seats(party(ann))], ['private', { [ann]: 'held', [cat]: 'held' }], 'the leader picks one friend');
  assert.equal(enter(ben, two.travelId, { confirm: true }).error, 'not_on_travel');

  const alone = people(1)[0]!;
  makeParty(pg, [alone]);
  assert.deepEqual(refusedBy(travel(alone)), { error: 'party_too_small', min: 2 });
  assert.equal(travel(ann, { members: [cat], options: { wager: '1' } }).error, 'bad_options');
}

// ---- both arrive in one room, and fight without a wager
{
  // The switch of the wagers is on as well.
  pg.run("UPDATE game.server_flags SET state = 'on' WHERE key = 'sproto_duel_wager'");
  forgetSwitches();
  const { ann, ben, id, sids } = trip();
  // The page has another simulation than the server. It hears so before it joins, and there is no room for it yet.
  const matches = nk.matches.size;
  for (const versions of [{}, { sim: 'other' }]) assert.deepEqual(refusedBy(arrive(ann, sids[ann]!, versions as Record<string, string>)), { error: 'version_mismatch', want: { sim } });
  assert.deepEqual([seats(party(ben))[ann], nk.matches.size], ['entered:version_mismatch', matches]);

  const places = [ben, ann, ben].map((who) => ok<{ arrival: Arrival }>(arrive(who, sids[who]!)).arrival);
  const matchId = places[0]!.matchId!;
  assert.deepEqual(places.map((place) => [place.state, place.matchId, place.room, place.leaderId]), places.map(() => ['ready', matchId, 'private', ann]));
  assert.equal(nk.matches.size, matches + 1, 'one room for both, also after a reload');
  const m = pg.mod.driver(matchId);
  assert.deepEqual(plain((m.state as Duel).players), [ann, ben], 'the leader has the first seat');

  const [cat] = people(1) as [string];
  const socket = (who: string) => presence(who, `name ${who.slice(-3)}`, `s-${who.slice(-5)}`);
  const come = (who: string) => plain(m.join([socket(who)], { userId: who, vars: { scope: 'game', game: GAME, sid: sids[who] ?? '' } })[0]!);
  assert.deepEqual(come(cat), { accept: false, rejectMessage: 'not_a_player' });
  for (const who of [ann, ben]) {
    assert.deepEqual(come(who), { accept: true });
    arrived(who, sids[who]!, id);
  }
  assert.deepEqual(seats(party(ann)), { [ann]: 'joined', [ben]: 'joined' });
  m.loop([ann, ben].map((who) => ({ sender: socket(who), opCode: OP.hello, data: { fighter: 'rivet', stage: 'ranch', sim } })));
  assert.deepEqual(m.dispatcher.sent<{ seat: number; wager: unknown }>(OP.start).map(({ body, to }) => [body.seat, body.wager, to![0]!.userId]), [[0, null, ann], [1, null, ben]]);

  m.leave([socket(ben)]);
  m.ticks(203);
  assert.equal(m.dispatcher.sent<{ winnerSeat: number }>(OP.outcome)[0]!.body.winnerSeat, 0);
  assert.deepEqual(pg.run('SELECT mode, reason, winner::text AS winner FROM game.fighter_duel WHERE match_id = $1', [matchId]), [{ mode: 'room', reason: 'forfeit', winner: ann }]);
  assert.deepEqual(pg.run('SELECT 1 AS x FROM game.sproto_wager'), []);
  m.ticks(60);
  // The duel is over, so the trip is. A rematch is a match of its own, outside the trip.
  const after = arrive(ann, sids[ann]!).arrival!;
  assert.deepEqual([after.state, after.code], ['ended', 'room_ended']);
}

// ---- the friend stays in the plaza, or is kicked before they arrive: the one who waits hears it at once
for (const how of ['stays', 'is kicked', 'leaves the party'] as const) {
  const room = inRoom('ann');
  const { ann, ben, id, sids } = room;
  if (how === 'stays') ok(plaza(pg, ben, 'party.stay', { travelId: id }));
  else if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: ben }));
  else ok(plaza(pg, ben, 'party.leave'));
  assert.deepEqual(room.cancelled(), [['player_left', ann]], how);
  assert.deepEqual(room.come(ben).answer, { accept: false, rejectMessage: 'match_over' });
  room.m.ticks(60);
  assert.equal(arrive(ann, sids[ann]!).arrival!.state, 'ended');
  assert.equal(enter(ben, id, { confirm: true }).error, how === 'stays' ? 'travel_closed' : 'not_on_travel');
}

// ---- the same while no room exists: the trip is over, and nobody waits in an empty room
{
  const { ann, ben, id, sids } = trip();
  const matches = nk.matches.size;
  ok(plaza(pg, ben, 'party.stay', { travelId: id }));
  const { state, code } = arrive(ann, sids[ann]!).arrival!;
  assert.deepEqual([state, code, nk.matches.size], ['ended', 'party_too_small', matches]);
}

// ---- the first page has the room made and never gets into it. After the 120 s the match is over, and for two more
// seconds it can still be found: the friend's page is refused with match_over. Thrown as match_ended (§7.2), it leads
// the real runPartyArrival into a new room. Passed on as it is, it would cost the friend the seat.
for (const says of ['match_ended', 'match_over']) {
  const { ann, ben, id, sids } = trip();
  const old = pg.mod.driver(ok<{ arrival: Arrival }>(arrive(ann, sids[ann]!)).arrival.matchId!);
  old.ticks(121 * 20);
  assert.equal((old.state as Duel).phase, 'done');
  let asked = 0;
  const social = createSocial({
    rpc: async <T>(rpc: string, body: object): Promise<T> => {
      if (rpc === 'party.arrival' && (asked += 1) > 1) old.ticks(60);
      const answer = page<Refused>(pg, ben, GAME, sids[ben]!, rpc, body as Record<string, unknown>);
      if (answer.error) throw new HubSdkError(answer.error, 'refused');
      return answer as T;
    },
  });
  const tried: string[] = [];
  const result = await runPartyArrival(social, {
    versions: { sim },
    join: async ({ matchId }) => {
      tried.push(matchId);
      const [{ accept, rejectMessage }] = pg.mod.driver(matchId).join([presence(ben)], { userId: ben, vars: { scope: 'game', game: GAME, sid: sids[ben]! } }) as [{ accept: boolean; rejectMessage?: string }];
      if (!accept) throw new HubSdkError(rejectMessage === 'match_over' ? says : `match_rejected:${rejectMessage}`, 'refused');
    },
    // Its two seconds between two questions are a tenth of one here.
  }, { now: Date.now, set: (run, ms) => setTimeout(run, ms / 20), clear: (timer) => clearTimeout(timer as NodeJS.Timeout) });
  if (says === 'match_ended') {
    assert.deepEqual([result, tried.length, new Set(tried).size], [{ result: 'joined' }, 2, 2]);
    assert.deepEqual(seats(party(ann)), { [ann]: 'entered', [ben]: 'joined' });
    assert.equal(arrive(ann, sids[ann]!).arrival!.matchId, tried[1], 'and a reload brings the first one there too');
  } else {
    assert.deepEqual([result, tried.length], [{ result: 'failed', code: 'match_over' }, 1]);
    assert.deepEqual(pg.run('SELECT state, code FROM game.party_seat WHERE travel_id = $1::uuid AND user_id = $2::uuid', [id, ben]), [{ state: 'failed', code: 'match_over' }]);
  }
}

// ---- drop:<user> for somebody who is in the room. Kicked, blocked or gone from the party: they keep their seat until
// they leave it, so nobody can end a fight from outside. No way leads back to the room.
for (const how of ['is kicked', 'is blocked', 'leaves the party'] as const) {
  const out = (room: ReturnType<typeof inRoom>) => {
    const { ann, ben } = room;
    if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: ben }));
    else if (how === 'is blocked') ok(plaza(pg, ann, 'friends.block', { userId: ben }));
    else ok(plaza(pg, ben, 'party.leave'));
    assert.deepEqual(nk.signals.filter((one) => one.matchId === room.matchId).map((one) => one.data), [`drop:${ben}`]);
    assert.deepEqual(pg.run('SELECT drop_due::text AS due FROM game.party_seat WHERE travel_id = $1::uuid AND user_id = $2::uuid', [room.id, ben]), [{ due: 'false' }], 'the room has confirmed it');
  };
  const staying = inRoom('ann', 'ben');
  out(staying);
  staying.m.ticks(20);
  assert.deepEqual([staying.state().phase, staying.cancelled()], ['joining', []], how);
  staying.m.loop([staying.hello(staying.there.ann!), staying.hello(staying.there.ben!)]);
  assert.equal(staying.state().phase, 'playing');
  assert.equal(enter(staying.ben, staying.id, { confirm: true }).error, 'not_on_travel');

  const leaving = inRoom('ann', 'ben');
  out(leaving);
  leaving.m.leave([leaving.there.ben!]);
  leaving.m.ticks(1);
  assert.deepEqual(leaving.cancelled(), [['player_left', leaving.ann]]);
  assert.deepEqual(leaving.come(leaving.ben, 'b').answer, { accept: false, rejectMessage: 'match_over' });
}

// ---- a deploy: no trip starts, and no room opens for one that has started
{
  const { ann, sids } = trip();
  const drain = (rpc: string, body = {}) => assert.equal(pg.mod.call<{ ok?: boolean }>(rpc, { userId: undefined, vars: null }, body).ok, true);
  const [cat, dan] = people(2) as [string, string];
  makeParty(pg, [cat, dan]);
  drain('maint.begin', { reason: 'deploy test', deadline: Math.floor(Date.now() / 1000) + 120 });
  assert.equal(travel(cat).error, 'maintenance');
  assert.deepEqual(refusedBy(arrive(ann, sids[ann]!)), { error: 'game_unavailable', code: 'maintenance' });
  drain('maint.end');
  assert.equal(arrive(ann, sids[ann]!).arrival!.state, 'ready', 'and afterwards the page only has to ask again');
}

// ---- the switch goes off during a trip: a room that runs goes on, and no new one opens
{
  const [early, late] = [trip(), trip()];
  const { matchId } = ok<{ arrival: Arrival }>(arrive(early.ann, early.sids[early.ann]!)).arrival;
  pg.run("DELETE FROM game.server_flags WHERE key = 'party_fighter'");
  forgetSwitches();
  assert.equal(arrive(early.ben, early.sids[early.ben]!).arrival!.matchId, matchId);
  assert.equal(arrive(late.ann, late.sids[late.ann]!).arrival!.state, 'solo');
}

console.log('fighter party on Postgres ok');
