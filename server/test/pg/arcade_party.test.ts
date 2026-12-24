// Two friends of a party travel into one Sproto Arcade co-op room: the RPCs of the trip on Postgres, with the real
// co-op match (docs/contracts/social-travel.md §5.6, §5.7, §7). The rules of a trip in general are in
// party_rpc.test.ts. What the room does by itself is in server/test/games/arcade_party.test.ts.
import assert from 'node:assert/strict';
import { createSocial, HubSdkError, runPartyArrival } from '../../../packages/hub-sdk/src/index';
import { plain, presence, type MatchDriver, type Presence } from '../unit/harness';
import { redeem } from './identity_kit';
import { freshPg, openGameSession, setFlag } from './rig';
import { makeParty, newMinute, ok, page, person, plaza, socialOn, type PartyView } from './social_kit';

const GAME = 'sproto-arcade';
const OP = { hello: 1, start: 3, ready: 4, go: 5, input: 10, hash: 11, result: 14, outcome: 15, cancel: 19 };
const SIM = '0a5eecd1cd944362';
const SECOND = 30;
const pg = freshPg('arcade_party');
socialOn(pg);
const nk = pg.mod.nk;

type Refused = { error?: string; [more: string]: unknown };
interface Arrival { state: string; room: string; matchId?: string; code?: string; leaderId: string; seats: { userId: string }[]; options: Record<string, unknown> }
interface Coop { phase: string; level: number; seats: ({ userId: string } | null)[] }

let made = 0;
const people = (n: number): string[] => Array.from({ length: n }, () => person(pg, `arcade_${(made += 1)}`));
const party = (me: string): PartyView | null => { newMinute(pg); return ok<{ party: PartyView | null }>(plaza(pg, me, 'party.get')).party; };
const travel = (me: string, body: Record<string, unknown> = {}) => plaza<Refused & { party: PartyView }>(pg, me, 'party.travel', { game: GAME, ...body });
const seats = (view: PartyView | null): Record<string, string> => Object.fromEntries((view?.travel?.seats ?? []).map((seat) => [seat.userId, seat.state + (seat.code ? `:${seat.code}` : '')]));
const refusedBy = (answer: Refused) => { const { message: _message, ...rest } = plain(answer) as Refused; return rest; };
const enter = (me: string, id: string, body: Record<string, unknown> = {}) => plaza<Refused & { sessionId: string }>(pg, me, 'portal.enter', { game: GAME, travel: id, ...body });
const arrive = (me: string, sid: string, versions: Record<string, string> = { v: '1' }) => page<Refused & { arrival: Arrival | null }>(pg, me, GAME, sid, 'party.arrival', { versions });
const arrived = (me: string, sid: string, travelId: string) => ok(page(pg, me, GAME, sid, 'party.arrived', { travelId, ok: true }));
const forgetSwitches = () => { for (const key of [...nk.localcache.keys()]) if (key.startsWith('flag:')) nk.localcache.delete(key); };
/** The owner's line from docs/social.md. */
const switchOn = () => {
  pg.run("INSERT INTO game.server_flags (key, state) VALUES ('party_arcade', 'on') ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now()");
  forgetSwitches();
};
const say = (sender: Presence, opCode: number, data: object = {}) => ({ sender, opCode, data });
const hello = (one: Presence) => say(one, OP.hello, { v: 1, pilot: 'rivet', sim: SIM });
const no = (rejectMessage: string) => ({ accept: false, rejectMessage });

/** Out of the plaza and into the game: its page redeems the ticket before anything else. */
function open(me: string, travelId: string): string {
  const { sessionId, ticket } = ok<{ sessionId: string; ticket: string }>(enter(me, travelId));
  const { userId, vars } = redeem(pg.mod, ticket, GAME);
  assert.deepEqual([userId, vars.sid], [me, sessionId]);
  return sessionId;
}
/** Two friends who have both left the plaza. */
function trip(options: Record<string, number> = {}): { ann: string; ben: string; id: string; sids: Record<string, string> } {
  // Ann leads. Ben's id sorts first, as in the list of who travels.
  const [ben, ann] = people(2) as [string, string];
  makeParty(pg, [ann, ben]);
  const id = ok<{ party: PartyView }>(travel(ann, { options })).party.travel!.travelId;
  const sids = Object.fromEntries([ann, ben].map((who) => [who, open(who, id)]));
  return { ann, ben, id, sids };
}
/** A page that joins by match id. */
const joinAs = (m: MatchDriver, me: string, sid: string, socket = 'a') => {
  const one = presence(me, `name ${me.slice(-3)}`, `${me.slice(-5)}-${socket}`);
  return { one, answer: plain(m.join([one], { userId: me, vars: { scope: 'game', game: GAME, sid } })[0]!) };
};
/** The room of a trip, with its pages in it. None of them has said hello. */
function inRoom(...who: ('ann' | 'ben')[]) {
  const t = trip();
  const { matchId } = ok<{ arrival: Arrival }>(arrive(t.ben, t.sids[t.ben]!)).arrival;
  const m = pg.mod.driver(matchId!);
  const come = (me: string, socket = 'a') => joinAs(m, me, t.sids[me] ?? '', socket);
  const there: Record<string, Presence> = {};
  for (const name of who) {
    const { one, answer } = come(t[name]);
    assert.deepEqual(answer, { accept: true });
    arrived(t[name], t.sids[t[name]]!, t.id);
    there[name] = one;
  }
  const state = () => m.state as Coop;
  const cancelled = () => m.dispatcher.sent<{ reason: string }>(OP.cancel).map(({ body, to }) => [body.reason, ...(to ?? []).map((p) => p.userId)]);
  return { ...t, matchId: matchId!, m, come, there, state, cancelled };
}
/** From HELLO to the level cleared on tick 90. */
function start(m: MatchDriver, pages: Presence[]): void {
  m.loop(pages.map(hello));
  m.loop(pages.map((one) => say(one, OP.ready)));
  assert.equal((m.state as Coop).phase, 'play');
}
function clear(m: MatchDriver, pages: Presence[], level: number): void {
  for (let from = 5; from <= 90; from += 29) m.loop(pages.map((one) => say(one, OP.input, { from, frames: Array.from({ length: 29 }, () => 1) })));
  m.loop(pages.map((one) => say(one, OP.hash, { tick: 60, hash: 'h60' })));
  m.loop(pages.map((one) => say(one, OP.result, { status: 'clear', level, tick: 90, god: false })));
}

// ---- the switch has no row, and that is off: the game opens for everyone, and no room is promised
{
  assert.deepEqual(pg.run("SELECT 1 AS x FROM game.server_flags WHERE key = 'party_arcade'"), []);
  const [ann, ben, cat] = people(3) as [string, string, string];
  makeParty(pg, [ann, ben, cat]);
  assert.equal(travel(ann, { options: { level: 2 } }).error, 'bad_options');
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
  for (const options of [{ level: 0 }, { level: 15 }, { level: 2.5 }, { level: '2' }, { code: 'ABCDE' }]) assert.equal(travel(ann, { members: [cat], options }).error, 'bad_options', JSON.stringify(options));
}

// ---- both arrive in one room, and the run counts for what it counts for in a room with a code
{
  for (const key of ['check_arcade', 'check_pays']) setFlag(pg, key, 'on');
  /** What a run left behind for one account, and what waits for the check. */
  const left = (who: string) => ({
    tickets: pg.run('SELECT reason, delta, kind FROM game.tickets_ledger WHERE user_id = $1::uuid', [who]),
    items: pg.run('SELECT op, item_id, source, trust FROM game.item_ledger WHERE user_id = $1::uuid', [who]),
  });
  const queued = (matchId: string) => pg.run("SELECT game_id, sim, state, record->>'level' AS level, record->>'rejoined' AS rejoined FROM game.result_check WHERE match_id = $1", [matchId]);

  const { ann, ben, id, sids } = trip();
  // The page speaks another protocol than the server. It hears so before it joins, and there is no room for it yet.
  const matches = nk.matches.size;
  for (const versions of [{}, { v: '2' }, { sim: SIM }]) assert.deepEqual(refusedBy(arrive(ann, sids[ann]!, versions as Record<string, string>)), { error: 'version_mismatch', want: { v: '1' } });
  assert.deepEqual([seats(party(ben))[ann], nk.matches.size], ['entered:version_mismatch', matches]);

  // A page may say its game version as well. The hub does not know it, and does not compare it.
  const places = [ben, ann, ben].map((who) => ok<{ arrival: Arrival }>(arrive(who, sids[who]!, { v: '1', sim: SIM })).arrival);
  const matchId = places[0]!.matchId!;
  assert.deepEqual(places.map((place) => [place.state, place.matchId, place.room, place.leaderId, place.options]), places.map(() => ['ready', matchId, 'private', ann, {}]));
  assert.equal(nk.matches.size, matches + 1, 'one room for both, also after a reload');
  const m = pg.mod.driver(matchId);
  assert.equal((m.state as Coop).level, 1, 'the plaza names no level, and that is level 1');

  const [cat] = people(1) as [string];
  assert.deepEqual(joinAs(m, cat, openGameSession(pg, cat, GAME)).answer, no('not_in_roster'));
  const pages = [ann, ben].map((who) => {
    const { one, answer } = joinAs(m, who, sids[who]!);
    assert.deepEqual(answer, { accept: true });
    arrived(who, sids[who]!, id);
    return one;
  });
  assert.deepEqual(seats(party(ann)), { [ann]: 'joined', [ben]: 'joined' });
  start(m, pages);
  clear(m, pages, 1);
  assert.deepEqual(m.dispatcher.sent(OP.outcome).map(({ body }) => body), pages.map(() => ({ status: 'clear', rewards: { tickets: 20, relics: ['breakwater_coin'] } })));
  m.ticks(3 * SECOND);

  // The same with two others and a code.
  const [dan, eve] = people(2) as [string, string];
  const others = [dan, eve].map((who) => ({ who, sid: openGameSession(pg, who, GAME) }));
  const own = page<{ match_id: string }>(pg, dan, GAME, others[0]!.sid, 'arcade.coop_create', { level: 1 }).match_id;
  const room = pg.mod.driver(own);
  const theirs = others.map(({ who, sid }) => joinAs(room, who, sid).one);
  start(room, theirs);
  clear(room, theirs, 1);
  room.ticks(3 * SECOND);
  for (const [mine, other] of [[ann, dan], [ben, eve]] as const) assert.deepEqual(left(mine), left(other));
  assert.deepEqual([left(ann).tickets, left(ann).items.map((row) => row.item_id)], [[{ reason: 'arcade_clear', delta: '20', kind: 'earn' }], ['breakwater_coin']]);
  assert.deepEqual([queued(matchId).length, queued(matchId)], [1, queued(own)], 'and the check gets its record');
  for (const key of ['check_arcade', 'check_pays']) setFlag(pg, key, 'off');

  // The run is over, so the trip is. Another one is another trip, or a room of the game.
  const after = arrive(ann, sids[ann]!).arrival!;
  assert.deepEqual([after.state, after.code], ['ended', 'room_ended']);
}

// ---- a trip that names a level: the room has it, and the page hears it from the hub before it joins
{
  const { ann, sids } = trip({ level: 9 });
  const { arrival } = arrive(ann, sids[ann]!);
  assert.deepEqual([arrival!.options, (pg.mod.driver(arrival!.matchId!).state as Coop).level], [{ level: 9 }, 9]);
}

// ---- the friend stays in the plaza, or is kicked before they arrive: the one who waits hears it at once
for (const how of ['stays', 'is kicked', 'leaves the party'] as const) {
  const room = inRoom('ann');
  const { ann, ben, id, sids } = room;
  if (how === 'stays') ok(plaza(pg, ben, 'party.stay', { travelId: id }));
  else if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: ben }));
  else ok(plaza(pg, ben, 'party.leave'));
  assert.deepEqual(room.cancelled(), [['peer_left', ann]], how);
  assert.deepEqual(room.come(ben).answer, no('ended'));
  room.m.ticks(3 * SECOND);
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

// ---- the first page has the room made and never gets into it. After the 120 s the match is over, and for a moment
// it can still be found: the friend's page is refused with `ended`. Thrown as match_ended (§7.3), it leads the real
// runPartyArrival into a new room. Passed on as it is, it would cost the friend the seat.
for (const says of ['match_ended', 'ended']) {
  const { ann, ben, id, sids } = trip();
  const old = pg.mod.driver(ok<{ arrival: Arrival }>(arrive(ann, sids[ann]!)).arrival.matchId!);
  // Called off in this very loop. The next one ends the match.
  old.ticks(120 * SECOND);
  if ((old.state as Coop).phase !== 'done') old.ticks(1);
  assert.equal((old.state as Coop).phase, 'done');
  if (old.match.ended) nk.matches.set(old.match.matchId, old.match);
  old.match.ended = false;
  let asked = 0;
  const social = createSocial({
    rpc: async <T>(rpc: string, body: object): Promise<T> => {
      if (rpc === 'party.arrival' && (asked += 1) > 1) old.ticks(3 * SECOND);
      const answer = page<Refused>(pg, ben, GAME, sids[ben]!, rpc, body as Record<string, unknown>);
      if (answer.error) throw new HubSdkError(answer.error, 'refused');
      return answer as T;
    },
  });
  const tried: string[] = [];
  const result = await runPartyArrival(social, {
    versions: { v: '1' },
    join: async ({ matchId }) => {
      tried.push(matchId);
      const answer = joinAs(pg.mod.driver(matchId), ben, sids[ben]!).answer as { accept: boolean; rejectMessage?: string };
      if (!answer.accept) throw new HubSdkError(answer.rejectMessage === 'ended' ? says : `match_rejected:${answer.rejectMessage}`, 'refused');
    },
    // Its two seconds between two questions are a tenth of one here.
  }, { now: Date.now, set: (run, ms) => setTimeout(run, ms / 20), clear: (timer) => clearTimeout(timer as NodeJS.Timeout) });
  if (says === 'match_ended') {
    assert.deepEqual([result, tried.length, new Set(tried).size], [{ result: 'joined' }, 2, 2]);
    assert.deepEqual(seats(party(ann)), { [ann]: 'entered', [ben]: 'joined' });
    assert.equal(arrive(ann, sids[ann]!).arrival!.matchId, tried[1], 'and a reload brings the first one there too');
  } else {
    assert.deepEqual([result, tried.length], [{ result: 'failed', code: 'ended' }, 1]);
    assert.deepEqual(pg.run('SELECT state, code FROM game.party_seat WHERE travel_id = $1::uuid AND user_id = $2::uuid', [id, ben]), [{ state: 'failed', code: 'ended' }]);
  }
}

// ---- drop:<user> for somebody who is in the room. Kicked, blocked or gone from the party: before the start that ends
// the room for both, and a run goes on to its end and is paid. No way of the hub leads back to the room.
for (const how of ['is kicked', 'is blocked', 'leaves the party'] as const) {
  const out = (room: ReturnType<typeof inRoom>) => {
    const { ann, ben } = room;
    if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: ben }));
    else if (how === 'is blocked') ok(plaza(pg, ann, 'friends.block', { userId: ben }));
    else ok(plaza(pg, ben, 'party.leave'));
    assert.deepEqual(nk.signals.filter((one) => one.matchId === room.matchId).map((one) => one.data), [`drop:${ben}`]);
    assert.deepEqual(pg.run('SELECT drop_due::text AS due FROM game.party_seat WHERE travel_id = $1::uuid AND user_id = $2::uuid', [room.id, ben]), [{ due: 'false' }], 'the room has confirmed it');
    assert.equal(enter(ben, room.id, { confirm: true }).error, 'not_on_travel');
  };
  const early = inRoom('ann', 'ben');
  early.m.loop([hello(early.there.ann!)]);
  out(early);
  assert.deepEqual([early.state().phase, early.cancelled()], ['done', [['peer_left', early.ann, early.ben]]], how);
  assert.deepEqual(early.come(early.ben, 'b').answer, no('ended'));

  const running = inRoom('ann', 'ben');
  const pages = [running.there.ann!, running.there.ben!];
  start(running.m, pages);
  out(running);
  running.m.ticks(20 * SECOND);
  assert.deepEqual([running.state().phase, running.cancelled()], ['play', []], how);
  clear(running.m, pages, 1);
  assert.deepEqual(running.m.dispatcher.sent<{ rewards: { tickets: number } }>(OP.outcome).map(({ body }) => body.rewards.tickets), [20, 20]);
  running.m.leave([running.there.ben!]);
  assert.deepEqual(running.come(running.ben, 'b').answer, no('ended'));
}

// ---- kicked with a seat they had not taken yet: no entry, no arrival, and no way in with the match id
{
  const [ben, ann] = people(2) as [string, string];
  makeParty(pg, [ann, ben]);
  const id = ok<{ party: PartyView }>(travel(ann)).party.travel!.travelId;
  const sid = ok<{ sessionId: string }>(enter(ann, id)).sessionId;
  const m = pg.mod.driver(ok<{ arrival: Arrival }>(arrive(ann, sid)).arrival.matchId!);
  ok(plaza(pg, ann, 'party.set', { kick: ben }));
  assert.equal(enter(ben, id, { confirm: true }).error, 'not_on_travel');
  const own = openGameSession(pg, ben, GAME);
  assert.deepEqual(pg.run('SELECT state FROM game.party_seat WHERE sid = $1::uuid', [own]), [], 'their own visit has no seat');
  assert.deepEqual(joinAs(m, ben, own).answer, no('ended'));
}

// ---- a reload in the run: the hub leads back to the same room, and the page gets START again
{
  const room = inRoom('ann', 'ben');
  start(room.m, [room.there.ann!, room.there.ben!]);
  room.m.leave([room.there.ben!]);
  room.m.dispatcher.clear();
  const again = arrive(room.ben, room.sids[room.ben]!).arrival!;
  assert.deepEqual([again.state, again.matchId], ['ready', room.matchId]);
  assert.deepEqual(room.come(room.ben, 'b').answer, { accept: true });
  assert.deepEqual(room.m.dispatcher.sent<{ seat: number }>(OP.start).map(({ to }) => plain(to!.map((p) => p.userId))), [[room.ben]]);
  room.m.ticks(20 * SECOND);
  assert.equal(room.state().phase, 'play');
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
  pg.run("DELETE FROM game.server_flags WHERE key = 'party_arcade'");
  forgetSwitches();
  assert.equal(arrive(early.ben, early.sids[early.ben]!).arrival!.matchId, matchId);
  assert.equal(arrive(late.ann, late.sids[late.ann]!).arrival!.state, 'solo');
}

pg.audit();
console.log('arcade party on Postgres ok');
