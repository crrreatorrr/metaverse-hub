// The Sproto Fighter room of a party's trip: the adapter in games/fighter_rooms.ts, and Fighter's version of
// tests 20 to 24 of docs/contracts/social-travel.md §13. The trip itself, through the RPCs, is in
// server/test/pg/fighter_party.test.ts. Rooms with a code are in fighter_rooms.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver } from '../unit/harness';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Ann started the trip. Her id sorts after her friend's, as a roster lists them. */
const [BEN, ANN, CAT] = [id(1), id(2), id(3)];
const GAME = 'sproto-fighter';
const OP = { HELLO: 1, START: 2, OUTCOME: 6, CANCEL: 7, INPUTS: 8, ACK: 9 };
const SECOND = 20;
const NOW = 1_700_000_000_000;

interface Room { travelId: string; leaderId: string; roster: string[]; names: Record<string, string>; options: Record<string, string | number> }
interface Adapter {
  game: string; room: string; min: number; seats: number; flag: string;
  versions(): Record<string, string>;
  member(nk: unknown, logger: unknown, userId: string): string;
  check(ctx: unknown, logger: unknown, nk: unknown, options: Record<string, string | number>): string;
  open(ctx: unknown, logger: unknown, nk: unknown, room: Room): string;
  drop(nk: unknown, logger: unknown, matchId: string, userId: string): boolean;
}
interface State { players: string[]; phase: string; wager: boolean; outcome: { reason: string } | null }

/** A server whose match state behaves as in Nakama: what is assigned into it is a copy. Every switch is on, the wagers' too. */
function server(): LoadedModule {
  const mod = loadModule({ clock: NOW, gojaState: true });
  mod.nk.onSql('game.fighter_duel_record', () => [{ result: '{"recorded": true}' }]);
  mod.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }]);
  return mod;
}
let mod = server();
const sim = String(mod.global.SPROTO_SIM_VERSION);
const adapterOf = () => (mod.global.PartyTravel as { adapterOf(game: string): Adapter | null }).adapterOf(GAME)!;
const game = (userId: string) => ({ userId, vars: { scope: 'game', game: GAME, sid: id(9) } });
const user = (userId: string, socket = 's1', name = `player ${userId.slice(-1)}`) => presence(userId, name, `${userId.slice(-3)}-${socket}`);
const state = (m: MatchDriver) => m.state as State;
const hello = (who: ReturnType<typeof user>, fighter = 'rivet', stage = 'ranch') => ({ sender: who, opCode: OP.HELLO, data: { fighter, stage, sim } });
const sent = (m: MatchDriver, op: number) => m.dispatcher.broadcasts.filter((message) => message.opCode === op)
  .map((message) => ({ to: [...(message.presences ?? [])].map((p) => p.userId), body: JSON.parse(String(message.data)) as Record<string, unknown> }));
const cancels = (m: MatchDriver) => sent(m, OP.CANCEL).map(({ to, body }) => [body.reason, ...to]);
const starts = (m: MatchDriver) => sent(m, OP.START).map(({ to, body }) => [body.seat, ...to]);
const refused = (rejectMessage: string) => ({ accept: false, rejectMessage });

const TRIP: Room = { travelId: id(50), leaderId: ANN, roster: [BEN, ANN], names: { [ANN]: 'ann', [BEN]: 'ben' }, options: {} };
/** The room of Ann's trip. Nobody has arrived yet. */
function trip() {
  const matchId = adapterOf().open(mod.ctx(game(BEN)), mod.logger, mod.nk, TRIP);
  const m = mod.driver(matchId);
  const come = (userId: string, socket = 's1') => {
    const who = user(userId, socket);
    const answer = m.join([who], game(userId))[0]!;
    assert.deepEqual(plain(answer), { accept: true });
    return who;
  };
  return { m, matchId, come, knock: (userId: string) => plain(m.joinAttempt(user(userId, 'x'), game(userId))), drop: (userId: string) => adapterOf().drop(mod.nk, mod.logger, matchId, userId) };
}
/** The same with both in it. */
function both() {
  const room = trip();
  return { ...room, ann: room.come(ANN), ben: room.come(BEN) };
}

// ---- the adapter: its values and its refusals
{
  const adapter = adapterOf();
  assert.ok(adapter, 'Sproto Fighter has a room for a party');
  assert.deepEqual([adapter.game, adapter.room, adapter.min, adapter.seats, adapter.flag], [GAME, 'private', 2, 2, 'party_fighter']);
  assert.ok(adapter.seats <= (mod.global.GameRegistry as { get(id: string): { seats: number } }).get(GAME).seats);
  assert.deepEqual(plain(adapter.versions()), { sim }, 'the same pin as in HELLO');
  assert.equal(adapter.member(mod.nk, mod.logger, ANN), '');

  const check = (options: Record<string, string | number> = {}) => adapter.check(mod.ctx({}), mod.logger, mod.nk, options);
  assert.equal(check(), '');
  for (const options of [{ stage: 'ranch' }, { wager: '1' }] as Record<string, string>[]) assert.equal(check(options), 'bad_options');
  mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  assert.equal(check(), 'maintenance');
  mod.call('maint.end', {}, {});
  assert.equal(check(), '');

  // Only a parsed {"ok":true} is a yes. A match without a room echoes the signal back.
  const answers = (answer: () => string) => adapter.drop({ matchSignal: answer }, mod.logger, 'm', BEN);
  assert.equal(answers(() => '{"ok":true}'), true);
  for (const no of [`drop:${BEN}`, '', '{}', '{"ok":1}', '{"ok":false}', 'true', 'null']) assert.equal(answers(() => no), false, no);
  assert.equal(answers(() => { throw new Error('match not found'); }), false);
  const quick = mod.startMatch('sproto_duel', { players: JSON.stringify([ANN, BEN]), names: '{}', wager: '0', sim });
  assert.equal(adapter.drop(mod.nk, mod.logger, quick.match.matchId, BEN), false, 'a quick duel knows no drop');
}

// ---- the room is made with exactly the parameters of the contract's Fighter row, and nothing but its id leads to it
{
  mod = server();
  const real = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;
  const made: unknown[] = [];
  mod.nk.matchCreate = (module: string, params: Record<string, string>) => { made.push([module, plain(params)]); return real(module, params); };
  const { m, matchId } = trip();
  adapterOf().open(mod.ctx(game(BEN)), mod.logger, mod.nk, { ...TRIP, leaderId: BEN });
  const params = { names: JSON.stringify(TRIP.names), wager: '0', sim, joinS: '120' };
  assert.deepEqual(made, [
    ['sproto_duel', { ...params, players: JSON.stringify([ANN, BEN]) }],
    ['sproto_duel', { ...params, players: JSON.stringify([BEN, ANN]) }],
  ], 'whoever started the trip has the first seat');
  mod.nk.matchCreate = real;

  assert.equal([...mod.nk.storage.keys()].filter((key) => key.startsWith('sproto_fighter/')).length, 0, 'no code, no slot');
  assert.equal(m.match.label, '{"game":"sproto-fighter","wager":false}');
  // Two others in the queue, or the travellers themselves, get a match of their own.
  for (const [a, b] of [[CAT, id(4)], [ANN, CAT]] as const) {
    const properties = { game: GAME, wager: '0', sim };
    const quick = mod.matchmake([{ presence: user(a), properties }, { presence: user(b), properties }]);
    assert.ok(quick && quick !== matchId);
    assert.equal((mod.driver(String(quick)).state as { room: unknown }).room, null);
  }
  assert.deepEqual(plain(state(m).players), [ANN, BEN]);
  // A room with a code of the same player and the room of the trip leave each other alone.
  const own = mod.call<{ matchId: string }>('fighter.room_create', { userId: ANN, vars: { scope: 'hub' } }, { sim });
  mod.clock!.now += 61_000;
  mod.call('fighter.room_create', { userId: ANN, vars: { scope: 'hub' } }, { sim });
  assert.equal(state(mod.driver(own.matchId)).outcome?.reason, 'room_closed');
  assert.equal(state(m).phase, 'joining');

  mod.nk.matchCreate = () => { throw new Error('no match'); };
  assert.throws(() => trip(), /no match/, 'the hub hears it and lets the page try again');
  mod.nk.matchCreate = real;
}

// ---- 20. nobody but the two travellers, at any time
{
  const { m, ann, ben, knock, drop } = both();
  const stranger = user(CAT);
  const outside = (when: string) => {
    assert.deepEqual(knock(CAT), refused(state(m).phase === 'done' ? 'match_over' : 'not_a_player'), when);
    assert.deepEqual(plain(state(m).players), [ANN, BEN], when);
  };
  outside('both are there');
  m.leave([ben]);
  outside('one of them is away');
  // What gives the second place of a room with a code gives none here.
  assert.equal(m.signal(`admit:${CAT}`), '{"ok":false,"error":"room_full"}');
  assert.equal(m.signal(`end:${CAT}`), '{"ok":false,"error":"not_waiting"}');
  outside('after the signals of a room with a code');
  // Messages from outside do nothing: not a fighter, and not the version that would end the room.
  m.loop([hello(ann), hello(stranger), { sender: stranger, opCode: OP.HELLO, data: { fighter: 'rivet', sim: 'other' } }]);
  assert.equal(state(m).phase, 'joining');
  const back = user(BEN, 's2');
  m.join([back], game(BEN));
  m.loop([hello(back)]);
  assert.equal(state(m).phase, 'playing');
  outside('in the fight');
  m.leave([back]);
  m.ticks(1);
  outside('in the fight, with one of them away');
  m.ticks(11 * SECOND);
  assert.equal(state(m).phase, 'done');
  outside('after it');

  // A traveller who was dropped leaves no place behind either.
  const other = both();
  assert.equal(other.drop(BEN), true);
  assert.deepEqual(other.knock(CAT), refused('not_a_player'));
  assert.equal(other.m.signal(`admit:${CAT}`), '{"ok":false,"error":"room_full"}');
  assert.deepEqual(plain(state(other.m).players), [ANN, BEN]);
  assert.equal(drop(CAT), true, 'somebody who was never on the list');
}

// ---- from the arrival to the result: a duel like any other, without a wager although every switch is on
{
  mod = server();
  mod.nk.sqlCalls.length = 0;
  const { m, matchId, ann, ben } = both();
  m.loop([hello(ben, 'vela', 'moon')]);
  m.ticks(5 * SECOND);
  assert.equal(state(m).phase, 'joining', 'one is ready, the other still picks a fighter');
  m.loop([hello(ann, 'rivet', 'ranch')]);
  assert.deepEqual(sent(m, OP.START), [ANN, BEN].map((userId, seat) => ({
    to: [userId], body: { seat, fighters: ['rivet', 'vela'], stage: 'ranch', names: ['player 2', 'player 1'], wager: null },
  })), 'the stage is the choice of whoever started the trip');
  const masks = new Array<number>(20).fill(0);
  m.loop([{ sender: ann, opCode: OP.INPUTS, data: { start: 0, masks } }, { sender: ben, opCode: OP.INPUTS, data: { start: 0, masks } }]);
  m.leave([ben]);
  m.ticks(10 * SECOND + 2);
  assert.deepEqual(sent(m, OP.OUTCOME), [{ to: [ANN], body: { status: 'settled', winnerSeat: 0, reason: 'forfeit', wager: false, stake: 10, deltas: {} } }]);
  const sql = mod.nk.sqlCalls.filter((call) => /game\.(sproto_wager|fighter_duel)/.test(call.sql));
  assert.deepEqual(sql.map((call) => plain(call.args)), [[matchId, ANN, BEN, ANN, 'forfeit', 'room', 'rivet', 'vela', 20]], 'one record, and nothing about Tickets');
}

// ---- 22. a friend who is missing
{
  // They never come: after 120 s the one who waits is free.
  const { m, come } = trip();
  const ann = come(ANN);
  m.loop([hello(ann)]);
  m.ticks(118 * SECOND);
  assert.equal(state(m).phase, 'joining');
  m.ticks(2 * SECOND);
  assert.deepEqual(cancels(m), [['join_timeout', ANN]]);
  assert.equal(m.ticks(60), false, 'the match is gone, so the hub can say that the trip is over');

  // They come late, in time: both then have 120 s to be ready, as in a room with a code. Whoever is first.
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
    assert.deepEqual([state(inTime.m).phase, cancels(inTime.m)], ['joining', []], 'time to pick a fighter');
    inTime.m.loop([hello(inTime.friend)]);
    assert.deepEqual(starts(inTime.m), [[0, ANN], [1, BEN]]);

    // It begins anew once. A page that loads again gets no more time, neither the friend's nor the other one.
    const slow = late();
    slow.m.ticks(60 * SECOND);
    slow.m.leave([slow.friend]);
    slow.come(second, 's2');
    slow.m.leave([slow.early]);
    slow.come(first, 's2');
    slow.m.ticks(58 * SECOND);
    assert.equal(state(slow.m).phase, 'joining');
    slow.m.ticks(3 * SECOND);
    assert.deepEqual(cancels(slow.m), [['join_timeout', ANN, BEN]]);

    // The first one is just loading again when the friend comes, and is not too late.
    const crossing = trip();
    crossing.m.leave([crossing.come(first)]);
    crossing.m.ticks(118 * SECOND);
    const friend = crossing.come(second);
    crossing.m.ticks(5 * SECOND);
    crossing.m.loop([hello(crossing.come(first, 's2')), hello(friend)]);
    assert.deepEqual(starts(crossing.m), [[0, ANN], [1, BEN]]);

    // One player alone does not make the room last, however often they come.
    const alone = trip();
    alone.m.ticks(50 * SECOND);
    alone.m.leave([alone.come(first)]);
    alone.m.ticks(50 * SECOND);
    alone.come(first, 's2');
    alone.m.ticks(21 * SECOND);
    assert.deepEqual(cancels(alone.m), [['join_timeout', first]]);
  }

  // They stay in the plaza: the room ends at once, and whoever waits hears it.
  const alone = trip();
  alone.come(ANN);
  assert.equal(alone.drop(BEN), true);
  assert.deepEqual(cancels(alone.m), [['player_left', ANN]]);
  // The same before anybody was there.
  const empty = trip();
  assert.equal(empty.drop(ANN), true);
  assert.equal(state(empty.m).outcome?.reason, 'player_left');
  assert.equal(empty.drop(BEN), true, 'a room that is over confirms too');
  empty.m.ticks(3 * SECOND);
  assert.equal(empty.drop(BEN), false, 'a match that is gone does not. The hub then sees that there is none');
}

// ---- a reload before the start works, and the page has to say again that its player is ready
{
  const { m, ann, ben, come } = both();
  m.loop([hello(ben, 'vela')]);
  m.leave([ben]);
  m.ticks(20 * SECOND);
  const back = come(BEN, 's2');
  m.loop([hello(ann)]);
  m.ticks(SECOND);
  assert.deepEqual([state(m).phase, starts(m)], ['joining', []]);
  m.loop([hello(back)]);
  assert.deepEqual(sent(m, OP.START).map(({ body }) => body.fighters), [['rivet', 'rivet'], ['rivet', 'rivet']]);
  // In the fight a page that joins gets ACK and no START: that is how it knows that it cannot go on.
  const before = m.dispatcher.broadcasts.length;
  come(BEN, 's3');
  assert.deepEqual(m.dispatcher.broadcasts.slice(before).map((message) => message.opCode), [OP.ACK]);
}

// ---- 23. drop:<user> for somebody who is in the room: they keep their seat, also for the start of the fight. The
// room ends when they leave, because nobody else may take the seat. No fight ends because of a drop.
for (const who of [ANN, BEN]) {
  const other = who === ANN ? BEN : ANN;
  const socketOf = (room: ReturnType<typeof both>, userId: string) => (userId === ANN ? room.ann : room.ben);

  const staying = both();
  assert.equal(staying.drop(who), true);
  staying.m.ticks(30 * SECOND);
  assert.deepEqual([state(staying.m).phase, cancels(staying.m), staying.m.dispatcher.kicks], ['joining', [], []], 'nobody is put out');
  staying.m.loop([hello(staying.ann), hello(staying.ben)]);
  assert.deepEqual(starts(staying.m), [[0, ANN], [1, BEN]], 'and the fight starts');
  // In the fight nothing changes: a lost connection has its ten seconds, for a dropped player as well.
  assert.equal(staying.drop(who), true);
  staying.m.leave([socketOf(staying, who)]);
  assert.equal(staying.drop(who), true);
  staying.m.ticks(5 * SECOND);
  staying.come(who, 's2');
  staying.m.ticks(6 * SECOND);
  assert.equal(state(staying.m).phase, 'playing');
  assert.deepEqual([cancels(staying.m), sent(staying.m, OP.OUTCOME)], [[], []]);

  // A second page of theirs takes the seat over from the first. They were never away.
  const tabs = both();
  tabs.drop(who);
  const tab = tabs.come(who, 's2');
  tabs.m.leave([socketOf(tabs, who)]);
  tabs.m.ticks(SECOND);
  assert.deepEqual([state(tabs.m).phase, cancels(tabs.m)], ['joining', []], 'only a room with a code tells the first page');
  tabs.m.loop([hello(tab), hello(socketOf(tabs, other))]);
  assert.equal(state(tabs.m).phase, 'playing');

  // They leave before the start: over at once for the other one, and no way back.
  const leaving = both();
  leaving.m.loop([hello(socketOf(leaving, other))]);
  leaving.drop(who);
  leaving.m.leave([socketOf(leaving, who)]);
  leaving.m.ticks(1);
  assert.deepEqual(cancels(leaving.m), [['player_left', other]]);
  assert.deepEqual(leaving.knock(who), refused('match_over'));

  // Time still runs for them: 120 s to be ready, dropped or not.
  const slow = both();
  slow.drop(who);
  slow.m.ticks(121 * SECOND);
  assert.deepEqual(cancels(slow.m), [['join_timeout', ANN, BEN]]);
}

console.log('fighter party tests ok');
