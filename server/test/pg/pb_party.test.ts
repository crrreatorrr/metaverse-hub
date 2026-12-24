// Friends of a party travel into one world of The People's Bitcoin: the RPCs of the trip on Postgres, with the real
// worlds (docs/contracts/social-travel.md §5.6, §5.7, §7.6, §10). The rules of a trip in general are in
// party_rpc.test.ts. Which world it is, and what a restart does to it, is in server/test/games/pb_party.test.ts.
import assert from 'node:assert/strict';
import { createSocial, HubSdkError, runPartyArrival } from '../../../packages/hub-sdk/src/index';
import { plain, presence } from '../unit/harness';
import { freshPg, keepOpen, openGameSession } from './rig';
import { friendCalls, makeFriends, makeParty, newMinute, ok, page, person, plaza, sentTo, socialOn, type PartyView } from './social_kit';

const GAME = 'peoples-bitcoin';
const FLAG = 'party_peoples_bitcoin';
const OP = { hello: 1, kick: 107 };
const pg = freshPg('pb_party');
socialOn(pg);
const kept = keepOpen(pg);
const { nk } = pg.mod;
const { constants } = pg.mod.global.PbSim as { constants(): { PROTOCOL_VERSION: number; SIM_VERSION: string } };
const VERSIONS = { proto: String(constants().PROTOCOL_VERSION), sim: constants().SIM_VERSION };

type Refused = { error?: string; [more: string]: unknown };
interface Arrival { state: string; room: string; matchId?: string; code?: string; leaderId: string; retryMs?: number; seats: { userId: string }[] }
interface World { world: number; matchId: string; players: number }

let made = 0;
/** They have all said that they are 18 or older, unless a case is about that. */
const people = (n: number, adult = true): string[] => Array.from({ length: n }, () => {
  const id = person(pg, `pb_${(made += 1)}`);
  if (adult) ok(plaza(pg, id, 'account.mature_set', { ok: true }));
  return id;
});
const party = (me: string): PartyView | null => { newMinute(pg); return ok<{ party: PartyView | null }>(plaza(pg, me, 'party.get')).party; };
const travel = (me: string, body: Record<string, unknown> = {}) => plaza<Refused & { party: PartyView }>(pg, me, 'party.travel', { game: GAME, ...body });
const seats = (view: PartyView | null): Record<string, string> => Object.fromEntries((view?.travel?.seats ?? []).map((seat) => [seat.userId, seat.state + (seat.code ? `:${seat.code}` : '')]));
const same = (value: string, ids: string[]) => Object.fromEntries(ids.map((id) => [id, value]));
const refusedBy = (answer: Refused) => { const { message: _message, ...rest } = plain(answer) as Refused; return rest; };
const enter = (me: string, id: string, body: Record<string, unknown> = {}) => plaza<Refused & { sessionId: string }>(pg, me, 'portal.enter', { game: GAME, travel: id, ...body });
const arrive = (me: string, sid: string, versions: Record<string, string> = VERSIONS) => { newMinute(pg); return page<Refused & { arrival: Arrival | null }>(pg, me, GAME, sid, 'party.arrival', { versions }); };
const arrived = (me: string, sid: string, travelId: string, body: Record<string, unknown> = { ok: true }) => ok(page(pg, me, GAME, sid, 'party.arrived', { travelId, ...body }));
const forgetSwitches = () => { for (const key of [...nk.localcache.keys()]) if (key.startsWith('flag:')) nk.localcache.delete(key); };
/** The owner's line from docs/social.md. */
const switchOn = () => {
  kept.run(`INSERT INTO game.server_flags (key, state) VALUES ('${FLAG}', 'on') ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now()`);
  forgetSwitches();
};
const switchOff = () => { kept.run(`DELETE FROM game.server_flags WHERE key = '${FLAG}'`); forgetSwitches(); };
const drain = (rpc: string, body = {}) => assert.equal(pg.mod.call<{ ok?: boolean }>(rpc, { userId: undefined, vars: null }, body).ok, true);
const deploy = () => drain('maint.begin', { reason: 'deploy test', deadline: Math.floor(Date.now() / 1000) + 120 });

/** The world list, as somebody without a party gets it. */
const [eve] = people(1) as [string];
const evesPage = openGameSession(pg, eve, GAME);
const worlds = () => page<{ worlds: World[] }>(pg, eve, GAME, evesPage, 'pb.worlds').worlds;
const numberOf = (matchId: string) => worlds().find((world) => world.matchId === matchId)?.world;
/** The match a trip leads to, or "none". */
const matchOf = (tripId: string) => kept.run("SELECT COALESCE(match_id, 'none') AS match FROM game.party_travel WHERE travel_id = $1::uuid", [tripId])[0]!.match!;
const end = (matchId: string) => { pg.mod.driver(matchId).match.ended = true; };
const fill = (matchId: string, players: number) => {
  const { presences } = pg.mod.driver(matchId).match;
  presences.clear();
  for (let n = 0; n < players; n += 1) presences.set(`filler ${n}`, presence(`filler ${n}`));
};
const socket = (who: string, tab = 'a') => presence(who, `name ${who.slice(-3)}`, `${who.slice(-5)}-${tab}`);
const come = (matchId: string, who: string, sid: string, tab = 'a') => plain(pg.mod.driver(matchId).join([socket(who, tab)], { userId: who, vars: { scope: 'game', game: GAME, sid } })[0]!) as { accept: boolean; rejectMessage?: string };
const hello = (matchId: string, ...who: string[]) => {
  const m = pg.mod.driver(matchId);
  m.loop(who.map((one) => ({ sender: socket(one), opCode: OP.hello, data: { proto: Number(VERSIONS.proto), sim: VERSIONS.sim } })));
  m.ticks(3);
};
const kicks = (matchId: string) => pg.mod.driver(matchId).dispatcher.sent<{ reason: string }>(OP.kick).map(({ body }) => body.reason);

/** The page as the SDK runs it. `tried`: the matches it was sent to. */
async function sdkPage(who: string, sid: string, join: () => Promise<void> = () => Promise.resolve()) {
  newMinute(pg);
  const social = createSocial({
    rpc: async <T>(rpc: string, body: object): Promise<T> => {
      const answer = page<Refused>(pg, who, GAME, sid, rpc, body as Record<string, unknown>);
      if (answer.error) throw new HubSdkError(answer.error, 'refused');
      return answer as T;
    },
  });
  const tried: string[] = [];
  const result = await runPartyArrival(social, { versions: VERSIONS, join: ({ matchId }) => { tried.push(matchId); return join(); } });
  return { result, tried };
}

/** A party of this many, and those named who have left the plaza for the world. */
function trip(size: number, leaving = size) {
  const crew = people(size);
  makeParty(pg, crew);
  const id = ok<{ party: PartyView }>(travel(crew[0]!)).party.travel!.travelId;
  const sids: Record<string, string> = {};
  const go = (who: string, body = {}) => (sids[who] = ok<{ sessionId: string }>(enter(who, id, body)).sessionId);
  crew.slice(0, leaving).forEach((who) => go(who));
  const ready = (who: string) => ok<{ arrival: Arrival }>(arrive(who, sids[who]!)).arrival;
  /** What a page does: it asks, joins and reports. */
  const visit = (who: string) => {
    const { state, matchId } = ready(who);
    assert.equal(state, 'ready');
    assert.deepEqual(come(matchId!, who, sids[who]!), { accept: true });
    arrived(who, sids[who]!, id);
    return matchId!;
  };
  return { crew, id, sids, go, ready, visit };
}

// ---- the switch has no row, and that is off: the game opens for everyone, and nobody was promised one world
{
  assert.deepEqual(kept.run(`SELECT 1 AS x FROM game.server_flags WHERE key = '${FLAG}'`), []);
  const { crew: [ann], id, sids } = trip(3);
  assert.deepEqual([party(ann!)!.travel!.room, party(ann!)!.travel!.travelId], ['none', id], 'as before this room existed');
  const before = nk.matches.size;
  assert.equal(arrive(ann!, sids[ann!]!).arrival!.state, 'solo');
  assert.equal(nk.matches.size, before);
  switchOn();
}

// ---- six friends, one world: the lowest number with places for all of them. It is one of the worlds of the list
{
  worlds().forEach((world, n) => fill(world.matchId, n === 0 ? 85 : 0));
  const { crew, id, ready, visit } = trip(6);
  const [ann, ben] = crew as [string, string];
  const before = nk.matches.size;
  assert.deepEqual([party(ann)!.travel!.room, matchOf(id)], ['world', 'none'], 'nothing is chosen before the first page asks');
  const places = crew.map(ready);
  const matchId = places[0]!.matchId!;
  assert.deepEqual(places.map((place) => [place.state, place.matchId, place.room, place.leaderId, place.seats.length]), places.map(() => ['ready', matchId, 'world', ann, 6]));
  assert.deepEqual([numberOf(matchId), nk.matches.size], [2, before], 'the second one, and none was made for them');
  for (const who of crew) assert.equal(visit(who), matchId);
  hello(matchId, ...crew);
  assert.deepEqual([kicks(matchId), seats(party(ben))], [[], same('joined', crew)]);

  // It is a world like any other. Somebody who is not with them comes from the list.
  assert.deepEqual(come(matchId, eve, evesPage), { accept: true });
  // A reload brings a page to the same one.
  assert.equal(ready(ben).matchId, matchId);
  fill(worlds()[0]!.matchId, 0);
  assert.equal(ready(ben).matchId, matchId, 'also when a lower number has places again');
  end(matchId);
}

// ---- one who travels alone, and a trip with a wrong wish
{
  const { crew: [ann], ready } = trip(1);
  assert.equal(numberOf(ready(ann!).matchId!), 1);
  assert.equal(travel(ann!, { options: { world: 2 } }).error, 'bad_options');
}

// ---- 18 and over (§10). The member who has not said so is asked, and nothing opens before the yes
{
  const [ann, ben] = [...people(1), ...people(1, false)] as [string, string];
  makeParty(pg, [ann, ben]);
  makeFriends(pg, ann, ben);
  const id = ok<{ party: PartyView }>(travel(ann)).party.travel!.travelId;
  const sid = ok<{ sessionId: string }>(enter(ann, id)).sessionId;
  assert.deepEqual(refusedBy(enter(ben, id)), { error: 'mature_required' });
  assert.deepEqual(refusedBy(enter(ben, id, { confirm: true })), { error: 'mature_required' });
  assert.deepEqual(seats(party(ann)), { [ann]: 'entered', [ben]: 'held' }, 'the others do not see the question');
  assert.deepEqual(kept.run('SELECT 1 AS x FROM game.game_session WHERE user_id = $1::uuid', [ben]), []);

  // Where Ann is. Ben learns that it is a game, and which one only after his yes. In the party and among friends.
  assert.equal(arrive(ann, sid).arrival!.state, 'ready');
  ok(page(pg, ann, GAME, sid, 'social.beat'));
  const seen = () => {
    const { where, game } = party(ben)!.members.find((one) => one.userId === ann)!;
    const { place } = ok<{ friends: { userId: string; place?: { where: string; game?: string } }[] }>(plaza(pg, ben, 'friends.list', { state: 0 })).friends.find((one) => one.userId === ann)!;
    return [where, game, place?.where, place?.game];
  };
  assert.deepEqual(seen(), ['game', undefined, 'game', undefined]);
  ok(plaza(pg, ben, 'account.mature_set', { ok: true }));
  assert.deepEqual(seen(), ['game', GAME, 'game', GAME]);
  const bens = ok<{ sessionId: string }>(enter(ben, id)).sessionId;
  assert.equal(arrive(ben, bens).arrival!.matchId, matchOf(id));

  // A no leaves the seat, and the others see only that.
  const [cat, dan] = [...people(1), ...people(1, false)] as [string, string];
  makeParty(pg, [cat, dan]);
  const other = ok<{ party: PartyView }>(travel(cat)).party.travel!.travelId;
  ok(plaza(pg, dan, 'party.stay', { travelId: other }));
  assert.deepEqual(seats(party(cat)), { [cat]: 'held', [dan]: 'declined' });
}

// ---- a page with another version hears so before it joins, and no world is chosen for it
{
  const { crew, id, sids } = trip(2);
  const [ann, ben] = crew as [string, string];
  for (const versions of [{}, { sim: VERSIONS.sim }, { ...VERSIONS, sim: 'other' }, { ...VERSIONS, proto: '0' }]) {
    assert.deepEqual(refusedBy(arrive(ann, sids[ann]!, versions as Record<string, string>)), { error: 'version_mismatch', want: VERSIONS });
  }
  assert.deepEqual([seats(party(ben))[ann], matchOf(id)], ['entered:version_mismatch', 'none']);
  assert.equal(arrive(ann, sids[ann]!).arrival!.state, 'ready', 'loaded again');
}

// ---- the ignore list of the game becomes blocks of the hub, as with pb.worlds. The page of a trip skips that call
{
  const [stranger, second] = people(2) as [string, string];
  const { crew, sids, ready } = trip(3);
  const [ann, ben, cat] = crew as [string, string, string];
  const blocks = (me: string) => kept.run('SELECT destination_id::text AS id FROM user_edge WHERE source_id = $1::uuid AND state = 3', [me]).map((one) => one.id);
  const ignore = (me: string, ...ids: string[]) => nk.storage.set(`pb_character/main/${me}`, { value: { save: { player: { social: { ignores: ids.map((id) => ({ id, name: 'x' })) } } } }, version: 'v', permissionRead: 0, permissionWrite: 0 });
  // Ann also ignores a friend of the party. A block would put one of them out of it.
  ignore(ann, stranger, ben);
  ignore(ben, stranger);
  ignore(cat, stranger);
  assert.deepEqual(blocks(ann), []);
  assert.deepEqual(refusedBy(arrive(ann, sids[ann]!, {})), { error: 'version_mismatch', want: VERSIONS });
  assert.deepEqual(blocks(ann), [], 'this page does not join');
  sentTo(pg, stranger);
  ready(ann);
  assert.deepEqual([blocks(ann), blocks(ben), blocks(cat)], [[stranger], [], []], 'each for themselves');
  assert.deepEqual([party(ann)!.members.length, sentTo(pg, stranger)], [3, []]);
  // Once only: what the player undoes in the plaza stays undone.
  ok(plaza(pg, ann, 'friends.unblock', { userId: stranger }));
  ready(ann);
  assert.deepEqual(blocks(ann), []);

  // A world still has Ben's character, with a list that is newer than the saved one. His next visit copies.
  nk.storage.set(`pb_online/status/${ben}`, { value: { world: 1, matchId: 'x', at: Date.now(), pf: 'on' }, version: 'v', permissionRead: 0, permissionWrite: 0 });
  assert.equal(ready(ben).state, 'ready');
  assert.deepEqual(blocks(ben), []);
  nk.storage.delete(`pb_online/status/${ben}`);
  ready(ben);
  assert.deepEqual(blocks(ben), [stranger]);

  // When the copy fails, the player still arrives.
  ignore(cat, second);
  const real = friendCalls(pg).friendsBlock;
  friendCalls(pg).friendsBlock = () => { throw new Error('away'); };
  assert.equal(ready(cat).state, 'ready');
  friendCalls(pg).friendsBlock = real;
  assert.deepEqual(blocks(cat), []);
  ready(cat);
  assert.deepEqual(blocks(cat), [second]);
}

// ---- 20 and 23. kicked, blocked or gone from the party: nobody is put out of a public world, and none is told of them
for (const how of ['is kicked', 'is blocked', 'leaves the party', 'blocks the leader'] as const) {
  const { crew, id, sids, ready, visit } = trip(3, 2);
  const [ann, ben, cat] = crew as [string, string, string];
  const matchId = visit(ann);
  visit(ben);
  hello(matchId, ann, ben);
  const out = (who: string) => {
    if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: who }));
    else if (how === 'is blocked') ok(plaza(pg, ann, 'friends.block', { userId: who }));
    else if (how === 'blocks the leader') ok(plaza(pg, who, 'friends.block', { userId: ann }));
    else ok(plaza(pg, who, 'party.leave'));
  };
  const signals = nk.signals.length;
  for (const who of [ben, cat]) out(who);
  const m = pg.mod.driver(matchId);
  m.ticks(10);
  assert.deepEqual([nk.signals.slice(signals).filter((one) => String(one.data).startsWith('drop:')), kicks(matchId), m.match.presences.size >= 2], [[], [], true], how);
  // Nothing is left to tell the world later.
  assert.deepEqual(kept.run('SELECT 1 AS x FROM game.party_seat WHERE travel_id = $1::uuid AND drop_due', [id]), []);
  // The trip leads neither of them there any more. The list of the worlds does, as it does everybody.
  for (const who of [ben, cat]) assert.equal(enter(who, id, { confirm: true }).error, 'not_on_travel', how);
  assert.deepEqual(come(matchId, cat, openGameSession(pg, cat, GAME)), { accept: true });
  // The one who is left travels on alone.
  assert.equal(party(ann)!.travel!.travelId, id);

  // Ben's page loads again, with the session it had. It shows the list of the worlds, and joins none by itself.
  const over = { result: { result: 'failed', code: 'removed' }, tried: [] };
  assert.deepEqual(await sdkPage(ben, sids[ben]!), over, how);
  assert.equal(ready(ann).matchId, matchId, how);
  // After a restart he neither finds the next match of that world nor makes it. Ann does.
  end(matchId);
  const matches = nk.matches.size;
  assert.deepEqual([await sdkPage(ben, sids[ben]!), matchOf(id), nk.matches.size], [over, matchId, matches], how);
  const next = ready(ann).matchId!;
  assert.notEqual(next, matchId, how);
  assert.deepEqual([await sdkPage(ben, sids[ben]!), await sdkPage(ann, sids[ann]!)], [over, { result: { result: 'joined' }, tried: [next] }], how);
}

// ---- 21 and 22. nobody waits for a friend who stays, and one who comes late goes to the same world
{
  const { crew, id, go, visit } = trip(4, 1);
  const [ann, ben, cat, dan] = crew as [string, string, string, string];
  const matchId = visit(ann);
  ok(plaza(pg, ben, 'party.stay', { travelId: id }));
  go(cat);
  assert.equal(visit(cat), matchId);
  assert.deepEqual(seats(party(ann)), { [ann]: 'joined', [ben]: 'declined', [cat]: 'joined', [dan]: 'held' });
  // The world has filled up meanwhile. It has places up to 100, and the trip does not change its goal.
  const m = pg.mod.driver(matchId);
  for (let n = m.match.presences.size; n < 99; n += 1) m.match.presences.set(`filler ${n}`, presence(`filler ${n}`));
  go(dan);
  assert.equal(visit(dan), matchId);
  end(matchId);
}

// ---- the world is full, or the last world still has the character: the seat fails with the word of the world
for (const says of ['world_full', 'already_online'] as const) {
  const { crew, id, sids } = trip(2);
  const [ann, ben] = crew as [string, string];
  const refuses = () => Promise.reject(new HubSdkError(`match_rejected:${says}`, 'refused'));
  assert.deepEqual(await sdkPage(ben, sids[ben]!, refuses), { result: { result: 'failed', code: says }, tried: [matchOf(id)] });
  assert.deepEqual(seats(party(ann)), { [ann]: 'entered', [ben]: `failed:${says}` });
  assert.equal(party(ann)!.members.length, 2, 'the place in the party stays');
}

// ---- every world is full: no trip starts, and one that has started waits for a place. The page hears why
{
  const { crew, sids } = trip(2);
  const [ann] = crew as [string];
  const [cat, dan] = people(2) as [string, string];
  makeParty(pg, [cat, dan]);
  const real = nk.matchGet as (id: string) => { size: number } | null;
  const env = pg.mod.ctx({ userId: ann }).env as Record<string, string>;
  env.PB_WORLDS = '50';
  const all = worlds();
  assert.equal(all.length, 50);
  nk.matchGet = (id: string) => { const match = real(id); return match ? { ...match, size: 89 } : null; };
  assert.deepEqual(refusedBy(travel(cat)), { error: 'game_unavailable', code: 'busy' });
  assert.equal(party(cat)!.travel, null);
  assert.deepEqual(refusedBy(arrive(ann, sids[ann]!)), { error: 'game_unavailable', code: 'busy' });
  assert.equal(travel(cat, { members: [] }).party.travel!.seats.length, 1, 'there is a place for one');
  nk.matchGet = real;
  assert.equal(arrive(ann, sids[ann]!).arrival!.state, 'ready');
  delete env.PB_WORLDS;
}

// ---- a restart: the world goes on in another match, and so does the trip, although people were in it
{
  const { crew, id, sids, go, ready, visit } = trip(4, 3);
  const [ann, ben, cat, dan] = crew as [string, string, string, string];
  const old = visit(ann);
  const world = numberOf(old);
  visit(ben);
  end(old);

  // The plaza looks first. The trip is still there, with everybody's place.
  assert.deepEqual(seats(party(dan)), { ...same('joined', [ann, ben]), [cat]: 'entered', [dan]: 'held' });
  const next = matchOf(id);
  assert.notEqual(next, old);
  assert.equal(numberOf(next), world);
  // On the way, in the world before, from the plaza: everybody meets in the same one again.
  assert.equal(visit(cat), next);
  assert.equal(ready(ann).matchId, next, 'a page that is loaded again');
  go(dan);
  assert.equal(visit(dan), next);

  // The next restart, with nobody in the plaza, is a page's to find out. And the time to set out has passed.
  kept.run("UPDATE game.party_travel SET enter_by = now() - interval '1 second' WHERE travel_id = $1::uuid", [id]);
  end(next);
  const third = ready(ben).matchId!;
  assert.deepEqual([numberOf(third), matchOf(id)], [world, third]);
  // "Rejoin": whoever has been there finds the way back.
  assert.equal(refusedBy(enter(ann, id)).error, 'already_travelling');
  go(ann, { confirm: true });
  assert.equal(ready(ann).matchId, third);

  // The list was asked first and has the new match already.
  end(third);
  const listed = worlds()[world! - 1]!.matchId;
  assert.equal(ready(ben).matchId, listed);

  // The trip is over for the party, and goes on for those who are on it, as with a room that runs.
  ok(plaza(pg, ann, 'party.travel', { cancel: true }));
  end(listed);
  const last = ready(cat).matchId!;
  assert.deepEqual([numberOf(last), matchOf(id)], [world, last]);
  void sids;
}

// ---- the trip is over, and its world runs on until the next restart. The plaza does not go on with it
for (const how of ['by time', 'by the leader'] as const) {
  const { crew, id, visit, ready } = trip(3);
  const [ann, ben, cat] = crew as [string, string, string];
  const matchId = visit(ann);
  visit(ben);
  hello(matchId, ann, ben);
  // Everybody is back in the plaza. Cat's page has not said yet that she is there.
  for (const who of [ann, ben]) pg.mod.driver(matchId).leave([socket(who)]);
  assert.deepEqual(seats(party(ben)), { ...same('joined', [ann, ben]), [cat]: 'entered' }, 'the way back, while the trip is open');
  if (how === 'by time') kept.run("UPDATE game.party_travel SET enter_by = now() - interval '1 second' WHERE travel_id = $1::uuid", [id]);
  else assert.equal(ok<{ party: PartyView }>(plaza(pg, ann, 'party.travel', { cancel: true })).party.travel, null, 'the first press is enough');
  for (const who of crew) assert.equal(party(who)!.travel, null, how);
  assert.equal(numberOf(matchId), 1, 'the world runs');
  // A page that is on its way still arrives.
  assert.equal(visit(cat), matchId);
  assert.equal(party(ann)!.travel, null, how);
  // After a restart a page with a seat goes on in the world's next match. The plaza leads nobody there with this trip.
  end(matchId);
  const next = ready(cat).matchId!;
  assert.equal(numberOf(next), 1);
  end(next);
  assert.equal(enter(ann, id, { confirm: true }).error, 'travel_closed');
  // And the leader sets out again.
  assert.notEqual(ok<{ party: PartyView }>(travel(ann)).party.travel!.travelId, id);
}

// ---- a deploy: no trip starts, none gets a world, and one whose world is gone waits for the end of it
{
  const [there, late] = [trip(2), trip(1)];
  const [ann, ben] = there.crew as [string, string];
  const [cat] = late.crew as [string];
  const old = there.visit(ann);
  end(old);
  deploy();
  const matches = nk.matches.size;
  assert.equal(travel(cat).error, 'maintenance');
  assert.deepEqual(refusedBy(arrive(cat, late.sids[cat]!)), { error: 'game_unavailable', code: 'maintenance' });
  const wait = arrive(ben, there.sids[ben]!).arrival!;
  assert.deepEqual([wait.state, wait.retryMs, matchOf(there.id), nk.matches.size], ['wait', 2000, old, matches]);
  assert.equal(party(ann)!.travel!.travelId, there.id, 'the plaza keeps it as well');
  drain('maint.end');
  assert.equal(numberOf(there.ready(ben).matchId!), 1);
  assert.equal(late.ready(cat).state, 'ready', 'and afterwards the page only has to ask again');
}

// ---- no match can be made in this moment, or nobody can read the switch: the page asks again, and no seat is lost
{
  const { crew, sids, ready, visit } = trip(2);
  const [ann, ben] = crew as [string, string];
  const old = visit(ann);
  end(old);
  const real = nk.matchCreate;
  nk.matchCreate = () => { throw new Error('no match'); };
  assert.equal(arrive(ben, sids[ben]!).arrival!.state, 'wait');
  nk.matchCreate = real;
  const query = nk.sqlQuery as (sql: string, args: unknown[]) => unknown;
  nk.sqlQuery = (sql: string, args: unknown[]) => { if (args?.[0] === FLAG) throw new Error('away'); return query(sql, args); };
  forgetSwitches();
  assert.equal(arrive(ben, sids[ben]!).arrival!.state, 'wait');
  nk.sqlQuery = query;
  assert.notEqual(ready(ben).matchId, old);
  assert.deepEqual(seats(party(ann)), { [ann]: 'joined', [ben]: 'entered' });
}

// ---- the switch goes off during a trip: a world that runs is still the goal, and no other one is
{
  const [early, late, restarted] = [trip(2), trip(2), trip(2)];
  const matchId = early.ready(early.crew[0]!).matchId!;
  const gone = restarted.visit(restarted.crew[0]!);
  assert.equal(gone, matchId, 'the same world, as nobody else has come');
  switchOff();
  assert.equal(early.ready(early.crew[1]!).matchId, matchId);
  assert.equal(arrive(late.crew[0]!, late.sids[late.crew[0]!]!).arrival!.state, 'solo');
  end(matchId);
  const { state, code } = arrive(restarted.crew[1]!, restarted.sids[restarted.crew[1]!]!).arrival!;
  assert.deepEqual([state, code], ['ended', 'room_ended']);
}

void kept.close();
console.log('pb party on Postgres ok');
