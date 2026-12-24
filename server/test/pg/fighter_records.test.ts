// Sproto Fighter duel records on a real Postgres: migration 0095, one row for each match id, what
// `fighter.record` counts and lists, and what is left when an account is deleted.
import assert from 'node:assert/strict';
import { plain, presence } from '../unit/harness';
import { addUser, count, freshPg, gameCtx, hubCtx, openGameSession, seedTickets, setFlag, tickets, withEmail } from './rig';

const pg = freshPg('fighter_records');
const { mod } = pg;
const GAME = 'sproto-fighter';
const sim = String(mod.global.SPROTO_SIM_VERSION);
const [ada, bea, cleo] = ['ada', 'bea', 'cleo'].map((name) => addUser(pg, name)) as [string, string, string];

interface Line { result: string; reason: string; mode: string; opponent: string; fighter: string; opponentFighter: string; seconds: number; at: number }
interface RecordAnswer { wins: number; losses: number; draws: number; last: Line[]; error?: string }
const record = (user: string, body: unknown = {}) => mod.call<RecordAnswer>('fighter.record', hubCtx(user), body);
const totals = (user: string) => { const r = record(user); return [r.wins, r.losses, r.draws, r.last.length]; };
const CALL = 'SELECT game.fighter_duel_record($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9::integer)::text AS r';
const write = (match: string, a: string, b: string, winner: string | null, why = 'verified', mode = 'quick', frames = 600) =>
  JSON.parse(String(pg.run(CALL, [match, a, b, winner, why, mode, 'rivet', 'vela', frames])[0]!.r)) as { recorded: boolean };

/** A duel through the match itself, in which seat 1 leaves for good. */
function forfeit(a: string, b: string, wager = false) {
  const m = mod.startMatch('sproto_duel', { players: JSON.stringify([a, b]), names: '{}', wager: wager ? '1' : '0', sim });
  const [pa, pb] = [presence(a, 'a', `a-${m.match.matchId}`), presence(b, 'b', `b-${m.match.matchId}`)];
  m.join([pa, pb], { vars: { scope: 'hub' } });
  m.loop([{ sender: pa, opCode: 1, data: { fighter: 'rivet', stage: 'ranch', sim } }, { sender: pb, opCode: 1, data: { fighter: 'vela', stage: 'ranch', sim } }]);
  assert.equal((m.state as { phase: string }).phase, 'playing', JSON.stringify((m.state as { outcome: unknown }).outcome));
  const masks = new Array<number>(90).fill(0);
  m.loop([{ sender: pa, opCode: 8, data: { start: 0, masks } }, { sender: pb, opCode: 8, data: { start: 0, masks } }]);
  m.leave([pb]);
  m.ticks(202);
  return { id: m.match.matchId, outcome: plain(m.dispatcher.sent<Record<string, unknown>>(6).map((message) => message.body)) };
}

// Nobody has a record before the first duel. Guests have one like everybody else: none of these has an email.
assert.deepEqual(record(ada), { wins: 0, losses: 0, draws: 0, last: [] });

// A played duel, seen from both sides and by nobody else.
const first = forfeit(ada, bea);
{
  const line = { reason: 'forfeit', mode: 'quick', seconds: 2 };
  const [mine, theirs] = [record(ada), record(bea)];
  assert.deepEqual(mine, { wins: 1, losses: 0, draws: 0, last: [{ ...line, result: 'win', opponent: 'bea', fighter: 'rivet', opponentFighter: 'vela', at: mine.last[0]!.at }] });
  assert.deepEqual(theirs, { wins: 0, losses: 1, draws: 0, last: [{ ...line, result: 'loss', opponent: 'ada', fighter: 'vela', opponentFighter: 'rivet', at: mine.last[0]!.at }] });
  assert.ok(Math.abs(mine.last[0]!.at - Date.now()) < 120_000, 'the time is in milliseconds');
  assert.deepEqual(totals(cleo), [0, 0, 0, 0]);
  assert.deepEqual(record(cleo, { userId: ada }), record(cleo), 'nobody reads the record of someone else');
  assert.deepEqual(mod.call('fighter.record', gameCtx(ada, GAME, openGameSession(pg, ada, GAME))), mine, "Fighter's own session reads the same");
}

// The same match a second time changes nothing, whatever it says. Two at the same moment make one row.
assert.deepEqual(write(first.id, ada, bea, bea, 'draw'), { recorded: false });
assert.deepEqual(totals(ada), [1, 0, 0, 1]);
{
  const args = ['twice', ada, bea, ada, 'verified', 'quick', 'rivet', 'vela', 60];
  const both = await Promise.all([pg.runAsync(CALL, args), pg.runAsync(CALL, args)]);
  assert.deepEqual(both.map((rows) => (JSON.parse(String(rows[0]!.r)) as { recorded: boolean }).recorded).sort(), [false, true]);
  assert.equal(count(pg, "SELECT 1 FROM game.fighter_duel WHERE match_id = 'twice'"), 1);
}

// Rows that cannot be true are refused by the table.
for (const [label, run] of [
  ['a stranger wins', () => write('bad', ada, bea, cleo)],
  ['against oneself', () => write('bad', ada, ada, ada)],
  ['an unknown mode', () => write('bad', ada, bea, ada, 'verified', 'odd')],
] as const) assert.throws(run, /violates check constraint/, label);
assert.equal(count(pg, "SELECT 1 FROM game.fighter_duel WHERE match_id = 'bad'"), 0);

// The totals count every duel, from both seats. The list is the last ten, newest first.
for (let i = 0; i < 12; i += 1) {
  const winner = i % 3 === 0 ? null : i % 3 === 1 ? cleo : bea;
  assert.equal(write(`list-${i}`, i % 2 ? cleo : bea, i % 2 ? bea : cleo, winner, winner ? 'verified' : 'draw', i === 11 ? 'room' : 'quick', 60 * i).recorded, true);
  pg.run("UPDATE game.fighter_duel SET ended_at = now() + $2::integer * interval '1 minute' WHERE match_id = $1", [`list-${i}`, i]);
}
{
  const mine = record(cleo);
  assert.deepEqual([mine.wins, mine.losses, mine.draws], [4, 4, 4]);
  assert.deepEqual(mine.last.map((line) => line.seconds), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  assert.deepEqual(mine.last.slice(0, 3).map((line) => [line.result, line.mode, line.fighter, line.opponentFighter, line.opponent]), [
    ['loss', 'room', 'rivet', 'vela', 'bea'], ['win', 'quick', 'vela', 'rivet', 'bea'], ['draw', 'quick', 'rivet', 'vela', 'bea'],
  ]);
}

// A wager is paid the same with and without the function that records the duel.
setFlag(pg, 'sproto_duel_wager', 'on');
for (const user of [ada, cleo]) {
  withEmail(pg, user);
  pg.run("UPDATE users SET email = id || '@example.test' WHERE id = $1::uuid", [user]);
  seedTickets(pg, user, GAME, 50);
}
const paid = forfeit(ada, cleo, true);
assert.deepEqual([tickets(pg, ada, GAME), tickets(pg, cleo, GAME)], [60, 40]);
assert.deepEqual(record(ada).last.filter((line) => line.mode === 'wager').map((line) => line.result), ['win']);
const rows = count(pg, 'SELECT 1 FROM game.fighter_duel');
pg.run('ALTER FUNCTION game.fighter_duel_record RENAME TO fighter_duel_record_away');
const unrecorded = forfeit(ada, cleo, true);
pg.run('ALTER FUNCTION game.fighter_duel_record_away RENAME TO fighter_duel_record');
assert.deepEqual([tickets(pg, ada, GAME), tickets(pg, cleo, GAME)], [70, 30]);
assert.deepEqual(unrecorded.outcome, paid.outcome, 'the players are told the same');
assert.equal(count(pg, 'SELECT 1 FROM game.fighter_duel'), rows);
assert.ok(mod.logger.lines.some((line) => line.level === 'error' && line.message.includes(`${unrecorded.id} record not written`)));

// A deleted account: the duels stay in the other player's record, without the name.
{
  const before = record(bea);
  assert.ok(before.last.some((line) => line.opponent === 'cleo'));
  pg.run('DELETE FROM users WHERE id = $1::uuid', [cleo]);
  const { HubIdentity } = mod.global as unknown as { HubIdentity: { erase(nk: unknown, logger: unknown, userId: string): boolean } };
  assert.equal(HubIdentity.erase(mod.nk, mod.logger, cleo), true);
  assert.deepEqual(record(bea), { ...before, last: before.last.map((line) => (line.opponent === 'cleo' ? { ...line, opponent: '' } : line)) });
}
pg.audit();
console.log('pg fighter records ok');
