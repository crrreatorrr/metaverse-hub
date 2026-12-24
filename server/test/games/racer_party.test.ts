// The Sproto Racer room of a party's trip: the adapter in games/racer_match.ts, and Racer's version of tests
// 20 to 24 of docs/contracts/social-travel.md §13. The vendored race host runs here. The trip itself, through
// the RPCs, is in server/test/pg/racer_party.test.ts. What every other race does is pinned in racer_pin.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ANN, BEN, CAT, DAN] = [id(1), id(2), id(3), id(4)];
const NAMES: Record<string, string> = { [ANN]: 'ann', [BEN]: 'ben', [CAT]: 'cat', [DAN]: 'dan' };
const GAME = 'sproto-racer';
const OP = { HELLO: 1, WELCOME: 2, READY: 3, START: 4, RESULT: 7, ERROR: 19, REMATCH: 20, REMATCH_STATE: 21 };
const RATE = 60;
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
interface Rematch { phase: string; waitS: number; matchId?: string; name?: string; reason?: string }

let mod!: LoadedModule;
/** The accounts that online races are off for. */
let offFor: string[] = [];
/** A server whose match state behaves as in Nakama. One lap, and few karts where a race is run to the end: that takes a second here. */
function server(seats = 6): LoadedModule {
  mod = loadModule({ clock: NOW, gojaState: true });
  offFor = [];
  mod.nk.onSql('FROM game.server_flags', (args) => [{ result: JSON.stringify(args[0] === 'racer_online' && offFor.length
    ? { state: 'percent', allowlist: [ANN, BEN, CAT, DAN].filter((who) => !offFor.includes(who)), percent: 0 } : { state: 'on', allowlist: [], percent: 0 }) }]);
  Object.assign(mod.global.RacerProto as object, { LAPS: 1, SEATS: seats });
  return mod;
}
server();
const proto = () => mod.global.RacerProto as { NET_VERSION: string; SIM_VERSION: string; MAX_ROOMS: number };
const content = plain((mod.global.RacerSim as { contentManifest(): { cars: { id: string }[]; drivers: string[]; circuits: { id: string }[] } }).contentManifest());
const adapterOf = () => (mod.global.PartyTravel as { adapterOf(game: string): Adapter | null }).adapterOf(GAME)!;
const game = (userId: string) => ({ userId, vars: { scope: 'game', game: GAME, sid: id(99) } });
const user = (userId: string, socket = 's1') => presence(userId, NAMES[userId] ?? `player ${userId.slice(-2)}`, `${userId.slice(-3)}-${socket}`);
const refused = (rejectMessage: string) => ({ accept: false, rejectMessage });
const slots = () => [...mod.nk.storage].filter(([key]) => key.startsWith('sproto_racer/')).map(([key, row]) => [key.split('/')[1], row.value.matchId]);

/** A race room, driven. Joining, HELLO and READY are what the game's page does. */
class Party {
  readonly m: MatchDriver;
  constructor(readonly matchId: string) { this.m = mod.driver(matchId); }
  get phase(): string { return (this.m.state as { phase: string }).phase; }
  come(userId: string, socket = 's1'): Presence {
    const who = user(userId, socket);
    assert.deepEqual(plain(this.m.join([who], game(userId))), [{ accept: true }], `${NAMES[userId]} comes in`);
    return who;
  }
  knock(userId: string): object { return plain(this.m.joinAttempt(user(userId, 'x'), game(userId))); }
  hello(...who: Presence[]): void {
    this.m.loop(who.map((sender) => ({ sender, opCode: OP.HELLO, data: { v: proto().NET_VERSION, sim: proto().SIM_VERSION, car: content.cars[0]!.id, driver: content.drivers[0]! } })));
  }
  ready(...who: Presence[]): void { this.m.loop(who.map((sender) => ({ sender, opCode: OP.READY, data: { ready: true } }))); }
  again(...who: Presence[]): void { this.m.loop(who.map((sender) => ({ sender, opCode: OP.REMATCH, data: { yes: true } }))); }
  /** They come in and have a place in the lobby. */
  fill(...users: string[]): Presence[] {
    const here = users.map((userId) => this.come(userId));
    this.hello(...here);
    return here;
  }
  drop(userId: string): boolean { return adapterOf().drop(mod.nk, mod.logger, this.matchId, userId); }
  seconds(count: number): boolean { return this.m.ticks(Math.round(count * RATE)); }
  /** What one player was sent with this opcode. */
  sent<T = Record<string, unknown>>(op: number, userId: string): T[] {
    return this.m.dispatcher.broadcasts.filter((message) => message.opCode === op && [...(message.presences ?? [])].some((p) => p.userId === userId))
      .map((message) => JSON.parse(message.data) as T);
  }
  errors(userId: string): unknown[] { return this.sent(OP.ERROR, userId).map((body) => body.error); }
  /** Who has a kart, in the order of the seats. */
  karts(): string[] {
    const start = this.m.dispatcher.broadcasts.find((message) => message.opCode === OP.START);
    assert.ok(start, 'the race has started');
    return (JSON.parse(start.data) as { race: { seats: { kind: string; name: string }[] } }).race.seats.filter((seat) => seat.kind === 'remote').map((seat) => seat.name);
  }
  toTheFlag(): void {
    for (let n = 0; n < 20000 && this.phase !== 'finished'; n += 1) assert.ok(this.m.loop([]));
    assert.equal(this.phase, 'finished');
  }
  offers(userId: string): string[] { return this.sent<Rematch>(OP.REMATCH_STATE, userId).map((body) => body.phase + (body.reason ? ` ${body.reason}` : '')); }
}

const request = (roster: string[]): Room => ({
  travelId: id(50), leaderId: roster[0]!, roster, names: Object.fromEntries(roster.map((who) => [who, NAMES[who] ?? who])), options: {},
});
/** The room of a trip. Nobody has arrived yet. */
const trip = (...roster: string[]) => new Party(adapterOf().open(mod.ctx(game(roster[0]!)), mod.logger, mod.nk, request(roster)));
/** The room the group races in next. */
const nextOf = (party: Party, userId = ANN) => new Party(party.sent<Rematch>(OP.REMATCH_STATE, userId).filter((body) => body.phase === 'started').at(-1)!.matchId!);

// ---- the adapter: its values and its refusals
{
  const adapter = adapterOf();
  assert.ok(adapter, 'Sproto Racer has a room for a party');
  assert.deepEqual([adapter.game, adapter.room, adapter.min, adapter.seats, adapter.flag], [GAME, 'private', 2, 6, 'party_racer']);
  assert.ok(adapter.seats <= (mod.global.GameRegistry as { get(id: string): { seats: number } }).get(GAME).seats);
  assert.deepEqual(plain(adapter.versions()), { version: proto().NET_VERSION, simVersion: proto().SIM_VERSION }, 'the pins of racer.room_join, under the same names');

  offFor = [BEN];
  mod.nk.localcache.clear();
  assert.deepEqual([ANN, BEN].map((who) => adapter.member(mod.nk, mod.logger, who)), ['', 'not_open'], 'online races are open to one of them only');
  offFor = [];

  const check = (options: Record<string, string | number> = {}) => adapter.check(mod.ctx({}), mod.logger, mod.nk, options);
  assert.equal(check(), '');
  for (const options of [{ courseId: 'track01' }, { maxSeats: 2 }] as Record<string, string | number>[]) assert.equal(check(options), 'bad_options');
  mod.call('maint.begin', {}, { deadline: Math.floor(NOW / 1000) + 60 });
  assert.equal(check(), 'maintenance');
  mod.call('maint.end', {}, {});
  const version = proto().SIM_VERSION;
  Object.assign(proto(), { SIM_VERSION: 'other' });
  assert.equal(check(), 'version_mismatch');
  Object.assign(proto(), { SIM_VERSION: version });
  for (let n = 1; n < proto().MAX_ROOMS; n += 1) trip(ANN, BEN);
  assert.equal(check(), '', 'one place is left on the node');
  trip(ANN, BEN);
  assert.equal(check(), 'busy');
  assert.throws(() => trip(ANN, BEN), /busy/, 'also when the last place goes between the two');
  assert.equal(slots().length, proto().MAX_ROOMS);

  // Only a parsed {"ok":true} is a yes.
  const answers = (answer: () => string) => adapter.drop({ matchSignal: answer }, mod.logger, 'm', BEN);
  assert.equal(answers(() => '{"ok":true}'), true);
  for (const no of [`drop:${BEN}`, '', '{}', '{"ok":1}', '{"ok":false}', 'true', 'null', '[]']) assert.equal(answers(() => no), false, no);
  assert.equal(answers(() => { throw new Error('match not found'); }), false);
}

// ---- the room is made with exactly the parameters of the contract's Racer row, and nothing but its id leads to it
{
  server();
  const real = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;
  const made: unknown[] = [];
  mod.nk.matchCreate = (module: string, params: Record<string, string>) => { made.push([module, plain(params)]); return real(module, params); };
  const party = trip(ANN, BEN, CAT);
  assert.deepEqual(made, [['sproto_racer', {
    private: '1', party: '1', host: '', code: '', courseId: '', maxSeats: '6', slot: '0', roster: JSON.stringify([ANN, BEN, CAT]), waitS: '60',
  }]]);
  mod.nk.matchCreate = real;
  assert.deepEqual(slots(), [['slot:0', party.matchId]], 'a place on the node, and no code');

  const label = JSON.parse(party.m.match.label) as { open: boolean; private: boolean; courseId: string };
  assert.deepEqual([label.open, label.private], [false, true]);
  assert.ok(content.circuits.some((circuit) => circuit.id === label.courseId), 'the server picked the circuit');
  // What quick play looks for, and the queue. Neither leads here, for strangers or for the friends themselves.
  const found = (mod.nk.matchList as (...args: unknown[]) => unknown[])(10, true, null, null, null, '+label.kind:sproto_racer +label.open:T');
  assert.deepEqual(found, []);
  const properties = { game: GAME, mode: 'race', version: proto().NET_VERSION, simVersion: proto().SIM_VERSION };
  const quick = mod.matchmake([{ presence: user(ANN), properties }, { presence: user(DAN), properties }])!;
  assert.notEqual(quick, party.matchId);
  assert.equal(adapterOf().drop(mod.nk, mod.logger, quick, ANN), false, 'a quick race knows no drop');
  const own = mod.call<{ matchId: string; code: string }>('racer.room_create', game(ANN), {});
  assert.equal(adapterOf().drop(mod.nk, mod.logger, own.matchId, ANN), false, 'nor does a room with a code');
  assert.equal(mod.call<{ error: string }>('racer.room_join', game(DAN), { code: '' }).error, 'room_not_found');

  // The room gives its place back when it closes.
  party.seconds(32);
  assert.ok(!slots().some(([, matchId]) => matchId === party.matchId));

  // Anything that fails after the place was taken gives it back, and the hub hears it.
  const free = slots();
  mod.nk.matchCreate = () => { throw new Error('no match'); };
  assert.throws(() => trip(ANN, BEN), /no match/);
  assert.deepEqual(slots(), free);
  mod.nk.matchCreate = real;
  const write = mod.nk.storageWrite as (rows: { value: { matchId: string } }[]) => unknown;
  mod.nk.storageWrite = (rows: { value: { matchId: string } }[]) => { if (rows[0]!.value.matchId) throw new Error('db down'); return write(rows); };
  assert.throws(() => trip(ANN, BEN), /db down/);
  assert.deepEqual(slots(), free);
  mod.nk.storageWrite = write;
}

// ---- 20r. nobody but the roster, for as long as the room lives, and in the next race too
{
  server(3);
  const party = trip(ANN, BEN, CAT);
  const outside = (room: Party, when: string) => {
    assert.deepEqual(room.knock(DAN), refused(room.phase === 'lobby' ? 'not_admitted' : 'race_started'), when);
    // What lets somebody into a room with a code does nothing here.
    assert.equal(room.m.signal(`admit:${DAN}`), '{"ok":false,"error":"room_closed"}', when);
    assert.deepEqual(room.knock(DAN), refused(room.phase === 'lobby' ? 'not_admitted' : 'race_started'), when);
  };
  outside(party, 'nobody is there yet');
  const [ann, ben] = party.fill(ANN, BEN);
  outside(party, 'two are there');
  party.hello(user(DAN));
  assert.deepEqual(party.sent(OP.WELCOME, DAN), [], 'a message from outside does nothing');
  const cat = party.come(CAT);
  party.hello(cat);
  party.m.leave([ben!]);
  outside(party, 'one of them is away');
  const back = party.come(BEN, 's2');
  party.hello(back);
  party.ready(ann!, back, cat);
  assert.deepEqual(party.karts(), ['ann', 'cat', 'ben']);
  outside(party, 'in the race');
  party.m.leave([cat]);
  party.toTheFlag();
  outside(party, 'after it');

  party.again(ann!);
  const next = nextOf(party);
  outside(next, 'the next race waits');
  outside(party, 'and the old room is still open');
  const again = next.fill(ANN, BEN);
  next.ready(...again);
  assert.deepEqual(next.karts(), ['ann', 'ben']);
  outside(next, 'the next race runs');

  // An empty roster means nobody.
  const empty = trip(ANN, BEN);
  for (const who of [ANN, BEN]) assert.equal(empty.drop(who), true);
  for (const who of [ANN, BEN, CAT, DAN]) assert.deepEqual(empty.knock(who), refused('not_admitted'));
  assert.equal(empty.drop(DAN), true, 'somebody who was never on the list');
  assert.equal(empty.seconds(32), false, 'and the room closes');
}

// The checks at the door are those of every race: the switch, the version, the game.
{
  server();
  const party = trip(ANN, BEN);
  const knock = (metadata: Record<string, string>, ctx: object = game(ANN)) => plain(party.m.joinAttempt(user(ANN), ctx, metadata));
  assert.deepEqual(knock({ version: 'old' }), refused('version_mismatch'));
  assert.deepEqual(knock({ simVersion: 'old' }), refused('sim_version_mismatch'));
  assert.deepEqual(knock({}, { userId: ANN, vars: { scope: 'hub' } }), refused('wrong_scope'));
  offFor = [BEN];
  mod.nk.localcache.clear();
  assert.deepEqual(party.knock(BEN), refused('online_off'));
  assert.deepEqual(party.knock(ANN), { accept: true });
}

// ---- 21r. six friends: all get in, nobody starts before the last one is there and ready
{
  server();
  const six = [ANN, BEN, CAT, DAN, id(5), id(6)];
  const party = trip(...six);
  const five = party.fill(...six.slice(0, 5));
  party.ready(...five);
  party.seconds(20);
  assert.equal(party.phase, 'lobby');
  const last = party.come(six[5]!);
  party.hello(last);
  party.seconds(5);
  assert.equal(party.phase, 'lobby', 'the last one is there and not ready');
  party.ready(last);
  assert.equal(party.phase, 'starting', 'then it starts at once');
  assert.equal(party.karts().length, 6);
}

// ---- 22r. a friend who is missing
{
  server();
  // The first one is ready and does not start alone. After 60 s the race starts without the one who is missing.
  const party = trip(ANN, BEN);
  const [ann] = party.fill(ANN);
  party.ready(ann!);
  party.seconds(59);
  assert.equal(party.phase, 'lobby');
  party.seconds(2);
  assert.notEqual(party.phase, 'lobby');
  assert.deepEqual(party.karts(), ['ann']);
  assert.deepEqual(party.knock(BEN), refused('race_started'), 'a late friend hears why');

  // Two are ready, the third is missing: the same. After the 60 s it is still up to everybody who is there.
  const three = trip(ANN, BEN, CAT);
  const [a, b] = three.fill(ANN, BEN);
  three.ready(a!);
  three.seconds(70);
  assert.equal(three.phase, 'lobby', 'one of the two is not ready');
  three.ready(b!);
  three.seconds(1);
  assert.deepEqual(three.karts(), ['ann', 'ben']);

  // Let in just before the end, with HELLO still on its way: the start holds back for a moment.
  const close = trip(ANN, BEN);
  const [first] = close.fill(ANN);
  close.ready(first!);
  close.seconds(59.5);
  const late = close.come(BEN);
  close.seconds(3);
  assert.equal(close.phase, 'lobby');
  close.hello(late);
  close.ready(late);
  assert.deepEqual(close.karts(), ['ann', 'ben']);

  // They stay in the plaza: whoever is there and ready starts at once, alone if need be.
  for (const others of [[], [CAT]]) {
    const smaller = trip(ANN, BEN, ...others);
    const here = smaller.fill(ANN, ...others);
    smaller.ready(...here);
    smaller.seconds(5);
    assert.equal(smaller.phase, 'lobby');
    assert.equal(smaller.drop(BEN), true);
    smaller.seconds(1);
    assert.deepEqual(smaller.karts(), ['ann', ...others.map((who) => NAMES[who])]);
  }
  // Dropped before anybody is ready: then the last READY starts it.
  const early = trip(ANN, BEN, CAT);
  early.drop(CAT);
  const two = early.fill(ANN, BEN);
  early.ready(two[0]!);
  early.seconds(3);
  assert.equal(early.phase, 'lobby');
  early.ready(two[1]!);
  early.seconds(1);
  assert.deepEqual(early.karts(), ['ann', 'ben']);

  // A friend who was there and went away is waited for like one who never came.
  const away = trip(ANN, BEN);
  const pair = away.fill(ANN, BEN);
  away.ready(pair[0]!);
  away.m.leave([pair[1]!]);
  away.seconds(20);
  assert.equal(away.phase, 'lobby');
  const back = away.come(BEN, 's2');
  away.hello(back);
  away.ready(back);
  assert.deepEqual(away.karts(), ['ann', 'ben']);
}

// ---- a page that loads again in the lobby: the others wait 30 s for it, also when the 60 s are over
{
  server();
  // Cat never comes. Ben has to leave the lobby after the 60 s, and Ann is ready.
  const lobby = () => {
    const party = trip(ANN, BEN, CAT);
    const [ann, ben] = party.fill(ANN, BEN);
    party.ready(ann!);
    party.seconds(70);
    party.m.leave([ben!]);
    return party;
  };
  const party = lobby();
  party.seconds(29);
  assert.equal(party.phase, 'lobby');
  const back = party.come(BEN, 's2');
  party.hello(back);
  party.seconds(40);
  assert.equal(party.phase, 'lobby', 'he is there again, and not ready');
  party.ready(back);
  party.seconds(1);
  assert.deepEqual(party.karts(), ['ann', 'ben']);

  // Back and ready after a few seconds: the race starts then, not when the 30 s are over.
  const quick = lobby();
  quick.seconds(3);
  const soon = quick.come(BEN, 's2');
  quick.hello(soon);
  quick.ready(soon);
  quick.seconds(1);
  assert.deepEqual(quick.karts(), ['ann', 'ben']);

  // He does not come back.
  const gone = lobby();
  gone.seconds(29);
  assert.equal(gone.phase, 'lobby');
  gone.seconds(2);
  assert.deepEqual(gone.karts(), ['ann']);

  // He is removed from the party meanwhile: nobody waits.
  const kicked = lobby();
  kicked.seconds(5);
  assert.equal(kicked.phase, 'lobby');
  kicked.drop(BEN);
  kicked.seconds(1);
  assert.deepEqual(kicked.karts(), ['ann']);

  // The 30 s also count from just before the 60 s are over.
  const early = trip(ANN, BEN);
  const [first, second] = early.fill(ANN, BEN);
  early.ready(first!);
  early.seconds(50);
  early.m.leave([second!]);
  early.seconds(29);
  assert.equal(early.phase, 'lobby');
  early.seconds(2);
  assert.deepEqual(early.karts(), ['ann']);
}

// ---- a reload in the race: the kart is kept, and the page comes back to it
{
  server();
  const party = trip(ANN, BEN);
  const [ann, ben] = party.fill(ANN, BEN);
  party.ready(ann!, ben!);
  party.seconds(10);
  assert.equal(party.phase, 'race');
  party.m.leave([ben!]);
  party.seconds(5);
  const back = party.come(BEN, 's2');
  party.hello(back);
  assert.deepEqual(party.sent(OP.WELCOME, BEN).at(-1)!.you, 1);
}

// ---- 23r. drop:<user> for somebody who is in the room
{
  server();
  // With a place in the lobby they keep it, and the start waits until they are ready too.
  const party = trip(ANN, BEN);
  const [ann, ben] = party.fill(ANN, BEN);
  assert.equal(party.drop(BEN), true);
  party.ready(ann!);
  party.seconds(70);
  assert.deepEqual([party.phase, party.m.dispatcher.kicks, party.errors(BEN)], ['lobby', [], []], 'nobody is put out, and nobody starts without them');
  // A second page takes over from the first. They were never away.
  const tab = party.come(BEN, 's2');
  party.m.leave([ben!]);
  party.hello(tab);
  party.ready(tab);
  assert.deepEqual(party.karts(), ['ann', 'ben']);
  // In the race a lost connection has its kart, for a dropped player as well.
  party.seconds(5);
  party.m.leave([tab]);
  assert.equal(party.drop(BEN), true);
  party.seconds(2);
  const back = party.come(BEN, 's3');
  party.hello(back);
  assert.equal(party.sent(OP.WELCOME, BEN).at(-1)!.phase, 'race');

  // They leave the lobby: no way back, and nobody waits for them.
  const leaving = trip(ANN, BEN, CAT);
  const [a, b, c] = leaving.fill(ANN, BEN, CAT);
  leaving.ready(a!, c!);
  leaving.drop(BEN);
  leaving.m.leave([b!]);
  assert.deepEqual(leaving.knock(BEN), refused('not_admitted'));
  leaving.seconds(1);
  assert.deepEqual(leaving.karts(), ['ann', 'cat']);
  assert.deepEqual(leaving.knock(BEN), refused('race_started'));

  // In the room, but without a place yet: they get none, and nobody waits for them either.
  const early = trip(ANN, BEN);
  const first = early.fill(ANN)[0]!;
  early.ready(first);
  const without = early.come(BEN);
  early.drop(BEN);
  early.hello(without);
  assert.deepEqual([early.errors(BEN), early.sent(OP.WELCOME, BEN)], [['not_admitted'], []]);
  early.seconds(1);
  assert.deepEqual(early.karts(), ['ann']);
  early.hello(without);
  assert.deepEqual(early.errors(BEN).at(-1), 'room_full', 'nor a kart');

  // Let in, and dropped before the socket is there.
  const between = trip(ANN, BEN);
  assert.deepEqual(between.knock(BEN), { accept: true });
  between.drop(BEN);
  const late = user(BEN, 'x');
  (mod.registered.matches.get('sproto_racer')!.matchJoin as (...args: unknown[]) => unknown)(
    mod.ctx({ matchId: between.matchId }), mod.logger, mod.nk, between.m.dispatcher, 0, between.m.state, [late]);
  assert.deepEqual(plain(between.m.dispatcher.kicks), [[late]]);
  between.hello(late);
  assert.deepEqual(between.sent(OP.WELCOME, BEN), []);
  assert.deepEqual(between.knock(BEN), refused('not_admitted'));
}

// ---- once more: the friends who are still there, with the same settings, and as a party's room again
{
  server(4);
  const real = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;
  const made: Record<string, string>[] = [];
  mod.nk.matchCreate = (module: string, params: Record<string, string>) => { made.push(plain(params)); return real(module, params); };
  const party = trip(ANN, BEN, CAT, DAN);
  const here = party.fill(ANN, BEN, CAT, DAN);
  party.ready(...here);
  const [ann, ben, cat, dan] = here;
  // Dan is kicked during the race and stays to the end. Cat's connection is lost.
  party.drop(DAN);
  party.toTheFlag();
  party.m.leave([cat!]);
  assert.deepEqual([ANN, BEN, DAN].map((who) => party.offers(who)), [['open'], ['open'], ['closed not_admitted']]);
  party.again(dan!);
  assert.equal(made.length, 1, 'his request makes no race');
  assert.deepEqual(party.offers(DAN), ['closed not_admitted', 'closed not_admitted']);

  party.again(ann!);
  const course = (JSON.parse(party.m.match.label) as { courseId: string }).courseId;
  assert.deepEqual(made[1], {
    private: '1', party: '1', host: '', code: '', courseId: course, maxSeats: '6', slot: '0',
    roster: JSON.stringify([ANN, BEN]), rematch: JSON.stringify([ANN, BEN, CAT]), waitS: '30',
  });
  const next = nextOf(party);
  assert.deepEqual(slots(), [['slot:0', next.matchId]]);
  assert.deepEqual([party.offers(BEN), party.offers(DAN).slice(2)], [['open', 'started'], ['closed not_admitted']]);
  assert.ok(!party.sent<Rematch>(OP.REMATCH_STATE, DAN).some((body) => body.matchId), 'he is not told where the race is');
  assert.deepEqual(next.knock(DAN), refused('not_admitted'));
  // Cat had a kart and comes back: her page is told, and she may come along.
  const back = party.come(CAT, 's2');
  party.hello(back);
  assert.deepEqual(party.offers(CAT), ['open', 'started']);

  // The party knows the first room only. A drop goes on from there.
  const [a2] = next.fill(ANN);
  next.ready(a2!);
  next.seconds(5);
  assert.equal(next.phase, 'lobby', 'Ben is still on his way');
  assert.equal(party.drop(BEN), true);
  assert.deepEqual(next.knock(BEN), refused('not_admitted'));
  next.seconds(1);
  assert.deepEqual(next.karts(), ['ann']);
  assert.ok(ben);

  // A next room that did not confirm: the hub hears it and tells the first room again.
  const signal = mod.nk.matchSignal as (matchId: string, data: string) => string;
  mod.nk.matchSignal = (matchId: string, data: string) => (matchId === next.matchId ? '{"error":"busy"}' : signal(matchId, data));
  assert.equal(party.drop(CAT), false);
  mod.nk.matchSignal = signal;
  assert.equal(party.drop(CAT), true);
  next.m.terminate();
  assert.equal(party.drop(ANN), true, 'there is no next room to tell any more');
}

// ---- once more, and one of them does not come: 30 s, as in every race again
{
  server(3);
  const party = trip(ANN, BEN);
  const [ann, ben] = party.fill(ANN, BEN);
  party.ready(ann!, ben!);
  party.toTheFlag();
  // Dropped after the finish: the offer is taken back.
  party.drop(BEN);
  assert.deepEqual(party.offers(BEN), ['open', 'closed not_admitted']);
  party.again(ann!);
  const alone = nextOf(party);
  const [a2] = alone.fill(ANN);
  alone.ready(a2!);
  assert.equal(alone.phase, 'starting', 'nobody else is waited for');

  const other = trip(ANN, BEN);
  const pair = other.fill(ANN, BEN);
  other.ready(...pair);
  other.toTheFlag();
  other.again(pair[1]!);
  const next = nextOf(other);
  const [b2] = next.fill(BEN);
  next.ready(b2!);
  next.seconds(29);
  assert.equal(next.phase, 'lobby');
  next.seconds(2);
  assert.deepEqual(next.karts(), ['ben']);

  // Both came along, and one page loads again after those 30 s.
  const third = trip(ANN, BEN);
  const both = third.fill(ANN, BEN);
  third.ready(...both);
  third.toTheFlag();
  third.again(both[0]!);
  const later = nextOf(third);
  const [a3, b3] = later.fill(ANN, BEN);
  later.ready(a3!);
  later.seconds(40);
  later.m.leave([b3!]);
  later.seconds(20);
  assert.equal(later.phase, 'lobby');
  const b4 = later.come(BEN, 's2');
  later.hello(b4);
  later.ready(b4);
  later.seconds(1);
  assert.deepEqual(later.karts(), ['ann', 'ben']);
}

console.log('racer party tests ok');
