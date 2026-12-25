// Two to six friends of a party travel into one Sproto Racer room: the RPCs of the trip on Postgres, with the real
// race match (docs/contracts/social-travel.md §5.6, §5.7, §7). The rules of a trip in general are in
// party_rpc.test.ts. What the room does by itself is in server/test/games/racer_party.test.ts.
import assert from 'node:assert/strict';
import { plain, presence } from '../unit/harness';
import { freshPg } from './rig';
import { makeParty, newMinute, ok, page, person, plaza, socialOn, type PartyView } from './social_kit';

const GAME = 'sproto-racer';
const OP = { hello: 1, welcome: 2, ready: 3, start: 4, rematch: 20, rematchState: 21 };
const pg = freshPg('racer_party');
socialOn(pg);
const nk = pg.mod.nk;
const running = (matchId: string) => (nk.matchGet as (id: string) => unknown)(matchId) !== null;
const proto = pg.mod.global.RacerProto as { NET_VERSION: string; SIM_VERSION: string; MAX_ROOMS: number };
// A race to the end takes a second this way. The rooms of one case stay open during the next ones.
Object.assign(proto, { LAPS: 1, MAX_ROOMS: 100 });
const versions = { version: proto.NET_VERSION, simVersion: proto.SIM_VERSION };
const content = plain((pg.mod.global.RacerSim as { contentManifest(): { cars: { id: string }[]; drivers: string[] } }).contentManifest());

/** The session of somebody who came to the game without the party. */
const NO_TRIP = '00000000-0000-4000-8000-000000000001';

type Refused = { error?: string; [more: string]: unknown };
interface Arrival { state: string; room: string; matchId?: string; code?: string; leaderId: string; seats: { userId: string }[] }
interface Rematch { phase: string; matchId?: string; reason?: string }

let made = 0;
const people = (n: number): string[] => Array.from({ length: n }, () => person(pg, `racer_${(made += 1)}`));
const party = (me: string): PartyView | null => { newMinute(pg); return ok<{ party: PartyView | null }>(plaza(pg, me, 'party.get')).party; };
const travel = (me: string, body: Record<string, unknown> = {}) => plaza<Refused & { party: PartyView }>(pg, me, 'party.travel', { game: GAME, ...body });
const seats = (view: PartyView | null): Record<string, string> => Object.fromEntries((view?.travel?.seats ?? []).map((seat) => [seat.userId, seat.state + (seat.code ? `:${seat.code}` : '')]));
const same = (value: string, ids: string[]): Record<string, string> => Object.fromEntries(ids.map((who) => [who, value]));
const refusedBy = (answer: Refused) => { const { message: _message, ...rest } = plain(answer) as Refused; return rest; };
const enter = (me: string, id: string, body: Record<string, unknown> = {}) => plaza<Refused & { sessionId: string }>(pg, me, 'portal.enter', { game: GAME, travel: id, ...body });
const arrive = (me: string, sid: string, mine: Record<string, string> = versions) => page<Refused & { arrival: Arrival | null }>(pg, me, GAME, sid, 'party.arrival', { versions: mine });
/** party.arrival finds no trip for this page. Asked in SQL, because the rig cannot read a row that is only NULL. */
const noTrip = (me: string, sid: string) => pg.run('SELECT (game.party_arrival_read($1::uuid, $2::uuid) IS NULL)::text AS none', [me, sid])[0]!.none === 'true';
const arrived = (me: string, sid: string, travelId: string) => ok(page(pg, me, GAME, sid, 'party.arrived', { travelId, ok: true }));
const forgetSwitches = () => { for (const key of [...nk.localcache.keys()]) if (key.startsWith('flag:')) nk.localcache.delete(key); };
/** The owner's line from docs/social.md. Neither switch has a row before it. */
const flag = (key: string, state = 'on', allowlist: string[] = []) => {
  pg.run(`INSERT INTO game.server_flags (key, state, allowlist) VALUES ($1, $2, $3::uuid[]) ON CONFLICT (key) DO UPDATE SET state = EXCLUDED.state, allowlist = EXCLUDED.allowlist, updated_at = now()`, [key, state, `{${allowlist.join(',')}}`]);
  forgetSwitches();
};

interface Trip { crew: string[]; id: string; sids: Record<string, string> }
/** Friends who have all left the plaza. The first one leads. */
function trip(size: number): Trip {
  const crew = people(size);
  makeParty(pg, crew);
  const id = ok<{ party: PartyView }>(travel(crew[0]!)).party.travel!.travelId;
  return { crew, id, sids: Object.fromEntries(crew.map((who) => [who, ok<{ sessionId: string }>(enter(who, id)).sessionId])) };
}

type Presence = ReturnType<typeof presence>;
/** A race room, driven as the game's pages do. */
function room(matchId: string, sids: Record<string, string>) {
  const m = pg.mod.driver(matchId);
  const come = (me: string, socket = 'a') => {
    const one = presence(me, `name ${me.slice(-3)}`, `${me.slice(-5)}-${socket}`);
    return { one, answer: plain(m.join([one], { userId: me, vars: { scope: 'game', game: GAME, sid: sids[me] ?? NO_TRIP } })[0]!) };
  };
  const all = (opCode: number, data: object, who: Presence[]) => m.loop(who.map((sender) => ({ sender, opCode, data })));
  const sent = <T>(op: number, me: string): T[] => m.dispatcher.broadcasts.filter((one) => one.opCode === op && [...(one.presences ?? [])].some((p) => p.userId === me)).map((one) => JSON.parse(one.data) as T);
  return {
    matchId, m, come, sent,
    phase: () => (m.state as { phase: string }).phase,
    hello: (...who: Presence[]) => all(OP.hello, { v: proto.NET_VERSION, sim: proto.SIM_VERSION, car: content.cars[0]!.id, driver: content.drivers[0]! }, who),
    ready: (...who: Presence[]) => all(OP.ready, { ready: true }, who),
    again: (...who: Presence[]) => all(OP.rematch, { yes: true }, who),
    seconds: (n: number) => m.ticks(Math.round(n * 60)),
    karts: () => sent<{ race: { seats: { kind: string; name: string }[] } }>(OP.start, [...m.dispatcher.broadcasts].find((one) => one.opCode === OP.start)!.presences![0]!.userId)[0]!.race.seats.filter((seat) => seat.kind === 'remote').map((seat) => seat.name),
    toTheFlag() {
      for (let n = 0; n < 20_000 && this.phase() !== 'finished'; n += 1) m.loop([]);
      assert.equal(this.phase(), 'finished');
    },
  };
}
const nameOf = (me: string) => `name ${me.slice(-3)}`;
/** The room of a trip of this size, with the pages of the first few in it and in the lobby. */
function inRoom(size: number, here = size) {
  const t = trip(size);
  const { matchId } = ok<{ arrival: Arrival }>(arrive(t.crew.at(-1)!, t.sids[t.crew.at(-1)!]!)).arrival;
  const r = room(matchId!, t.sids);
  const there = t.crew.slice(0, here).map((who) => {
    const { one, answer } = r.come(who);
    assert.deepEqual(answer, { accept: true });
    arrived(who, t.sids[who]!, t.id);
    return one;
  });
  r.hello(...there);
  return { ...t, ...r, there };
}
const signalsTo = (matchId: string) => nk.signals.filter((one) => one.matchId === matchId).map((one) => one.data);
const dropDue = (id: string) => pg.run('SELECT user_id::text AS id FROM game.party_seat WHERE travel_id = $1::uuid AND drop_due', [id]).map((one) => one.id);

// ---- neither switch has a row, and that is off: the game opens for everyone, and no room is promised
{
  assert.deepEqual(pg.run("SELECT 1 AS x FROM game.server_flags WHERE key IN ('party_racer', 'racer_online')"), []);
  const [ann, ben, cat] = people(3) as [string, string, string];
  makeParty(pg, [ann, ben, cat]);
  const { travel: open } = ok<{ party: PartyView }>(travel(ann)).party;
  assert.deepEqual([open!.room, open!.seats.length], ['none', 3], 'as before this room existed');
  const sid = ok<{ sessionId: string }>(enter(ann, open!.travelId)).sessionId;
  const matches = nk.matches.size;
  assert.equal(arrive(ann, sid).arrival!.state, 'solo');
  assert.equal(nk.matches.size, matches);

  // The rooms of parties are on, and online races are off: nobody can come, and each of them sees why.
  flag('party_racer');
  assert.deepEqual(refusedBy(travel(ann)), { error: 'members_unavailable', userIds: [ann] });
  assert.deepEqual(plain(party(ann)!.blocked), { game: GAME, code: 'not_open' });
  // On for two of the three. The third stays behind, and only she sees why.
  flag('racer_online', 'allowlist', [ann, ben]);
  assert.deepEqual(refusedBy(travel(ann, { members: [ben, cat] })), { error: 'members_unavailable', userIds: [cat] });
  const two = ok<{ party: PartyView }>(travel(ann)).party.travel!;
  assert.deepEqual([two.room, seats(party(ann))], ['private', same('held', [ann, ben])]);
  assert.deepEqual(plain(party(cat)!.blocked), { game: GAME, code: 'not_open' });
  assert.equal(party(ann)!.blocked, undefined);
  assert.equal(enter(cat, two.travelId).error, 'not_on_travel');
  flag('racer_online');

  const alone = people(1)[0]!;
  makeParty(pg, [alone]);
  assert.deepEqual(refusedBy(travel(alone)), { error: 'party_too_small', min: 2 });
  assert.equal(travel(ann, { options: { courseId: 'track01' } }).error, 'bad_options');
}

// ---- six friends arrive in one room and race, and race again
{
  const { crew, id, sids } = trip(6);
  const [ann, ben] = crew as [string, string];
  // A page of another version hears so before it joins, and there is no room for it yet.
  const matches = nk.matches.size;
  for (const mine of [{}, { ...versions, simVersion: 'other' }, { ...versions, version: 'other' }]) assert.deepEqual(refusedBy(arrive(ben, sids[ben]!, mine as Record<string, string>)), { error: 'version_mismatch', want: versions });
  assert.deepEqual([seats(party(ann))[ben], nk.matches.size], ['entered:version_mismatch', matches]);

  const places = [...crew, ben].map((who) => ok<{ arrival: Arrival }>(arrive(who, sids[who]!)).arrival);
  const matchId = places[0]!.matchId!;
  assert.deepEqual(places.map((place) => [place.state, place.matchId, place.room, place.leaderId, place.seats.length]), places.map(() => ['ready', matchId, 'private', ann, 6]));
  assert.equal(nk.matches.size, matches + 1, 'one room for all, also after a reload');

  const r = room(matchId, sids);
  const stranger = people(1)[0]!;
  assert.deepEqual(r.come(stranger).answer, { accept: false, rejectMessage: 'not_admitted' });
  const there = crew.map((who) => {
    const { one, answer } = r.come(who);
    assert.deepEqual(answer, { accept: true });
    arrived(who, sids[who]!, id);
    return one;
  });
  assert.deepEqual(seats(party(ann)), same('joined', crew));
  r.hello(...there);
  r.ready(...there.slice(0, 5));
  r.seconds(5);
  assert.equal(r.phase(), 'lobby');
  r.ready(there[5]!);
  assert.deepEqual(r.karts(), crew.map(nameOf));

  r.toTheFlag();
  r.again(there[0]!);
  const nextId = r.sent<Rematch>(OP.rematchState, ann).at(-1)!.matchId!;
  assert.ok(nextId && nextId !== matchId);
  // While the first room is open the trip leads to it, and it tells the way. Then the trip is over.
  assert.equal(arrive(ben, sids[ben]!).arrival!.matchId, matchId);
  r.m.leave(there);
  for (let n = 0; n < 200 && r.seconds(1); n += 1);
  assert.equal(running(matchId), false);
  const after = arrive(ann, sids[ann]!).arrival!;
  assert.deepEqual([after.state, after.code], ['ended', 'room_ended']);
  assert.ok(running(nextId), 'the next race is a match of its own');
}

// ---- a friend stays in the plaza, is kicked or leaves before they arrive: nobody waits for them any longer
for (const how of ['stays', 'is kicked', 'leaves the party'] as const) {
  for (const size of [2, 3]) {
    const r = inRoom(size, size - 1);
    const [leader, gone] = [r.crew[0]!, r.crew.at(-1)!];
    r.ready(...r.there);
    r.seconds(5);
    assert.equal(r.phase(), 'lobby', 'they wait for the last one');
    if (how === 'stays') ok(plaza(pg, gone, 'party.stay', { travelId: r.id }));
    else if (how === 'is kicked') ok(plaza(pg, leader, 'party.set', { kick: gone }));
    else ok(plaza(pg, gone, 'party.leave'));
    assert.deepEqual([signalsTo(r.matchId), dropDue(r.id)], [[`drop:${gone}`], []], how);
    assert.deepEqual(r.come(gone).answer, { accept: false, rejectMessage: 'not_admitted' });
    r.seconds(1);
    assert.deepEqual(r.karts(), r.crew.slice(0, -1).map(nameOf), 'and whoever is there and ready starts');
    assert.equal(enter(gone, r.id, { confirm: true }).error, how === 'stays' ? 'travel_closed' : 'not_on_travel');
    // The page of whoever had left the plaza already.
    if (how === 'stays') assert.ok(noTrip(gone, r.sids[gone]!));
    else {
      const late = arrive(gone, r.sids[gone]!).arrival!;
      assert.deepEqual([late.state, late.code, late.matchId], ['ended', 'removed', undefined]);
    }
  }
}

// ---- kicked before they have left the plaza: no way of the trip leads to the room, and their game opens as ever
{
  const crew = people(3);
  makeParty(pg, crew);
  const [ann, , cat] = crew as [string, string, string];
  const id = ok<{ party: PartyView }>(travel(ann)).party.travel!.travelId;
  const sid = ok<{ sessionId: string }>(enter(ann, id)).sessionId;
  const { matchId } = ok<{ arrival: Arrival }>(arrive(ann, sid)).arrival;
  ok(plaza(pg, ann, 'party.set', { kick: cat }));
  assert.equal(enter(cat, id).error, 'not_on_travel');
  const own = ok<{ sessionId: string }>(plaza(pg, cat, 'portal.enter', { game: GAME })).sessionId;
  assert.ok(noTrip(cat, own));
  assert.deepEqual(room(matchId!, { [cat]: own }).come(cat).answer, { accept: false, rejectMessage: 'not_admitted' });
}

// ---- the same while no room exists: with one left the trip is over, and nobody waits in an empty room
{
  const { crew, id, sids } = trip(2);
  const matches = nk.matches.size;
  ok(plaza(pg, crew[1]!, 'party.stay', { travelId: id }));
  const { state, code } = arrive(crew[0]!, sids[crew[0]!]!).arrival!;
  assert.deepEqual([state, code, nk.matches.size], ['ended', 'party_too_small', matches]);
}

// ---- drop:<user> for somebody who is in the room. Kicked, blocked or gone from the party: they keep the place or the
// kart they have, so nobody can put them out of a race from outside. Once they have left the lobby no way leads back.
for (const how of ['is kicked', 'is blocked', 'leaves the party'] as const) {
  const out = (r: ReturnType<typeof inRoom>) => {
    const [ann, ben] = r.crew as [string, string];
    if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: ben }));
    else if (how === 'is blocked') ok(plaza(pg, ann, 'friends.block', { userId: ben }));
    else ok(plaza(pg, ben, 'party.leave'));
    assert.deepEqual([signalsTo(r.matchId), dropDue(r.id)], [[`drop:${ben}`], []], 'the room has confirmed it');
    assert.deepEqual(r.m.dispatcher.kicks, []);
  };
  const staying = inRoom(2);
  const [ann, ben] = staying.there as [Presence, Presence];
  staying.ready(ann);
  out(staying);
  staying.seconds(5);
  assert.equal(staying.phase(), 'lobby', 'it waits until he is ready as well');
  staying.ready(ben);
  assert.deepEqual(staying.karts(), staying.crew.map(nameOf));
  assert.equal(enter(staying.crew[1]!, staying.id, { confirm: true }).error, 'not_on_travel');
  // His kart in the race waits for him when his connection is lost.
  staying.seconds(5);
  staying.m.leave([ben]);
  assert.deepEqual(staying.come(staying.crew[1]!, 'b').answer, { accept: true });

  const leaving = inRoom(2);
  leaving.ready(leaving.there[0]!);
  out(leaving);
  leaving.m.leave([leaving.there[1]!]);
  assert.deepEqual(leaving.come(leaving.crew[1]!, 'b').answer, { accept: false, rejectMessage: 'not_admitted' });
  leaving.seconds(1);
  assert.deepEqual(leaving.karts(), [nameOf(leaving.crew[0]!)]);
}

// ---- kicked after the race, while the next one is being filled: he is out of that one too
{
  const r = inRoom(3);
  const [ann, ben] = r.crew as [string, string, string];
  r.ready(...r.there);
  r.toTheFlag();
  r.again(r.there[0]!);
  const next = room(r.sent<Rematch>(OP.rematchState, ann).at(-1)!.matchId!, r.sids);
  // The next room does not answer. The hub notes it, and the first room passes it on when it is asked again.
  const tell = nk as unknown as { matchSignal(id: string, data: string): string };
  const real = tell.matchSignal;
  tell.matchSignal = (id, data) => (id === next.matchId ? '' : real(id, data));
  ok(plaza(pg, ann, 'party.set', { kick: ben }));
  assert.deepEqual(dropDue(r.id), [ben]);
  assert.deepEqual(next.m.joinAttempt(presence(ben, 'x', 'x'), { userId: ben, vars: { scope: 'game', game: GAME, sid: r.sids[ben]! } }).accept, true);
  tell.matchSignal = real;
  for (const key of [...nk.localcache.keys()]) if (key.startsWith('soc:swept:')) nk.localcache.delete(key);
  newMinute(pg);
  ok(plaza(pg, ann, 'social.beat'));
  assert.deepEqual([dropDue(r.id), signalsTo(next.matchId)], [[], [`drop:${ben}`]]);
  assert.deepEqual(next.come(ben).answer, { accept: false, rejectMessage: 'not_admitted' });
}

// ---- a deploy, or no free room: no trip starts, and no room opens for one that has started
{
  const { crew, sids } = trip(2);
  const ann = crew[0]!;
  const drain = (rpc: string, body = {}) => assert.equal(pg.mod.call<{ ok?: boolean }>(rpc, { userId: undefined, vars: null }, body).ok, true);
  const others = people(2);
  makeParty(pg, others);
  drain('maint.begin', { reason: 'deploy test', deadline: Math.floor(Date.now() / 1000) + 120 });
  assert.equal(travel(others[0]!).error, 'maintenance');
  assert.deepEqual(refusedBy(arrive(ann, sids[ann]!)), { error: 'game_unavailable', code: 'maintenance' });
  drain('maint.end');

  const most = proto.MAX_ROOMS;
  Object.assign(proto, { MAX_ROOMS: 0 });
  assert.deepEqual(refusedBy(travel(others[0]!)), { error: 'game_unavailable', code: 'busy' });
  assert.deepEqual(refusedBy(arrive(ann, sids[ann]!)), { error: 'game_unavailable', code: 'busy' });
  Object.assign(proto, { MAX_ROOMS: most });
  const matches = nk.matches.size;
  assert.equal(arrive(ann, sids[ann]!).arrival!.state, 'ready', 'and afterwards the page only has to ask again');
  assert.equal(nk.matches.size, matches + 1);
}

// ---- the switch goes off during a trip: a room that runs goes on, and no new one opens
{
  const [early, late] = [trip(2), trip(2)];
  const { matchId } = ok<{ arrival: Arrival }>(arrive(early.crew[0]!, early.sids[early.crew[0]!]!)).arrival;
  pg.run("DELETE FROM game.server_flags WHERE key = 'party_racer'");
  forgetSwitches();
  assert.equal(arrive(early.crew[1]!, early.sids[early.crew[1]!]!).arrival!.matchId, matchId);
  assert.equal(arrive(late.crew[0]!, late.sids[late.crew[0]!]!).arrival!.state, 'solo');
}

console.log('racer party on Postgres ok');
