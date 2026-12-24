// Ghosts of the best runs on a real Postgres (docs/contracts/ghosts.md): the board's rows, sessions, friends and
// blocks are the real ones, and score.submit writes the times. Nakama's storage is the harness's own here;
// server/test/rt/ghosts.test.ts has the real one.
import assert from 'node:assert/strict';
import { hposText, NOBU_RUN, nobuText } from '../unit/ghost_texts';
import { freshPg, openGameSession, setFlag } from './rig';
import { makeFriends, page, person, plaza } from './social_kit';

const pg = freshPg('ghosts');
interface Row { userId: string; name: string; time: number }
interface List { mine: Row | null; friends: Row[]; best: Row[]; error?: string }
interface Put { kept?: boolean; time?: number; error?: string }

const flag = (state: 'on' | 'off') => pg.run("INSERT INTO game.server_flags (key, state) VALUES ('ghost_races', $1) ON CONFLICT (key) DO UPDATE SET state = EXCLUDED.state", [state]);
const sids = new Map<string, string>();
function as(user: string, game: string): string {
  const key = `${user}:${game}`;
  if (!sids.has(key)) {
    for (const other of [...sids.keys()]) if (other.startsWith(user)) sids.delete(other);
    sids.set(key, openGameSession(pg, user, game));
  }
  return sids.get(key)!;
}
/** One RPC from the page of a game, with no counter in the way. */
function call<T>(user: string, game: string, rpc: string, body: object): T {
  for (const key of [...pg.mod.nk.localcache.keys()]) if (/^(?:ghost|score):/.test(key)) pg.mod.nk.localcache.delete(key);
  return page<T>(pg, user, game, as(user, game), rpc, body as Record<string, unknown>);
}
const nobu = { track: '4', course: 1, format: 1 };
const hpos = { track: 'z1a1', course: 'bb4a0984', format: 1 };
const list = (user: string, track: typeof nobu | typeof hpos = nobu) => call<List>(user, track === nobu ? 'nobu' : 'hpos10i', 'ghosts.list', track);
const get = (user: string, userId: string, track: typeof nobu | typeof hpos = nobu) => call<{ time: number | null; text?: string }>(user, track === nobu ? 'nobu' : 'hpos10i', 'ghosts.get', { ...track, userId });
const put = (user: string, ms: number) => call<Put>(user, 'nobu', 'ghosts.put', { ...nobu, text: nobuText({ ms }) });
const score = (user: string, ms: number) => call<{ accepted?: boolean }>(user, 'nobu', 'score.submit', { boardId: 'nobu_trial_time', value: ms, meta: { level: '4' } });
const times = (rows: Row[]) => rows.map((row) => [row.userId, row.time]);

// No migration makes the switch: without its row the RPCs are off.
{
  const user = person(pg, 'early');
  assert.equal(pg.run("SELECT 1 AS x FROM game.server_flags WHERE key = 'ghost_races'").length, 0);
  assert.equal(list(user).error, 'unsupported');
  flag('on');
  setFlag(pg, 'ghost_races', 'on');
  assert.deepEqual(list(user), { mine: null, friends: [], best: [] });
}

// A finished trial: the score first, then the ghost of the same run. Another player gets it.
const [ann, bob, cat] = [person(pg, 'ghost_ann'), person(pg, 'ghost_bob'), person(pg, 'ghost_cat')];
{
  assert.equal(put(ann, 26_017).error, 'no_score');
  assert.equal(score(ann, 26_017).accepted, true);
  assert.deepEqual(call<Put>(ann, 'nobu', 'ghosts.put', { ...nobu, text: NOBU_RUN }), { kept: true, time: 26_017 });
  assert.deepEqual(list(bob).best, [{ userId: ann, name: 'ghost_ann', time: 26_017 }]);
  assert.deepEqual(get(bob, ann), { time: 26_017, text: NOBU_RUN });
  assert.equal(put(ann, 26_016).error, 'no_score', 'faster than the row');
  // Each trial is a board of its own.
  const other = { track: '5', course: 1, format: 1 };
  assert.equal(call<Put>(ann, 'nobu', 'ghosts.put', { ...other, text: nobuText({ variant: '5', ms: 26_017 }) }).error, 'no_score');
  pg.mod.nk.storage.set(`ghost_info/5/${ann}`, { value: { time: 26_017, course: 1, format: 1 }, version: 'v', permissionRead: 0, permissionWrite: 0 });
  assert.deepEqual(call<List>(bob, 'nobu', 'ghosts.list', other).best, [], 'a ghost whose row on that board is gone');
}

// The session has to be the caller's own open one.
{
  const old = as(cat, 'nobu');
  as(cat, 'hpos10i');
  assert.equal(page<List>(pg, cat, 'nobu', old, 'ghosts.list', nobu).error, 'session_closed');
  assert.equal(page<List>(pg, cat, 'nobu', as(ann, 'nobu'), 'ghosts.list', nobu).error, 'session_closed');
}

// HPOS10I: score.submit rounds to whole seconds, and the ghost of the very same run always fits. Each half of the
// board has its own ghosts, and the session's row says which half.
{
  for (const ticks of [3269, 3270, 3299, 3300, 3329, 3330]) {
    const runner = person(pg, `run_${ticks}`);
    assert.equal(call<{ accepted?: boolean }>(runner, 'hpos10i', 'score.submit', { boardId: 'hpos10i_act_time', value: ticks / 60, meta: { zone: 'z1_retro_rush_hills', act: 1 } }).accepted, true);
    assert.deepEqual(call<Put>(runner, 'hpos10i', 'ghosts.put', { ...hpos, text: hposText({ ticks }) }), { kept: true, time: ticks });
  }
  assert.deepEqual(list(cat, hpos).best.map((row) => row.time), [3269, 3270, 3299, 3300, 3329]);
  const ranked = person(pg, 'ranked');
  pg.run('UPDATE game.game_session SET ranked = true WHERE session_id = $1::uuid', [as(ranked, 'hpos10i')]);
  assert.deepEqual(list(ranked, hpos).best, []);
  assert.equal(call<{ accepted?: boolean }>(ranked, 'hpos10i', 'score.submit', { boardId: 'hpos10i_act_time', value: 50, meta: { zone: 'z1_retro_rush_hills', act: 1 } }).accepted, true);
  assert.equal(call<Put>(ranked, 'hpos10i', 'ghosts.put', { ...hpos, text: hposText({ ticks: 3000 }) }).kept, true);
  assert.equal(list(ranked, hpos).mine?.time, 3000);
  assert.deepEqual(get(cat, ranked, hpos), { time: null });
}

// The best fifty rows and every friend's row, in the board's order; a tie is broken the same way each time.
{
  const crowd = Array.from({ length: 60 }, (_, n) => person(pg, `crowd_${String(n).padStart(2, '0')}`));
  pg.run(
    "INSERT INTO game.ranked_score (user_id, board_id, variant, value) SELECT id, 'nobu_trial_time', '4', 30000 + 10 * (right(username, 2)::integer / 2) FROM users WHERE username LIKE 'crowd_%'",
  );
  const ghost = (user: string, time: number) => {
    for (const [collection, value] of [['ghost_info', { time, course: 1, format: 1 }], ['ghost', { text: 'x' }]] as const) {
      pg.mod.nk.storage.set(`${collection}/4/${user}`, { value, version: 'v', permissionRead: 0, permissionWrite: 0 });
    }
  };
  setFlag(pg, 'social_friends', 'on');
  makeFriends(pg, bob, crowd[59]!);
  makeFriends(pg, bob, crowd[1]!);
  // Ann is first on the board, so its fiftieth row is the crowd's forty-ninth.
  for (const n of [1, 0, 48, 49, 59]) ghost(crowd[n]!, 60_000 - n);
  const got = list(bob);
  assert.deepEqual(times(got.best), [[ann, 26_017], [crowd[48], 59_952], [crowd[1], 59_999], [crowd[0], 60_000]]);
  assert.deepEqual(times(got.friends), [[crowd[59], 59_941], [crowd[1], 59_999]]);
  assert.equal(get(bob, crowd[49]!).time, 59_951, 'on the board, but too far down for the list');

  // The row goes, the ghost goes.
  pg.run('DELETE FROM game.ranked_score WHERE user_id = ANY($1::uuid[])', [`{${ann},${crowd[59]}}`]);
  assert.deepEqual(times(list(bob).friends), [[crowd[1], 59_999]]);
  assert.deepEqual([get(bob, ann), get(bob, crowd[59]!)], [{ time: null }, { time: null }]);
  // So does an account that is gone with its row still there. With Ann's row away, crowd 49 is among the fifty.
  pg.run('DELETE FROM users WHERE id = $1::uuid', [crowd[0]]);
  const rest = [[crowd[49], 59_951], [crowd[48], 59_952]];
  assert.deepEqual(times(list(bob).best), [...rest, [crowd[1], 59_999]]);
  assert.deepEqual(get(bob, crowd[0]!), { time: null });

  // friends.block and friends.unblock, whoever of the two did it.
  for (const [by, other] of [[bob, crowd[1]!], [crowd[1]!, bob]] as const) {
    assert.deepEqual(plaza(pg, by, 'friends.block', { userId: other }), { ok: true });
    assert.deepEqual(get(bob, crowd[1]!), { time: null });
    assert.deepEqual(times(list(bob).best), rest);
    assert.deepEqual(plaza(pg, by, 'friends.unblock', { userId: other }), { ok: true });
    assert.equal(get(bob, crowd[1]!).time, 59_999);
  }
}

console.log('pg ghosts: ok');
