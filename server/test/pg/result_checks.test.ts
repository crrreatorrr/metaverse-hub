// Checked results (docs/contracts/result-checks.md): HubChecks.add, the worker's two calls, what a confirmed
// match gives, the limits, the clean-up and the deletion of an account, on a real Postgres. The matches and the
// titles here are made up; the module runs without the titles that the games' own files name.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { addAccount, nakama, one } from './identity_kit';
import { addUser, count, freshPg, hubCtx, keepOpen, setFlag, type Row } from './rig';

const fresh = freshPg('result_checks', undefined, (source) => source.replace(/^HubChecks\.setTitle\(.*\);$/gm, ''));
const kept = keepOpen(fresh);
const pg = { ...fresh, run: kept.run };
const { mod } = pg;

type Json = Record<string, unknown>;
interface Match { game: string; matchId: string; sim: string; players: string[]; title: boolean[]; said: Json; record: Json }
interface Title { itemId: string; eventId: string; to: 'winner' | 'both'; inventory: Json }
interface Checks {
  add(nk: unknown, logger: unknown, match: Match): boolean;
  setTitle(game: string, title: Title): void;
  sweep(nk: unknown, logger: unknown): void;
  erase(nk: unknown, userId: string): void;
}
interface Claimed { id: string; lease: string; game: string; sim: string; record: Json }
const checks = mod.global.HubChecks as Checks;
const WORKER = {};
const ARCADE = 'sproto-arcade';
const DUEL = 'sproto';

nakama(pg);
const [ann, ben, cem, dan] = ['ann', 'ben', 'cem', 'dan'].map((name) => addAccount(pg, name)) as [string, string, string, string];

let played = 0;
/** A finished match of two players, handed to the hub's queue. Returns its id, or null when it was not stored. */
function play(over: Partial<Match> = {}): string | null {
  const matchId = over.matchId ?? `match-${(played += 1)}.nakama`;
  const stored = checks.add(mod.nk, mod.logger, {
    game: ARCADE, matchId, sim: '1.35.0', players: [ann, ben], title: [true, true],
    said: { seats: [{ status: 'clear' }, { status: 'clear' }] }, record: { v: 1, seed: 7, inputs: ['3x1,2x5', '9x0'] }, ...over,
  });
  return stored ? matchId : null;
}
const claim = (limit = 5, worker = 'worker-1') => mod.call<{ rows: Claimed[] }>('check.claim', WORKER, { worker, limit }).rows;
const claimOne = (): Claimed => {
  const rows = claim();
  assert.equal(rows.length, 1, `one row to check, not ${rows.length}`);
  return rows[0]!;
};
const answer = (row: { id: string; lease: string }, outcome: string, over: Json = {}): Json =>
  ({ ...mod.call('check.done', WORKER, { id: row.id, lease: row.lease, outcome, winnerSeat: null, ticks: 5400, reason: '', ...over }) });
const OK = { ok: true };
const LOST = { ok: false, error: 'lease_lost' };
const rowOf = (matchId: string): Row => pg.run('SELECT *, record IS NOT NULL AS has_record FROM game.result_check WHERE match_id = $1', [matchId])[0]!;
const stateOf = (matchId: string) => { const { state, tries, reason, has_record: record } = rowOf(matchId); return `${state} tries=${tries} reason=${reason} record=${record}`; };
/** Lets time pass for every row. */
const minutesPass = (minutes: number) => pg.run(`UPDATE game.result_check SET due_at = due_at - d, lease_until = lease_until - d, created_at = created_at - d, checked_at = checked_at - d
  FROM (SELECT $1 * interval '1 minute' AS d) t`, [minutes]);
const DAY = 24 * 60;
const clear = () => pg.run('DELETE FROM game.result_check');
const errors = (part: string) => mod.logger.lines.filter((line) => line.level === 'error' && line.message.includes(part)).length;

// ---------------------------------------------------------------- off until somebody turns it on

{
  const flags = pg.run("SELECT key, state FROM game.server_flags WHERE key LIKE 'check%' ORDER BY key").map((row) => `${row.key} ${row.state}`);
  assert.deepEqual(flags, ['check_arcade off', 'check_duel off', 'check_pays off']);
  assert.equal(play(), null, 'nothing is recorded with the flag off');
  setFlag(pg, 'check_arcade', 'on');
  assert.ok(play());
  assert.equal(play({ game: DUEL }), null, 'each game has its own flag');
  setFlag(pg, 'check_duel', 'on');
  assert.ok(play({ game: DUEL }));
  assert.equal(play({ game: 'nobu' }), null, 'a game without checks');
  // Two guests can win nothing. One of them is enough for the other's match.
  const [guest, visitor] = [addUser(pg, 'guest'), addUser(pg, 'visitor')];
  assert.equal(play({ players: [guest, visitor] }), null);
  assert.ok(play({ players: [guest, cem] }));
  assert.equal(count(pg, 'SELECT 1 FROM game.result_check'), 3);
  clear();
}

// ---------------------------------------------------------------- the two calls

{
  // The heartbeat, also when there is nothing to do.
  const seen = () => one(pg, "SELECT (ran_at > now() - interval '5 seconds')::text AS v FROM game.maint_sweep WHERE name = 'check_worker'");
  assert.deepEqual(claim(), []);
  assert.equal(seen(), 'true');
  pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '1 hour' WHERE name = 'check_worker'");
  assert.equal(seen(), 'false');
  claim();
  assert.equal(seen(), 'true');

  // The record comes back as it was stored, whatever is in it.
  const record = { text: 'quote " backslash \\ line\nend ü €', numbers: [0, -1.5, 1e21], nested: { empty: {}, none: null } };
  const id = play({ record, sim: '2026.12.23-a_1' })!;
  const row = claimOne();
  assert.deepEqual(Object.keys(row).sort(), ['game', 'id', 'lease', 'record', 'sim']);
  assert.deepEqual([row.game, row.sim, JSON.parse(JSON.stringify(row.record))], [ARCADE, '2026.12.23-a_1', record]);
  assert.equal(stateOf(id), 'claimed tries=1 reason= record=t');
  assert.equal(rowOf(id).worker, 'worker-1');
  // The replay says something else. The reason is made a short code, whatever it is.
  assert.deepEqual(answer(row, 'not_confirmed', { winnerSeat: 1, ticks: 77.9, reason: 'Inputs differ!' }), OK);
  assert.equal(stateOf(id), 'not_confirmed tries=1 reason=inputs_differ_ record=t');
  assert.deepEqual([rowOf(id).winner_seat, rowOf(id).ticks], ['1', '77']);
  assert.deepEqual(claim(), []);

  // The oldest first, and no more than asked for.
  clear();
  const order = [play()!, play()!, play()!];
  pg.run("UPDATE game.result_check SET due_at = due_at - interval '9 minutes' WHERE match_id = $1", [order[2]]);
  const got = claim(2).map(({ id: taken }) => pg.run('SELECT match_id FROM game.result_check WHERE id = $1::uuid', [taken])[0]!.match_id);
  assert.deepEqual(got, [order[2], order[0]]);
  // The same match once more is the same row.
  assert.equal(play({ matchId: order[0]!, sim: 'other' }), order[0]);
  assert.equal(rowOf(order[0]!).sim, '1.35.0');
  clear();
}

// Only the worker, which has no login, and only whole requests.
{
  const id = play()!;
  assert.equal(mod.call('check.claim', hubCtx(ann), { worker: 'w', limit: 1 }).error, 'unauthorized');
  for (const body of [{}, { worker: 'w' }, { limit: 1 }, { worker: '', limit: 1 }, { worker: 'w', limit: 0 }, { worker: 'w', limit: 6 }, { worker: 'w', limit: 1.5 }, { worker: 'w', limit: '2' }]) {
    assert.equal(mod.call('check.claim', WORKER, body).error, 'bad_json', JSON.stringify(body));
  }
  assert.equal(stateOf(id), 'waiting tries=0 reason= record=t');
  const row = claimOne();
  assert.equal(mod.call('check.done', hubCtx(ann), { id: row.id, lease: row.lease, outcome: 'passed' }).error, 'unauthorized');
  for (const over of [{ outcome: 'won' }, { id: 'x' }, { lease: '' }, { winnerSeat: 2 }, { winnerSeat: '1' }, { winnerSeat: true }, { ticks: -1 }, { ticks: '9' }, { ticks: 1e12 }]) {
    assert.equal(answer(row, 'passed', over).error, 'bad_json', JSON.stringify(over));
  }
  assert.deepEqual(answer({ ...row, lease: "x' OR true --" }, 'passed'), LOST);
  assert.deepEqual(answer({ ...row, id: ann }, 'passed'), LOST);
  assert.equal(stateOf(id), 'claimed tries=1 reason= record=t');
  // What the answer may leave out.
  assert.deepEqual({ ...mod.call<Json>('check.done', WORKER, { id: row.id, lease: row.lease, outcome: 'passed' }) }, OK);
  assert.equal(stateOf(id), 'passed tries=1 reason= record=f', 'a confirmed record is not needed any more');
  clear();
}

// ---------------------------------------------------------------- two workers, a lost lease, three tries

{
  const four = [play(), play(), play(), play()];
  const [a, b] = [pg.session(), pg.session()];
  const take = "SELECT string_agg(r->>'id', ' ') FROM json_array_elements(game.check_claim($1, 2)->'rows') r";
  await a.run('BEGIN');
  const first = (await a.run(take, ['a']))[0]!.split(' ');
  // The other one chooses its rows while the first has not finished, and waits only for the shared heartbeat.
  await b.waits(take, ['b']);
  await a.run('COMMIT');
  const second = ((await b.done())[0] ?? '').split(' ');
  assert.equal(new Set([...first, ...second]).size, four.length, `every row once: ${first.join()} / ${second.join()}`);
  clear();
  // A row that somebody works on is left out, and nobody waits for it.
  const [held, free] = [play()!, play()!];
  await a.run('BEGIN; SELECT 1 FROM game.result_check WHERE match_id = $1 FOR UPDATE', [held]);
  pg.run("SET lock_timeout = '2s'");
  claimOne();
  assert.deepEqual([stateOf(held), stateOf(free)], ['waiting tries=0 reason= record=t', 'claimed tries=1 reason= record=t']);
  await a.run('ROLLBACK');
  // Nor for one whose worker went away.
  minutesPass(2.1);
  await a.run('BEGIN; SELECT 1 FROM game.result_check WHERE match_id = $1 FOR UPDATE', [free]);
  claimOne();
  assert.deepEqual([stateOf(held), stateOf(free)], ['claimed tries=1 reason= record=t', 'claimed tries=1 reason= record=t']);
  await a.run('ROLLBACK');
  pg.run('SET lock_timeout = DEFAULT');
  await Promise.all([a.close(), b.close()]);
  clear();
}
{
  const id = play()!;
  const old = claimOne();
  minutesPass(1.5);
  assert.deepEqual(claim(5, 'worker-2'), [], 'the lease lasts two minutes');
  minutesPass(0.6);
  const [next] = claim(5, 'worker-2');
  assert.equal(next!.id, old.id);
  assert.notEqual(next!.lease, old.lease);
  assert.deepEqual(answer(old, 'passed'), LOST, 'the first worker is too late');
  assert.equal(stateOf(id), 'claimed tries=2 reason= record=t');
  assert.deepEqual(answer(next!, 'not_confirmed', { reason: 'other_winner' }), OK);
  assert.deepEqual(answer(old, 'passed'), LOST);
  // An answer after the two minutes counts as long as nobody else has taken the row.
  const slow = play()!;
  const row = claimOne();
  minutesPass(3);
  assert.deepEqual(answer(row, 'passed'), OK);
  assert.equal(stateOf(slow), 'passed tries=1 reason= record=f');
  clear();
}
{
  // The worker goes away with five rows in hand, each time it has the third of them. That one uses up its own
  // tries: the rows come back one by one, and the others get their answer.
  const five = [play()!, play()!, play()!, play()!, play()!];
  const third = rowOf(five[2]!).id;
  for (let n = 0; n < 12; n += 1) {
    const rows = claim();
    if (!rows.some((row) => row.id === third)) for (const row of rows) assert.deepEqual(answer(row, 'passed'), OK);
    minutesPass(2.1);
  }
  assert.deepEqual(five.map(stateOf), five.map((_, n) => (n === 2 ? 'unchecked tries=3 reason=no_answer record=t' : 'passed tries=2 reason= record=f')));
  clear();

  // Such a row comes before the ones that wait, and two workers get two of them.
  const lost = [play()!, play()!].map((id) => rowOf(id).id);
  claim();
  minutesPass(2.1);
  const next = play()!;
  assert.deepEqual([claim(5, 'worker-1'), claim(5, 'worker-2')].map((rows) => rows.map((row) => row.id)), lost.map((id) => [id]));
  assert.equal(claimOne().id, rowOf(next).id, 'and then the others');
  clear();
}
{
  // Crash, time limit or memory: three tries, a minute apart.
  const id = play()!;
  for (const n of [1, 2]) {
    assert.deepEqual(answer(claimOne(), 'retry', { reason: 'timeout' }), OK);
    assert.equal(stateOf(id), `waiting tries=${n} reason=timeout record=t`);
    assert.deepEqual(claim(), [], 'not at once');
    minutesPass(1.1);
  }
  assert.deepEqual(answer(claimOne(), 'retry', { reason: 'memory' }), OK);
  assert.equal(stateOf(id), 'unchecked tries=3 reason=memory record=t');
  minutesPass(60);
  assert.deepEqual(claim(), []);

  // A worker that never answers uses the tries up too.
  const silent = play()!;
  let last = claimOne();
  for (let n = 0; n < 2; n += 1) {
    minutesPass(2.1);
    last = claimOne();
  }
  minutesPass(2.1);
  assert.deepEqual(claim(), []);
  assert.equal(stateOf(silent), 'unchecked tries=3 reason=no_answer record=t');
  assert.deepEqual(answer(last, 'passed'), LOST);
  clear();
}
{
  // A game version without a check file is no try. The row comes back every hour, for 14 days.
  const id = play()!;
  for (let n = 0; n < 5; n += 1) {
    assert.deepEqual(answer(claimOne(), 'no_file', { reason: 'no_file' }), OK);
    assert.equal(stateOf(id), 'waiting tries=0 reason=no_file record=t');
    minutesPass(50);
    assert.deepEqual(claim(), []);
    minutesPass(11);
  }
  minutesPass(13 * DAY);
  assert.deepEqual(answer(claimOne(), 'passed'), OK, 'the file came on the last day');
  assert.equal(stateOf(id), 'passed tries=1 reason= record=f');
  // A file that came and did not work is a try, and the row is one like any other again.
  const back = play()!;
  answer(claimOne(), 'no_file');
  assert.equal(rowOf(back).no_file, 't');
  minutesPass(61);
  answer(claimOne(), 'retry', { reason: 'crash' });
  assert.equal(stateOf(back), 'waiting tries=1 reason=crash record=t');
  assert.equal(rowOf(back).no_file, 'f');
  clear();
}
{
  // The same answer twice, because the first reply got lost.
  for (const [outcome, state] of [['passed', 'passed tries=1'], ['not_confirmed', 'not_confirmed tries=1'], ['no_file', 'waiting tries=0'], ['retry', 'waiting tries=1']] as const) {
    const id = play()!;
    const row = claimOne();
    assert.deepEqual(answer(row, outcome, { winnerSeat: 0 }), OK);
    const was = rowOf(id);
    assert.ok(stateOf(id).startsWith(state), stateOf(id));
    assert.deepEqual(answer(row, outcome, { winnerSeat: 0 }), OK);
    assert.deepEqual(answer(row, 'passed', { winnerSeat: 1 }), OK, 'nor does another one change it');
    assert.deepEqual(rowOf(id), was, outcome);
    clear();
  }
}

// ---------------------------------------------------------------- limits

{
  const many = (n: number, player: string, state: string) => pg.run(`INSERT INTO game.result_check (game_id, match_id, sim, player_a, player_b, title_a, title_b, said, record, state)
    SELECT 'sproto-arcade', 'bulk-' || gen_random_uuid(), '1', $2::uuid, gen_random_uuid(), true, true, '{}', '{}', $3 FROM generate_series(1, $1)`, [n, player, state]);
  many(39, ann, 'passed');
  assert.ok(play({ players: [ben, ann] }), 'the 40th match of a day');
  assert.equal(play({ players: [ann, cem] }), null, 'not the 41st');
  assert.equal(play({ players: [cem, ann] }), null, 'in either seat');
  assert.ok(play({ players: [ben, cem] }), 'the others go on');
  minutesPass(DAY + 1);
  assert.ok(play({ players: [ann, cem] }), 'and so does the player a day later');
  clear();

  many(996, dan, 'waiting');
  many(3, dan, 'claimed');
  many(50, dan, 'not_confirmed');
  assert.ok(play(), 'the 1000th that waits');
  assert.equal(play(), null);
  pg.run("UPDATE game.result_check SET state = 'passed', record = NULL WHERE id = (SELECT id FROM game.result_check WHERE state = 'claimed' LIMIT 1)");
  assert.ok(play(), 'room again');
  clear();

  // Two pairs play all day, for two weeks, with a version that has no check file.
  const [eve, fay] = ['eve', 'fay'].map((name) => addAccount(pg, name)) as [string, string];
  /** Answers all that is due. There is a check file for the version `known` only. */
  const answerAll = (known = '') => {
    for (let rows = claim(); rows.length; rows = claim()) for (const row of rows) assert.deepEqual(answer(row, row.sim === known ? 'passed' : 'no_file', { reason: row.sim === known ? '' : 'no_file' }), OK);
  };
  const waiting = (where = 'true') => count(pg, `SELECT 1 FROM game.result_check WHERE state = 'waiting' AND ${where}`);
  let first: Row[] = [];
  for (let day = 0; day < 13; day += 1) {
    for (let n = 0; n < 40; n += 1) for (const players of [[ann, ben], [fay, eve]]) play({ players, sim: `none-${n}` });
    answerAll();
    if (day === 0) first = pg.run("SELECT match_id FROM game.result_check WHERE state = 'waiting' ORDER BY match_id");
    minutesPass(DAY);
  }
  assert.ok(play({ players: [cem, dan] }), "another pair's match is stored all the same");
  answerAll('1.35.0');
  assert.equal(waiting('no_file'), 20, '10 of each account wait for a file');
  assert.deepEqual(pg.run("SELECT match_id FROM game.result_check WHERE state = 'waiting' AND no_file ORDER BY match_id"), first, 'and keep their place when they are asked for again');
  assert.equal(count(pg, "SELECT 1 FROM game.result_check WHERE state = 'unchecked' AND reason = 'no_file' AND record IS NULL"), 13 * 80 - 20, 'the others are done, without a record');
  // One of the two is enough, in either seat. A version that has its file is not touched by this.
  const none = { sim: 'none' };
  const four = [play({ ...none, players: [cem, fay] })!, play({ ...none, players: [ben, cem] })!, play({ ...none, game: DUEL, players: [dan, cem] })!, play({ players: [ann, ben] })!];
  answerAll('1.35.0');
  assert.deepEqual(four.map(stateOf), ['unchecked tries=0 reason=no_file record=f', 'unchecked tries=0 reason=no_file record=f', 'waiting tries=0 reason=no_file record=t', 'passed tries=1 reason= record=f']);
  // The ones that a worker has in hand at this moment count too.
  minutesPass(61);
  while (claim().length);
  const late = play({ ...none, players: [ann, ben] })!;
  answer(claimOne(), 'no_file');
  assert.equal(stateOf(late), 'unchecked tries=0 reason= record=f');
  clear();

  // 200 of a game.
  many(199, dan, 'waiting');
  pg.run("UPDATE game.result_check SET no_file = true, player_a = NULL, due_at = now() + interval '1 day'");
  const [last, over, other] = [play()!, play()!, play({ game: DUEL })!];
  answerAll();
  assert.deepEqual([last, over, other].map(stateOf), ['waiting tries=0 reason=no_file record=t', 'unchecked tries=0 reason=no_file record=f', 'waiting tries=0 reason=no_file record=t']);
  // None of them takes a place among the 1000.
  many(999, dan, 'waiting');
  assert.ok(play());
  assert.equal(play(), null);
  clear();

  // `{"d":"…"}` is 8 characters without the text in it.
  const size = (n: number) => ({ d: 'x'.repeat(n - 8) });
  assert.ok(play({ record: size(64 * 1024) }));
  assert.equal(play({ record: size(64 * 1024 + 1) }), null);
  const long = play({ game: DUEL, record: size(512 * 1024) })!;
  assert.equal(one(pg, 'SELECT octet_length(record::text) AS v FROM game.result_check WHERE match_id = $1', [long]), String(512 * 1024));
  assert.equal(play({ game: DUEL, record: size(512 * 1024 + 1) }), null);
  assert.equal(claim().length, 2);
  clear();

  // The worker makes a file name of the version, and the id of a player has no business in a record.
  for (const sim of ['', '../x', '/etc', 'a/b', '.hidden', 'x'.repeat(65)]) assert.equal(play({ sim }), null, `sim ${sim}`);
  assert.equal(play({ record: { host: ann } }), null);
  assert.equal(play({ said: { host: ben } }), null);
  assert.equal(count(pg, 'SELECT 1 FROM game.result_check'), 0);
}
{
  // A database that is away: the match goes on, and it is in the log.
  let away = true;
  mod.nk.onSql((sql) => away && sql.includes('game.check_add('), () => { throw new Error('away'); });
  const before = mod.logger.lines.length;
  assert.equal(play(), null);
  assert.ok(mod.logger.lines.slice(before).some((line) => line.level === 'warn' && line.message.includes('not recorded: Error: away')));
  away = false;
  assert.ok(play());
  clear();
}

// ---------------------------------------------------------------- what a confirmed match gives

/** Stands in for HubInventory: gives a made-up item once per account and key, and can fail. */
const given: string[] = [];
const calls: { user: string; game: string; event: string; data: Json; key: string }[] = [];
const fail: { award: Set<string>; read: Set<string> } = { award: new Set(), read: new Set() };
const guests = new Set<string>();
const inventory = {
  mayWin(_nk: unknown, _logger: unknown, userId: string): boolean {
    if (fail.read.has(userId)) throw new Error('account not read');
    return !guests.has(userId);
  },
  award(_nk: unknown, _logger: unknown, who: { userId: string; game: string }, eventId: string, data: Json, key: string): { error?: string } {
    calls.push({ user: who.userId, game: who.game, event: eventId, data: JSON.parse(JSON.stringify(data)) as Json, key });
    if (fail.award.has(who.userId)) return { error: 'award_failed' };
    if (!given.includes(`${who.userId} ${key}`)) given.push(`${who.userId} ${key}`);
    return {};
  },
};
/** Who was given a title, in this order. */
const winners = (): string[] => calls.map((call) => call.user);
const reset = () => { given.length = 0; calls.length = 0; clear(); };
const keyOf = (item: string, matchId: string) => `srv:${item}:${createHash('sha256').update(matchId).digest('hex').slice(0, 16)}`;
/** Plays, claims and confirms one match. */
function confirmed(over: Partial<Match> = {}, winnerSeat: number | null = null): string {
  const id = play(over)!;
  assert.deepEqual(answer(claimOne(), 'passed', { winnerSeat }), OK);
  return id;
}

{
  setFlag(pg, 'check_pays', 'on');
  const id = confirmed();
  assert.equal(stateOf(id), 'passed tries=1 reason= record=f', 'a game without a title: counted, and nothing given');
  assert.throws(() => checks.setTitle('nobu', { itemId: 'x', eventId: 'srv.x', to: 'both', inventory }), /nobu/);
  checks.setTitle(ARCADE, { itemId: 'made_up_pair', eventId: 'srv.test.pair', to: 'both', inventory });
  checks.setTitle(DUEL, { itemId: 'made_up_winner', eventId: 'srv.test.win', to: 'winner', inventory });
  assert.throws(() => checks.setTitle(DUEL, { itemId: 'x', eventId: 'srv.x', to: 'both', inventory }), /second title/);
  claim();
  assert.deepEqual(winners(), [], 'nor later for a match from before');
  reset();
}
{
  setFlag(pg, 'check_pays', 'off');
  confirmed();
  minutesPass(10);
  claim();
  assert.deepEqual(winners(), [], 'with check_pays off a confirmed match only counts');
  setFlag(pg, 'check_pays', 'on');
  reset();

  const pair = confirmed();
  const key = keyOf('made_up_pair', pair);
  assert.deepEqual(calls, [ann, ben].map((user) => ({ user, game: ARCADE, event: 'srv.test.pair', data: { checked: true }, key })));
  assert.equal(stateOf(pair), 'passed tries=1 reason= record=f');
  reset();
  confirmed({ title: [false, true] });
  assert.deepEqual(winners(), [ben], 'only a seat that this match pays');
  reset();
  guests.add(ann);
  confirmed();
  assert.deepEqual(winners(), [ben], 'a guest wins no item, and that is no failure');
  assert.equal(count(pg, "SELECT 1 FROM game.result_check WHERE state = 'passed'"), 1);
  guests.clear();
  reset();

  const duel = confirmed({ game: DUEL }, 1);
  assert.deepEqual(calls, [{ user: ben, game: DUEL, event: 'srv.test.win', data: { checked: true }, key: keyOf('made_up_winner', duel) }]);
  reset();
  confirmed({ game: DUEL }, 0);
  confirmed({ game: DUEL }, null);
  assert.deepEqual(winners(), [ann], 'and a draw has no winner');
  reset();
  // Anything but a confirmed match gives nothing.
  for (const outcome of ['not_confirmed', 'no_file', 'retry']) {
    play({ game: DUEL });
    answer(claimOne(), outcome, { winnerSeat: 0 });
  }
  assert.deepEqual(winners(), []);
  reset();
}

/** The hub cannot give ben his title. The next claims try again, with the same key. */
function waits(what: string, start: () => void, end: () => void): void {
  start();
  const id = play()!;
  const row = claimOne();
  assert.deepEqual(answer(row, 'passed'), OK, `${what}: the worker is done with it`);
  assert.equal(stateOf(id), 'settling tries=1 reason= record=f', what);
  assert.deepEqual(claim(), [], `${what}: not a second replay`);
  minutesPass(6);
  claim();
  assert.equal(stateOf(id), 'settling tries=1 reason= record=f', `${what}: still not, and it is no try`);
  end();
  claim();
  assert.equal(stateOf(id), 'settling tries=1 reason= record=f', `${what}: every five minutes`);
  minutesPass(6);
  claim();
  assert.equal(stateOf(id), 'passed tries=1 reason= record=f', what);
  const key = keyOf('made_up_pair', id);
  assert.deepEqual([...given].sort(), [`${ann} ${key}`, `${ben} ${key}`].sort(), `${what}: each once`);
  assert.deepEqual(new Set(calls.map((call) => call.key)), new Set([key]));
  const before = calls.length;
  assert.deepEqual(answer(row, 'passed'), OK);
  minutesPass(60);
  claim();
  assert.equal(calls.length, before, `${what}: and nothing after that`);
  reset();
}
waits('the award fails', () => fail.award.add(ben), () => fail.award.clear());
waits('the account cannot be read', () => fail.read.add(ben), () => fail.read.clear());
{
  let away = false;
  mod.nk.onSql((sql) => away && sql.includes('FROM game.server_flags'), (args, sql) => {
    if (args[0] === 'check_pays') throw new Error('away');
    return kept.run(sql, args);
  });
  waits('the flag cannot be read', () => { mod.nk.localcache.delete('flag:check_pays'); away = true; }, () => { away = false; });
}
{
  // The hub stops between the reward and the mark.
  let stops = false;
  mod.nk.onSql((sql) => stops && sql.includes("SET state = 'passed'"), () => { throw new Error('killed'); });
  waits('killed in between', () => { stops = true; }, () => { stops = false; });
}
{
  // The answer comes twice while the title is still owed.
  fail.award.add(ann);
  const id = play()!;
  const row = claimOne();
  answer(row, 'passed');
  fail.award.clear();
  assert.deepEqual(answer(row, 'passed'), OK);
  assert.equal(stateOf(id), 'passed tries=1 reason= record=f');
  assert.equal(given.length, 2);
  reset();

  // After a day it gives up, and the log says who is missing what.
  fail.award.add(ben);
  const lost = confirmed();
  minutesPass(DAY - 10);
  claim();
  assert.equal(stateOf(lost), 'settling tries=1 reason= record=f');
  assert.equal(errors('made_up_pair not given'), 0);
  minutesPass(11);
  claim();
  assert.equal(stateOf(lost), 'passed tries=1 reason=title_not_given record=f');
  assert.equal(errors(`made_up_pair not given after a day to ${ben}`), 1);
  fail.award.clear();
  reset();
}

// ---------------------------------------------------------------- the clean-up

{
  const due = () => pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '61 minutes' WHERE name = 'result_check'");
  const enter = () => assert.ok(mod.call('portal.enter', { ...hubCtx(ann), userSessionExp: Math.floor(Date.now() / 1000) + 7200 }, { game: 'nobu' }).ticket);
  const make = (name: string, state: string, days: number, record = true) => pg.run(`INSERT INTO game.result_check (game_id, match_id, sim, player_a, player_b, title_a, title_b, said, record, state, created_at, checked_at)
    VALUES ('sproto-arcade', $1, '1', $2::uuid, $3::uuid, true, true, '{}', $4::json, $5, now() - $6 * interval '1 day', CASE WHEN $5 IN ('waiting', 'claimed') THEN NULL ELSE now() END)`, [name, ann, ben, record ? '{}' : null, state, days]);
  make('waits 13', 'waiting', 13.9);
  make('waits 15', 'waiting', 14.1);
  make('claimed 15', 'claimed', 14.1);
  make('differs 13', 'not_confirmed', 13.9);
  make('differs 15', 'not_confirmed', 14.1);
  make('differs 29', 'not_confirmed', 29.9);
  make('passed 29', 'passed', 29.9, false);
  make('passed 31', 'passed', 30.1, false);
  make('unchecked 31', 'unchecked', 30.1);
  make('owed 31', 'settling', 30.1, false);
  const all = () => pg.run("SELECT match_id || ': ' || state || ' ' || COALESCE(reason, '-') || CASE WHEN record IS NULL THEN '' ELSE ' record' END AS v FROM game.result_check ORDER BY match_id").map((row) => row.v);
  pg.run("UPDATE game.result_check SET lease_until = now() - interval '1 minute' WHERE state = 'claimed'");
  const before = all();
  enter();
  assert.deepEqual(all(), before, 'once an hour');
  assert.equal(claimOne().id, rowOf('waits 13').id, 'only a row of less than 14 days is still handed out');
  pg.run("UPDATE game.result_check SET state = 'waiting', lease = NULL, lease_until = NULL, tries = 0 WHERE match_id = 'waits 13'");
  due();
  enter();
  assert.deepEqual(all(), [
    'claimed 15: unchecked too_old',
    'differs 13: not_confirmed - record',
    'differs 15: not_confirmed -',
    'differs 29: not_confirmed -',
    'passed 29: passed -',
    'waits 13: waiting - record',
    'waits 15: unchecked too_old',
  ]);
  reset();

  // A title that is still owed keeps its row, and a clean-up that fails does not stop the player.
  make('owed 31', 'settling', 30.1, false);
  due();
  enter();
  assert.deepEqual(all(), ['owed 31: settling -']);
  let away = true;
  mod.nk.onSql((sql) => away && sql.includes("name = 'result_check'"), () => { throw new Error('away'); });
  enter();
  assert.equal(errors('result check clean-up failed'), 1);
  away = false;
  reset();
}

// ---------------------------------------------------------------- a deleted account

{
  const waiting = play({ players: [ann, dan] })!;
  const other = play({ players: [dan, cem] })!;
  const untouched = play({ players: [ann, ben] })!;
  const was = rowOf(untouched);
  for (const run of ['first', 'second']) {
    checks.erase(mod.nk, dan);
    assert.equal(count(pg, 'SELECT 1 FROM game.result_check c WHERE strpos(c::text, $1) > 0', [dan]), 0, `the ${run} run`);
  }
  assert.deepEqual([rowOf(waiting).player_a, rowOf(waiting).player_b, rowOf(other).player_a, rowOf(other).player_b], [ann, '', '', cem]);
  assert.deepEqual(rowOf(untouched), was);
  // The match still counts for the one who stays.
  for (const row of claim()) answer(row, 'passed');
  assert.deepEqual(winners().sort(), [ann, ann, ben, cem].sort());
  assert.equal(count(pg, "SELECT 1 FROM game.result_check WHERE state = 'passed'"), 3);
  reset();
}

// ---------------------------------------------------------------- the migration a second time, on a table in use

{
  const id = play()!;
  // Later ones too: the runner applies nothing below the newest it has recorded.
  pg.run("DELETE FROM game.schema_migrations WHERE split_part(id, '_', 1)::int >= 94");
  const again = fresh.reload();
  assert.deepEqual(again.logger.lines.filter((line) => line.level === 'error'), []);
  assert.equal(stateOf(id), 'waiting tries=0 reason= record=t');
  assert.equal(one(pg, "SELECT string_agg(state, ' ') AS v FROM game.server_flags WHERE key LIKE 'check%'"), 'on on on', 'the flags stay as the owner set them');
}
pg.audit();
await kept.close();
console.log('pg result checks ok');
