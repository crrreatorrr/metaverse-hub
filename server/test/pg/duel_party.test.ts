// Two friends of a party travel into one Sproto Duel room: the RPCs of the trip on Postgres, with the real match
// (docs/contracts/social-travel.md §5.6, §5.7, §7), and what their duel counts for. The rules of a trip in general are
// in party_rpc.test.ts. What the room does by itself is in server/test/games/duel_party.test.ts.
import assert from 'node:assert/strict';
import { createSocial, HubSdkError, runPartyArrival } from '../../../packages/hub-sdk/src/index.ts';
import { plain, presence, type MatchDriver, type Presence } from '../unit/harness';
import { OP, input, piece, result, round, say } from '../games/sproto_arena_script';
import { nakama } from './identity_kit';
import { freshPg, keepOpen, setFlag } from './rig';
import { makeParty, newMinute, ok, page, person, plaza, socialOn, type PartyView } from './social_kit';

const GAME = 'sproto';
const V = '2';
const SIM = '74916ea3f019da06';
const SECOND = 30;
const fresh = freshPg('duel_party');
const pg = { ...fresh, run: keepOpen(fresh).run };
nakama(pg);
socialOn(pg);
const nk = pg.mod.nk;
// Nakama gives a boolean column as a boolean, psql as t or f.
nk.onSql('game.sproto_pvp_result', (args, sql) => pg.run(sql, args).map((row) => ({ ...row, paid: row.paid ? row.paid === 't' : null })));

type Refused = { error?: string; [more: string]: unknown };
interface Arrival { state: string; room: string; matchId?: string; code?: string; leaderId: string; seats: { userId: string }[] }
interface Duel { phase: string; players: string[]; hostSeat: number }

let made = 0;
const people = (n: number): string[] => Array.from({ length: n }, () => person(pg, `duel_${(made += 1)}`));
const party = (me: string): PartyView | null => { newMinute(pg); return ok<{ party: PartyView | null }>(plaza(pg, me, 'party.get')).party; };
const travel = (me: string, body: Record<string, unknown> = {}) => plaza<Refused & { party: PartyView }>(pg, me, 'party.travel', { game: GAME, ...body });
const seats = (view: PartyView | null): Record<string, string> => Object.fromEntries((view?.travel?.seats ?? []).map((seat) => [seat.userId, seat.state + (seat.code ? `:${seat.code}` : '')]));
const refusedBy = (answer: Refused) => { const { message: _message, ...rest } = plain(answer) as Refused; return rest; };
const enter = (me: string, id: string, body: Record<string, unknown> = {}) => plaza<Refused & { sessionId: string }>(pg, me, 'portal.enter', { game: GAME, travel: id, ...body });
const arrive = (me: string, sid: string, versions: Record<string, string> = { v: V }) => page<Refused & { arrival: Arrival | null }>(pg, me, GAME, sid, 'party.arrival', { versions });
const arrived = (me: string, sid: string, travelId: string) => ok(page(pg, me, GAME, sid, 'party.arrived', { travelId, ok: true }));
const forgetSwitches = () => { for (const key of [...nk.localcache.keys()]) if (key.startsWith('flag:')) nk.localcache.delete(key); };
/** The owner's line from docs/social.md. */
const switchOn = () => {
  pg.run("INSERT INTO game.server_flags (key, state) VALUES ('party_duel', 'on') ON CONFLICT (key) DO UPDATE SET state = 'on', updated_at = now()");
  forgetSwitches();
};
const vars = (me: string, sid = '') => ({ userId: me, vars: { scope: 'game', game: GAME, sid } });
const socket = (me: string, name = 'a') => presence(me, `name ${me.slice(-3)}`, `${me.slice(-5)}-${name}`);
const hello = (one: Presence) => say(one, OP.HELLO, { v: V, staff: 'duel_staff_sproto', sim: SIM });

/** Two friends who have both left the plaza. */
function trip(two = people(2)): { ann: string; ben: string; id: string; sids: Record<string, string> } {
  // Ann leads. Ben's id sorts first, as in the list of who travels.
  const [ben, ann] = [...two].sort() as [string, string];
  if (!party(ann)) makeParty(pg, [ann, ben]);
  const id = ok<{ party: PartyView }>(travel(ann)).party.travel!.travelId;
  const sids = Object.fromEntries([ann, ben].map((who) => [who, ok<{ sessionId: string }>(enter(who, id, { confirm: true })).sessionId]));
  return { ann, ben, id, sids };
}
/** The room of that trip, with its pages in it. */
function inRoom(who: ('ann' | 'ben')[], t = trip()) {
  const { matchId } = ok<{ arrival: Arrival }>(arrive(t.ben, t.sids[t.ben]!)).arrival;
  const m = pg.mod.driver(matchId!);
  const come = (me: string, name = 'a') => {
    const one = socket(me, name);
    return { one, answer: plain(m.join([one], vars(me, t.sids[me]))[0]!) };
  };
  const there: Record<string, Presence> = {};
  for (const name of who) {
    const { one, answer } = come(t[name]);
    assert.deepEqual(answer, { accept: true });
    arrived(t[name], t.sids[t[name]]!, t.id);
    there[name] = one;
  }
  const state = () => m.state as Duel;
  const cancelled = () => m.dispatcher.sent<{ reason: string }>(OP.CANCEL).map(({ body, to }) => [body.reason, ...(to ?? []).map((p) => p.userId)]);
  return { ...t, matchId: matchId!, m, come, there, state, cancelled };
}

// ---- the switch has no row, and that is off: the game opens for everyone, and no room is promised
{
  assert.deepEqual(pg.run("SELECT 1 AS x FROM game.server_flags WHERE key = 'party_duel'"), []);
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

// ---- both arrive in one room, and nobody else
{
  const { ann, ben, id, sids } = trip();
  // The page speaks another version than the server. It hears so before it joins, and there is no room for it yet.
  const matches = nk.matches.size;
  for (const versions of [{}, { v: '1' }]) assert.deepEqual(refusedBy(arrive(ann, sids[ann]!, versions as Record<string, string>)), { error: 'version_mismatch', want: { v: V } });
  assert.deepEqual([seats(party(ben))[ann], nk.matches.size], ['entered:version_mismatch', matches]);

  const places = [ben, ann, ben].map((who) => ok<{ arrival: Arrival }>(arrive(who, sids[who]!)).arrival);
  const matchId = places[0]!.matchId!;
  assert.deepEqual(places.map((place) => [place.state, place.matchId, place.room, place.leaderId]), places.map(() => ['ready', matchId, 'private', ann]));
  assert.equal(nk.matches.size, matches + 1, 'one room for both, also after a reload');
  const m = pg.mod.driver(matchId);
  assert.deepEqual(plain((m.state as Duel).players), [ann, ben], 'the leader has the first seat');

  const [cat] = people(1) as [string];
  assert.deepEqual(plain(m.join([socket(cat)], vars(cat))), [{ accept: false, rejectMessage: 'match_full' }]);
  for (const who of [ann, ben]) {
    assert.deepEqual(plain(m.join([socket(who)], vars(who, sids[who]))), [{ accept: true }]);
    arrived(who, sids[who]!, id);
  }
  assert.deepEqual(seats(party(ann)), { [ann]: 'joined', [ben]: 'joined' });
  m.loop([ann, ben].map((who) => hello(socket(who))));
  const name = (who: string) => pg.run('SELECT username FROM users WHERE id = $1::uuid', [who])[0]!.username;
  assert.deepEqual(m.dispatcher.sent<{ seat: number; names: string[] }>(OP.START).map(({ body, to }) => [body.seat, to![0]!.userId, ...body.names]), [[0, ann, name(ann), name(ben)], [1, ben, name(ann), name(ben)]]);

  // The duel is over, so the trip is. A rematch is a match of its own, outside the trip.
  m.loop([say(socket(ben), OP.FORFEIT, {})]);
  for (const who of [ann, ben]) m.loop([say(socket(who), OP.REMATCH, { yes: true })]);
  assert.equal(nk.matches.size, matches + 2);
  m.ticks(3 * SECOND);
  const after = arrive(ann, sids[ann]!).arrival!;
  assert.deepEqual([after.state, after.code], ['ended', 'room_ended']);
}

// ---- what their duel counts for: what one from a room with a code counts for, inside the same limits of a day
{
  setFlag(pg, 'check_duel', 'on');
  setFlag(pg, 'check_pays', 'on');
  const two = people(2);
  const says = (n: number) => result(0, [2, 0], n);
  /** Seat 0 wins a match that both are in. With `differ` the pages do not agree about it. */
  const win = (m: MatchDriver, bySeat: Presence[], differ = false) => {
    m.loop(bySeat.map(hello));
    const host = (m.state as Duel).hostSeat;
    for (let t = 1; t <= 500; t += 1) {
      const sent = [say(bySeat[1 - host]!, OP.INPUT, input(t)), say(bySeat[host]!, OP.SNAPSHOT, { t })];
      if (t % 30 === 0) sent.push(say(bySeat[host]!, OP.PIECE, piece(t / 30 - 1)));
      if (t % 250 === 0) sent.push(say(bySeat[host]!, OP.ROUND, round(t / 250, 0, [t / 250, 0])));
      m.loop(sent);
    }
    m.loop([say(bySeat[0]!, OP.RESULT, says(2)), say(bySeat[1]!, OP.RESULT, differ ? result(0, [2, 1], 3) : says(2))]);
    const [outcome] = m.dispatcher.sent<{ status: string; checking?: boolean }>(OP.OUTCOME);
    m.loop([say(bySeat[0]!, OP.REMATCH, { yes: false })]);
    m.ticks(3 * SECOND);
    return outcome!.body;
  };
  const byParty = (differ = false) => {
    const room = inRoom(['ann', 'ben'], trip(two));
    return { id: room.matchId, winner: room.ann, outcome: win(room.m, [room.there.ann!, room.there.ben!], differ) };
  };
  const byCode = (winner: string, loser: string) => {
    const { matchId } = pg.mod.call<{ matchId: string }>('sproto.room_create', vars(winner), { v: V });
    const m = pg.mod.driver(matchId);
    for (const who of [winner, loser]) assert.deepEqual(plain(m.join([socket(who)], vars(who))), [{ accept: true }]);
    return { id: matchId, winner, outcome: win(m, [socket(winner), socket(loser)]) };
  };
  const row = (id: string) => pg.run(`SELECT r.status, r.paid, c.state, c.said->>'status' AS said FROM game.result_check c LEFT JOIN game.sproto_pvp_result r USING (match_id) WHERE c.match_id = $1`, [id])[0];
  const wins = (who: string) => Number(pg.run("SELECT value::int AS n FROM game.ranked_score WHERE user_id = $1::uuid AND board_id = 'sproto_wins' AND variant = ''", [who])[0]?.n ?? 0);
  const title = (who: string) => pg.run("SELECT trust FROM game.item_ledger WHERE user_id = $1::uuid AND item_id = 'duel_spellbreaker_title'", [who]).map((one) => one.trust);
  const confirm = () => {
    const rows = pg.mod.call<{ rows: { id: string; lease: string }[] }>('check.claim', {}, { worker: 'w', limit: 5 }).rows;
    for (const { id, lease } of rows) assert.equal(pg.mod.call('check.done', {}, { id, lease, outcome: 'passed', winnerSeat: 0, ticks: 1000, reason: '' }).ok, true);
    return rows.length;
  };

  const first = byParty();
  const [ben, ann] = [...two].sort() as [string, string];
  const verified = { status: 'verified', paid: 't', state: 'waiting', said: 'verified' };
  assert.deepEqual([first.winner, first.outcome.status, row(first.id), wins(ann), title(ann)], [ann, 'verified', verified, 1, []]);
  const coded = byCode(ann, ben);
  assert.deepEqual([coded.outcome, row(coded.id), wins(ann)], [first.outcome, verified, 2], 'the same');
  assert.equal(confirm(), 2);
  assert.deepEqual([row(first.id)!.state, title(ann), title(ben)], ['passed', ['verified'], []], 'a replay gives the title');

  // A disputed one waits for the check, and counts when a replay confirms it.
  const differ = byParty(true);
  assert.deepEqual([differ.outcome.status, differ.outcome.checking, row(differ.id), wins(ann)], ['disputed', true, { status: null, paid: null, state: 'waiting', said: 'disputed' }, 2]);
  assert.equal(confirm(), 1);
  assert.deepEqual([row(differ.id)!.status, wins(ann)], ['checked', 3]);

  // Five wins a day against the same player, however the two met.
  byCode(ann, ben);
  byParty();
  assert.equal(wins(ann), 5);
  for (const more of [byParty(), byCode(ann, ben)]) assert.deepEqual([row(more.id)!.status, row(more.id)!.paid], ['verified', 'f']);
  assert.deepEqual([wins(ann), wins(ben)], [5, 0]);
  // Nothing about Tickets. A party's room has no wager, and this game has none at all.
  assert.deepEqual(pg.run('SELECT 1 AS x FROM game.ticket_ledger WHERE user_id = ANY (string_to_array($1, \',\')::uuid[])', [two.join()]), []);
  assert.deepEqual(pg.run('SELECT 1 AS x FROM game.sproto_wager'), []);
}

// ---- the friend stays in the plaza, or is kicked before they arrive: the one who waits hears it at once
for (const how of ['stays', 'is kicked', 'leaves the party'] as const) {
  const room = inRoom(['ann']);
  const { ann, ben, id, sids } = room;
  if (how === 'stays') ok(plaza(pg, ben, 'party.stay', { travelId: id }));
  else if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: ben }));
  else ok(plaza(pg, ben, 'party.leave'));
  assert.deepEqual(room.cancelled(), [['opponent_left', ann]], how);
  assert.deepEqual(room.come(ben).answer, { accept: false, rejectMessage: 'match_over' });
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

// ---- the first page has the room made and never gets into it. After the 120 s the match is over, and for two more
// seconds it can still be found: the friend's page is refused with match_over. Thrown as match_ended (§7.4), it leads
// the real runPartyArrival into a new room. Passed on as it is, it would cost the friend the seat.
for (const says of ['match_ended', 'match_over']) {
  const { ann, ben, id, sids } = trip();
  const old = pg.mod.driver(ok<{ arrival: Arrival }>(arrive(ann, sids[ann]!)).arrival.matchId!);
  old.ticks(121 * SECOND);
  assert.equal((old.state as Duel).phase, 'done');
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
    versions: { v: V },
    join: async ({ matchId }) => {
      tried.push(matchId);
      const [{ accept, rejectMessage }] = pg.mod.driver(matchId).join([socket(ben)], vars(ben, sids[ben])) as [{ accept: boolean; rejectMessage?: string }];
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
// they leave it, so nobody can end a duel from outside. No way leads back to the room.
for (const how of ['is kicked', 'is blocked', 'leaves the party'] as const) {
  const out = (room: ReturnType<typeof inRoom>) => {
    const { ann, ben } = room;
    if (how === 'is kicked') ok(plaza(pg, ann, 'party.set', { kick: ben }));
    else if (how === 'is blocked') ok(plaza(pg, ann, 'friends.block', { userId: ben }));
    else ok(plaza(pg, ben, 'party.leave'));
    assert.deepEqual(nk.signals.filter((one) => one.matchId === room.matchId).map((one) => one.data), [`drop:${ben}`]);
    assert.deepEqual(pg.run('SELECT drop_due::text AS due FROM game.party_seat WHERE travel_id = $1::uuid AND user_id = $2::uuid', [room.id, ben]), [{ due: 'false' }], 'the room has confirmed it');
  };
  const staying = inRoom(['ann', 'ben']);
  out(staying);
  staying.m.ticks(SECOND);
  assert.deepEqual([staying.state().phase, staying.cancelled()], ['joining', []], how);
  staying.m.loop([hello(staying.there.ann!), hello(staying.there.ben!)]);
  assert.equal(staying.state().phase, 'playing');
  assert.equal(enter(staying.ben, staying.id, { confirm: true }).error, 'not_on_travel');

  const running = inRoom(['ann', 'ben']);
  running.m.loop([hello(running.there.ann!), hello(running.there.ben!)]);
  out(running);
  running.m.ticks(SECOND);
  assert.deepEqual([running.state().phase, running.cancelled(), running.m.dispatcher.sent(OP.OUTCOME)], ['playing', [], []], 'a duel that runs goes on');

  const leaving = inRoom(['ann', 'ben']);
  out(leaving);
  leaving.m.leave([leaving.there.ben!]);
  assert.deepEqual(leaving.cancelled(), [['opponent_left', leaving.ann]]);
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
  pg.run("DELETE FROM game.server_flags WHERE key = 'party_duel'");
  forgetSwitches();
  assert.equal(arrive(early.ben, early.sids[early.ben]!).arrival!.matchId, matchId);
  assert.equal(arrive(late.ann, late.sids[late.ann]!).arrival!.state, 'solo');
}

console.log('duel party on Postgres ok');
process.exit(0);
