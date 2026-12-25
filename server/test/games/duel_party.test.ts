// The Sproto Duel room of a party's trip: the adapter in games/sproto_arena.ts, and Duel's version of tests 20 to 24
// of docs/contracts/social-travel.md §13. The trip itself, through the RPCs, is in server/test/pg/duel_party.test.ts.
// What every other online duel does is pinned in sproto_arena_pin.test.ts and sproto_arena_records.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';
import { FIRST_TICK, GAME as as, OP, P, begin, input, inputAt, open, result, round, sameDice, say, uid, type Room as Duel } from './sproto_arena_script';

/** Ann started the trip. Her id sorts after her friend's, as a roster lists them. */
const [BEN, ANN, CAT, DAN] = [1, 2, 3, 4];
const GAME = 'sproto';
const V = '2';
const SIM = '74916ea3f019da06';
const SECOND = 30;
const NOW = Date.UTC(2027, 0, 1);

interface Room { travelId: string; leaderId: string; roster: string[]; names: Record<string, string>; options: Record<string, string | number> }
interface Adapter {
  game: string; room: string; min: number; seats: number; flag: string;
  versions(): Record<string, string>;
  member(nk: unknown, logger: unknown, userId: string): string;
  check(ctx: unknown, logger: unknown, nk: unknown, options: Record<string, string | number>): string;
  open(ctx: unknown, logger: unknown, nk: unknown, room: Room): string;
  drop(nk: unknown, logger: unknown, matchId: string, userId: string): boolean;
}
interface State { players: string[]; phase: string; hostSeat: number; seed: number; party: object | null }

/** A server whose match state behaves as in Nakama: what is assigned into it is a copy. Every switch is on, the check's too. */
function server(): LoadedModule {
  const mod = loadModule({ clock: NOW, gojaState: true, transform: sameDice });
  mod.nk.onSql('game.server_flags', () => [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }]);
  mod.nk.onSql('game.sproto_pvp_result', () => [{ paid: true }]);
  mod.nk.onSql('game.win_record', () => [{ result: '{"recorded":true}' }]);
  mod.nk.onSql('game.check_add(', () => [{ result: 'stored' }]);
  for (const n of [ANN, BEN, CAT, DAN]) mod.nk.accounts.set(uid(n), { user: { userId: uid(n), username: `p${n}` }, email: `p${n}@example.test` });
  return mod;
}
let mod = server();
const adapterOf = () => (mod.global.PartyTravel as { adapterOf(game: string): Adapter | null }).adapterOf(GAME)!;
const state = (m: MatchDriver) => m.state as State;
const hello = (who: Presence, more: object = {}) => say(who, OP.HELLO, { v: V, staff: 'duel_staff_sproto', sim: SIM, ...more });
const who = (presences: Presence[] | null) => (plain(presences ?? []) as Presence[]).map((p) => p.sessionId);
const cancels = (m: MatchDriver) => m.dispatcher.sent<{ reason: string; seat?: number }>(OP.CANCEL).map(({ body, to }) => [body.reason, body.seat ?? null, ...who(to)]);
const starts = (m: MatchDriver) => m.dispatcher.sent<{ seat: number }>(OP.START).map(({ body, to }) => [body.seat, ...who(to)]);
const refused = (rejectMessage: string) => ({ accept: false, rejectMessage });
const kicks = (m: MatchDriver) => (plain(m.dispatcher.kicks) as Presence[][]).map(who);
const live = (n: number) => (mod.global.SprotoMm as { liveMatch(nk: unknown, userId: string): string }).liveMatch(mod.nk, uid(n));
const kept = () => plain((mod.global.SprotoRecord as { kept(): string[] }).kept());

const TRIP: Room = { travelId: uid(50), leaderId: uid(ANN), roster: [uid(BEN), uid(ANN)], names: { [uid(ANN)]: 'ann', [uid(BEN)]: 'ben' }, options: {} };
/** The room of Ann's trip. Nobody has arrived yet. */
function trip() {
  for (const n of [ANN, BEN]) (mod.global.SprotoMm as { clearLive(nk: unknown, userId: string, matchId: string): void }).clearLive(mod.nk, uid(n), '');
  const matchId = adapterOf().open(mod.ctx(as(BEN)), mod.logger, mod.nk, TRIP);
  const m = mod.driver(matchId);
  const come = (n: number, socket = 'a') => {
    const one = P(n, socket);
    assert.deepEqual(plain(m.join([one], as(n))), [{ accept: true }]);
    return one;
  };
  return { m, matchId, come, knock: (n: number) => plain(m.joinAttempt(P(n, 'x'), as(n))), drop: (n: number) => adapterOf().drop(mod.nk, mod.logger, matchId, uid(n)) };
}
/** The same with both in it. */
function both() {
  const room = trip();
  return { ...room, ann: room.come(ANN), ben: room.come(BEN) };
}

let failed = 0;
/** Each case for itself, so that one run names all that a change breaks. */
function test(name: string, run: () => void): void {
  mod = server();
  try {
    run();
  } catch (e) {
    failed += 1;
    console.error(`FAILED ${name}\n${e instanceof Error ? e.stack : String(e)}`);
  }
}

test('the adapter: its values and its refusals', () => {
  const adapter = adapterOf();
  assert.ok(adapter, 'Sproto Duel has a room for a party');
  assert.deepEqual([adapter.game, adapter.room, adapter.min, adapter.seats, adapter.flag], [GAME, 'private', 2, 2, 'party_duel']);
  assert.ok(adapter.seats <= (mod.global.GameRegistry as { get(id: string): { seats: number } }).get(GAME).seats);
  assert.deepEqual(plain(adapter.versions()), { v: V }, 'the same pin as in HELLO');
  assert.equal(adapter.member(mod.nk, mod.logger, uid(ANN)), '');

  const check = (options: Record<string, string | number> = {}) => adapter.check(mod.ctx({}), mod.logger, mod.nk, options);
  assert.equal(check(), '');
  for (const options of [{ staff: 'duel_staff_nobu' }, { wager: 1 }] as Record<string, string | number>[]) assert.equal(check(options), 'bad_options');
  mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  assert.equal(check(), 'maintenance');
  mod.call('maint.end', {}, {});
  assert.equal(check(), '');

  // Only a parsed {"ok":true} is a yes.
  const answers = (answer: () => string) => adapter.drop({ matchSignal: answer }, mod.logger, 'm', uid(BEN));
  assert.equal(answers(() => '{"ok":true}'), true);
  for (const no of [`drop:${uid(BEN)}`, '', '{}', '{"ok":1}', '{"ok":false}', '[{"ok":true}]', 'true', 'null']) assert.equal(answers(() => no), false, no);
  assert.equal(answers(() => { throw new Error('match not found'); }), false);
  // A duel that is no party's room echoes the signal back.
  assert.equal(adapter.drop(mod.nk, mod.logger, open(mod, ANN, BEN).m.match.matchId, uid(BEN)), false);
  const { m } = trip();
  for (const no of ['', 'drop', `admit:${uid(CAT)}`]) assert.equal(m.signal(no), '{"ok":false,"error":"unknown_signal"}');
});

test('20. the room has the parameters of the contract, and nothing but its id leads to it', () => {
  const real = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;
  const made: unknown[] = [];
  mod.nk.matchCreate = (module: string, params: Record<string, string>) => { made.push([module, plain(params)]); return real(module, params); };
  const { m, matchId } = trip();
  adapterOf().open(mod.ctx(as(BEN)), mod.logger, mod.nk, { ...TRIP, leaderId: uid(BEN) });
  const params = { names: JSON.stringify(TRIP.names), v: V, private: '1', code: '', joinS: '120' };
  assert.deepEqual(made, [
    ['sproto_arena', { ...params, players: JSON.stringify([uid(ANN), uid(BEN)]) }],
    ['sproto_arena', { ...params, players: JSON.stringify([uid(BEN), uid(ANN)]) }],
  ], 'whoever started the trip has the first seat');
  mod.nk.matchCreate = real;
  assert.equal(live(ANN) + live(BEN), '', 'who is not there yet is in no match');

  // Never open and without a code, with nobody, one or both in it, and also when one has left again.
  const closed = '{"game":"sproto","kind":"sproto_arena","v":"2","open":false,"code":""}';
  const come = (n: number, socket = 'a') => assert.deepEqual(plain(m.join([P(n, socket)], as(n))), [{ accept: true }]);
  for (const step of [() => undefined, () => come(ANN), () => come(BEN), () => m.leave([P(BEN)]), () => m.leave([P(ANN)])]) {
    step();
    m.ticks(1);
    assert.equal(m.match.label, closed);
    for (const code of ['', '      ', 'AAAAAA']) assert.throws(() => mod.call('sproto.room_join', as(CAT), { code, v: V }), /room_not_found/);
  }
  // Two others in the queue, or a traveller who is not there, get a match of their own.
  for (const [a, b] of [[CAT, DAN], [ANN, 5]] as const) {
    const quick = mod.matchmake([a, b].map((n) => ({ presence: P(n), properties: { game: GAME, v: V } })));
    assert.ok(quick && quick !== matchId);
    assert.equal(state(mod.driver(quick)).party, null);
  }
  // A room with a code of the same player is a room of its own.
  const own = mod.call<{ matchId: string; code: string }>('sproto.room_create', as(BEN), { v: V });
  assert.deepEqual([own.matchId !== matchId, state(mod.driver(own.matchId)).party, state(m).phase], [true, null, 'joining']);
  assert.deepEqual(plain(state(m).players), [uid(ANN), uid(BEN)]);

  mod.nk.matchCreate = () => { throw new Error('no match'); };
  assert.throws(() => trip(), /no match/, 'the hub hears it and lets the page try again');
});

test('20. nobody but the two travellers, at any time', () => {
  const outside = (room: ReturnType<typeof trip>, when: string) => {
    assert.deepEqual(room.knock(CAT), refused(state(room.m).phase === 'done' ? 'match_over' : 'match_full'), when);
    assert.deepEqual(plain(state(room.m).players), [uid(ANN), uid(BEN)], when);
  };
  const empty = trip();
  outside(empty, 'nobody is there');
  empty.m.ticks(16 * SECOND);
  outside(empty, 'and nobody comes');

  const room = both();
  outside(room, 'both are there');
  room.m.leave([room.ben]);
  outside(room, 'one of them is away');
  room.m.ticks(16 * SECOND);
  outside(room, 'for longer than a place in a room with a code is kept');
  // Messages from outside do nothing, not even the version that would end the room.
  room.m.loop([hello(room.ann), hello(P(CAT)), hello(P(CAT), { v: '1' }), say(P(CAT), OP.FORFEIT, {})]);
  assert.equal(state(room.m).phase, 'joining');
  const back = room.come(BEN, 'b');
  room.m.loop([hello(back)]);
  assert.equal(state(room.m).phase, 'playing');
  outside(room, 'in the duel');
  room.m.leave([back]);
  room.m.ticks(1);
  outside(room, 'in the duel, with one of them away');
  room.m.ticks(11 * SECOND);
  assert.equal(state(room.m).phase, 'done');
  outside(room, 'after it');

  // A traveller who was dropped leaves no place behind either.
  const other = both();
  assert.equal(other.drop(BEN), true);
  outside(other, 'one of them was dropped');
  assert.equal(other.drop(CAT), true, 'somebody who was never on the list');
  assert.deepEqual([state(other.m).phase, cancels(other.m)], ['joining', []]);

  // A page of another game, or the plaza, is not the way in, for a traveller either.
  for (const vars of [{ scope: 'hub' }, { scope: 'game', game: 'sproto-fighter' }] as Record<string, string>[]) assert.deepEqual(plain(trip().m.joinAttempt(P(ANN), { userId: uid(ANN), vars })), refused('wrong_scope'));
});

test('20. the next match of the two is for the two as well', () => {
  const { m, ann, ben } = both();
  m.loop([hello(ann), hello(ben)]);
  m.loop([say(ben, OP.FORFEIT, {})]);
  const matches = mod.nk.matches.size;
  m.loop([say(ann, OP.REMATCH, { yes: true })]);
  assert.equal(mod.nk.matches.size, matches, 'it needs the yes of both');
  m.loop([say(ben, OP.REMATCH, { yes: true })]);
  const next = mod.driver([...mod.nk.matches.keys()].at(-1)!);
  assert.deepEqual([next.match.matchId !== m.match.matchId, state(next).party], [true, null], 'a match of its own, as after every duel');
  assert.deepEqual(plain(next.joinAttempt(P(CAT), as(CAT))), refused('match_full'));
  for (const n of [ANN, BEN]) assert.deepEqual(plain(next.join([P(n)], as(n))), [{ accept: true }]);
  assert.equal(m.ticks(3 * SECOND), false, 'the room of the trip is gone, so the hub can say that the trip is over');
});

test('22. a reload before the start: the new socket takes over, and says again that its player is ready', () => {
  for (const [first, second] of [[ANN, BEN], [BEN, ANN]] as const) {
    const { m, come } = trip();
    const other = come(first);
    const page = come(second);
    m.loop([hello(page)]);
    // The new page is there before the old socket is gone.
    const again = come(second, 'b');
    assert.deepEqual(kicks(m), [[page.sessionId]], 'the old one goes');
    m.leave([page]);
    m.loop([hello(other), hello(page), hello(page, { v: '1' })]);
    m.ticks(SECOND);
    assert.deepEqual([state(m).phase, starts(m), cancels(m)], ['joining', [], []], 'nothing counts that the old page said');
    // The other way round: first gone, then back.
    m.leave([again]);
    assert.equal(live(second), '', 'who is away is free to play somewhere else');
    m.ticks(20 * SECOND);
    const last = come(second, 'c');
    assert.equal(live(second), m.match.matchId);
    m.ticks(SECOND);
    assert.deepEqual([state(m).phase, starts(m)], ['joining', []]);
    m.loop([hello(last)]);
    assert.deepEqual(starts(m), [[0, 'sess-2' + (first === ANN ? 'a' : 'c')], [1, 'sess-1' + (first === BEN ? 'a' : 'c')]]);
    assert.equal(kicks(m).length, 1);
  }
  // In another duel at that moment: refused, as everywhere. runPartyArrival asks again for 20 s.
  const { m, come } = trip();
  open(mod, BEN, CAT);
  assert.deepEqual(plain(m.joinAttempt(P(BEN), as(BEN))), refused('already_in_match'));
  come(ANN);
  assert.throws(() => mod.rtBefore('MatchmakerAdd', { ...as(ANN), sessionId: 'sess-2q' }, { matchmakerAdd: { stringProperties: { game: GAME, v: V }, query: '*', minCount: 2, maxCount: 2 } }), /already_in_match/, 'and nobody searches from inside the room');
});

test('22. a reload in the duel', () => {
  for (const n of [ANN, BEN]) {
    const { m, come, ann, ben } = both();
    m.loop([hello(ann), hello(ben)]);
    const [mine, other] = n === ANN ? [ann, ben] : [ben, ann];
    m.dispatcher.clear();
    // With both sockets open for a moment, the new page hears START, as one does that comes after the old one has left.
    const again = come(n, 'b');
    assert.deepEqual([kicks(m), starts(m)], [[[mine.sessionId]], [[n === ANN ? 0 : 1, again.sessionId]]]);
    m.leave([mine]);
    m.loop([say(mine, OP.FORFEIT, {}), say(again, OP.PING, { c: 1 })]);
    assert.deepEqual([state(m).phase, m.dispatcher.sent(OP.PING).map(({ to }) => who(to))], ['playing', [[again.sessionId]]]);
    m.leave([again]);
    m.ticks(9 * SECOND);
    come(n, 'c');
    assert.equal(starts(m).length, 2);
    // The ten seconds of every duel are not longer here.
    m.leave([P(n, 'c')]);
    m.ticks(10 * SECOND + 1);
    assert.deepEqual(m.dispatcher.sent<{ status: string; winnerSeat: number }>(OP.OUTCOME).map(({ body, to }) => [body.status, body.winnerSeat, ...who(to)]), [['forfeit', n === ANN ? 1 : 0, other.sessionId]]);
  }
});

// A page that was loaded again counts its frames and its rounds from its own start. The page of the guest can go on when
// it takes both from the snapshots instead (contract §7.4). `how`: which of the two it does.
test("22. after a reload in the duel, the guest's page goes on from the snapshots", () => {
  const reload = (hostSeat: number, how: { frames: boolean; rounds: boolean }) => {
    mod = server();
    const { m, come, ann, ben } = both();
    Object.assign(state(m), { hostSeat });
    m.loop([hello(ann), hello(ben)]);
    assert.equal(m.dispatcher.sent<{ record?: boolean }>(OP.START)[0]!.body.record, true, 'with the check on');
    const host = hostSeat ? ben : ann;
    let guest = hostSeat ? ann : ben;
    const wins = (n: number) => (hostSeat ? [n, 0] : [0, n]);
    /** The host's page: the last frame it has played. As the real one, it takes none that is older. */
    let ack = -1;
    let rounds = 0;
    /** The guest's page: its first frame, the next one, and how many INPUTs of it the hub has passed on. */
    let [first, next, sent, passed] = [FIRST_TICK, FIRST_TICK, 0, 0];
    const play = (seconds: number, guestSends = true) => {
      for (let i = 0; i < seconds * SECOND && state(m).phase === 'playing'; i += 1) {
        m.dispatcher.clear();
        const says = [say(host, OP.SNAPSHOT, { a: ack, m: [2, rounds + 1, ...wins(rounds)] })];
        if (guestSends) {
          says.push(say(guest, OP.INPUT, inputAt(next, first)));
          next += 2;
          sent += 1;
        }
        m.loop(says);
        const inputs = m.dispatcher.sent<{ f: number[] }>(OP.INPUT);
        passed += inputs.length;
        for (const { body } of inputs) for (let k = 0; k < body.f.length; k += 8) ack = Math.max(ack, body.f[k]!);
      }
    };
    const roundEnds = () => { rounds += 1; m.loop([say(host, OP.ROUND, round(rounds, 1 - hostSeat, wins(rounds)))]); };

    play(8);
    roundEnds();
    play(1);
    assert.deepEqual([sent, passed, ack], [9 * SECOND, 9 * SECOND, next - 1]);
    // The page is gone for four seconds, and needs two more until it sends its first INPUT.
    m.leave([guest]);
    play(4, false);
    guest = come(hostSeat ? ANN : BEN, 'b');
    m.dispatcher.clear();
    m.loop([say(host, OP.SNAPSHOT, { a: ack, m: [2, rounds + 1, ...wins(rounds)] })]);
    const seen = m.dispatcher.sent<{ a: number; m: number[] }>(OP.SNAPSHOT)[0]!.body;
    play(2, false);
    [first, sent, passed] = [how.frames ? seen.a + 1 : 300, 0, 0];
    next = first;
    const before = ack;
    play(8);
    const counted = { sent, passed, played: ack - before };
    if (state(m).phase === 'playing') {
      roundEnds();
      m.dispatcher.clear();
      m.loop([say(host, OP.RESULT, result(1 - hostSeat, wins(2), 2)), say(guest, OP.RESULT, result(1 - hostSeat, wins(2), how.rounds ? seen.m[1]! : 1))]);
    }
    const { status, reason, winnerSeat } = m.dispatcher.sent<{ status: string; reason: string; winnerSeat: number | null }>(OP.OUTCOME)[0]!.body;
    return { ...counted, end: [status, reason, winnerSeat], row: mod.nk.sqlCalls.some(({ sql }) => sql.includes('INSERT INTO game.sproto_pvp_result')) };
  };
  for (const hostSeat of [0, 1]) {
    const all = { sent: 8 * SECOND, passed: 8 * SECOND, played: 16 * SECOND };
    assert.deepEqual(reload(hostSeat, { frames: true, rounds: true }), { ...all, end: ['verified', 'agreed', 1 - hostSeat], row: true }, 'it plays on and wins');
    assert.deepEqual(reload(hostSeat, { frames: true, rounds: false }), { ...all, end: ['disputed', 'results_differ', null], row: false }, 'the rounds are those of the whole duel');
    // Ten seconds after the last INPUT that was passed on: six of them were over before the first one of this page.
    assert.deepEqual(reload(hostSeat, { frames: false, rounds: true }), { sent: 4 * SECOND, passed: 0, played: 0, end: ['forfeit', 'guest_stalled', hostSeat], row: true }, 'frames from a count of its own do not reach the host');
  }
});

test('22. a friend who is missing', () => {
  // They never come: after 120 s the one who waits is free.
  const { m, come } = trip();
  m.loop([hello(come(ANN))]);
  m.ticks(119 * SECOND);
  assert.equal(state(m).phase, 'joining');
  m.ticks(SECOND);
  assert.deepEqual([cancels(m), live(ANN), kept()], [[['join_timeout', null, 'sess-2a']], '', []]);
  assert.equal(m.ticks(2 * SECOND + 1), false, 'the match is gone, so the hub can say that the trip is over');
  // Nobody comes at all.
  const empty = trip();
  empty.m.ticks(120 * SECOND);
  assert.equal(state(empty.m).phase, 'joining');
  empty.m.ticks(1);
  assert.equal(state(empty.m).phase, 'done');

  // They come late, in time: both then have 120 s to be ready. Whoever is first.
  for (const [first, second] of [[ANN, BEN], [BEN, ANN]] as const) {
    const late = () => {
      const r = trip();
      const early = r.come(first);
      r.m.loop([hello(early)]);
      r.m.ticks(115 * SECOND);
      return { ...r, early, friend: r.come(second) };
    };
    const inTime = late();
    inTime.m.ticks(118 * SECOND);
    assert.deepEqual([state(inTime.m).phase, cancels(inTime.m)], ['joining', []], 'time to pick a staff');
    inTime.m.loop([hello(inTime.friend)]);
    assert.deepEqual(starts(inTime.m), [[0, 'sess-2a'], [1, 'sess-1a']]);

    // It begins anew once. A page that loads again gets no more time, neither the friend's nor the other one.
    const slow = late();
    slow.m.ticks(60 * SECOND);
    slow.m.leave([slow.friend]);
    slow.come(second, 'b');
    slow.come(first, 'b');
    slow.m.ticks(59 * SECOND);
    assert.equal(state(slow.m).phase, 'joining');
    slow.m.ticks(2 * SECOND);
    assert.deepEqual(cancels(slow.m), [['join_timeout', null, 'sess-2b', 'sess-1b']]);

    // The first one is just loading again when the friend comes, and is not too late.
    const crossing = trip();
    crossing.m.leave([crossing.come(first)]);
    crossing.m.ticks(118 * SECOND);
    const friend = crossing.come(second);
    crossing.m.ticks(5 * SECOND);
    crossing.m.loop([hello(crossing.come(first, 'b')), hello(friend)]);
    assert.equal(state(crossing.m).phase, 'playing');

    // One player alone does not make the room last, however often they come.
    const alone = trip();
    alone.m.ticks(50 * SECOND);
    alone.m.leave([alone.come(first)]);
    alone.m.ticks(50 * SECOND);
    alone.come(first, 'b');
    alone.m.ticks(21 * SECOND);
    assert.deepEqual(cancels(alone.m), [['join_timeout', null, P(first, 'b').sessionId]]);
  }

  // They stay in the plaza: the room ends at once, and whoever waits hears it.
  const waits = trip();
  waits.come(ANN);
  assert.equal(waits.drop(BEN), true);
  assert.deepEqual([cancels(waits.m), live(ANN)], [[['opponent_left', 1, 'sess-2a']], '']);
  assert.deepEqual(waits.knock(BEN), refused('match_over'));
  // The same before anybody was there.
  const gone = trip();
  assert.equal(gone.drop(ANN), true);
  assert.equal(state(gone.m).phase, 'done');
  assert.equal(gone.drop(BEN), true, 'a room that is over confirms too');
  gone.m.ticks(2 * SECOND + 1);
  assert.equal(gone.drop(BEN), false, 'a match that is gone does not. The hub then sees that there is none');
});

test('another version of the game ends the room for both, as in every duel', () => {
  const { m, ann, ben } = both();
  m.loop([hello(ann), hello(ben, { v: '1' })]);
  assert.deepEqual([cancels(m), live(ANN), live(BEN), kept()], [[['version_mismatch', 1, 'sess-2a', 'sess-1a']], '', '', []]);
});

// drop:<user> for somebody who is in the room: they keep their seat, also for the start of the duel. The room ends when
// they leave, because nobody else may take the seat. No duel ends because of a drop.
test('23. dropped while in the room', () => {
  for (const n of [ANN, BEN]) {
    const socketOf = (room: ReturnType<typeof both>, one: number) => (one === ANN ? room.ann : room.ben);
    const other = n === ANN ? BEN : ANN;

    const staying = both();
    assert.equal(staying.drop(n), true);
    staying.m.ticks(30 * SECOND);
    assert.deepEqual([state(staying.m).phase, cancels(staying.m), kicks(staying.m)], ['joining', [], []], 'nobody is put out');
    staying.m.loop([hello(staying.ann), hello(staying.ben)]);
    assert.deepEqual(starts(staying.m), [[0, 'sess-2a'], [1, 'sess-1a']], 'and the duel starts');
    // In the duel nothing changes: a lost connection has its ten seconds, for a dropped player as well.
    assert.equal(staying.drop(n), true);
    staying.m.leave([socketOf(staying, n)]);
    assert.equal(staying.drop(n), true);
    staying.m.ticks(5 * SECOND);
    staying.come(n, 'b');
    staying.m.ticks(6 * SECOND);
    assert.deepEqual([state(staying.m).phase, cancels(staying.m), staying.m.dispatcher.sent(OP.OUTCOME)], ['playing', [], []]);

    // A second page of theirs takes the seat over from the first. They were never away.
    const tabs = both();
    tabs.drop(n);
    const tab = tabs.come(n, 'b');
    tabs.m.leave([socketOf(tabs, n)]);
    tabs.m.ticks(SECOND);
    assert.equal(state(tabs.m).phase, 'joining');
    tabs.m.loop([hello(tab), hello(socketOf(tabs, other))]);
    assert.equal(state(tabs.m).phase, 'playing');

    // They leave before the start: over at once for the other one, and no way back.
    const leaving = both();
    leaving.m.loop([hello(socketOf(leaving, other))]);
    leaving.drop(n);
    leaving.m.leave([socketOf(leaving, n)]);
    assert.deepEqual(cancels(leaving.m), [['opponent_left', n === ANN ? 0 : 1, socketOf(leaving, other).sessionId]]);
    assert.deepEqual(leaving.knock(n), refused('match_over'));

    // The other one may still leave and come back.
    const reload = both();
    reload.drop(n);
    reload.m.leave([socketOf(reload, other)]);
    reload.come(other, 'b');
    assert.deepEqual([state(reload.m).phase, cancels(reload.m)], ['joining', []]);

    // Time still runs for them: 120 s to be ready, dropped or not.
    const slow = both();
    slow.drop(n);
    slow.m.ticks(121 * SECOND);
    assert.deepEqual(cancels(slow.m), [['join_timeout', null, 'sess-2a', 'sess-1a']]);
  }
});

// 24. What a duel of two friends counts for is what one from a room with a code counts for: the same messages, the same
// rows and the same record for the check. There is no wager in Sproto Duel, and no Tickets.
{
  const won = result(0, [2, 0], 2);
  const twoRounds = (r: Duel) => {
    r.play(300);
    r.loop(say(r.host(), OP.ROUND, round(1, 0, [1, 0])));
    r.play(200);
    r.loop(say(r.host(), OP.ROUND, round(2, 0, [2, 0])));
  };
  const says = (r: Duel, a: object, b: object) => r.loop(say(r.seats[0], OP.RESULT, a), say(r.seats[1], OP.RESULT, b));
  const ends: Record<string, (r: Duel) => void> = {
    'a win': (r) => { twoRounds(r); says(r, won, won); },
    'results that differ': (r) => { twoRounds(r); says(r, won, result(0, [2, 1], 3)); },
    'a draw': (r) => { r.play(500); says(r, result(null, [0, 0], 2), result(null, [0, 0], 2)); },
    'one leaves after a round': (r) => { r.play(480); r.loop(say(r.host(), OP.ROUND, round(1, 1, [0, 1]))); r.leave(0); r.m.ticks(302); },
    'one gives up at once': (r) => { r.play(30); r.loop(say(r.seats[1], OP.FORFEIT, {})); },
  };
  const play = (how: 'party' | 'code', end: (r: Duel) => void) => {
    mod = server();
    const code = how === 'code' ? mod.call<{ matchId: string }>('sproto.room_create', as(ANN), { v: V }).matchId : '';
    const id = code || trip().matchId;
    // Not to be compared: the dice, of which the code of a room takes six, and where the names come from.
    Object.assign(state(mod.driver(id)), { hostSeat: 1, seed: 77, names: { [uid(ANN)]: 'p2', [uid(BEN)]: 'p1' } });
    mod.nk.sqlCalls.length = 0;
    const r = begin(mod, id, ANN, BEN, [SIM, SIM], false);
    end(r);
    r.m.ticks(20 * SECOND);
    const text = (value: unknown) => JSON.stringify(plain(value)).split(id).join('<match>');
    return {
      sent: r.m.dispatcher.broadcasts.map((x) => [x.opCode, who(x.presences), x.data]),
      sql: mod.nk.sqlCalls.map((call) => text([call.sql, call.args])),
      outcome: r.m.dispatcher.sent<Record<string, unknown>>(OP.OUTCOME)[0]!.body,
      record: r.start.record,
    };
  };
  for (const [name, end] of Object.entries(ends)) {
    test(`24. ${name} counts as in a room with a code`, () => {
      const [party, code] = [play('party', end), play('code', end)];
      assert.deepEqual(party, code);
      assert.equal(party.record, true, 'recorded for the check');
      const sql = party.sql.join('\n');
      const has = (part: string) => sql.includes(part);
      assert.deepEqual([has('INSERT INTO game.sproto_pvp_result'), has('game.win_record'), has('game.check_add('), party.outcome.checking ?? false], {
        'a win': [true, true, true, false],
        'results that differ': [false, false, true, true],
        'a draw': [false, false, true, false],
        'one leaves after a round': [true, true, false, false],
        'one gives up at once': [false, false, false, false],
      }[name]);
      assert.ok(!/wager|ticket/i.test(sql + JSON.stringify(party.sent)), 'no wager and no Tickets');
      assert.deepEqual([party.outcome.paid, party.outcome.balances], [{}, {}]);
    });
  }
  test('24. a wrong frame of the guest is held back in both', () => {
    const { m, ann, ben } = both();
    m.loop([hello(ann), hello(ben)]);
    const guest = state(m).hostSeat ? ann : ben;
    m.loop([say(guest, OP.INPUT, input(1)), say(guest, OP.INPUT, 'x')]);
    assert.equal(m.dispatcher.sent(OP.INPUT).length, 1);
  });
}

test('a page that comes back says HELLO at once, and that can be before matchJoin (early_messages.ts)', () => {
  const { m, ann, ben } = both();
  m.loop([hello(ben)]);
  m.leave([ben]);
  const back = P(BEN, 'b');
  assert.deepEqual(plain(m.joinAttempt(back, as(BEN))), { accept: true });
  m.loop([hello(back), hello(ann)]);
  assert.equal(state(m).phase, 'joining');
  m.join([back], as(BEN));
  m.ticks(1);
  assert.equal(state(m).phase, 'playing');
  assert.deepEqual(starts(m).map(([, socket]) => socket).sort(), who([ann, back]).sort());
});

if (failed) process.exit(1);
console.log('duel party tests ok');
