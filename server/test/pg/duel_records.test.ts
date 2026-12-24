// What a checked duel gives (docs/games/sproto-arena.md, "The record"), on a real Postgres: whole matches from the
// match handler into the queue, out of it through check.claim and check.done, and then the board win of a disputed
// duel and the title, each once and with today's caps. The replay itself is the game's check file; the test says what it said.
import assert from 'node:assert/strict';
import { OP, open, result, round, say, uid, type Room } from '../games/sproto_arena_script';
import type { DuelRecord } from '../games/duel_frames';
import { nakama, one } from './identity_kit';
import { count, freshPg, keepOpen, setFlag, type Row } from './rig';

const fresh = freshPg('duel_records');
const pg = { ...fresh, run: keepOpen(fresh).run };
const { mod } = pg;
nakama(pg);
// Nakama gives a boolean column as a boolean, psql as t or f.
mod.nk.onSql('game.sproto_pvp_result', (args, sql) => pg.run(sql, args).map((row) => ({ ...row, paid: row.paid ? row.paid === 't' : null })));
const SIM = '74916ea3f019da06';
const TITLE = 'duel_spellbreaker_title';

let players = 0;
/** Player n of the script, with an account or as a guest. */
function player(guest = false): number {
  const n = (players += 1);
  pg.run('INSERT INTO users (id, username, email) VALUES ($1::uuid, $2, $3)', [uid(n), `p${n}`, guest ? null : `p${n}@example.test`]);
  return n;
}
const pair = (): [number, number] => [player(), player()];

type Says = [ReturnType<typeof result> | null, ReturnType<typeof result> | null];
const says = (winner: number) => result(winner, winner ? [0, 2] : [2, 0], 2);
/** A duel that `winner` wins, with what each page says at its end. Returns the match, its OUTCOME and the host's seat. */
function play([a, b]: [number, number], winner: number, results: Says = [says(winner), says(winner)]): { id: string; outcome: Record<string, unknown>; host: number } {
  const r: Room = open(mod, a, b, [SIM, SIM]);
  r.play(300);
  r.loop(say(r.host(), OP.ROUND, round(1, winner, winner ? [0, 1] : [1, 0])));
  r.play(200);
  r.loop(say(r.host(), OP.ROUND, round(2, winner, winner ? [0, 2] : [2, 0])));
  results.forEach((said, seat) => { if (said) r.loop(say(r.seats[seat]!, OP.RESULT, said)); });
  for (let i = 0; i < 460 && !r.m.dispatcher.sent(OP.OUTCOME).length; i += 1) r.loop();
  const outcome = r.m.dispatcher.sent<Record<string, unknown>>(OP.OUTCOME)[0]!.body;
  for (let i = 0; i < 460 && !r.m.match.ended; i += 1) r.loop();
  return { id: r.m.match.matchId, outcome, host: r.hostSeat };
}
/** Only the winner's page speaks. */
const silent = (winner: number): Says => (winner ? [null, says(1)] : [says(0), null]);

interface Claimed { id: string; lease: string; game: string; sim: string; record: DuelRecord }
const claim = (): Claimed[] => mod.call<{ rows: Claimed[] }>('check.claim', {}, { worker: 'w', limit: 5 }).rows;
const answer = ({ id, lease }: Claimed, outcome: string, winnerSeat: number | null) => assert.equal(mod.call('check.done', {}, { id, lease, outcome, winnerSeat, ticks: 1000, reason: '' }).ok, true);
/** The worker takes the one match that waits, and says that the replay shows this winner. */
function confirm(winnerSeat: number | null): Claimed {
  const rows = claim();
  assert.equal(rows.length, 1);
  answer(rows[0]!, 'passed', winnerSeat);
  return rows[0]!;
}
/** The next claim that looks after what could not be given. */
const later = () => { pg.run("UPDATE game.result_check SET due_at = now() WHERE state = 'settling'"); assert.deepEqual(claim(), []); };

const wins = (n: number) => Number(one(pg, "SELECT value::int AS v FROM game.ranked_score WHERE user_id = $1::uuid AND board_id = 'sproto_wins' AND variant = ''", [uid(n)]) ?? 0);
const title = (n: number) => one(pg, 'SELECT string_agg(trust || \' \' || delta, \', \') AS v FROM game.item_ledger WHERE user_id = $1::uuid AND item_id = $2', [uid(n), TITLE]);
const rowOf = (id: string): Row | undefined => pg.run('SELECT winner, loser, status, paid FROM game.sproto_pvp_result WHERE match_id = $1', [id])[0];
const stateOf = (id: string) => one(pg, 'SELECT state AS v FROM game.result_check WHERE match_id = $1', [id]);
/** Everything a duel can change for these two. */
const all = (id: string, [a, b]: [number, number]) => [stateOf(id), rowOf(id)?.status ?? null, wins(a), wins(b), title(a), title(b)];

assert.equal(one(pg, 'SELECT status AS v FROM game.item_def WHERE item_id = $1', [TITLE]), 'unreleased', 'the Items page does not promise it yet');

// ---------------------------------------------------------------- off
{
  const two = pair();
  const { id, outcome } = play(two, 0, silent(0));
  assert.equal(outcome.checking, undefined);
  assert.deepEqual(all(id, two), [null, null, 0, 0, null, null], 'with the flags off a disputed duel gives nothing');
}
setFlag(pg, 'check_duel', 'on');
{
  const two = pair();
  const { id, outcome } = play(two, 0, silent(0));
  assert.equal(outcome.checking, undefined);
  confirm(0);
  setFlag(pg, 'check_pays', 'on');
  later();
  assert.deepEqual(all(id, two), ['passed', null, 0, 0, null, null], 'with check_pays off it is only counted, for good');
}

// ---------------------------------------------------------------- an agreed duel: paid at once, the title after the replay
{
  const two = pair();
  const { id } = play(two, 1);
  assert.deepEqual(all(id, two), ['waiting', 'verified', 0, 1, null, null]);
  const { game, sim, record } = confirm(1);
  assert.deepEqual([game, sim, record.format, record.results], ['sproto', SIM, 1, [says(1), says(1)]]);
  assert.deepEqual(all(id, two), ['passed', 'verified', 0, 1, null, 'verified 1']);
  const next = play(two, 1);
  confirm(1);
  assert.deepEqual(all(next.id, two), ['passed', 'verified', 0, 2, null, 'verified 1'], 'the title comes once');
}

// ---------------------------------------------------------------- a disputed duel
{
  const two = pair();
  const { id, outcome } = play(two, 0, silent(0));
  assert.deepEqual([outcome.status, outcome.checking], ['disputed', true]);
  assert.deepEqual(all(id, two), ['waiting', null, 0, 0, null, null], 'nothing before the replay');
  const claimed = confirm(0);
  assert.deepEqual(all(id, two), ['passed', 'checked', 1, 0, 'verified 1', null]);
  assert.deepEqual(rowOf(id), { winner: uid(two[0]), loser: uid(two[1]), status: 'checked', paid: 't' });
  answer(claimed, 'passed', 0);
  later();
  assert.deepEqual(all(id, two), ['passed', 'checked', 1, 0, 'verified 1', null], 'the same answer again changes nothing');
}
for (const [what, outcome, seat] of [['not confirmed', 'not_confirmed', 1], ['a draw', 'passed', null]] as const) {
  const two = pair();
  const { id } = play(two, 0, silent(0));
  answer(claim()[0]!, outcome, seat);
  later();
  assert.deepEqual(all(id, two), [outcome, null, 0, 0, null, null], what);
}
for (const winner of ['guest', 'host']) {
  // Each page names itself, and the replay decides. A win of the host against the guest's RESULT is only counted.
  const two = pair();
  const { id, outcome, host } = play(two, 0, [says(0), says(1)]);
  assert.equal(outcome.checking, true);
  const seat = winner === 'host' ? host : 1 - host;
  assert.deepEqual(confirm(seat).record.results, [null, null]);
  assert.equal(one(pg, "SELECT said->>'results' AS v FROM game.result_check WHERE match_id = $1", [id]), JSON.stringify([says(0), says(1)]));
  const paid = [0, 1].map((n) => (winner === 'guest' && n === seat ? 1 : 0));
  assert.deepEqual(all(id, two), ['passed', winner === 'guest' ? 'checked' : null, ...paid, ...paid.map((n) => (n ? 'verified 1' : null))], `the ${winner} won`);
}
{
  // The caps of today hold: 5 wins between two players, agreed or checked.
  const two = pair();
  for (let i = 0; i < 4; i += 1) { play(two, i % 2); confirm(i % 2); }
  play(two, 0, silent(0));
  confirm(0);
  assert.deepEqual([wins(two[0]), wins(two[1])], [3, 2]);
  const { id } = play(two, 1, silent(1));
  confirm(1);
  assert.deepEqual([rowOf(id)!.paid, rowOf(id)!.status, wins(two[0]), wins(two[1]), stateOf(id)], ['f', 'checked', 3, 2, 'passed'], 'the sixth is written down and not counted');
}
{
  // A guest wins no item, and the board counts the win like any other.
  const two: [number, number] = [player(true), player()];
  const { id } = play(two, 0, silent(0));
  confirm(0);
  assert.deepEqual(all(id, two), ['passed', 'checked', 1, 0, null, null]);
}
{
  // The loser deleted the account while the match waited: the row for the caps needs both, the title does not.
  const two = pair();
  const { id } = play(two, 0, silent(0));
  pg.run('UPDATE game.result_check SET player_b = NULL WHERE match_id = $1', [id]);
  confirm(0);
  assert.deepEqual(all(id, two), ['passed', null, 0, 0, 'verified 1', null]);
  const other = pair();
  const gone = play(other, 0, silent(0));
  pg.run('UPDATE game.result_check SET player_a = NULL WHERE match_id = $1', [gone.id]);
  confirm(0);
  assert.deepEqual(all(gone.id, other), ['passed', null, 0, 0, null, null]);
}

// ---------------------------------------------------------------- what fails is made up for
const without = (name: string, run: () => void) => {
  pg.run(`ALTER TABLE game.${name} RENAME TO ${name}_away`);
  run();
  pg.run(`ALTER TABLE game.${name}_away RENAME TO ${name}`);
};
{
  const two = pair();
  const { id } = play(two, 0, silent(0));
  without('sproto_pvp_result', () => confirm(0));
  assert.deepEqual(all(id, two), ['settling', null, 0, 0, null, null], 'no row, no title: later');
  pg.run("ALTER TABLE game.sproto_pvp_result ADD CONSTRAINT not_now CHECK (status <> 'checked') NOT VALID");
  later();
  assert.deepEqual(all(id, two), ['settling', null, 0, 0, null, null], 'the same when only writing it fails');
  pg.run('ALTER TABLE game.sproto_pvp_result DROP CONSTRAINT not_now');
  // Now the row is written and the board fails, as when the hub stops between the two.
  without('win_record', later);
  assert.deepEqual(all(id, two), ['settling', 'checked', 0, 0, null, null]);
  // Then the board works and the title does not.
  const award = '(uuid, text, text, jsonb, text, text)';
  pg.run(`ALTER FUNCTION game.award_event${award} RENAME TO award_event_away`);
  later();
  assert.deepEqual(all(id, two), ['settling', 'checked', 1, 0, null, null], 'the win is made up for');
  pg.run(`ALTER FUNCTION game.award_event_away${award} RENAME TO award_event`);
  later();
  assert.deepEqual(all(id, two), ['passed', 'checked', 1, 0, 'verified 1', null], 'each of them once');
}
{
  // Two of the same pair at once: each match has its own row, and the winner of each is its own.
  const two = pair();
  const first = play(two, 0, silent(0));
  const second = play(two, 1, silent(1));
  const rows = claim();
  assert.equal(rows.length, 2);
  without('win_record', () => { answer(rows[0]!, 'passed', 0); answer(rows[1]!, 'passed', 1); });
  later();
  assert.deepEqual([all(first.id, two), all(second.id, two)], [['passed', 'checked', 1, 1, 'verified 1', 'verified 1'], ['passed', 'checked', 1, 1, 'verified 1', 'verified 1']]);
  assert.deepEqual([rowOf(first.id)!.winner, rowOf(second.id)!.winner], [uid(two[0]), uid(two[1])]);
}

// ---------------------------------------------------------------- the caps, when two payouts run at once
{
  // A duel ends while the check settles another one. The first is still open when the second one starts.
  type Sql = [string, unknown[]];
  const payout = (mod.global.SprotoArena as { payout(nk: unknown, logger: unknown, id: string, players: string[], winnerSeat: number, status: string): void }).payout;
  /** What the module sends to write the row of a match. */
  const rowSql = (id: string, winner: number, loser: number): Sql => {
    const sent: Sql[] = [];
    const send = (sql: string, args: unknown[]) => { sent.push([sql, args]); return []; };
    payout({ sqlQuery: send, sqlExec: send }, mod.logger, id, [uid(winner), uid(loser)], 0, 'verified');
    return sent[0]!;
  };
  const paid = (id: string, winner: number, loser: number) => pg.run(...rowSql(id, winner, loser));
  const [a, b, c, d] = [player(), player(), player(), player()];
  for (const [what, before, first, second] of [
    ['five of a pair', [[a, b], [a, b], [b, a], [b, a]], [a, b], [a, b]],
    ['five of a pair, one win each', [[a, c], [a, c], [c, a], [c, a]], [a, c], [c, a]],
    ['ten of a winner', Array.from({ length: 9 }, () => [d, player()] as [number, number]), [d, a], [d, b]],
  ] as [string, [number, number][], [number, number], [number, number]][]) {
    const name = what.replace(/\W/g, '-');
    before.forEach((two, i) => paid(`${name}-${i}`, ...two));
    const [one, other] = [pg.session(), pg.session()];
    await one.run('BEGIN');
    await one.run(...rowSql(`${name}-first`, ...first));
    await other.waits(...rowSql(`${name}-second`, ...second));
    await one.run('COMMIT');
    await other.done();
    await Promise.all([one.close(), other.close()]);
    assert.deepEqual([rowOf(`${name}-first`)!.paid, rowOf(`${name}-second`)!.paid], ['t', 'f'], what);
    assert.equal(count(pg, 'SELECT 1 FROM game.sproto_pvp_result WHERE paid AND match_id LIKE $1', [`${name}-%`]), before.length + 1, what);
  }
}

assert.equal(count(pg, "SELECT 1 FROM game.result_check WHERE state = 'settling'"), 0);
assert.equal(count(pg, "SELECT 1 FROM game.result_check WHERE reason = 'title_not_given'"), 0);
pg.audit();
console.log('pg duel records ok');
