// Sproto Arcade co-op: what a match keeps for the check and hands to the queue (docs/contracts/result-checks.md),
// and that no player can tell. The record's format is the game's, docs/COOP-CHECK.md in its repository. What the
// match sends is compared with arcade_coop_before.json, written by the code before it kept records.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadModule, plain, type LoadedModule } from '../unit/harness';
import { GAME, OP, P, clear, playScript, say, scripted, uid, type Script } from './arcade_coop_script';

const SIM = '0a5eecd1cd944362';
const OTHER_SIM = '1b5eecd1cd944363';
const before = JSON.parse(readFileSync(new URL('./arcade_coop_before.json', import.meta.url), 'utf8')) as Script;

interface Row {
  game: string;
  matchId: string;
  sim: string;
  players: string[];
  title: boolean[];
  said: unknown;
  record: { format: number; sim: string; level: number; seed: number; pilots: string[]; inputs: number[][]; drops: { seat: number; tick: number }[]; hashes: (number | string | null)[][]; results: unknown[]; rejoined: boolean };
}

/** A module with the flag as given, player 1 with an account and player 2 a guest, and a queue that takes everything. */
function hub(opts: { flag?: 'on' | 'off'; add?: () => { result: string }[]; accounts?: number[]; clock?: number } = {}) {
  const mod: LoadedModule = loadModule({
    gojaState: true,
    clock: opts.clock,
    transform: (source) => {
      const at = source.indexOf('var recordings = null;');
      assert.ok(at > 0 && at === source.lastIndexOf('var recordings = null;'), 'the map of the recordings has another name now');
      return source.replace('var recordings = null;', '$& ArcadeCoop._kept = function () { return recordings; };');
    },
  });
  const kept = (mod.global.ArcadeCoop as { _kept: () => Record<string, unknown> | null })._kept;
  const rows: Row[] = [];
  mod.nk.onSql(/FROM game\.server_flags WHERE key/, ([key]) => [{ result: JSON.stringify({ state: key === 'check_arcade' ? opts.flag ?? 'on' : 'off', allowlist: [], percent: 0 }) }]);
  mod.nk.onSql(/game\.check_add/, (args) => {
    if (opts.add) return opts.add();
    const [game, matchId, sim, a, b, titleA, titleB, said, record] = args as [string, string, string, string, string, boolean, boolean, string, string];
    rows.push({ game, matchId, sim, players: [a, b], title: [titleA, titleB], said: JSON.parse(said), record: JSON.parse(record) as Row['record'] });
    return [{ result: 'stored' }];
  });
  for (const n of opts.accounts ?? [1]) mod.nk.accounts.set(uid(n), { user: { userId: uid(n), username: `p${n}` }, email: `p${n}@example.test` });
  return {
    mod,
    rows,
    kept: () => Object.keys(kept() ?? {}),
    /** How many ticks and fingerprints the recordings hold room for. */
    held: () => (Object.values(kept() ?? {}) as { masks: Uint16Array[]; hashes: object }[]).reduce((sum, rec) => sum + rec.masks[0]!.length + rec.masks[1]!.length + Object.keys(rec.hashes).length, 0),
    /** What the log says about matches that are not stored. */
    missed: () => mod.logger.lines.filter((line) => line.message.includes('not recorded')).map((line) => `${line.level} ${line.message}`),
  };
}

/** A room where both pages run SIM, with everything it stored. */
function room(level = 2, opts: Parameters<typeof hub>[0] & { sims?: [string?, string?] } = {}) {
  const env = hub(opts);
  const r = scripted(env.mod, opts.sims ?? [SIM, SIM]).room('it', level);
  return { ...env, r };
}

const both = (level: number, tick: number) => [say(P(1), OP.RESULT, clear(level, tick)), say(P(2), OP.RESULT, clear(level, tick))];
const frames = (from: number, count: number, mask: number) => ({ from, frames: Array.from({ length: count }, () => mask) });
/** Runs as one mask per tick, the first one tick 1. */
const ticksOf = (runs: number[]) => runs.flatMap((mask, i) => (i % 2 ? [] : Array.from({ length: runs[i + 1]! }, () => mask)));

const tests: [string, () => void][] = [
  ['with the flag off every message is the one from before, whether the pages name their version or not', () => {
    const clock = 1_800_000_000_000;
    const old = hub({ flag: 'off', clock });
    const silent = playScript(old.mod);
    assert.deepEqual(silent.rooms, before.rooms);
    assert.deepEqual(silent.sql, before.sql, 'and the database is asked for the same');

    const now = hub({ flag: 'off', clock });
    const saying = playScript(now.mod, [SIM, SIM]);
    assert.deepEqual(saying.rooms, before.rooms);
    assert.deepEqual(saying.sql.filter((sql) => !sql.includes("'allowlist'")), before.sql, 'and nothing but the flag is new');
    assert.deepEqual([old.rows, now.rows, old.kept(), now.kept()], [[], [], [], []]);
  }],

  ['with the flag on every message is the one from before too, also when storing fails', () => {
    const clock = 1_800_000_000_000;
    const on = hub({ clock });
    assert.deepEqual(playScript(on.mod, [SIM, SIM]).rooms, before.rooms);
    // Only the clears that pay: no wipe, no match without agreement, none that ended early.
    assert.deepEqual(on.rows.map((row) => [row.record.level, row.title, row.record.rejoined, row.record.drops.length]), [
      [1, [true, true], false, 0],
      [5, [true, true], false, 0],
      [2, [true, false], false, 0], // One of them idle: that one is not paid.
      [4, [true, true], true, 0], // Back in time, with a snapshot.
      [6, [true, false], false, 1], // One stays.
    ]);
    assert.deepEqual(on.kept(), [], 'nothing is left of any of them');

    const failing: [string, () => { result: string }[]][] = [
      ['the queue is full', () => [{ result: 'queue_full' }]],
      ['no answer', () => []],
      ['the database is down', () => { throw new Error('no connection'); }],
    ];
    for (const [what, add] of failing) {
      const bad = hub({ add, clock });
      assert.deepEqual(playScript(bad.mod, [SIM, SIM]).rooms, before.rooms, what);
      assert.deepEqual(bad.kept(), [], what);
    }
  }],

  ['a stored match holds all that the check file asks for', () => {
    const { r, rows, kept } = room(3);
    r.start().play(300);
    const seed = Number(/"seed":(\d+)/.exec(JSON.stringify(r.m.match.state))![1]);
    assert.deepEqual(kept(), [r.id]);
    r.loop('results', ...both(3, 300));
    assert.equal(rows.length, 0, 'not before the players have their outcome');
    assert.equal(r.m.match.ended, false);
    r.ticks(60);
    assert.equal(r.m.match.ended, true);
    const [row] = rows;
    assert.equal(rows.length, 1);
    assert.deepEqual({ ...row, record: { ...row!.record, inputs: null } }, {
      game: 'sproto-arcade',
      matchId: r.id,
      sim: SIM,
      players: [uid(1), uid(2)],
      title: [true, true],
      said: { results: [clear(3, 300), clear(3, 300)] },
      record: {
        format: 1, sim: SIM, level: 3, seed, pilots: ['sproto', 'goldie'], inputs: null, drops: [],
        // One for every 60th tick up to the clear, although the match forgets a pair once it has compared it.
        hashes: [[60, 'h60'], [120, 'h120'], [180, 'h180'], [240, 'h240'], [300, 'h300']],
        results: [clear(3, 300), clear(3, 300)],
        rejoined: false,
      },
    });
    const [one, two] = row!.record.inputs;
    assert.deepEqual(one!.slice(0, 8), [-1, 4, 0, 1, 5, 8, 0, 1], 'nobody sends the first four ticks');
    assert.deepEqual([ticksOf(one!).length, ticksOf(two!).length], [300, 300]);
    assert.deepEqual(ticksOf(two!).slice(4), ticksOf(one!).slice(4).map((mask) => (mask ? 6 : 0)), 'each seat its own');
    const text = JSON.stringify(row);
    for (const name of ['"p1"', '"p2"']) assert.equal(text.includes(name), false, 'no names');
    assert.equal(JSON.stringify([row!.said, row!.record]).includes(uid(1)), false, 'no ids');
    assert.deepEqual(kept(), []);
  }],

  ['frames count once, in the order of their ticks', () => {
    const { r, rows } = room();
    r.start();
    r.loop('5 to 14', say(P(1), OP.INPUT, frames(5, 10, 1)), say(P(2), OP.INPUT, frames(5, 26, 4)));
    r.loop('21 to 30', say(P(1), OP.INPUT, frames(21, 10, 2)));
    // Sent again after a short break: 11 to 20 are new, the others are not.
    r.loop('11 to 25 again', say(P(1), OP.INPUT, frames(11, 15, 3)));
    r.loop('outside the run', say(P(1), OP.INPUT, frames(0, 2, 7)), say(P(1), OP.INPUT, frames(107_999, 5, 8)));
    r.loop('hashes', say(P(1), OP.HASH, { tick: 0, hash: 'x' }), say(P(1), OP.HASH, { tick: 108_001, hash: 'x' }));
    r.loop('results', ...both(2, 30));
    r.ticks(60);
    const { inputs, rejoined, hashes } = rows[0]!.record;
    assert.deepEqual(inputs[0], [7, 1, -1, 3, 1, 10, 3, 6, 2, 10, -1, 107_968, 8, 2]);
    assert.deepEqual(inputs[1], [-1, 4, 4, 26]);
    assert.equal(ticksOf(inputs[0]!).length, 108_000);
    assert.deepEqual([rejoined, hashes], [false, []], 'every frame up to the clear came in the end');
  }],

  ['a hash is copied when it comes, the first one of a seat counts, and the two are told apart', () => {
    const { r, rows } = room();
    r.start().play(130);
    r.loop('one seat only', say(P(2), OP.HASH, { tick: 180, hash: 'late' }));
    r.loop('compared once and sent again', say(P(1), OP.HASH, { tick: 60, hash: 'other' }));
    r.loop('they differ', say(P(1), OP.HASH, { tick: 240, hash: 7 }), say(P(2), OP.HASH, { tick: 240, hash: 'seven' }));
    r.loop('and agree again', say(P(2), OP.HASH, { tick: 300, hash: 'ok' }), say(P(1), OP.HASH, { tick: 300, hash: 'ok' }));
    r.loop('results', ...both(2, 130));
    r.ticks(60);
    assert.deepEqual(rows[0]!.record.hashes, [[60, 'h60'], [120, 'h120'], [180, null, 'late'], [240, '7', 'seven'], [300, 'ok']]);
  }],

  ['a missing frame or a snapshot marks the record as rejoined', () => {
    const gap = room();
    gap.r.start().play(60);
    gap.r.loop('62 to 70', say(P(1), OP.INPUT, frames(61, 10, 5)), say(P(2), OP.INPUT, frames(62, 9, 6)));
    gap.r.loop('results', ...both(2, 70));
    gap.r.ticks(60);
    assert.equal(gap.rows[0]!.record.rejoined, true, 'one frame of seat 1 is missing');

    const short = room();
    short.r.start().play(60);
    short.r.loop('results', ...both(2, 61));
    short.r.ticks(60);
    assert.equal(short.rows[0]!.record.rejoined, true, 'the last one is missing');

    const snapshot = room();
    snapshot.r.start().play(60);
    snapshot.r.loop('half of one', say(P(1), OP.SNAPSHOT, { tick: 60, part: 0, parts: 2, data: 'a' }));
    snapshot.r.loop('from the wrong seat', say(P(2), OP.SNAPSHOT, { tick: 60, state: 'b' }));
    snapshot.r.loop('results', ...both(2, 60));
    snapshot.r.ticks(60);
    assert.equal(snapshot.rows[0]!.record.rejoined, false, 'none was passed on');

    const used = room();
    used.r.start().play(60);
    used.r.loop('a whole one', say(P(1), OP.SNAPSHOT, { tick: 60, state: 'b' }));
    used.r.loop('results', ...both(2, 60));
    used.r.ticks(60);
    assert.equal(used.rows[0]!.record.rejoined, true);
  }],

  ['a seat that is dropped needs no frames, unless its partner had a break too', () => {
    const { r, rows } = room();
    r.start().play(70);
    r.leave(2);
    r.ticks(450);
    // Alone now. A break of this connection loses nothing: the page sends its frames again.
    r.leave(1);
    r.join(1, 'b');
    r.loop('alone', say(P(1, 'b'), OP.INPUT, frames(71, 30, 5)));
    r.loop('result', say(P(1, 'b'), OP.RESULT, clear(2, 100)));
    r.ticks(60);
    assert.deepEqual([rows[0]!.record.drops, rows[0]!.record.rejoined, rows[0]!.title], [[{ seat: 1, tick: 80 }], false, [true, false]]);
    assert.deepEqual(rows[0]!.record.results, [clear(2, 100), null]);
    assert.equal(ticksOf(rows[0]!.record.inputs[1]!).length, 70);

    // A short break of the one who stays, before the other is dropped.
    const twice = room();
    twice.r.start().play(70);
    twice.r.leave(2);
    twice.r.leave(1);
    twice.r.join(1, 'b');
    twice.r.ticks(450);
    twice.r.loop('alone', say(P(1, 'b'), OP.INPUT, frames(71, 30, 5)));
    twice.r.loop('result', say(P(1, 'b'), OP.RESULT, clear(2, 100)));
    twice.r.ticks(60);
    assert.deepEqual([twice.rows[0]!.record.drops.length, twice.rows[0]!.record.rejoined], [1, true]);

    // Gone after its own result, with a frame that never came: nobody waits for it, and its report does not count.
    const reported = room();
    reported.r.start().play(70);
    reported.r.loop('seat 1 reports', say(P(2), OP.RESULT, clear(2, 75)));
    reported.r.leave(2);
    reported.r.ticks(450);
    reported.r.loop('seat 0 too', say(P(1), OP.INPUT, frames(71, 5, 5)), say(P(1), OP.RESULT, clear(2, 75)));
    reported.r.ticks(60);
    assert.deepEqual([reported.rows[0]!.record.rejoined, reported.rows[0]!.title], [false, [true, false]]);
  }],

  ['only a match of two pages of the same version is kept, and only when the queue wants it', () => {
    for (const sims of [[], [SIM], [undefined, SIM], [SIM, OTHER_SIM], ['1.0', '1.0'], [SIM.toUpperCase(), SIM.toUpperCase()]] as [string?, string?][]) {
      const { r, rows, kept } = room(2, { sims });
      r.start().play(70);
      assert.deepEqual(kept(), [], JSON.stringify(sims));
      r.loop('results', ...both(2, 70));
      r.ticks(60);
      assert.deepEqual(rows, [], JSON.stringify(sims));
    }
    const guests = room(2, { accounts: [] });
    guests.r.start();
    assert.deepEqual(guests.kept(), [], 'two guests');
  }],

  ['a recording is gone as soon as its match is, whatever ends it', () => {
    const ends: [string, (r: ReturnType<typeof room>['r']) => void][] = [
      ['a wipe', (r) => { r.loop('results', say(P(1), OP.RESULT, clear(2, 70, { status: 'wipe' })), say(P(2), OP.RESULT, clear(2, 70, { status: 'wipe' }))); r.ticks(60); }],
      ['a clear', (r) => { r.loop('results', ...both(2, 70)); r.ticks(60); }],
      ['a clear and both leave', (r) => { r.loop('results', ...both(2, 70)); r.leave(1); r.leave(2); r.ticks(1); }],
      ['three failed checks', (r) => { for (const tick of [120, 180, 240]) r.loop('x', say(P(1), OP.HASH, { tick, hash: 'a' }), say(P(2), OP.HASH, { tick, hash: 'b' })); r.ticks(60); }],
      ['both dropped', (r) => { r.leave(1); r.leave(2); r.ticks(451); }],
      ['the server stops', (r) => r.m.terminate(0, 0)],
    ];
    for (const [what, end] of ends) {
      const { r, rows, kept } = room();
      r.start().play(70);
      assert.deepEqual(kept(), [r.id], what);
      end(r);
      assert.deepEqual(kept(), [], what);
      assert.equal(rows.length, what.startsWith('a clear') ? 1 : 0, what);
    }
    // The server stops in the two seconds between the outcome and the close.
    const { r, rows, kept } = room();
    r.start().play(70).loop('results', ...both(2, 70));
    r.m.terminate(0, 0);
    assert.deepEqual([rows.length, kept()], [1, []]);
  }],

  ['a recording that gets too long is given up, the match goes on and pays, and the log says so', () => {
    const { r, rows, kept, held, missed } = room();
    r.start();
    let from = 5;
    // Another mask on every tick: 4 characters each at the least, so 64 KB last for 16,384 of them.
    const send = () => { r.m.loop([say(P(1), OP.INPUT, { from, frames: Array.from({ length: 32 }, (_, i) => 1 + (i % 2)) }), say(P(2), OP.INPUT, frames(from, 32, 4))]); from += 32; };
    while (from + 32 <= 16_000) send();
    assert.ok(held() > 32_000);
    while (from <= 20_000) send();
    r.m.loop([say(P(1), OP.HASH, { tick: 60, hash: 'a' })]);
    assert.equal(held(), 0, 'nothing is kept any more');
    assert.deepEqual(missed(), []);
    r.m.dispatcher.clear();
    r.m.loop(both(2, from - 1));
    assert.deepEqual(r.m.dispatcher.sent<{ status: string; rewards: { tickets: number } }>(OP.OUTCOME).map((sent) => [sent.body.status, sent.body.rewards.tickets]), [['clear', 20], ['clear', 20]]);
    r.ticks(60);
    assert.deepEqual([rows, kept()], [[], []]);
    // In the words of the queue, which says the same of a record that it measures itself.
    assert.deepEqual(missed(), [`warn result check: sproto-arcade ${r.id} not recorded: record of more than 65536 characters, cleared on tick ${from - 1}`]);

    // One that would not have been stored anyway is not worth a line.
    const lost = room();
    lost.r.start();
    for (let tick = 1; tick <= 1200; tick += 1) lost.r.m.loop([say(P(1), OP.HASH, { tick, hash: 'f'.repeat(64) })]);
    assert.equal(lost.held(), 0, 'hashes count too');
    lost.r.loop('a wipe', say(P(1), OP.RESULT, clear(2, 1200, { status: 'wipe' })), say(P(2), OP.RESULT, clear(2, 1200, { status: 'wipe' })));
    lost.r.ticks(60);
    assert.deepEqual([lost.missed(), lost.kept()], [[], []]);

    const far = room();
    far.r.start();
    for (let tick = 108_001; tick < 126_000; tick += 32) far.r.m.loop([say(P(1), OP.INPUT, { from: tick, frames: Array.from({ length: 32 }, (_, i) => i % 2) })]);
    far.r.loop('results', ...both(2, 60));
    far.r.ticks(60);
    assert.deepEqual([far.rows.length, far.missed()], [1, []], 'frames past the longest run take no room');
  }],

  ['a clear that can give nobody the title is not stored', () => {
    const outcomes = (r: ReturnType<typeof room>['r'], ...messages: Parameters<typeof r.m.loop>[0] & object) => {
      r.m.dispatcher.clear();
      r.m.loop(messages);
      return r.m.dispatcher.sent<{ status: string; reason?: string; rewards: object }>(OP.OUTCOME).map((sent) => sent.body);
    };
    const idle = { status: 'clear', reason: 'afk', rewards: { tickets: 0, relics: [] } };

    const two = room();
    two.r.start();
    two.r.m.loop([say(P(1), OP.INPUT, frames(5, 32, 0)), say(P(2), OP.INPUT, frames(5, 32, 0))]);
    assert.deepEqual(plain(outcomes(two.r, ...both(2, 36))), [idle, idle]);
    two.r.ticks(60);
    assert.deepEqual([two.rows, two.kept(), two.missed()], [[], [], []], 'both idle');

    const one = room();
    one.r.start();
    one.r.m.loop([say(P(1), OP.INPUT, frames(5, 32, 0)), say(P(2), OP.INPUT, frames(5, 32, 6))]);
    one.r.leave(2);
    one.r.ticks(450);
    assert.deepEqual(plain(outcomes(one.r, say(P(1), OP.RESULT, clear(2, 36)))), [idle]);
    one.r.ticks(60);
    assert.deepEqual([one.rows, one.kept(), one.missed()], [[], [], []], 'the one who played is gone, the one who stayed was idle');
  }],

  ['the title does not hang on the Tickets: a seat whose pay is refused can earn it too', () => {
    for (const refused of ['daily_ticket_cap', 'session_closed']) {
      const { mod, r, rows } = room();
      mod.nk.onSql(/game\.earn_tickets/, () => [{ result: JSON.stringify({ error: refused }) }]);
      r.start().play(70);
      r.m.dispatcher.clear();
      r.m.loop(both(2, 70));
      assert.deepEqual(plain(r.m.dispatcher.sent<{ rewards: object }>(OP.OUTCOME).map((sent) => sent.body.rewards)), Array(2).fill({ tickets: 0, relics: [], refused }));
      r.ticks(60);
      assert.deepEqual(rows.map((row) => row.title), [[true, true]], refused);
    }
  }],

  ['a quick room only pairs pages of the same version, when they name one', () => {
    const { mod } = hub();
    const quick = (n: number, sim?: unknown) => mod.call<{ match_id: string }>('arcade.coop_quick', GAME(n), { level: 2, pilot: 'sproto', ...(sim === undefined ? {} : { sim }) }).match_id;
    const label = (id: string) => plain(JSON.parse(mod.driver(id).match.label) as Record<string, unknown>);
    const first = quick(1, SIM);
    assert.equal(label(first).sim, SIM);
    assert.equal(quick(2, SIM), first);
    const other = quick(3, OTHER_SIM);
    assert.notEqual(other, first);
    assert.equal(quick(4, OTHER_SIM), other);

    const old = hub().mod;
    const ask = (n: number, sim?: unknown) => old.call<{ match_id: string }>('arcade.coop_quick', GAME(n), { level: 2, pilot: 'sproto', ...(sim === undefined ? {} : { sim }) }).match_id;
    const silent = ask(1);
    assert.equal('sim' in (JSON.parse(old.driver(silent).match.label) as object), false, 'the label of an older page is as it was');
    const named = ask(2, SIM);
    assert.notEqual(named, silent, 'a page that names its version does not join one that does not');
    assert.ok([silent, named].includes(ask(3)), 'an older page takes any room');
    for (const bad of ['1.0 +label.open:0', '', 7, null, SIM + 'a']) assert.ok([silent, named].includes(ask(4, bad)), `${JSON.stringify(bad)} counts as none`);
  }],
];

for (const [name, run] of tests) {
  try {
    run();
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}
console.log(`arcade coop records tests ok (${tests.length})`);
