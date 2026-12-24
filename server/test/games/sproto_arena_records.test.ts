// The record of an online duel for the check (docs/games/sproto-arena.md, "The record"): with the flags off every
// message is as before, with them on too but for `record` and `checking`, and what is stored is what the hub
// passed on. The format is docs/DUEL-CHECK.md in the sproto-duel repo.
// On a real Postgres: server/test/pg/duel_records.test.ts. On a real Nakama: server/test/rt/duel_record.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadModule, plain, type LoadedModule } from '../unit/harness';
import { readFrames, type DuelRecord } from './duel_frames';
import { FIRST_TICK, GAME, OP, P, frame, open, piece, playScript, result, round, sameDice, say, uid, type Room, type Script, type Sims } from './sproto_arena_script';

const SIM = '74916ea3f019da06';
const BOTH: Sims = [SIM, SIM];
const ON = { check_duel: 'on', check_pays: 'on' };

interface Stored { game: string; matchId: string; sim: string; players: string[]; title: boolean[]; said: Record<string, unknown>; record: DuelRecord }
interface World { mod: LoadedModule; stored: Stored[]; kept(): string[] }

/** `queue`: what game.check_add answers, or an error it throws. Players from 900 on have no account. */
function world(flags: Record<string, string>, queue: () => string = () => 'stored'): World {
  const mod = loadModule({ transform: sameDice, gojaState: true, clock: Date.UTC(2027, 0, 1) });
  const stored: Stored[] = [];
  mod.nk.onSql('game.server_flags', ([key]) => [{ result: JSON.stringify({ state: flags[key as string] ?? 'off', allowlist: [], percent: 0 }) }]);
  mod.nk.onSql('game.check_add(', ([game, matchId, sim, a, b, titleA, titleB, said, record]) => {
    const answer = queue();
    if (answer === 'stored') stored.push({ game, matchId, sim, players: [a, b], title: [titleA, titleB], said: JSON.parse(said as string), record: JSON.parse(record as string) } as Stored);
    return [{ result: answer }];
  });
  for (let n = 1; n < 900; n += 1) mod.nk.accounts.set(uid(n), { user: { userId: uid(n), username: `p${n}` }, email: `p${n}@example.test` });
  return { mod, stored, kept: () => plain((mod.global.SprotoRecord as { kept(): string[] } | undefined)?.kept() ?? ['no records']) };
}

let failed = 0;
/** Each case for itself, so that one run names all that a change breaks. */
function test(name: string, run: () => void): void {
  try {
    run();
  } catch (e) {
    failed += 1;
    console.error(`FAILED ${name}\n${String(e)}`);
  }
}

// ---------------------------------------------------------------- the messages, before and now
const before = JSON.parse(readFileSync(new URL('./sproto_arena_before.json', import.meta.url), 'utf8')) as Script;
// One query is not as before: the row of a finished match is written under locks of its own, and then read.
before.sql = before.sql.flatMap((text) => (text.startsWith('WITH lock AS (SELECT pg_advisory_xact_lock(') ? ['the row', 'SELECT paid FROM game.sproto_pvp_result WHERE match_id = $1'] : [text]));
const play = (mod: LoadedModule, sims?: Sims, clean?: (data: string) => string): Script => {
  const now = playScript(mod, sims, clean);
  return { ...now, sql: now.sql.map((text) => (text.startsWith('DO $pay$ BEGIN PERFORM pg_advisory_xact_lock(') ? 'the row' : text)) };
};

test('pages of before the change', () => {
  assert.deepEqual(play(world({}).mod), before, 'every message and every query as it was');
});
test('pages that name their simulation, with the flag off', () => {
  const w = world({ check_pays: 'on', check_arcade: 'on' });
  const off = play(w.mod, BOTH);
  assert.deepEqual(off.matches, before.matches, 'every message as it was');
  assert.deepEqual(off.sql.filter((text) => !text.startsWith("SELECT jsonb_build_object('state', state")), before.sql, 'and every query, but for the flag itself');
  assert.deepEqual([w.stored.length, w.kept()], [0, []]);
});
test('recorded matches', () => {
  const w = world(ON);
  const now = play(w.mod, BOTH, (data) => data.replace(',"record":true}', '}').replace(',"checking":true}', '}'));
  const { 'message 26': _asBefore, ...rest } = before.matches;
  const { 'message 26': pieces, ...played } = now.matches;
  assert.deepEqual(played, rest, 'every message as it was, without the two new fields');
  assert.deepEqual(pieces!.slice(-4).map((line) => line.split(' ')[0]), ['#', '11', '#', '10'], 'pieces are not among the four messages of a tick');
  assert.deepEqual(w.stored.map((row) => `${String(row.said.status)} ${String(row.said.reason)}`), [
    'verified agreed', 'verified agreed', 'verified agreed', 'verified agreed', 'disputed implausible', 'disputed results_differ', 'draw draw',
    'disputed no_result', 'disputed no_result', 'verified agreed',
  ], 'no forfeit, no time-out and no shutdown is stored');
  assert.equal(new Set(w.stored.map((row) => row.matchId)).size, 10, 'a rematch has a record of its own');
  const running = [...w.mod.nk.matches.values()].filter((m) => m.module === 'sproto_arena' && !m.ended && (m.state as { phase: string }).phase === 'playing');
  assert.equal(running.length, 1);
  assert.deepEqual(w.kept(), running.map((m) => m.matchId), 'every ending frees the record: only the match that still runs has one');
});

// ---------------------------------------------------------------- what stands in a record
const w = world(ON);
let players = 0;
const duel = (sims: Sims = BOTH, where: World = w): Room => open(where.mod, (players += 1), (players += 1), sims);
const sent = (r: Room, op: number) => r.m.dispatcher.sent<Record<string, unknown>>(op).map((x) => plain(x.body));
const stored = (r: Room, where: World = w): Stored | undefined => where.stored.find((row) => row.matchId === r.m.match.matchId);
/** Two rounds won by `winner`, then what each seat says; `null` says nothing. Returns the OUTCOME. */
function finish(r: Room, winner: number, says?: (object | null)[]): Record<string, unknown> {
  const wins = (n: number) => (winner ? [0, n] : [n, 0]);
  r.play(300);
  r.loop(say(r.host(), OP.ROUND, round(1, winner, wins(1))));
  r.play(300);
  r.loop(say(r.host(), OP.ROUND, round(2, winner, wins(2))));
  (says ?? [0, 1].map(() => result(winner, wins(2), 2))).forEach((said, seat) => { if (said) r.loop(say(r.seats[seat]!, OP.RESULT, said)); });
  for (let i = 0; i < 500 && !sent(r, OP.OUTCOME).length; i += 1) r.loop();
  return sent(r, OP.OUTCOME)[0]!;
}
/** The frames that reached the host's page, the first copy of each, with the hub tick they came at. */
function atHost(r: Room): { t: number; f: number[] }[] {
  const seen = new Set<number>();
  return r.m.dispatcher.broadcasts.filter((x) => x.opCode === OP.INPUT).flatMap((x) => {
    const { t, f } = JSON.parse(x.data) as { t: number; f: number[] };
    return Array.from({ length: f.length / 8 }, (_, i) => f.slice(8 * i, 8 * i + 8)).filter(([tick]) => !seen.has(tick!) && seen.add(tick!)).map((one) => ({ t: (t - FIRST_TICK) / 2, f: one }));
  });
}

test('an agreed duel', () => {
  const r = duel();
  const [a, b] = r.seats.map((p) => p.userId);
  assert.deepEqual(sent(r, OP.START).map((start) => start.record), [true, true], 'both pages hear that the match is recorded');
  assert.deepEqual(finish(r, 0), { status: 'verified', winnerSeat: 0, reason: 'agreed', paid: {}, balances: {} }, 'an agreed result does not wait for the check');
  const { record, ...row } = stored(r)!;
  const results = [result(0, [2, 0], 2), result(0, [2, 0], 2)];
  assert.deepEqual(row, {
    game: 'sproto', matchId: r.m.match.matchId, sim: SIM, players: [a, b], title: [true, false],
    said: { status: 'verified', reason: 'agreed', winnerSeat: 0, hostSeat: r.hostSeat, results },
  });
  const passed = atHost(r);
  assert.equal(passed.length, 1204, 'two frames for each of 601 ticks, and the two before them');
  const { frames, pieces, ...rest } = record;
  assert.deepEqual(readFrames(frames), passed, 'every frame that was passed on, once, with its hub tick');
  // One a second. Number 9 fell into the loop of the first ROUND, in which the script sends nothing else.
  assert.deepEqual(pieces, Array.from({ length: 20 }, (_, n) => ({ t: 30 * n + 31, ...piece(n) })).filter((p) => p.n !== 9));
  assert.deepEqual(rest, { format: 1, sim: SIM, seed: r.start.seed, staffs: r.start.staffs, hostSeat: r.hostSeat, broken: [], results });
  assert.deepEqual([w.kept(), /pieces|frames/.test(Object.keys(r.m.state as object).join())], [[], false], 'nothing of it was in the match state');
});

test('disputed duels', () => {
  const win = (seat: number) => result(seat, seat ? [0, 2] : [2, 0], 2);
  type Says = 'host' | 'guest' | 'draw' | 'other score' | null;
  // What the page of the host and of the guest says, and whether a win of the host is paid: not when the guest's page
  // names itself or a draw. A win of the guest always is.
  const cases: [string, Says, Says, boolean][] = [
    ['a silent guest', 'host', null, true],
    ['a silent guest that won', 'guest', null, true],
    ['a silent host', null, 'guest', false],
    ['a silent host that won', null, 'host', true],
    ['each names itself', 'host', 'guest', false],
    ['each names the other', 'guest', 'host', true],
    ['another score', 'host', 'other score', true],
    ['a win and a draw', 'host', 'draw', false],
    ['a draw and a win', 'draw', 'host', true],
  ];
  for (const hostSeat of [0, 1]) {
    for (const [name, host, guest, hostEarns] of cases) {
      const what = `${name}, host in seat ${hostSeat}`;
      let r = duel();
      while (r.hostSeat !== hostSeat) { r.m.terminate(); r = duel(); }
      const said = (says: Says) => (says === null ? null : says === 'draw' ? result(null, [0, 0], 2) : says === 'other score' ? result(hostSeat, hostSeat ? [1, 2] : [2, 1], 3) : win(says === 'host' ? hostSeat : 1 - hostSeat));
      const says = hostSeat ? [said(guest), said(host)] : [said(host), said(guest)];
      const { status, checking, winnerSeat } = finish(r, 0, says);
      assert.deepEqual([status, winnerSeat, checking], ['disputed', null, true], what);
      const row = stored(r)!;
      assert.deepEqual([row.title[hostSeat], row.title[1 - hostSeat]], [hostEarns, true], what);
      // The check compares with a RESULT when there is one. Here only the replay decides.
      assert.deepEqual([row.said.results, row.record.results], [says, [null, null]], what);
    }
  }
  const r = duel();
  r.play(60);
  for (const p of r.seats) r.loop(say(p, OP.RESULT, win(1)));
  const row = stored(r)!;
  assert.deepEqual([sent(r, OP.OUTCOME)[0]!.reason, sent(r, OP.OUTCOME)[0]!.checking, row.said.results, row.record.results], ['implausible', true, [win(1), win(1)], [null, null]], 'an end that the ROUNDs do not show');
  assert.deepEqual(row.title, r.hostSeat ? [true, true] : [false, true]);
});

test('"checking" is only said when a confirmed win will count', () => {
  const silent = [result(0, [2, 0], 2), null];
  for (const [what, where, kept] of [
    ['check_pays off', world({ check_duel: 'on' }), 1],
    ['a full queue', world(ON, () => 'queue_full'), 0],
    ['a database that fails', world(ON, () => { throw new Error('away'); }), 0],
  ] as const) {
    const r = duel(BOTH, where);
    assert.deepEqual(finish(r, 0, silent), { status: 'disputed', winnerSeat: null, reason: 'no_result', paid: {}, balances: {} }, what);
    assert.equal(where.stored.length, kept, what);
    assert.equal(sent(duelThatEnds(where), OP.OUTCOME)[0]!.status, 'verified', `${what}: an agreed duel ends as ever`);
  }
});
function duelThatEnds(where: World): Room {
  const r = duel(BOTH, where);
  finish(r, 1);
  assert.deepEqual([sent(r, OP.REMATCH_STATE).length, where.kept()], [1, []]);
  return r;
}

test('matches that are not recorded', () => {
  const guests = open(w.mod, 901, 902, BOTH);
  assert.deepEqual([sent(guests, OP.START)[0]!.record, w.kept()], [undefined, []], 'two guests');
  for (const sim of [undefined, '', '../x', 'a'.repeat(65)]) {
    // Both host seats: the host's page decides, and the other one does not.
    for (const known of [0, 1]) {
      const r = duel([known === 0 ? SIM : sim, known === 1 ? SIM : sim]);
      assert.deepEqual(sent(r, OP.START).map((start) => start.record), r.hostSeat === known ? [true, true] : [undefined, undefined], `"${sim}" in seat ${1 - known}, host ${r.hostSeat}`);
      if (r.hostSeat === known) {
        r.m.terminate();
        continue;
      }
      r.m.dispatcher.clear();
      r.loop(...[0, 1, 2, 3].map((n) => say(r.host(), OP.PIECE, piece(n))), say(r.host(), OP.SNAPSHOT, {}));
      assert.equal(sent(r, OP.SNAPSHOT).length, 0, 'message 26 counts among the four, as before');
      assert.equal(finish(r, 0).status, 'verified');
      assert.equal(stored(r), undefined);
    }
  }
  assert.deepEqual(w.kept(), []);
  // The last HELLO of a page counts.
  for (const [first, last] of [[SIM, undefined], [undefined, SIM]]) {
    const pair = [P((players += 1)), P((players += 1))];
    const m = w.mod.driver(w.mod.matchmake(pair.map((presence) => ({ presence, properties: { game: 'sproto', v: '2' } })))!);
    pair.forEach((p, i) => m.join([p], GAME(players - 1 + i)));
    m.loop([first, last].flatMap((sim) => pair.map((p) => say(p, OP.HELLO, { v: '2', sim }))));
    m.loop(pair.map((p) => say(p, OP.ACCEPT, {})));
    assert.deepEqual(m.dispatcher.sent<{ record?: boolean }>(OP.START).map((start) => start.body.record), last ? [true, true] : [undefined, undefined]);
    m.terminate();
  }
  // What asks for the flags fails: the duel starts and ends without a record.
  const broken = world(ON);
  const get = broken.mod.nk.localcacheGet as (key: string) => unknown;
  broken.mod.nk.localcacheGet = (key: string) => { if (key.startsWith('guest:')) throw new Error('away'); return get(key); };
  const r = duel(BOTH, broken);
  assert.deepEqual([sent(r, OP.START)[0]!.record, broken.kept(), finish(r, 1).status, broken.stored.length], [undefined, [], 'verified', 0]);
});

test('the host\'s pieces', () => {
  const r = duel();
  const [host, guest] = [r.host(), r.guest()];
  r.loop(say(host, OP.PIECE, piece(0)), say(guest, OP.PIECE, piece(1)), say(host, OP.PIECE, piece(0)));
  r.loop(say(host, OP.PIECE, piece(1)), say(host, OP.PIECE, { ...piece(1), h: 'second copy' }));
  // Number 2 never comes, 3 comes late, and 2 after it is too late.
  for (let i = 0; i < 99; i += 1) r.loop();
  r.loop(say(host, OP.PIECE, piece(3)), say(host, OP.PIECE, piece(2)));
  // Not the shape of a piece.
  for (const bad of ['x', 'null', '[]', '7', { ...piece(4), n: '4' }, { ...piece(4), n: 4.5 }, { ...piece(4), i: ['a'] }, { ...piece(4), i: ['a', 1] }, { ...piece(4), g: [1, 'x'] }, { ...piece(4), g: 1 }, { ...piece(4), h: 5 }, { ...piece(4), h: 'x'.repeat(2560) }]) {
    r.loop(say(host, OP.PIECE, bad));
  }
  r.loop({ sender: host, opCode: OP.PIECE, data: new Uint8Array([0xff, 0xfe, 0x7b]) as never });
  r.loop(say(host, OP.PIECE, { ...piece(4), h: 'x'.repeat(2500 - JSON.stringify(piece(4)).length), more: 'is left out' }));
  // After a stall: eight of them, and with them what the hub takes besides.
  r.m.dispatcher.clear();
  r.loop(...Array.from({ length: 10 }, (_, k) => say(host, OP.PIECE, piece(5 + k))), ...[1, 2, 3, 4, 5].map((k) => say(host, OP.SNAPSHOT, { k })));
  assert.equal(sent(r, OP.SNAPSHOT).length, 4);
  const last = r.t;
  assert.equal(r.m.dispatcher.broadcasts.some((x) => x.opCode === OP.PIECE), false, 'none is passed on');
  r.play(400);
  r.loop(say(host, OP.ROUND, round(1, 0, [1, 0])));
  r.loop(say(host, OP.ROUND, round(2, 0, [2, 0])));
  r.loop(...r.seats.map((p) => say(p, OP.RESULT, result(0, [2, 0], 2))));
  const pieces = stored(r)!.record.pieces;
  assert.deepEqual(pieces.slice(0, 3), [{ t: 1, ...piece(0) }, { t: 2, ...piece(1) }, { t: 102, ...piece(3) }]);
  assert.deepEqual([pieces[3]!.n, Object.keys(pieces[3]!)], [4, ['t', 'n', 'i', 'g', 'h']]);
  assert.deepEqual(pieces.filter((p) => p.t === last).map((p) => p.n), [5, 6, 7, 8, 9, 10, 11, 12]);

  const without = duel();
  without.start.record = false; // A page that sends none.
  assert.equal(finish(without, 0, [result(0, [2, 0], 2), null]).checking, undefined);
  assert.equal(stored(without), undefined, 'without pieces there is nothing to check');
});

test('a player who comes back', () => {
  const r = duel();
  const guest = 1 - r.hostSeat;
  r.play(100);
  r.leave(guest);
  for (let i = 0; i < 20; i += 1) r.loop();
  r.m.dispatcher.clear();
  r.join(guest, 'b');
  assert.deepEqual(sent(r, OP.START).map((start) => [start.seat, start.record]), [[guest, true]]);
  r.play(50);
  r.join(r.hostSeat, 'b'); // A new socket before the hub noticed that the old one is gone.
  r.m.leave([{ ...r.host(), sessionId: `${r.host().sessionId.slice(0, -1)}a` }]);
  assert.equal(finish(r, guest).status, 'verified');
  assert.deepEqual(stored(r)!.record.broken, [[guest, 100], [guest, 120], [r.hostSeat, 170]]);
});

// ---------------------------------------------------------------- the guest's frames as text
interface Recorder { size: number; lost: boolean }
const Record_ = w.mod.global.SprotoRecord as {
  recorder(head: object): Recorder; input(r: Recorder, t: number, raw: string): boolean; piece(r: Recorder, t: number, nk: unknown, data: string): void;
  broke(r: Recorder, t: number, seat: number): void; finish(r: Recorder, results: unknown[]): DuelRecord | null; MAX_CHARS: number;
};
const recorder = () => Record_.recorder({ sim: SIM, seed: 1, staffs: ['a', 'b'], hostSeat: 0 });
const take = (r: Recorder, t: number, f: unknown[]) => Record_.input(r, t, JSON.stringify({ t: 1, f }));
const textOf = (r: Recorder) => {
  Record_.piece(r, 1, null, JSON.stringify(piece(0)));
  return Record_.finish(r, [null, null])!.frames;
};

test('the text of the frames', () => {
  // The two examples of docs/DUEL-CHECK.md.
  const two = [3619, 0, 0, 32784, -3, 116, -976, 0, 3620, 0, 0, 32758, 2, 125, -976, 0];
  const r = recorder();
  assert.equal(take(r, 2, two), true);
  assert.equal(take(r, 3, [...two, 3621, 0, 127, 32758, 2, 125, -976, 1, 3622, 0, 127, 32758, 2, 125, -976, 5]), true);
  assert.equal(textOf(r), 'SvEFoH/8BghgCmiHLKSzB' + 'KgD+HCgCI');

  // Out of range as the page clamps it, more than seven frames, a gap, and frames that come in another order.
  const odd = recorder();
  assert.equal(take(odd, 5, [10, 400, -400, 70000, 60000, -60000, 1.9, 0x1ffff, 11, 0.4, -0.6, -5, -1.9, 0, 0, 3.7]), true);
  const many = Array.from({ length: 16 }, (_, k) => frame(FIRST_TICK + k));
  assert.equal(take(odd, 9, many.flat()), true);
  assert.equal(take(odd, 9, [...frame(FIRST_TICK - 3), ...many[15]!, ...frame(FIRST_TICK + 20)]), true);
  assert.equal(take(odd, 10, frame(FIRST_TICK + 18)), true);
  assert.deepEqual(readFrames(textOf(odd)), [
    { t: 5, f: [10, 127, -127, 65535, 50000, -50000, 1, 0x3fff] }, { t: 5, f: [11, 0, -1, 0, -1, 0, 0, 3] },
    ...many.map((f) => ({ t: 9, f })), { t: 9, f: frame(FIRST_TICK - 3) }, { t: 9, f: frame(FIRST_TICK + 20) }, { t: 10, f: frame(FIRST_TICK + 18) },
  ]);
});

test('what the hub passes on is what it wrote down', () => {
  const r = recorder();
  assert.equal(take(r, 1, frame(1000)), true);
  const good = frame(1001);
  for (const bad of [
    'x', 'null', '7', '{}', '{"t":1}', '{"t":1,"f":[]}', '{"t":1,"f":{}}', JSON.stringify({ f: good }), JSON.stringify({ t: 1.5, f: good }), JSON.stringify({ t: 1, f: good.slice(1) }),
    ...[1, 7].flatMap((at) => [null, '1', true, [1]].map((v) => JSON.stringify({ t: 1, f: good.map((x, i) => (i === at ? v : x)) }))),
    `{"t":1,"f":[1001,1e999,0,0,0,0,0,0]}`, JSON.stringify({ t: 1, f: frame(1001.5) }), JSON.stringify({ t: 1, f: frame(-1) }), JSON.stringify({ t: 1, f: frame(1e12 + 1) }),
    JSON.stringify({ t: 1, f: frame(1000 - 256) }), JSON.stringify({ t: 1, f: [...good, ...frame(700)] }),
  ]) assert.equal(Record_.input(r, 2, bad), false, bad);
  assert.equal(take(r, 2, frame(1000 - 255)), true);
  // Nothing of a refused INPUT stays: its good frame counts when it comes again.
  assert.equal(take(r, 3, good), true);
  assert.deepEqual(readFrames(textOf(r)).map((x) => [x.t, x.f[0]]), [[1, 1000], [2, 745], [3, 1001]]);

  // Two frames a tick for ten minutes, with a clock that runs 5% fast, are never too many. Ten times as many are.
  const honest = recorder();
  const fast = recorder();
  let refused = 0;
  for (let t = 1, tick = 0; t <= 18000; t += 1) {
    const to = Math.floor(t * 2.1);
    const f: number[] = [];
    for (; tick < to; tick += 1) f.push(...frame(tick));
    assert.equal(take(honest, t, f), true);
    if (t <= 300 && !take(fast, t, Array.from({ length: 20 }, (_, k) => frame(20 * t + k)).flat())) refused += 1;
  }
  assert.ok(refused > 200, `${refused} of 300`);
  // A hub that is behind: 20 loops a second, and 60 frames come in that time as ever.
  const slow = recorder();
  for (let t = 1; t <= 3000; t += 1) {
    w.mod.clock!.now += 50;
    assert.equal(take(slow, t, [0, 1, 2].flatMap((k) => frame(3 * t + k))), true, `loop ${t}`);
  }
  // Once it is on time again, three frames a loop are too many.
  refused = 0;
  for (let t = 3001; t <= 6000; t += 1) {
    w.mod.clock!.now += 1000 / 30;
    if (!take(slow, t, [0, 1, 2].flatMap((k) => frame(3 * t + k)))) refused += 1;
  }
  assert.ok(refused > 300, `${refused} of 3000`);
  // After a stall of two seconds the frames of it come at once.
  const stalled = recorder();
  for (let t = 1; t <= 100; t += 1) take(stalled, t, [...frame(2 * t), ...frame(2 * t + 1)]);
  for (let t = 101; t <= 160; t += 1) assert.equal(take(stalled, 160, [...frame(2 * t), ...frame(2 * t + 1)]), true, `frame ${2 * t}`);

  // In a match: neither to the host nor into the record, and it is no sign of life.
  const m = duel();
  m.play(30);
  m.m.dispatcher.clear();
  for (let i = 0; i < 310 && !sent(m, OP.OUTCOME).length; i += 1) m.loop(say(m.guest(), OP.INPUT, '{"t":1,"f":[]}'), say(m.host(), OP.SNAPSHOT, {}));
  assert.deepEqual([sent(m, OP.INPUT).length, sent(m, OP.OUTCOME)[0]!.reason, stored(m)], [0, 'guest_stalled', undefined]);
});

test('a record that grows too long', () => {
  const r = duel();
  const noise = (tick: number) => [tick, ...Array.from({ length: 7 }, (_, k) => ((tick * (k + 3) * 7919) % 90001) - 45000)];
  const at = (t: number) => JSON.stringify({ t, f: [...noise(2 * t), ...noise(2 * t + 1)] });
  const memory = () => JSON.stringify((w.mod.global.SprotoRecord as { of(id: string): object }).of(r.m.match.matchId)).length;
  let most = 0;
  for (let t = 1; t <= 17000; t += 1) {
    r.loop(say(r.guest(), OP.INPUT, at(t)), say(r.host(), OP.SNAPSHOT, {}), ...(t % 30 ? [] : [say(r.host(), OP.PIECE, piece(t / 30 - 1))]));
    if (t % 500 === 0) most = Math.max(most, memory());
    if (t % 1000 === 0) r.m.dispatcher.clear();
  }
  assert.ok(most > 400 * 1024 && most < 560 * 1024, `${most} characters at most`);
  assert.ok(memory() < 4000, 'its memory is free before the match ends');
  r.loop(say(r.guest(), OP.INPUT, 'x'), say(r.guest(), OP.INPUT, at(17001)));
  assert.equal(r.m.dispatcher.broadcasts.filter((x) => x.opCode === OP.INPUT).length, 1, 'the hub still looks at what it passes on: the host\'s page counts on it');
  r.loop(say(r.host(), OP.ROUND, round(1, 0, [1, 0])));
  r.loop(say(r.host(), OP.ROUND, round(2, 0, [2, 0])));
  r.loop(say(r.seats[0], OP.RESULT, result(0, [2, 0], 2)), say(r.seats[1], OP.RESULT, result(1, [0, 2], 2)));
  assert.deepEqual(sent(r, OP.OUTCOME), [{ status: 'disputed', winnerSeat: null, reason: 'results_differ', paid: {}, balances: {} }]);
  assert.deepEqual([stored(r), w.kept()], [undefined, []]);

  // The longest one that is kept is still one that the queue takes.
  const longest = recorder();
  for (let t = 1; !longest.lost && longest.size < Record_.MAX_CHARS - 60; t += 1) take(longest, t, [...noise(2 * t), ...noise(2 * t + 1)]);
  assert.equal(longest.lost, false);
  Record_.piece(longest, 1, null, JSON.stringify({ n: 0, i: ['', ''], g: [], h: '' }));
  const said = [result(0, [2, 0], 2), result(0, [2, 0], 2)];
  assert.ok(JSON.stringify(Record_.finish(longest, said)).length < 512 * 1024);
});

if (failed) process.exit(1);
console.log('sproto_arena records ok');
