// The Sproto Arcade room of a party's trip: the adapter in games/arcade_coop.ts, and Arcade's version of tests 20 to 24
// of docs/contracts/social-travel.md §13. The trip itself, through the RPCs, is in server/test/pg/arcade_party.test.ts.
// Rooms with a code and quick rooms are in arcade_coop.test.ts and, message by message, in arcade_coop_pin.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver } from '../unit/harness';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Ann started the trip. Her id sorts after her friend's, as a roster lists them. */
const [BEN, ANN, CAT] = [id(1), id(2), id(3)];
const GAME = 'sproto-arcade';
const OP = { HELLO: 1, LOBBY: 2, START: 3, READY: 4, GO: 5, INPUT: 10, HASH: 11, DESYNC: 12, RESULT: 14, OUTCOME: 15, PEER: 16, SEAT_DROP: 17, CANCEL: 19 };
const SECOND = 30;
const NOW = 1_700_000_000_000;
const SIM = '0a5eecd1cd944362';

interface Room { travelId: string; leaderId: string; roster: string[]; names: Record<string, string>; options: Record<string, string | number> }
interface Adapter {
  game: string; room: string; min: number; seats: number; flag: string;
  versions(): Record<string, string>;
  member(nk: unknown, logger: unknown, userId: string): string;
  check(ctx: unknown, logger: unknown, nk: unknown, options: Record<string, unknown>): string;
  open(ctx: unknown, logger: unknown, nk: unknown, room: Room): string;
  drop(nk: unknown, logger: unknown, matchId: string, userId: string): boolean;
}
interface State { phase: string; level: number; code: string; seats: ({ userId: string; sid: string } | null)[]; party: { roster: string[] } | null }

/** A server whose match state behaves as in Nakama: what is assigned into it is a copy. The check is on, and pays the title. */
function server(): LoadedModule {
  const fresh = loadModule({ clock: NOW, gojaState: true });
  let ids = 0;
  fresh.nk.uuidv4 = () => id((ids += 1) + 1000);
  fresh.nk.onSql(/game\.earn_tickets/, () => [{ result: JSON.stringify({ balance: 20, capped: false }) }]);
  fresh.nk.onSql(/game\.apply_event/, () => [{ result: JSON.stringify({ granted: 'breakwater_coin' }) }]);
  fresh.nk.onSql(/game\.check_add/, () => [{ result: 'stored' }]);
  fresh.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }]);
  for (const who of [ANN, BEN]) fresh.nk.accounts.set(who, { user: { userId: who, username: who }, email: `${who}@example.test` });
  return fresh;
}
let mod = server();
const adapterOf = () => (mod.global.PartyTravel as { adapterOf(game: string): Adapter | null }).adapterOf(GAME)!;
const game = (userId: string) => ({ userId, vars: { scope: 'game', game: GAME, sid: id(90 + Number(userId.slice(-1))) } });
const user = (userId: string, socket = 's1') => presence(userId, `player ${userId.slice(-1)}`, `${userId.slice(-3)}-${socket}`);
type Who = ReturnType<typeof user>;
const say = (sender: Who, opCode: number, data: object = {}) => ({ sender, opCode, data });
/** As a page says it that did not choose the level: without one. */
const hello = (who: Who, more: object = {}) => say(who, OP.HELLO, { v: 1, pilot: who.userId === ANN ? 'sproto' : 'goldie', sim: SIM, ...more });
const sent = (m: MatchDriver, op: number) => m.dispatcher.broadcasts.filter((message) => message.opCode === op)
  .map((message) => ({ to: [...(message.presences ?? [])].map((p) => p.sessionId), body: JSON.parse(String(message.data)) as Record<string, unknown> }));
const cancels = (m: MatchDriver) => sent(m, OP.CANCEL).map(({ to, body }) => [body.reason, ...to]);
const state = (m: MatchDriver) => m.state as State;
const kicked = (m: MatchDriver) => m.dispatcher.kicks.flatMap((kick) => [...kick].map((who) => who.sessionId));
const taken = (m: MatchDriver) => [...state(m).seats].map((seat) => seat?.userId ?? null);
const socket = (who: Who) => who.sessionId;
const yes = { accept: true };
const no = (rejectMessage: string) => ({ accept: false, rejectMessage });

const TRIP: Room = { travelId: id(50), leaderId: ANN, roster: [BEN, ANN], names: { [ANN]: 'ann', [BEN]: 'ben' }, options: {} };
/** What anybody can do with the match id. */
function at(matchId: string) {
  const m = mod.driver(matchId);
  const come = (userId: string, name = 's1') => {
    const who = user(userId, name);
    assert.deepEqual(plain(m.join([who], game(userId))[0]), yes);
    return who;
  };
  return { m, matchId, come, knock: (userId: string) => plain(m.joinAttempt(user(userId, 'x'), game(userId))), drop: (userId: string) => adapterOf().drop(mod.nk, mod.logger, matchId, userId) };
}
/** The room of Ann's trip. Nobody has arrived yet. */
const trip = (options: Room['options'] = {}) => at(adapterOf().open(mod.ctx(game(BEN)), mod.logger, mod.nk, { ...TRIP, options }));
/** Both are in it, and one page has not said hello yet. */
function both() {
  const room = trip();
  return { ...room, ann: room.come(ANN), ben: room.come(BEN) };
}
function loading() {
  const room = both();
  room.m.loop([hello(room.ann), hello(room.ben)]);
  assert.equal(state(room.m).phase, 'loading');
  return room;
}
function running() {
  const room = loading();
  room.m.loop([say(room.ann, OP.READY), say(room.ben, OP.READY)]);
  assert.equal(state(room.m).phase, 'play');
  room.m.loop([room.ann, room.ben].map((who) => say(who, OP.INPUT, { from: 5, frames: Array.from({ length: 28 }, () => 1) })));
  return room;
}

// ---- the adapter: its values and its refusals
{
  const adapter = adapterOf();
  assert.ok(adapter, 'Sproto Arcade has a room for a party');
  assert.deepEqual([adapter.game, adapter.room, adapter.min, adapter.seats, adapter.flag], [GAME, 'private', 2, 2, 'party_arcade']);
  assert.ok(adapter.seats <= (mod.global.GameRegistry as { get(id: string): { seats: number } }).get(GAME).seats);
  assert.deepEqual(plain(adapter.versions()), { v: '1' }, 'the protocol that HELLO names');
  assert.equal(adapter.versions().v, String((mod.global.ArcadeCoop as { PROTOCOL: number }).PROTOCOL));
  assert.equal(adapter.member(mod.nk, mod.logger, ANN), '', 'its online play has no other switch');

  const check = (options: Record<string, unknown> = {}) => adapter.check(mod.ctx({}), mod.logger, mod.nk, options);
  assert.equal(check(), '');
  for (let level = 1; level <= 14; level += 1) assert.equal(check({ level }), '');
  for (const options of [{ level: 0 }, { level: 15 }, { level: -1 }, { level: 1.5 }, { level: '3' }, { level: '' }, { code: 'ABCDE' }, { level: 3, quick: '1' }, { roster: '[]' }]) assert.equal(check(options), 'bad_options', JSON.stringify(options));
  mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  assert.equal(check(), 'maintenance');
  assert.equal(check({ level: 0 }), 'bad_options');
  mod.call('maint.end', {}, {});
  assert.equal(check(), '');

  // Only a parsed {"ok":true} is a yes. A room that is not a party's says nothing to the signal.
  const answers = (answer: () => string) => adapter.drop({ matchSignal: answer }, mod.logger, 'm', BEN);
  assert.equal(answers(() => '{"ok":true}'), true);
  for (const bad of [`drop:${BEN}`, '', '{}', '{"ok":1}', '{"ok":false}', '[{"ok":true}]', 'true', 'null']) assert.equal(answers(() => bad), false, bad);
  assert.equal(answers(() => { throw new Error('match not found'); }), false);
  const own = mod.call<{ match_id: string }>('arcade.coop_create', game(ANN), { level: 1 });
  assert.equal(adapter.drop(mod.nk, mod.logger, own.match_id, ANN), false, 'a room with a code knows no drop');
  assert.equal(state(mod.driver(own.match_id)).phase, 'lobby');
}

// ---- the room is made with exactly the parameters of the contract's Arcade row, and nothing but its id leads to it
{
  mod = server();
  const real = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;
  const made: unknown[] = [];
  mod.nk.matchCreate = (module: string, params: Record<string, string>) => { made.push([module, plain(params)]); return real(module, params); };
  const { m, matchId } = trip();
  const seven = trip({ level: 7 });
  const params = { code: '', quick: '0', roster: JSON.stringify([BEN, ANN]), joinS: '120' };
  assert.deepEqual(made, [['sproto_arcade_coop', { ...params, level: '1' }], ['sproto_arcade_coop', { ...params, level: '7' }]]);
  assert.deepEqual([state(m).level, state(seven.m).level], [1, 7]);
  assert.deepEqual([...mod.nk.storage.keys()].filter((key) => key.startsWith('arcade_coop/')), [], 'no code');
  assert.equal(m.match.label, '{"game":"sproto-arcade","mode":"coop","v":1,"quick":0,"level":1,"open":0,"players":0}');

  // Quick play on the same level makes a room of its own, for the travellers too, whoever is in the room so far.
  const ask = (when: string) => {
    for (const who of [CAT, id(4), ANN]) {
      mod.nk.localcache.clear();
      for (const body of [{ level: 1 }, { level: 1, sim: SIM }]) assert.notEqual(mod.call<{ match_id: string }>('arcade.coop_quick', game(who), body).match_id, matchId, when);
      for (const code of ['', '     ', 'AAAAA', matchId.slice(0, 5)]) assert.equal(mod.call<{ error: string }>('arcade.coop_join', game(who), { code }).error, 'not_found', when);
    }
    assert.equal((JSON.parse(m.match.label) as { open: number }).open, 0, when);
  };
  ask('empty');
  const ann = user(ANN);
  m.join([ann], game(ANN));
  assert.equal(sent(m, OP.LOBBY)[0]!.body.code, '');
  ask('one waits');
  m.leave([ann]);
  ask('and is gone again');

  mod.nk.matchCreate = () => { throw new Error('no match'); };
  assert.throws(() => trip(), /no match/, 'the hub hears it and lets the page try again');
}

// ---- 20. nobody but the two travellers, at any time
{
  mod = server();
  const { m, ann, ben, come, knock, drop } = both();
  const outside = (when: string, why = 'not_in_roster') => {
    const before = taken(m);
    for (const who of [CAT, id(4)]) assert.deepEqual(knock(who), no(why), when);
    assert.deepEqual(taken(m), before, when);
  };
  outside('both are there');
  m.leave([ben]);
  assert.deepEqual(taken(m), [ANN, null]);
  outside('a place is free');
  m.leave([ann]);
  outside('both places are free');
  // Neither do the words that other rooms of the hub know, nor a message from outside.
  for (const data of [`admit:${CAT}`, `end:${ANN}`, `drop:${CAT}`]) m.signal(data);
  outside('after signals');
  // The first one's second page takes over the seat it has. The other one's place stays free.
  const again = come(ANN, 's2');
  const tab = come(ANN, 's3');
  assert.deepEqual([taken(m), kicked(m)], [[ANN, null], [socket(again)]]);
  m.loop([hello(tab), hello(user(CAT)), hello(user(BEN, 'gone'))]);
  assert.deepEqual([state(m).phase, taken(m)], ['lobby', [ANN, null]]);
  const back = come(BEN, 's2');
  m.loop([hello(back)]);
  assert.equal(state(m).phase, 'loading');
  outside('while it loads');
  m.loop([say(tab, OP.READY), say(back, OP.READY)]);
  outside('in the run');
  m.leave([back]);
  outside('in the run, with one of them away');
  m.ticks(15 * SECOND);
  outside('and gone for good');
  assert.deepEqual(knock(BEN), no('dropped'));
  // Both are off the list. That means nobody, never anybody.
  assert.deepEqual([drop(BEN), drop(ANN)], [true, true]);
  assert.deepEqual(plain(state(m).party!.roster), []);
  outside('with an empty list');
  m.leave([tab]);
  m.ticks(14 * SECOND);
  outside('with an empty list and nobody in it');
  m.ticks(SECOND);
  assert.equal(state(m).phase, 'done');
  outside('after it', 'ended');

  // A list that is empty from the start, or none that can be read, is nobody too.
  for (const roster of ['[]', '', 'null', '{}', '{', `"${CAT}"`]) {
    const closed = mod.startMatch('sproto_arcade_coop', { code: '', level: '1', quick: '0', roster, joinS: '120' });
    for (const who of [ANN, CAT]) assert.deepEqual(plain(closed.joinAttempt(user(who), game(who))), no('not_in_roster'), roster);
    assert.equal((JSON.parse(closed.match.label) as { open: number }).open, 0);
    assert.equal(closed.ticks(121 * SECOND), false);
  }
  // The checks of every room come first.
  assert.deepEqual(plain(trip().m.joinAttempt(user(ANN), { userId: ANN, vars: { scope: 'hub' } })), no('wrong_scope'));
}

// ---- a run counts for what it counts for in a room with a code: the same messages, payments and record for the check
{
  /** From the arrival to the end. The seed and the match id are the only things that differ. */
  const played = (how: 'code' | 'party', level: number) => {
    mod = server();
    const room = how === 'party' ? trip({ level }) : at(mod.call<{ match_id: string }>('arcade.coop_create', game(ANN), { level }).match_id);
    const { m } = room;
    mod.nk.sqlCalls.length = 0;
    const pages = [room.come(ANN), room.come(BEN)];
    m.loop(pages.map((who) => hello(who)));
    m.loop(pages.map((who) => say(who, OP.READY)));
    for (let from = 5; from <= 120; from += 29) m.loop(pages.map((who) => say(who, OP.INPUT, { from, frames: Array.from({ length: 29 }, (_, i) => i % 7) })));
    for (const tick of [60, 120]) m.loop(pages.map((who) => say(who, OP.HASH, { tick, hash: `h${tick}` })));
    m.loop(pages.map((who) => say(who, OP.RESULT, { status: 'clear', level, tick: 120, god: false })));
    m.ticks(3 * SECOND);
    const match = mod.nk.sha256Hash as (text: string) => string;
    const same = (text: string) => text.split(room.matchId).join('<match>').split(match(room.matchId).slice(0, 16)).join('<match>')
      .replace(/("code\\?":\\?")\w*/g, '$1').replace(/("seed\\?":)\d+/g, '$1');
    return {
      outcome: sent(m, OP.OUTCOME).map(({ body }) => body),
      messages: m.dispatcher.broadcasts.map((message) => same(`${message.opCode} > ${(message.presences ?? []).map(socket).join()} ${message.data}`)),
      sql: mod.nk.sqlCalls.map((call) => same(`${call.sql} ${JSON.stringify(call.args)}`)),
    };
  };
  for (const level of [1, 5]) {
    const [code, party] = [played('code', level), played('party', level)];
    assert.deepEqual(party.outcome, [ANN, BEN].map(() => ({ status: 'clear', rewards: { tickets: 20, relics: level === 1 ? ['breakwater_coin'] : [] } })));
    assert.deepEqual(party.messages, code.messages);
    assert.deepEqual(party.sql, code.sql);
    assert.equal(party.sql.filter((sql) => sql.includes('game.check_add')).length, 1, 'one record for the check');
  }
}

// ---- 22. a friend who is missing
{
  mod = server();
  // They never come: after 120 s the one who waits is free. Nobody has to be in the room for it to stay that long.
  const { m, come } = trip();
  m.ticks(100 * SECOND);
  const ann = come(ANN);
  m.loop([hello(ann)]);
  m.ticks(19 * SECOND);
  assert.deepEqual([state(m).phase, cancels(m)], ['lobby', []]);
  m.ticks(SECOND);
  assert.deepEqual(cancels(m), [['lobby_timeout', socket(ann)]]);
  assert.equal(m.ticks(3 * SECOND), false, 'the match is gone, so the hub can say that the trip is over');

  for (const [first, second] of [[ANN, BEN], [BEN, ANN]] as const) {
    const late = () => {
      const r = trip();
      const early = r.come(first);
      r.m.loop([hello(early)]);
      r.m.ticks(115 * SECOND);
      return { ...r, early, friend: r.come(second) };
    };
    // They come late, in time. The run starts by itself as soon as both pages have said hello, as it always did.
    const inTime = late();
    inTime.m.loop([hello(inTime.friend)]);
    assert.deepEqual(sent(inTime.m, OP.START).map(({ to, body }) => [body.seat, ...to]), [[0, socket(inTime.early)], [1, socket(inTime.friend)]]);
    // Then both have 120 s to load the level.
    inTime.m.loop([say(inTime.early, OP.READY)]);
    inTime.m.ticks(118 * SECOND);
    assert.deepEqual([state(inTime.m).phase, cancels(inTime.m)], ['loading', []]);
    inTime.m.ticks(2 * SECOND);
    assert.deepEqual(cancels(inTime.m), [['load_timeout', socket(inTime.early), socket(inTime.friend)]]);

    // Their page is there and says nothing: 120 s from their arrival, for both. It begins anew once. A page that loads
    // again gets no more time, neither the friend's nor the other one.
    const slow = late();
    slow.m.ticks(60 * SECOND);
    slow.m.leave([slow.friend]);
    slow.come(second, 's2');
    slow.m.leave([slow.early]);
    slow.come(first, 's2');
    slow.m.ticks(59 * SECOND);
    assert.deepEqual([state(slow.m).phase, cancels(slow.m)], ['lobby', []]);
    slow.m.ticks(SECOND);
    assert.deepEqual(cancels(slow.m).map(([reason]) => reason), ['lobby_timeout']);

    // The first one is just loading again when the friend comes, and is not too late.
    const crossing = trip();
    crossing.m.leave([crossing.come(first)]);
    crossing.m.ticks(118 * SECOND);
    const friend = crossing.come(second);
    crossing.m.ticks(5 * SECOND);
    crossing.m.loop([hello(crossing.come(first, 's2')), hello(friend)]);
    assert.equal(state(crossing.m).phase, 'loading');

    // One player alone does not make the room last, however often they come.
    const alone = trip();
    alone.m.ticks(50 * SECOND);
    alone.m.leave([alone.come(first)]);
    alone.m.ticks(50 * SECOND);
    alone.come(first, 's2');
    alone.m.ticks(20 * SECOND);
    assert.deepEqual(cancels(alone.m).map(([reason]) => reason), ['lobby_timeout']);
  }

  // They stay in the plaza: the room ends at once, and whoever waits hears it.
  const alone = trip();
  const waiting = alone.come(ANN);
  assert.equal(alone.drop(CAT), true, 'somebody who was never on the list changes nothing');
  assert.equal(state(alone.m).phase, 'lobby');
  assert.equal(alone.drop(BEN), true);
  assert.deepEqual(cancels(alone.m), [['peer_left', socket(waiting)]]);
  assert.deepEqual([alone.knock(ANN), alone.knock(BEN)], [no('ended'), no('ended')]);
  // The same before anybody was there.
  const empty = trip();
  assert.equal(empty.drop(ANN), true);
  assert.equal(state(empty.m).phase, 'done');
  assert.equal(empty.drop(BEN), true, 'a room that is over confirms too');
  empty.m.ticks(3 * SECOND);
  assert.equal(empty.drop(BEN), false, 'a match that is gone does not. The hub then sees that there is none');
}

// ---- 23. drop:<user> for somebody who is in the room. Before the start it ends the room at once.
for (const who of [ANN, BEN]) {
  const both23 = both();
  both23.m.loop([hello(both23.ann)]);
  assert.equal(both23.drop(who), true);
  assert.deepEqual(cancels(both23.m), [['peer_left', socket(both23.ann), socket(both23.ben)]]);
  both23.m.loop([hello(both23.ben)]);
  assert.deepEqual([state(both23.m).phase, sent(both23.m, OP.START), kicked(both23.m)], ['done', [], []], 'nothing starts, and nobody is put out');
  // The same while they wait alone.
  const alone = trip();
  const waiting = alone.come(who);
  assert.equal(alone.drop(who), true);
  assert.deepEqual(cancels(alone.m), [['peer_left', socket(waiting)]]);
  // It lands between the answer to their page and its arrival: the page hears it when it is there.
  const crossing = trip();
  assert.deepEqual(crossing.knock(who), yes);
  assert.equal(crossing.drop(who), true);
  const matchJoin = (mod.global.ArcadeCoop as { matchJoin(...args: unknown[]): unknown }).matchJoin;
  const page = user(who, 'x');
  matchJoin({ matchId: crossing.matchId }, mod.logger, mod.nk, crossing.m.dispatcher, 5, crossing.m.state, [page]);
  assert.deepEqual(cancels(crossing.m), [['peer_left', socket(page)]]);

  // Once the level loads a drop changes nothing: they keep their seat, and the run goes on to its end.
  const staying = loading();
  assert.equal(staying.drop(who), true);
  staying.m.loop([say(staying.ann, OP.READY), say(staying.ben, OP.READY)]);
  assert.equal(state(staying.m).phase, 'play');
  assert.equal(staying.drop(who), true);
  // A lost connection has its 15 seconds, for a dropped player as well.
  staying.m.leave([who === ANN ? staying.ann : staying.ben]);
  assert.equal(staying.drop(who), true);
  staying.m.ticks(14 * SECOND);
  const back = staying.come(who, 's2');
  staying.m.ticks(2 * SECOND);
  assert.deepEqual([state(staying.m).phase, cancels(staying.m), sent(staying.m, OP.SEAT_DROP), kicked(staying.m)], ['play', [], [], []]);
  // After them the place is gone, as for anybody.
  staying.m.leave([back]);
  staying.m.ticks(15 * SECOND);
  assert.equal(sent(staying.m, OP.SEAT_DROP).length, 1);
  assert.deepEqual([staying.knock(who), state(staying.m).phase], [no('dropped'), 'play'], 'and the other one plays on');
}

// ---- a reload works before the start, while the level loads and in the run
for (const gone of [true, false]) {
  // `gone`: the hub has seen the old connection end before the new page is there.
  const how = gone ? 'the old connection has ended' : 'the old connection is still there';
  const reload = (room: ReturnType<typeof both>) => {
    if (gone) room.m.leave([room.ben]);
    room.m.dispatcher.clear();
    const page = room.come(BEN, 's2');
    if (!gone) room.m.leave([room.ben]);
    return page;
  };
  const got = (m: MatchDriver, who: Who) => m.dispatcher.broadcasts.filter((message) => message.presences?.some((one) => one.sessionId === who.sessionId)).map((message) => message.opCode).filter((op) => op !== OP.LOBBY);

  // Ben had said HELLO. His new page has not, so Ann's does not start the run, and nobody is told that he is ready. The
  // same goes for a page that stayed and only has a new connection: it says HELLO again.
  const early = both();
  early.m.loop([hello(early.ben)]);
  const first = reload(early);
  early.m.loop([hello(early.ann)]);
  assert.deepEqual([state(early.m).phase, got(early.m, first)], ['lobby', []], how);
  assert.deepEqual((sent(early.m, OP.LOBBY).at(-1)!.body.seats as { pilot: string }[]).map((seat) => seat.pilot), ['sproto', ''], how);
  early.m.loop([hello(first, { pilot: 'pepe' })]);
  assert.deepEqual([state(early.m).phase, got(early.m, first)], ['loading', [OP.START]], how);
  assert.deepEqual(sent(early.m, OP.START)[0]!.body.pilots, ['sproto', 'pepe'], 'with what he picked now');

  // Ben had said READY. His new page has to load the level again, and the run waits for it.
  const load = loading();
  load.m.loop([say(load.ben, OP.READY)]);
  const second = reload(load);
  load.m.loop([hello(second), say(load.ann, OP.READY)]);
  assert.deepEqual([state(load.m).phase, got(load.m, second)], ['loading', [OP.START]], how);
  assert.deepEqual(sent(load.m, OP.START)[0]!.body.pilots, ['sproto', 'goldie'], how);
  load.m.loop([say(second, OP.READY)]);
  assert.deepEqual([state(load.m).phase, got(load.m, second)], ['play', [OP.START, OP.GO]], how);

  // In the run: START again, then GO and the partner's state.
  const run = running();
  const third = reload(run);
  assert.deepEqual(got(run.m, third), [OP.START, OP.DESYNC], how);
  run.m.loop([hello(third), say(third, OP.READY)]);
  assert.deepEqual(got(run.m, third), [OP.START, OP.DESYNC, OP.GO, OP.DESYNC], how);
  const source = state(run.m).seats.findIndex((seat) => seat?.userId === ANN);
  assert.deepEqual(sent(run.m, OP.DESYNC).map(({ body }) => [body.resync, body.source]), [['rejoin', source], ['rejoin', source]], how);
  run.m.ticks(16 * SECOND);
  assert.equal(state(run.m).phase, 'play', how);
}

// ---- a page that was let in has a seat, also when the one of its account was freed before it arrived
{
  const [old, late] = [id(70), id(71)];
  const session = (sid: string) => ({ userId: ANN, vars: { ...game(ANN).vars, sid } });
  /** Ann's page arrives, and something happens between the answer to it and its arrival. */
  const cross = (m: MatchDriver, happens: () => void): Who => {
    const page = user(ANN, 's2');
    const ask = m.joinAttempt;
    m.joinAttempt = function (...args) {
      const answer = ask.apply(m, args);
      m.joinAttempt = ask;
      happens();
      assert.deepEqual(taken(m).filter((who) => who === ANN), [], 'the seat was freed');
      return answer;
    };
    assert.deepEqual(plain(m.join([page], session(late))[0]), yes);
    return page;
  };
  const ways: Record<string, (m: MatchDriver) => Who> = {
    'her old connection ends': (m) => {
      const before = user(ANN);
      m.join([before], session(old));
      m.loop([hello(before)]);
      return cross(m, () => m.leave([before]));
    },
    'the seat was kept for a page that never came, and that time ends': (m) => {
      assert.deepEqual(plain(m.joinAttempt(user(ANN), session(old))), yes);
      m.ticks(10 * SECOND - 2);
      return cross(m, () => m.ticks(2));
    },
    'her page takes longer than a seat is kept': (m) => cross(m, () => m.ticks(10 * SECOND)),
  };
  for (const alone of [true, false]) for (const [why, arrive] of Object.entries(ways)) {
    const how = `${why}, ${alone ? 'alone' : 'with Ben there'}`;
    const { m, come } = trip();
    const ben = alone ? null : come(BEN);
    const page = arrive(m);
    assert.deepEqual(taken(m), alone ? [ANN, null] : [BEN, ANN], how);
    const lobby = sent(m, OP.LOBBY).at(-1)!;
    assert.ok(lobby.to.includes(socket(page)), how);
    assert.deepEqual((lobby.body.seats as object[]).at(-1), { seat: alone ? 0 : 1, name: 'player 2', pilot: '', present: true }, how);
    m.loop([hello(page), hello(ben ?? come(BEN))]);
    assert.equal(state(m).phase, 'loading', how);
    // Her reward goes to the game session of the page that plays.
    assert.equal(state(m).seats.find((seat) => seat?.userId === ANN)!.sid, late, how);
  }
}

// ---- a page of another protocol, or one that names another level, hears so and leaves the other one alone
{
  const { m, ann, ben } = both();
  m.loop([hello(ann), hello(ben, { v: 2 }), hello(ben, { level: 4 })]);
  assert.deepEqual([state(m).phase, cancels(m)], ['lobby', [['version_mismatch', socket(ben)], ['level_mismatch', socket(ben)]]]);
  m.terminate(1, 90);
  assert.deepEqual(cancels(m).at(-1), ['server_shutdown', socket(ann), socket(ben)]);
}

// ---- a page that comes back says HELLO at once, and that can be before the room knows its new connection
{
  const { m, ann, ben } = both();
  m.loop([hello(ben)]);
  m.leave([ben]);
  const back = user(BEN, 's2');
  assert.deepEqual(plain(m.joinAttempt(back, game(BEN))), yes);
  m.loop([hello(back), hello(ann)]);
  assert.equal(state(m).phase, 'lobby');
  m.join([back], game(BEN));
  m.ticks(1);
  assert.deepEqual([state(m).phase, sent(m, OP.START).flatMap(({ to }) => to).sort()], ['loading', [socket(ann), socket(back)].sort()]);
}

console.log('arcade party tests ok');
