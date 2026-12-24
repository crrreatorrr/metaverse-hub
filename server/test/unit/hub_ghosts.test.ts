// Ghosts of the best runs (docs/contracts/ghosts.md) without a database: every refusal and its order, which ghost
// is kept, who gets one, and that a blocked player's ghost looks like none at all.
// The board query itself runs in server/test/pg/ghosts.test.ts, Nakama's storage in server/test/rt/ghosts.test.ts.
import assert from 'node:assert/strict';
import { HPOS_COURSE, HPOS_RUN, hposLargest, hposText, NOBU_COURSE, NOBU_LONGEST, NOBU_RUN, nobuLargest, nobuText, seven } from './ghost_texts';
import { loadModule, type LoadedModule } from './harness';

const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const [ME, ANN, BOB, CAT] = [id(1), id(2), id(3), id(4)];
const NONE = '{"time":null}';
type Track = 'z1a1' | '1v2' | '2v2' | '3v2' | '4' | '6' | '5';
interface Row { userId: string; name: string; time: number }
interface List { mine: Row | null; friends: Row[]; best: Row[]; error?: string }
interface Put { kept?: boolean; time?: number; error?: string }

interface World {
  mod: LoadedModule;
  /** Board values by `<board>:<variant>:<user>`. HPOS10I in seconds, NOBU in ms. */
  board: Map<string, number>;
  flags: Set<string>;
  /** Users whose HPOS10I session is a ranked one. */
  ranked: Set<string>;
  closed: Set<string>;
  friends: Map<string, string[]>;
  blocks: [from: string, to: string][];
  /** SQL that fails, by a part of its text. */
  broken: Set<string>;
  raw(rpc: string, user: string, body: unknown, game?: string): string;
  put(user: string, text: string, more?: Record<string, unknown>): Put;
  list(user: string, track?: Track, more?: Record<string, unknown>): List;
  /** The answer as it leaves the hub, byte for byte. */
  get(user: string, whose: string, track?: Track, more?: Record<string, unknown>): string;
  score(user: string, track: Track, value: number, half?: 'open' | ''): void;
  /** Lets every counter and cache run out. */
  later(): void;
}

const gameOf = (track: unknown): string => (track === 'z1a1' ? 'hpos10i' : 'nobu');
const courseOf = (track: unknown): string | number => (track === 'z1a1' ? HPOS_COURSE : NOBU_COURSE);

function world(): World {
  const mod = loadModule();
  const w = { mod, board: new Map(), flags: new Set(['ghost_races', 'social_friends']), ranked: new Set(), closed: new Set(), friends: new Map(), blocks: [], broken: new Set() } as unknown as World;
  for (const user of [ME, ANN, BOB, CAT]) mod.nk.accounts.set(user, { email: 'x@example.com', user: { userId: user, username: `p${user.slice(7, 8)}` } });
  const fails = (sql: string) => { for (const part of w.broken) if (sql.includes(part)) throw new Error('the database is away'); };
  mod.nk.onSql('FROM game.server_flags', (args, sql) => {
    fails(sql);
    return w.flags.has(String(args[0])) ? [{ result: JSON.stringify({ state: 'on' }) }] : [];
  });
  mod.nk.onSql('FROM game.game_session', (args) => (w.closed.has(String(args[1])) ? [] : [{ game: games.get(String(args[1])), ranked: String(w.ranked.has(String(args[1]))) }]));
  mod.nk.onSql('FROM game.ranked_score', (args, sql) => {
    fails(sql);
    const [board, variant, asked, best] = args as [string, string, string, number];
    const all = [...w.board].filter(([key]) => key.startsWith(`${board}:${variant}:`)).map(([key, value]) => ({ user_id: key.split(':')[2]!, value }))
      .sort((a, b) => a.value - b.value || (a.user_id < b.user_id ? -1 : 1));
    return all.filter((row, i) => i < best || asked.includes(row.user_id)).map((row) => ({ user_id: row.user_id, name: names.get(row.user_id) ?? `p${row.user_id.slice(7, 8)}`, value: String(row.value) }));
  });
  mod.nk.onSql(/FROM user_edge .* state = 0/, (args, sql) => { fails(sql); return (w.friends.get(String(args[0])) ?? []).map((user) => ({ id: user })); });
  mod.nk.onSql(/FROM user_edge .* state = 3/, (args, sql) => {
    fails(sql);
    return w.blocks.filter((pair) => pair.includes(String(args[0]))).map(([from, to]) => ({ id: from === args[0] ? to : from }));
  });
  const games = new Map<string, string>();
  const names = new Map<string, string>([[CAT, '<b>Cat</b>'], [BOB, '\u0416\u0416']]);
  w.raw = (rpc, user, body, game = 'nobu') => {
    games.set(user, game);
    const ctx = { userId: user, vars: { scope: 'game', game, sid: id(900), ranked: '0' } };
    return mod.registered.rpcs.get(rpc)!(mod.ctx(ctx), mod.logger, mod.nk, typeof body === 'string' ? body : JSON.stringify(body));
  };
  w.put = (user, text, more = {}) => {
    const body = { track: text.startsWith('HPOS') ? 'z1a1' : '4', ...more };
    return JSON.parse(w.raw('ghosts.put', user, { course: courseOf(body.track), text, ...body }, gameOf(body.track))) as Put;
  };
  w.list = (user, track = '4', more = {}) => JSON.parse(w.raw('ghosts.list', user, { track, course: courseOf(track), format: 1, ...more }, gameOf(track))) as List;
  w.get = (user, whose, track = '4', more = {}) => w.raw('ghosts.get', user, { track, course: courseOf(track), format: 1, userId: whose, ...more }, gameOf(track));
  w.score = (user, track, value, half = 'open') => { w.board.set(track === 'z1a1' ? `hpos10i_act_time:${half}:${user}` : `nobu_trial_time:${track}:${user}`, value); };
  w.later = () => mod.nk.localcache.clear();
  return w;
}

type Read = (keys: { collection: string; key: string; userId: string }[]) => unknown[];
/** Calls `then` after every look into the storage, with what was asked for and how much was there. Gives the way back. */
function afterReads(w: World, then: (keys: Parameters<Read>[0], found: number) => void): () => void {
  const storageRead = w.mod.nk.storageRead as Read;
  w.mod.nk.storageRead = ((keys) => {
    const rows = storageRead(keys);
    then(keys, rows.length);
    return rows;
  }) satisfies Read;
  return () => { w.mod.nk.storageRead = storageRead; };
}

/** A world where these players have a NOBU ghost of this time on trial 4, with a board row to match. */
function ran(times: Record<string, number>): World {
  const w = world();
  for (const [user, ms] of Object.entries(times)) {
    w.score(user, '4', ms);
    assert.deepEqual(w.put(user, nobuText({ ms })), { kept: true, time: ms });
  }
  w.later();
  return w;
}
const times = (rows: Row[]) => rows.map((row) => [row.userId, row.time]);
const RPCS = ['ghosts.put', 'ghosts.list', 'ghosts.get'];

// The switch is off, or has no row at all: nobody learns more, whoever asks and whatever the body is.
{
  const w = world();
  w.flags.delete('ghost_races');
  const feature = () => (w.mod.global.HubFeatures as { list(...args: unknown[]): string[] }).list(w.mod.nk, ME, w.mod.logger).includes('ghosts.v1');
  for (const rpc of RPCS) {
    assert.equal(w.raw(rpc, ME, '{'), '{"error":"unsupported","message":"unsupported"}', rpc);
    assert.equal(w.mod.call<Put>(rpc, { userId: ME, vars: { scope: 'hub' } }, {}).error, 'unsupported', rpc);
  }
  assert.equal(feature(), false);
  w.later();
  w.flags.add('ghost_races');
  assert.equal(feature(), true);
  // A switch that cannot be read is not one that is off.
  w.later();
  w.broken.add('game.server_flags');
  for (const rpc of RPCS) assert.equal((JSON.parse(w.raw(rpc, ME, {})) as Put).error, 'rpc_failed', rpc);
}

// Who may ask: a player with an open session of the track's own game.
{
  const w = ran({ [ANN]: 30_000 });
  for (const rpc of RPCS) {
    const body = { track: '4', course: 1, format: 1, userId: ANN, text: NOBU_RUN };
    assert.equal(w.mod.call<Put>(rpc, {}, body).error, 'unauthorized', rpc);
    assert.equal(w.mod.call<Put>(rpc, { userId: ANN, vars: { scope: 'hub' } }, body).error, 'wrong_scope', rpc);
    assert.equal(w.mod.call<Put>(rpc, { userId: ANN, vars: { scope: 'game', game: 'nobu', sid: 'x' } }, body).error, 'session_closed', rpc);
    w.closed.add(ANN);
    assert.equal((JSON.parse(w.raw(rpc, ANN, body)) as Put).error, 'session_closed', rpc);
    w.closed.delete(ANN);
    for (const [track, game] of [['4', 'hpos10i'], ['z1a1', 'nobu'], ['4', 'sproto']] as const) {
      w.later();
      assert.equal((JSON.parse(w.raw(rpc, ANN, { ...body, track, course: courseOf(track) }, game)) as Put).error, 'bad_track', `${rpc} ${track} in ${game}`);
    }
    for (const track of ['1', '2', '3', '7', 'z1a2', '', 'toString', '__proto__', 4, null, undefined]) {
      w.later();
      assert.equal((JSON.parse(w.raw(rpc, ANN, { ...body, track })) as Put).error, 'bad_track', `${rpc} ${String(track)}`);
    }
    // A course of the wrong kind is a mistake in the page, not an old level.
    for (const course of ['1', 0, -1, 1.5, 1e9, null, undefined, [1]]) {
      w.later();
      assert.equal((JSON.parse(w.raw(rpc, ANN, { ...body, course })) as Put).error, 'bad_json', `${rpc} ${String(course)}`);
    }
    for (const course of [1, 'BB4A0984', 'xyz', '', 'bb4a09841', '0bb4a098']) {
      w.later();
      assert.equal((JSON.parse(w.raw(rpc, ANN, { ...body, track: 'z1a1', course }, 'hpos10i')) as Put).error, 'bad_json', `${rpc} ${String(course)}`);
    }
    for (const broken of ['{', '[]', '"x"', '7', 'null']) {
      w.later();
      assert.equal((JSON.parse(w.raw(rpc, ANN, broken)) as Put).error, 'bad_json', `${rpc} ${broken}`);
    }
    if (rpc === 'ghosts.put') continue;
    for (const format of ['1', 0, 1.5, null, undefined]) {
      w.later();
      assert.equal((JSON.parse(w.raw(rpc, ANN, { ...body, format })) as Put).error, 'bad_json', `${rpc} ${String(format)}`);
    }
    w.later();
    assert.equal((JSON.parse(w.raw(rpc, ANN, { ...body, pad: 'x'.repeat(4096) })) as Put).error, 'bad_json', rpc);
  }
  w.later();
  for (const userId of [undefined, 7, '']) assert.equal(w.get(ANN, userId as string), '{"error":"bad_json","message":"bad_json"}');
}

// The real runs of both games go in, and come out as they were.
{
  const w = world();
  w.score(ME, 'z1a1', 55);
  assert.deepEqual(w.put(ME, HPOS_RUN), { kept: true, time: 3323 });
  assert.equal(w.get(ANN, ME, 'z1a1'), JSON.stringify({ time: 3323, text: HPOS_RUN }));
  w.later();
  w.score(ME, '4', 26_017);
  assert.deepEqual(w.put(ME, NOBU_RUN), { kept: true, time: 26_017 });
  assert.equal(w.get(ANN, ME.toUpperCase()), JSON.stringify({ time: 26_017, text: NOBU_RUN }));
  // The small object has no text in it, no page can read either of them, and one write stores both.
  const stored = [...w.mod.nk.storage].map(([key, row]) => [key, row.permissionRead, row.permissionWrite, Object.keys(row.value).sort().join()]);
  assert.deepEqual(stored, [
    [`ghost_info/z1a1.open/${ME}`, 0, 0, 'course,format,time'], [`ghost/z1a1.open/${ME}`, 0, 0, 'text'],
    [`ghost_info/4/${ME}`, 0, 0, 'course,format,time'], [`ghost/4/${ME}`, 0, 0, 'text'],
  ]);
}

// All seven tracks, each with a place of its own.
{
  const w = world();
  for (const [n, variant] of (['1v2', '2v2', '3v2', '4', '6', '5'] as const).entries()) {
    w.later();
    w.score(ME, variant, 30_000 + n);
    assert.deepEqual(w.put(ME, nobuText({ variant, ms: 30_000 + n }), { track: variant }), { kept: true, time: 30_000 + n });
  }
  for (const [n, variant] of (['1v2', '2v2', '3v2', '4', '6', '5'] as const).entries()) assert.equal(w.list(ME, variant).mine?.time, 30_000 + n);
}

// A guest keeps none, but may race the others. The guest is told before anything is read.
{
  const w = ran({ [ANN]: 30_000 });
  w.mod.nk.accounts.set(ME, { user: { userId: ME, username: 'guest' } });
  assert.equal(w.raw('ghosts.put', ME, '{'), '{"error":"sign_in_required","message":"sign_in_required"}');
  w.score(ME, '4', 30_000);
  assert.equal(w.put(ME, nobuText({ ms: 30_000 })).error, 'sign_in_required');
  assert.deepEqual(times(w.list(ME).best), [[ANN, 30_000]]);
  assert.notEqual(w.get(ME, ANN), NONE);
}

// The longest text of each game goes in. A little more does not, and neither does an endless body.
{
  const hpos = hposLargest();
  const [ticks, points] = [Number(hpos.split('|')[3]), Buffer.from(hpos.split('|')[5]!, 'base64')];
  const nobu = nobuLargest(30_000);
  assert.deepEqual([points.length, hpos.length, nobu.length], [14_000, 18_726, NOBU_LONGEST]);
  // One more point of two bytes, that fits as well as the others: only the length is against it.
  const over = hposText({ ticks: ticks + 1, points: [...points, 12, 0x88] });
  for (const [track, text, value, longer] of [['z1a1', hpos, Math.round(ticks / 60), over], ['4', nobu, 30_000, nobu.replace('"pad":"', '"pad":"A')]] as const) {
    const w = world();
    w.score(ME, track, value);
    assert.equal(w.put(ME, text).kept, true, track);
    assert.equal((JSON.parse(w.get(ANN, ME, track)) as { text: string }).text, text);
    w.later();
    assert.equal(w.put(ME, longer).error, 'bad_ghost', track);
    w.later();
    assert.equal(w.put(ME, text, { pad: 'x'.repeat(NOBU_LONGEST) }).error, 'bad_json');
  }
}

// What the page of the game would not read is no ghost: another track or format, a damaged text, or a run that
// is not the one in the header. Each of these texts is wrong in one place only.
{
  const w = world();
  w.score(ME, 'z1a1', 0);
  w.score(ME, '4', 0);
  const real = JSON.parse(NOBU_RUN) as { d: string };
  const cut = [5000, 0, 0, 0, 0, 0, 0];
  // Points of HPOS10I: idle at the start, one tick each, and straight on.
  const start = [13, 0, 0x88];
  const hpos = (what: string, ticks: number, ...points: number[]): [string, unknown] => [what, hposText({ ticks, points })];
  const bad: [string, unknown, Record<string, unknown>?][] = [
    ['empty', '', { track: '4' }], ['a number', 7, { track: '4' }], ['missing', undefined, { track: '4' }],
    ['another game', NOBU_RUN, { track: 'z1a1' }], ['another game', HPOS_RUN, { track: '4' }], ['another trial', nobuText({ variant: '5' }), { track: '4' }],
    ['another trial', NOBU_RUN, { track: '5' }], ['another act', hposText({ act: 'z1_retro_rush_hills:2' })], ['another magic', hposText({ magic: 'HPOSGHOSU' }), { track: 'z1a1' }],
    ['another version', hposText({ version: '2' })], ['another version', hposText({ version: '01' })], ['another version', nobuText({ v: 2 })], ['another version', nobuText({ v: '1' })],
    ['another layout than the body says', hposText({ layout: 'bb4a0985' })],
    ...['0', '-900', '0900', '9e2', '900.0', 'NaN', '99999', '36001', '900 ', ''].map((ticks): [string, unknown] => [`${ticks} ticks`, hposText({ ticks })]),
    ...[0, -1, 26_017.5, '26017', null, 1_800_001, 1e300].map((ms): [string, unknown] => [`${String(ms)} ms`, nobuText({ ms })]),
    ['no points', hposText({ points: '' })], ['a field too many', `${HPOS_RUN}|1`], ['a line more', `${HPOS_RUN}\n`], ['cut short', NOBU_RUN.slice(0, -1)], ['a list', '[1]'], ['null', 'null'], ['a text', '"x"'],
    ['markup', nobuText({ pad: '<b>' })], ['markup', hposText({ points: '<b>' })], ['a character of another script', nobuText({ pad: '\u0416' })], ['a control character', nobuText({ pad: '\u0000' })],
    ['a space', nobuText({ pad: ' ' })], ['an escape', NOBU_RUN.replace('"ms"', '"\\u006ds"')],

    ['another checksum', HPOS_RUN.replace(/.$/, '6')], ['one letter changed', HPOS_RUN.replace('|CQDA', '|CQDB')],
    ['points cut short', hposText({ points: HPOS_RUN.split('|')[5]!.slice(0, -8) })], ['half of the last letters', hposText({ points: HPOS_RUN.split('|')[5]!.slice(0, -1) })],
    ['the points of a longer run', hposText({ points: hposText({ ticks: 3324 }).split('|')[5] })], ['the points of a shorter run', hposText({ points: hposText({ ticks: 3322 }).split('|')[5] })],
    hpos('a point too many', 2, ...start, 12, 0x88, 12, 0x88), hpos('a point without its last byte', 2, ...start, 12), hpos('a point on the same tick', 1, ...start, 4, 0x88),
    hpos('no look', 1, 12, 0x88), hpos('a look that is not there', 1, 13, 15, 0x88), hpos('a look past the facing', 1, 13, 32, 0x88), hpos('a number without an end', 1, 9, 0, 0x80, 0x80, 0x80, 0x80, 0),
    hpos('a point out of the world', 1, 9, 0, ...seven(131_073 * 2), 0), hpos('a point under the world', 1, 9, 0, 0, ...seven(131_073 * 2)), hpos('a turn without an end', 1, 15, 0, ...seven(131_073 * 2), 0x88),
    hpos('out of the world at the speed it has', 3, 9, 0, ...seven(60_000 * 2), 0, 12, 0x88, 12, 0x88), hpos('under it at the speed it has', 3, 9, 0, 0, ...seven(60_000 * 2), 12, 0x88, 12, 0x88),

    ['no samples', nobuText({ d: undefined })], ['samples cut short', nobuText({ d: real.d.slice(0, -12) })], ['a sample too many', nobuText({ d: `${real.d}AAAAAAAAAAAA` })], ['samples that are not base64', nobuText({ d: real.d.replace('c', '=') })],
    ...[undefined, '302', 302.5].map((n): [string, unknown] => [`${String(n)} samples`, nobuText({ n })]), ['one sample', nobuText({ ms: 1, n: 1, d: 'A'.repeat(12) })],
    ['a run over five minutes', nobuText({ ms: 300_100, n: 3002, d: 'A'.repeat(3002 * 12) })],
    ['samples for a shorter run', nobuText({ ms: 30_000, n: 300, d: 'A'.repeat(3600) })], ['samples for a longer run', nobuText({ ms: 30_000, n: 303, d: 'A'.repeat(3636) })],
    ...[undefined, 7, [[5000]], [[5000, '4017']], [[5000.5, 4017]], [[-1, 4017]], [[26_018, 4017]], [[5000, 4018], [5000, -1]], [[5000, 4017], [4999, 0]], Array.from({ length: 65 }, (_, i) => [0, i ? 0 : 4017]), { 0: [5000, 4017], length: 1 }, [{ 0: 5000, 1: 4017 }]].map((holds): [string, unknown] => [`holds ${JSON.stringify(holds)}`, nobuText({ holds })]),
    ...[undefined, 7, [[5000, 1, 2]], [[...cut, 0]], [['5000', 0, 0, 0, 0, 0, 0]], [[5000, 0, 0, 0.5, 0, 0, 0]], [[5000, 0, 0, 0, 0, 0, 1_000_001]], [[-1, 0, 0, 0, 0, 0, 0]], [[30_151, 0, 0, 0, 0, 0, 0]], [cut, [4999, 0, 0, 0, 0, 0, 0]], Array(65).fill(cut), { length: 0 }, [{ ...cut, length: 7 }]]
      .map((cuts): [string, unknown] => [`cuts ${JSON.stringify(cuts)}`, nobuText({ cuts })]),
    ...[undefined, [0, 0], [0, 0, 0, 0], [0, '0', 0], [0, 0, -10_001], [0, null, 0], { ...[0, 0, 0], length: 3 }].map((o): [string, unknown] => [`origin ${JSON.stringify(o)}`, nobuText({ o })]),
    ...[undefined, 0, -0.01, 0.2, '0.01'].map((q): [string, unknown] => [`scale ${JSON.stringify(q)}`, nobuText({ q })]),
  ];
  for (const [what, text, more] of bad) {
    w.later();
    const track = more?.track ?? (String(text).startsWith('HPOS') ? 'z1a1' : '4');
    const answer = JSON.parse(w.raw('ghosts.put', ME, { track, course: courseOf(track), text }, gameOf(track))) as Put;
    assert.equal(answer.error, typeof text === 'string' && text ? 'bad_ghost' : 'bad_json', `${what}: ${String(text).slice(0, 60)}`);
  }
  assert.equal(w.mod.nk.storage.size, 0);
  // And what is just inside those limits goes in.
  for (const text of [
    hposText({ ticks: 1 }), hposText({ ticks: 36_000 }), hposText({ ticks: 1, points: [15, 30, 1, 0] }), hposText({ ticks: 1, points: [11, 0, ...seven(131_072 * 2), ...seven(131_072 * 2), ...seven(131_072 * 2 - 1)] }),
    nobuText({ ms: 300_000 }), nobuText({ ms: 1 }), nobuText({ ms: 30_000, n: 302, d: 'A'.repeat(3624) }), nobuText({ ms: 30_049, n: 301, d: 'A'.repeat(3612) }), nobuText({ o: [10_000, -10_000, 0], q: 0.1 }),
    nobuText({ holds: [[0, 0], [26_017, 4017], [26_017, 0]] }), nobuText({ cuts: [[0, 0, 0, 0, 0, 0, 0], [30_150, 1_000_000, -1_000_000, 0, 0, 0, 0]] }), nobuText({ holds: Array.from({ length: 64 }, (_, i) => [0, i ? 0 : 4017]), cuts: Array(64).fill(cut) }),
  ]) {
    w.later();
    w.mod.nk.storage.clear();
    assert.equal(w.put(ME, text).kept, true, text.slice(0, 80));
  }
}

// The ghost needs a time on the board, and may not be faster than it.
{
  const w = world();
  const hpos = (ticks: number) => { w.later(); return w.put(ME, hposText({ ticks })); };
  assert.equal(hpos(3300).error, 'no_score');
  w.score(ME, 'z1a1', 55);
  // The board has whole seconds, rounded as score.submit rounds them: 54.5 s is a 55.
  assert.equal(hpos(3269).error, 'no_score');
  assert.deepEqual(hpos(3270), { kept: true, time: 3270 });
  const nobu = (ms: number) => { w.later(); return w.put(ME, nobuText({ ms })); };
  assert.equal(nobu(30_000).error, 'no_score');
  w.score(ME, '4', 30_000);
  assert.equal(nobu(29_999).error, 'no_score');
  // Slower than the board is fine: the time there may be from before the level changed.
  assert.deepEqual(nobu(31_000), { kept: true, time: 31_000 });
  assert.deepEqual(nobu(30_000), { kept: true, time: 30_000 });
  // Somebody else's time is no help.
  w.score(ANN, '4', 20_000);
  assert.equal(nobu(25_000).error, 'no_score');
}

// HPOS10I has two boards, and the session says which one: neither the body nor the token.
{
  const w = world();
  w.score(ME, 'z1a1', 55, '');
  assert.equal(w.put(ME, HPOS_RUN, { ranked: true, variant: '' }).error, 'no_score');
  w.later();
  w.ranked.add(ME);
  assert.equal(w.put(ME, HPOS_RUN).kept, true);
  assert.ok(w.mod.nk.storage.has(`ghost/z1a1.ranked/${ME}`));
  assert.equal(w.get(ANN, ME, 'z1a1'), NONE);
  assert.deepEqual(w.list(ANN, 'z1a1').best, []);
  w.ranked.add(ANN);
  assert.notEqual(w.get(ANN, ME, 'z1a1'), NONE);
  assert.deepEqual(times(w.list(ANN, 'z1a1').best), [[ME, 3323]]);
}

// Which ghost stays: the faster one, and the newer course.
{
  const w = ran({ [ME]: 30_000 });
  const put = (ms: number, course = 1) => { w.later(); return w.put(ME, nobuText({ ms }), { course }); };
  assert.deepEqual(put(31_000), { kept: false, time: 30_000 });
  assert.deepEqual(put(30_000), { kept: false, time: 30_000 });
  assert.equal(w.list(ANN).best[0]!.time, 30_000);
  w.score(ME, '4', 28_000);
  assert.deepEqual(put(28_000), { kept: true, time: 28_000 });
  // The level has changed: the slower run on the new course replaces the old one.
  assert.deepEqual(put(40_000, 2), { kept: true, time: 40_000 });
  assert.equal(w.get(ANN, ME), NONE);
  assert.equal((JSON.parse(w.get(ANN, ME, '4', { course: 2 })) as Put).time, 40_000);
  // So does a ghost of another format, whatever its time.
  const info = w.mod.nk.storage.get(`ghost_info/4/${ME}`)!;
  info.value.format = 2;
  assert.equal(w.get(ANN, ME, '4', { course: 2 }), NONE);
  assert.notEqual(w.get(ANN, ME, '4', { course: 2, format: 2 }), NONE);
  assert.deepEqual(put(41_000, 2), { kept: true, time: 41_000 });
}

// Two runs that end at the same moment: the faster ghost stays, whichever is written first, and its page is told so.
{
  /** Between a put's look at the old ghost and its own write, `other` comes in. */
  const meanwhile = (w: World, other: () => void, times = 1) => afterReads(w, () => { if (times-- > 0) other(); });
  for (const had of [true, false]) {
    for (const [mine, other, stays] of [[40_000, 30_000, 30_000], [30_000, 40_000, 30_000]] as const) {
      const w = had ? ran({ [ME]: 50_000 }) : world();
      w.score(ME, '4', 30_000);
      const done = meanwhile(w, () => { w.later(); assert.equal(w.put(ME, nobuText({ ms: other })).kept, true); });
      assert.deepEqual(w.put(ME, nobuText({ ms: mine })), { kept: mine === stays, time: stays }, `${mine} while ${other} comes in, ${had ? 'after' : 'without'} an older one`);
      done();
      assert.deepEqual(JSON.parse(w.get(ANN, ME)), { time: stays, text: nobuText({ ms: stays }) });
    }
  }
  // If that never ends, this ghost is lost like any other that comes too often. Another fault is not hidden.
  const w = ran({ [ME]: 50_000 });
  w.score(ME, '4', 30_000);
  const info = w.mod.nk.storage.get(`ghost_info/4/${ME}`)!;
  const done = meanwhile(w, () => { info.version += '+'; }, 99);
  assert.equal(w.raw('ghosts.put', ME, { track: '4', course: 1, text: nobuText({ ms: 40_000 }) }), '{"error":"rate_limited","message":"rate_limited"}');
  done();
  w.later();
  w.mod.nk.storageWrite = () => { throw new Error('the storage is away'); };
  assert.equal(w.put(ME, nobuText({ ms: 40_000 })).error, 'rpc_failed');
}

// A page gets only ghosts of its own course and format.
{
  const w = ran({ [ME]: 30_000, [ANN]: 31_000 });
  for (const other of [{ course: 2 }, { format: 2 }]) {
    assert.deepEqual(w.list(ME, '4', other), { mine: null, friends: [], best: [] });
    assert.equal(w.get(ME, ANN, '4', other), NONE);
  }
}

// The board decides. Without its row a ghost is gone, also for somebody who knows the id. A ghost that is faster
// than the row does not count either, and the next run takes its place.
{
  const w = ran({ [ME]: 30_000, [ANN]: 31_000 });
  w.friends.set(ME, [ANN]);
  assert.deepEqual(times(w.list(ME).friends), [[ANN, 31_000]]);
  w.board.delete(`nobu_trial_time:4:${ANN}`);
  assert.deepEqual(w.list(ME), { mine: { userId: ME, name: 'p1', time: 30_000 }, friends: [], best: [] });
  assert.equal(w.get(ME, ANN), NONE);
  w.score(ANN, '4', 45_000);
  assert.deepEqual(w.list(ME).best, []);
  assert.equal(w.get(ME, ANN), NONE);
  assert.equal(w.list(ANN).mine, null);
  assert.deepEqual(w.put(ANN, nobuText({ ms: 45_000 })), { kept: true, time: 45_000 });
  assert.deepEqual(times(w.list(ME).best), [[ANN, 45_000]]);
}

// The list: own ghost apart, friends and best sorted by the ghost's time, names cleaned.
{
  const w = ran({ [ME]: 30_000, [ANN]: 31_000, [BOB]: 32_000, [CAT]: 29_000 });
  w.friends.set(ME, [BOB, ANN]);
  // Bob's row is the best one, but his ghost is from a slower run.
  w.score(BOB, '4', 25_000);
  assert.deepEqual(w.list(ME), {
    mine: { userId: ME, name: 'p1', time: 30_000 },
    friends: [{ userId: ANN, name: 'p2', time: 31_000 }, { userId: BOB, name: '00000003', time: 32_000 }],
    best: [{ userId: CAT, name: 'bCatb', time: 29_000 }, { userId: ANN, name: 'p2', time: 31_000 }, { userId: BOB, name: '00000003', time: 32_000 }],
  });
  // Without the friends' own switch there are no friends here. The best are there all the same.
  w.later();
  w.flags.delete('social_friends');
  assert.deepEqual(w.list(ME).friends, []);
  assert.equal(w.list(ME).best.length, 3);
}

// Five best and twenty friends, and a friend far down the board is found too.
{
  const many = Array.from({ length: 80 }, (_, n) => id(100 + n));
  const w = world();
  for (const [n, user] of many.entries()) {
    w.mod.nk.accounts.set(user, { email: 'x@example.com', user: { userId: user, username: `r${n}` } });
    w.score(user, '4', 30_000 + n);
    assert.equal(w.put(user, nobuText({ ms: 30_000 + n })).kept, true);
  }
  w.friends.set(ME, many.slice(-30));
  const list = w.list(ME);
  assert.deepEqual(times(list.best), many.slice(0, 5).map((user, n) => [user, 30_000 + n]));
  assert.deepEqual(times(list.friends), many.slice(50, 70).map((user, n) => [user, 30_050 + n]));
  // The best are looked for among the first fifty rows of the board.
  for (const user of many.slice(0, 48)) w.mod.nk.storage.delete(`ghost_info/4/${user}`);
  assert.deepEqual(times(w.list(ME).best), [[many[48], 30_048], [many[49], 30_049]]);
}

// A block, in either direction: the ghost is not in the list, and asking for it gives the very bytes of "no ghost".
{
  for (const pair of [[ME, ANN], [ANN, ME]] as [string, string][]) {
    const w = ran({ [ME]: 30_000, [ANN]: 31_000, [BOB]: 32_000 });
    w.friends.set(ME, [ANN]);
    w.friends.set(ANN, [ME]);
    w.blocks.push(pair);
    for (const [who, other] of [[ME, ANN], [ANN, ME]] as const) {
      const never = w.get(who, id(999));
      assert.equal(never, NONE);
      assert.equal(w.get(who, other), never);
      assert.equal(w.get(who, 'nobody'), never);
      const list = w.list(who);
      assert.deepEqual([times(list.friends), times(list.best)], [[], [[BOB, 32_000]]]);
      assert.equal(list.mine!.userId, who);
    }
    assert.notEqual(w.get(BOB, ANN), NONE);

    // Nor does the time tell: the database is asked the same questions as for a player on the board without a ghost.
    w.score(CAT, '4', 31_000);
    let read: string[] = [];
    afterReads(w, (keys, found) => { read.push(`${keys.map((one) => `${one.collection}/${one.key}`).join()}: ${found}`); });
    const work = (who: string, whose: string) => {
      read = [];
      w.mod.nk.sqlCalls.length = 0;
      assert.equal(w.get(who, whose), NONE);
      return [...w.mod.nk.sqlCalls.map((one) => one.sql), ...read];
    };
    const without = work(ME, CAT);
    assert.equal(without.at(-1), 'ghost_info/4,ghost/4: 0');
    assert.deepEqual(work(ME, ANN), without);
    assert.deepEqual(work(ANN, ME), without);
  }
  // Blocks that cannot be read: nobody gets through, not even to the own ghost.
  const w = ran({ [ME]: 30_000, [ANN]: 31_000 });
  w.broken.add('state = 3');
  const refused = '{"error":"rate_limited","message":"rate_limited"}';
  assert.equal(w.get(ME, ANN), refused);
  assert.equal(w.get(ME, id(999)), refused);
  assert.equal(w.raw('ghosts.list', ME, { track: '4', course: 1, format: 1 }), refused);
}

// How often: a put every five seconds, thirty lists and thirty gets a minute, each counted apart.
{
  const w = ran({ [ME]: 30_000 });
  assert.equal(w.put(ME, nobuText({ ms: 30_000 })).kept, false);
  assert.equal(w.put(ME, nobuText({ ms: 30_000 })).error, 'rate_limited');
  for (let n = 1; n <= 30; n += 1) {
    assert.notEqual(w.list(ME).error, 'rate_limited', `list ${n}`);
    assert.equal(w.get(ME, ANN), NONE, `get ${n}`);
  }
  assert.equal(w.list(ME).error, 'rate_limited');
  assert.equal((JSON.parse(w.get(ME, ANN)) as Put).error, 'rate_limited');
  assert.equal(w.list(ANN).error, undefined);
  // The page of the other game has its own thirty, and its own five seconds.
  w.score(ME, 'z1a1', 55);
  assert.equal(w.put(ME, HPOS_RUN).kept, true);
  assert.equal(w.list(ME, 'z1a1').mine?.time, 3323);
  assert.equal(w.get(ME, ANN, 'z1a1'), NONE);
}

console.log('hub_ghosts: ok');
