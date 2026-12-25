// Sproto Fighter ranked duels on a real Postgres: migration 0096, how many points a duel moves, the limit per
// opponent, the floor at 0, one change for each match id, duels at the same moment, a rating that has to
// wait for a lock, who is on the list and for how long, and what a deleted account leaves behind.
import assert from 'node:assert/strict';
import { plain, presence } from '../unit/harness';
import { addUser, count, freshPg, hubCtx, setFlag, withEmail } from './rig';

const pg = freshPg('fighter_ranked');
const { mod } = pg;
const sim = String(mod.global.SPROTO_SIM_VERSION);
assert.deepEqual(pg.run("SELECT state FROM game.server_flags WHERE key = 'fighter_ranked'"), [{ state: 'off' }], 'ranked is off until somebody switches it on');

let people = 0;
/** A new signed-in player. Their name says which one they are. */
const player = () => withEmail(pg, addUser(pg, `ranked_${(people += 1)}`));
const [ada, bea] = [player(), player()];

interface Check { open?: boolean; reason?: string; error?: string; rating?: number; duels?: number; opponents?: number; listed?: boolean }
const check = (user: string) => {
  for (const key of [...mod.nk.localcache.keys()]) if (key.includes('fighter:ranked_check:')) mod.nk.localcache.delete(key);
  return mod.call<Check>('fighter.ranked_check', hubCtx(user));
};
assert.deepEqual(check(ada), { open: false, reason: 'ranked_off' });
setFlag(pg, 'fighter_ranked', 'on');
assert.deepEqual(check(ada), { rating: 1000, duels: 0, opponents: 0, listed: false, listFrom: { duels: 10, opponents: 5 }, open: true }, 'everybody starts at 1000');
assert.equal(count(pg, 'SELECT 1 FROM game.fighter_rating'), 0, 'asking writes nothing');

const CALL = 'SELECT game.fighter_ranked_record($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8::integer, 10, 5)::text AS r';
interface Written { points: number; cut: string | null; ratings: [number, number]; duels: [number, number] }
let matches = 0;
const args = (a: string, b: string, winner: string | null, match = `m-${(matches += 1)}`) => [match, a, b, winner, winner ? 'verified' : 'draw', 'rivet', 'vela', 600];
const write = (a: string, b: string, winner: string | null, match?: string) => JSON.parse(String(pg.run(CALL, args(a, b, winner, match))[0]!.r)) as Written;
const rating = (user: string) => Number(pg.run('SELECT game.fighter_rating_of($1::uuid) AS n', [user])[0]!.n);
const setRating = (user: string, value: number) => pg.run(
  'INSERT INTO game.fighter_rating (user_id, rating, duels, opponents) VALUES ($1::uuid, $2, 0, 0) ON CONFLICT (user_id) DO UPDATE SET rating = $2', [user, value]);
/** Points between two players so far, from the first one's side, from the duels themselves. */
const held = (a: string, b: string) => Number(pg.run(
  `SELECT COALESCE(sum(CASE WHEN player_a = $1::uuid THEN points ELSE -points END), 0) AS n FROM game.fighter_duel
   WHERE (player_a = $1::uuid AND player_b = $2::uuid) OR (player_a = $2::uuid AND player_b = $1::uuid)`, [a, b])[0]!.n);

// ---- the points: Elo with K 32, and the winner gets what the loser gives
{
  const elo = (a: number, b: number, score: number) => Math.round(32 * (score - 1 / (1 + 10 ** ((b - a) / 400))));
  for (const [a, b] of [[1000, 1000], [1000, 1200], [1200, 1000], [1400, 1000], [1000, 1400], [1830, 1512], [2400, 1000], [1001, 1000]] as const) {
    for (const [score, winner] of [[1, 0], [0.5, null], [0, 1]] as const) {
      const two = [player(), player()] as const;
      setRating(two[0], a);
      setRating(two[1], b);
      const got = write(two[0], two[1], winner === null ? null : two[winner]);
      const points = elo(a, b, score) || 0;
      assert.deepEqual(got, { points, cut: null, ratings: [a + points, b - points], duels: [1, 1] }, `${a} against ${b}, ${score}`);
    }
  }
  assert.deepEqual([elo(1000, 1000, 1), elo(1400, 1000, 1), elo(1000, 1400, 1), elo(1000, 1200, 0.5)], [16, 3, 29, 8], 'numbers a reader can check');
}

// ---- a duel through the match: START says what is at stake, OUTCOME what became of it
function forfeit(a: string, b: string, ranked: string | null, during = () => {}) {
  const m = mod.startMatch('sproto_duel', { players: JSON.stringify([a, b]), names: '{}', wager: '0', sim, ...(ranked ? { ranked } : {}) });
  const [pa, pb] = [presence(a, 'a', `a-${m.match.matchId}`), presence(b, 'b', `b-${m.match.matchId}`)];
  m.join([pa, pb], hubCtx(a));
  m.loop([{ sender: pa, opCode: 1, data: { fighter: 'rivet', stage: 'ranch', sim } }, { sender: pb, opCode: 1, data: { fighter: 'vela', stage: 'ranch', sim } }]);
  assert.equal((m.state as { phase: string }).phase, 'playing', JSON.stringify((m.state as { outcome: unknown }).outcome));
  const masks = new Array<number>(90).fill(0);
  m.loop([{ sender: pa, opCode: 8, data: { start: 0, masks } }, { sender: pb, opCode: 8, data: { start: 0, masks } }]);
  during();
  // Too many messages end the duel for the second player, who is still there for OUTCOME.
  m.loop(Array.from({ length: 100 }, () => ({ sender: pb, opCode: 99, data: {} })));
  const told = (op: number, field: string) => plain(m.dispatcher.sent<Record<string, unknown>>(op).map((message) => message.body[field]));
  return { m, id: m.match.matchId, told };
}
{
  const duel = forfeit(ada, bea, 'rated');
  assert.deepEqual(duel.told(2, 'ranked'), [{ rated: true, rating: 1000, win: 16, draw: 0, lose: -16 }, { rated: true, rating: 1000, win: 16, draw: 0, lose: -16 }]);
  assert.deepEqual(duel.told(6, 'record'), [{ state: 'changed', change: 16, rating: 1016, duels: 1 }, { state: 'changed', change: -16, rating: 984, duels: 1 }]);
  const [mine, theirs] = [check(ada), check(bea)];
  assert.deepEqual([mine.rating, mine.duels, mine.opponents, theirs.rating, theirs.duels, theirs.opponents], [1016, 1, 1, 984, 1, 1]);
  assert.deepEqual(pg.run('SELECT mode, points, reason, frames FROM game.fighter_duel WHERE match_id = $1', [duel.id]), [{ mode: 'ranked', points: '16', reason: 'forfeit', frames: '90' }]);
  const record = mod.call<{ wins: number; last: { mode: string; result: string }[] }>('fighter.record', hubCtx(ada));
  assert.deepEqual([record.wins, record.last[0]!.mode, record.last[0]!.result], [1, 'ranked', 'win'], 'a ranked duel is in the record like any other');
  assert.deepEqual(forfeit(ada, bea, 'rated').told(2, 'ranked'), [{ rated: true, rating: 1016, win: 15, draw: -1, lose: -17 }, { rated: true, rating: 984, win: 17, draw: 1, lose: -15 }]);
}
// Duels that are not rated leave the rating as it is: quick ones, and ranked ones in one network.
{
  const before = pg.run('SELECT * FROM game.fighter_rating ORDER BY user_id');
  const quick = forfeit(ada, bea, null);
  const same = forfeit(ada, bea, 'same_network');
  assert.deepEqual(same.told(6, 'record'), [{ state: 'unchanged', reason: 'same_network' }, { state: 'unchanged', reason: 'same_network' }]);
  assert.deepEqual(pg.run('SELECT mode, points FROM game.fighter_duel WHERE match_id IN ($1, $2) ORDER BY mode', [quick.id, same.id]), [{ mode: 'quick', points: '' }, { mode: 'ranked', points: '' }]);
  assert.deepEqual(pg.run('SELECT * FROM game.fighter_rating ORDER BY user_id'), before);
}

// ---- one player never holds more than 60 points of another, whoever has which seat
{
  const [a, b] = [player(), player()];
  const gains: number[] = [];
  let last!: Written;
  for (let i = 0; i < 9; i += 1) {
    last = i % 2 ? write(b, a, a) : write(a, b, a);
    gains.push(i % 2 ? 0 - last.points : last.points);
  }
  assert.equal(gains.reduce((sum, n) => sum + n, 0), 60);
  assert.deepEqual(gains.slice(-3), [0, 0, 0]);
  assert.deepEqual([rating(a), rating(b), held(a, b)], [1060, 940, 60]);
  assert.deepEqual([last.cut, last.duels], ['opponent', [9, 9]], 'a duel at the limit is a rated duel all the same');
  assert.deepEqual(plain(forfeit(a, b, 'rated').told(2, 'ranked')), [{ rated: true, rating: 1060, win: 0, draw: -5, lose: -21, limit: 'opponent' }, { rated: true, rating: 940, win: 21, draw: 5, lose: 0 }], 'START says so before the fight');
  // The loser wins them back, and then up to 60 of the other's own.
  const back: number[] = [];
  for (let i = 0; i < 14; i += 1) back.push(i % 2 ? write(b, a, b).points : 0 - write(a, b, b).points);
  assert.ok(back[0]! > 16, `the first one is a full win: ${back[0]}`);
  assert.equal(back.reduce((sum, n) => sum + n, 0), 120);
  assert.deepEqual([rating(a), rating(b), held(a, b)], [940, 1060, -60]);
  // Another opponent is not affected.
  assert.ok(write(b, player(), b).points > 0);
}

// ---- nobody falls below 0, and the winner gets only what is there
{
  const [a, b] = [player(), player()];
  setRating(a, 40);
  setRating(b, 5);
  assert.deepEqual(write(a, b, a), { points: 5, cut: 'zero', ratings: [45, 0], duels: [1, 1] });
  assert.deepEqual(write(b, a, a), { points: 0, cut: 'zero', ratings: [0, 45], duels: [2, 2] });
  assert.equal(write(a, b, b).points, -18, 'and up again from 0');
  assert.throws(() => pg.run('UPDATE game.fighter_rating SET rating = -1 WHERE user_id = $1::uuid', [b]), /fighter_rating_floor/);
}

// ---- one match, one change. A repeat answers what the first call did, whatever it says.
{
  const [a, b] = [player(), player()];
  const first = write(a, b, a, 'once');
  assert.deepEqual(write(a, b, a, 'once'), first);
  assert.deepEqual(write(a, b, b, 'once'), first);
  const both = await Promise.all([1, 2, 3].map(() => pg.runAsync(CALL, args(a, b, b, 'at once'))));
  assert.equal(new Set(both.map((rows) => rows[0]!.r)).size, 1);
  assert.equal(held(a, b), 16 - 17);
  assert.deepEqual([rating(a), rating(b)], [999, 1001]);
  assert.deepEqual(pg.run('SELECT duels, opponents FROM game.fighter_rating WHERE user_id = $1::uuid', [a]), [{ duels: '2', opponents: '1' }]);
}

// ---- duels at the same moment
{
  // The one that waits counts with the rating that the first one leaves. The second one may wait longer than
  // it does on the server, so that a slow computer does not decide this test.
  const shipped = String(pg.run("SELECT split_part(proconfig[1], '=', 2) AS wait FROM pg_proc WHERE proname = 'fighter_ranked_record'")[0]!.wait);
  pg.run("ALTER FUNCTION game.fighter_ranked_record SET lock_timeout = '20s'");
  const [a, b, c] = [player(), player(), player()];
  const [one, two] = [pg.session(), pg.session()];
  await one.run('BEGIN');
  await one.run(CALL, args(a, b, a));
  await two.waits(CALL, args(c, a, a));
  await one.run('COMMIT');
  assert.deepEqual(JSON.parse((await two.done())[0]!), { points: -15, cut: null, ratings: [985, 1031], duels: [1, 2] });
  // Two players are always taken in the same order, whoever has the first seat: a duel that waits for the
  // first of them does not hold the second one.
  const [low, high] = [player(), player()].sort() as [string, string];
  await one.run('BEGIN');
  await one.run(CALL, args(low, c, low));
  await two.waits(CALL, args(high, low, high));
  assert.equal(count(pg, "SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database WHERE d.datname = current_database() AND l.locktype = 'advisory' AND l.granted"), 2, 'only the two of the first duel');
  await one.run('COMMIT');
  assert.deepEqual(JSON.parse((await two.done())[0]!).duels, [1, 2]);
  await Promise.all([one.close(), two.close()]);
  // Many at once, in every order of seats: no two block each other for ever, and no point is lost.
  const four = [player(), player(), player(), player()];
  const pairs = four.flatMap((x, i) => four.flatMap((y, k) => (i === k ? [] : [[x, y] as const])));
  await Promise.all(pairs.map(([x, y], i) => pg.runAsync(CALL, args(x, y, i % 3 ? x : y))));
  assert.equal(four.reduce((sum, user) => sum + rating(user), 0), 4000);
  for (const user of four) {
    assert.equal(rating(user), 1000 + four.reduce((sum, other) => sum + (other === user ? 0 : held(user, other)), 0));
    assert.deepEqual(pg.run('SELECT duels, opponents FROM game.fighter_rating WHERE user_id = $1::uuid', [user]), [{ duels: '6', opponents: '3' }]);
  }
  pg.run(`ALTER FUNCTION game.fighter_ranked_record SET lock_timeout = '${shipped}'`);
}

// ---- something holds the rating: the players have their result after a second, and the rating follows
{
  const [a, b] = [player(), player()];
  write(a, b, a);
  const other = pg.session();
  await other.run('BEGIN');
  await other.run('SELECT 1 FROM game.fighter_rating WHERE user_id = $1::uuid FOR UPDATE', [b]);
  const started = Date.now();
  const duel = forfeit(a, b, 'rated');
  assert.ok(Date.now() - started < 15_000, 'nobody waits for the other one');
  assert.deepEqual(duel.told(6, 'record'), [{ state: 'later' }, { state: 'later' }]);
  assert.deepEqual([rating(a), rating(b)], [1016, 984]);
  assert.equal(count(pg, 'SELECT 1 FROM game.fighter_duel WHERE match_id = $1', [duel.id]), 0, 'all of it or nothing');
  assert.ok(mod.logger.lines.some((line) => line.message.includes(`${duel.id} rating not written yet`) && /lock timeout/.test(line.message)));
  await other.run('ROLLBACK');
  await other.close();
  assert.ok(duel.m.ticks(20));
  assert.deepEqual(duel.told(11, 'record'), [{ state: 'changed', change: 15, rating: 1031, duels: 2 }, { state: 'changed', change: -15, rating: 969, duels: 2 }]);
  assert.deepEqual([check(a).rating, check(b).rating], [1031, 969]);
}

// ---- the list
interface Top { rows: { userId: string; name: string; value: number; rank: number }[]; error?: string }
const list = () => mod.call<Top>('leaderboard.top', hubCtx(ada), { boardId: 'fighter_rating', limit: 50 });
const listed = () => list().rows.map((row) => row.userId);
{
  assert.deepEqual(listed(), [], 'nobody so far has ten duels against five opponents');
  const [many, few, short] = [player(), player(), player()];
  const rivals = Array.from({ length: 5 }, player);
  const duels = (user: string, against: string[]) => { for (const rival of against) write(user, rival, user); };
  duels(many, [...rivals, ...rivals.slice(0, 4)]);
  assert.deepEqual([check(many).duels, check(many).opponents, check(many).listed], [9, 5, false]);
  assert.deepEqual(listed(), [], 'nine duels');
  duels(few, [...rivals.slice(0, 4), ...rivals.slice(0, 4), ...rivals.slice(0, 4)]);
  assert.deepEqual([check(few).duels, check(few).opponents, check(few).listed], [12, 4, false], 'four opponents');
  duels(short, rivals.slice(0, 1));
  write(rivals[4]!, many, many);
  assert.deepEqual([check(many).duels, check(many).opponents, check(many).listed], [10, 5, true]);
  assert.deepEqual(list().rows.map((row) => [row.userId, row.value, row.rank]), [[many, rating(many), 1]]);
  write(few, rivals[4]!, few);
  const two = [many, few].sort((x, y) => rating(y) - rating(x));
  assert.deepEqual(listed(), two, 'the highest rating is first');
  // A defeat takes points off the list as well.
  const before = rating(two[0]!);
  write(two[0]!, short, short);
  assert.equal(list().rows.find((row) => row.userId === two[0])?.value, rating(two[0]!));
  assert.ok(rating(two[0]!) < before);

  const { duels: played } = check(many);

  // Thirty days without a rated duel. The run over the list comes at most once an hour, and touches no other board.
  const due = () => pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '61 minutes' WHERE name = 'fighter_ranked'");
  const rest = (user: string, time: string) => pg.run(`UPDATE game.ranked_score SET updated_at = now() - interval '${time}' WHERE user_id = $1::uuid`, [user]);
  pg.run("INSERT INTO game.ranked_score (user_id, board_id, variant, value, meta, updated_at) VALUES ($1::uuid, 'nobu_trial_time', '1', 5, '{}', now() - interval '90 days')", [many]);
  rest(many, '30 days 1 minute');
  rest(few, '29 days 23 hours');
  check(ada);
  assert.ok(listed().includes(many), 'the run was less than an hour ago');
  due();
  check(ada);
  assert.deepEqual(listed(), [few]);
  assert.equal(count(pg, "SELECT 1 FROM game.ranked_score WHERE board_id = 'nobu_trial_time'"), 1);
  const resting = check(many);
  assert.deepEqual([resting.rating, resting.duels, resting.listed], [rating(many), played, false], 'the rating is kept');
  assert.equal(count(pg, "SELECT 1 FROM game.maint_sweep WHERE name = 'fighter_ranked' AND ran_at > now() - interval '5 minutes'"), 1);
  forfeit(many, few, null);
  assert.deepEqual(listed(), [few], 'a quick duel does not bring anybody back');
  write(many, few, many);
  assert.deepEqual(listed().sort(), [many, few].sort(), 'the next rated duel does');
  // Also one that moves no points: the date is that of the last duel.
  setRating(short, 0);
  rest(many, '31 days');
  assert.equal(write(many, short, many).points, 0);
  due();
  rest(few, '31 days');
  check(ada);
  assert.deepEqual(listed(), [many]);

  // No page writes this board.
  assert.equal(mod.call<{ accepted?: boolean; error?: string }>('score.submit', hubCtx(many), { boardId: 'fighter_rating', value: 9999 }).accepted ?? false, false);

  // ---- a deleted account: rating and place in the list go, the duels stay for the other player
  const kept = pg.run('SELECT * FROM game.fighter_duel ORDER BY match_id');
  const wins = mod.call<{ wins: number; losses: number }>('fighter.record', hubCtx(few));
  pg.run('DELETE FROM users WHERE id = $1::uuid', [many]);
  const { HubIdentity } = mod.global as unknown as { HubIdentity: { erase(nk: unknown, logger: unknown, userId: string): boolean } };
  assert.equal(HubIdentity.erase(mod.nk, mod.logger, many), true);
  assert.equal(count(pg, 'SELECT 1 FROM game.fighter_rating WHERE user_id = $1::uuid', [many]), 0);
  assert.deepEqual(listed(), []);
  assert.deepEqual(pg.run('SELECT * FROM game.fighter_duel ORDER BY match_id'), kept);
  const after = mod.call<{ wins: number; losses: number }>('fighter.record', hubCtx(few));
  assert.deepEqual([after.wins, after.losses], [wins.wins, wins.losses]);
  assert.ok(rating(few) > 0, 'the other players keep their rating');
}

// The migration a second time, as after a release that was stopped half-way, changes nothing.
{
  const state = () => ['fighter_rating ORDER BY user_id', 'fighter_duel ORDER BY match_id', "server_flags WHERE key = 'fighter_ranked'", "maint_sweep WHERE name = 'fighter_ranked'", "board_ref WHERE id = 'fighter_rating'"]
    .map((from) => pg.run(`SELECT * FROM game.${from}`));
  const before = state();
  const removed = pg.run("DELETE FROM game.schema_migrations WHERE id = '0096_fighter_ranked' RETURNING id");
  assert.equal(removed.length, 1);
  const again = pg.reload();
  assert.deepEqual(again.logger.lines.filter((line) => line.level === 'error'), []);
  assert.equal(count(pg, "SELECT 1 FROM game.schema_migrations WHERE id = '0096_fighter_ranked'"), 1);
  assert.deepEqual(state(), before);
}
pg.audit();
console.log('pg fighter ranked ok');
