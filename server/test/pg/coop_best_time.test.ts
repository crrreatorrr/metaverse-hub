// A second, faster clear of a boss on the same UTC day pays nothing but lowers the board time (0089).
import assert from 'node:assert/strict';
import { addUser, count, freshPg, openGameSession, tickets } from './rig';

const pg = freshPg('coop_best_time');
const GAME = 'sproto-coop-battle';
const Coop = pg.mod.global.CoopRewards as { FINGERPRINT: string; FINGERPRINT_0086: string; BOSSES: string[] };
const [B1, B2] = Coop.BOSSES as [string, string];

function settle(user: string, sid: string, boss: string, match: string, ms: number, over: { eligible?: number; reason?: string; fingerprint?: string } = {}) {
  const row = pg.run(
    `SELECT game.settle_coop_clear($1::uuid, $2::uuid, $3::text, 'enc'::text, $4::text, (now() AT TIME ZONE 'utc')::date,
       1200::bigint, $5::bigint, $6::smallint, $7::text, 1, 1, $8::text, 'cpu_assisted'::text, $9::text)::text AS result`,
    [user, sid, match, boss, ms, over.eligible ?? 1, over.reason ?? 'clear', over.fingerprint ?? Coop.FINGERPRINT, 'ab'.repeat(32)],
  )[0];
  return JSON.parse(String(row?.result)) as { paid: boolean; tickets: number; reason: string };
}
const best = (user: string, boss: string) => pg.run("SELECT value, meta->>'matchId' AS match FROM game.ranked_score WHERE user_id = $1::uuid AND board_id = 'coop_stage_clear_ms_v1' AND variant = $2", [user, boss])[0];

const user = addUser(pg, 'coop_fast');
const sid = openGameSession(pg, user, GAME);
assert.deepEqual([settle(user, sid, B1, 'm1', 50000).paid, best(user, B1)?.value], [true, '50000']);

const faster = settle(user, sid, B1, 'm2', 40000);
assert.deepEqual([faster.paid, faster.tickets, faster.reason], [false, 0, 'already_paid']);
assert.deepEqual({ ...best(user, B1) }, { value: '40000', match: 'm2' }, 'the faster time is on the board');
assert.equal(tickets(pg, user, GAME), 20, 'and it paid nothing');
assert.equal(count(pg, 'SELECT 1 FROM game.coop_receipt WHERE user_id = $1::uuid', [user]), 1);

// Slower, ineligible, stale-version and out-of-range clears leave the board alone, and a retry answers the same.
settle(user, sid, B1, 'm3', 45000);
settle(user, sid, B1, 'm4', 100, { eligible: 0, reason: 'afk' });
settle(user, sid, B1, 'm5', 100, { fingerprint: Coop.FINGERPRINT_0086 });
settle(user, sid, B1, 'm6', -5);
assert.deepEqual(settle(user, sid, B1, 'm2', 1), faster, 'a retry returns the stored answer');
assert.deepEqual({ ...best(user, B1) }, { value: '40000', match: 'm2' });
pg.run("UPDATE game.game_session SET state = 'closed' WHERE session_id = $1::uuid", [sid]);
settle(user, sid, B1, 'm7', 100);
assert.equal(best(user, B1)?.value, '40000', 'a closed session posts nothing');
assert.equal(best(user, B2), undefined);
assert.equal(tickets(pg, user, GAME), 20);

pg.audit();
console.log('pg coop best time ok');
