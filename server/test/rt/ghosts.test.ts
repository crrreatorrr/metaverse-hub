// Ghosts of the best runs on the live stack (docs/contracts/ghosts.md). Run it like realtime.test.ts:
//   docker compose -f server/docker-compose.yml up --build -d && npm run test:rt
// The largest ghost of each game over HTTP, in Nakama's own storage: listed and fetched by another player, gone
// behind a block, and gone with its account. The two flags are on only while it runs, and its players go at the
// end: their ghosts would take the five places among the best from the next run on the same database.
import assert from 'node:assert/strict';
import { BASE, call, guest, openGame, psql, psqlAsync, sleep, sqlId, waitReady } from '../dup/harness.ts';
import { HPOS_COURSE, hposLargest, NOBU_COURSE, nobuLargest, nobuText } from '../unit/ghost_texts.ts';

interface Player { id: string; name: string; token: string }
interface Row { userId: string; name: string; time: number }
interface Answer { status: number; text: string }

/** The tokens of the players who still have an account. */
const here = new Map<string, string>();

async function player(name: string): Promise<Player> {
  const who = await guest();
  const username = `${name}${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const claimed = await call('account.claim', { username, email: `${username}@example.test`, password: 'correct-horse-1' }, who.token);
  assert.equal(claimed.body.error, undefined, JSON.stringify(claimed.body));
  here.set(who.userId, who.token);
  return { id: who.userId, name: username, token: who.token };
}

async function send(method: string, path: string, token: string, body?: string): Promise<Answer> {
  const response = await fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body, redirect: 'error' });
  return { status: response.status, text: await response.text() };
}
/** One RPC, and its answer byte for byte. */
const raw = (rpc: string, token: string, body: object): Promise<Answer> => send('POST', `/v2/rpc/${rpc}?unwrap=true`, token, JSON.stringify(body));
async function rpc<T>(name: string, token: string, body: object): Promise<T> {
  const answer = await raw(name, token, body);
  assert.equal(answer.status, 200, answer.text);
  return JSON.parse(answer.text) as T;
}

async function leave(id: string): Promise<void> {
  assert.equal((await send('DELETE', '/v2/account', here.get(id)!)).status, 200);
  here.delete(id);
}

const HPOS = hposLargest();
const TICKS = Number(HPOS.split('|')[3]);
const NONE: Answer = { status: 200, text: '{"time":null}' };
const GAMES = [
  { game: 'hpos10i', track: { track: 'z1a1', course: HPOS_COURSE, format: 1 }, key: 'z1a1.open', time: TICKS, text: HPOS, score: { boardId: 'hpos10i_act_time', value: TICKS / 60, meta: { zone: 'z1_retro_rush_hills', act: 1 } } },
  { game: 'nobu', track: { track: '4', course: NOBU_COURSE, format: 1 }, key: '4', time: 279_968, text: nobuLargest(279_968), score: { boardId: 'nobu_trial_time', value: 279_968, meta: { level: '4' } } },
] as const;

const stored = (user: string): string => psql(`SELECT string_agg(collection || '/' || key, ' ' ORDER BY collection, key) FROM storage WHERE user_id = '${sqlId(user)}' AND collection IN ('ghost', 'ghost_info')`);

await waitReady();
const FRIENDS_WAS = psql("SELECT state FROM game.server_flags WHERE key = 'social_friends'");
assert.equal(psql("SELECT count(*) FROM game.server_flags WHERE key = 'ghost_races'"), '0', 'the switch comes without a row, so it is off');
const early = await openGame((await guest()).token, 'nobu');
const whileOff = () => rpc<{ error?: string }>('ghosts.list', early.gameToken, GAMES[1].track);
// A node keeps a flag for five seconds, also the one of a run that has just ended.
if ((await whileOff()).error !== 'unsupported') await sleep(5_500);
assert.equal((await whileOff()).error, 'unsupported');
psql("INSERT INTO game.server_flags (key, state) VALUES ('ghost_races', 'on')");
psql("UPDATE game.server_flags SET state = 'on' WHERE key = 'social_friends'");
await sleep(5_500);

try {
  for (const { game, track, key, time, text, score } of GAMES) {
    const [ann, bob] = [await player('ann'), await player('bob')];
    const anns = await openGame(ann.token, game);
    const bobs = await openGame(bob.token, game);
    const get = (userId: string, token = bobs.gameToken) => raw('ghosts.get', token, { ...track, userId });
    const five = async () => (await rpc<{ best: Row[] }>('ghosts.list', bobs.gameToken, track)).best;
    const best = async () => (await five()).filter((row) => [ann.id, bob.id].includes(row.userId));
    assert.ok(!((await five())[4]?.time <= time), `${game}: this database has five faster ghosts already, so nobody would find Ann's. The test needs another one`);

    // Ann finishes: the score, then the ghost.
    assert.equal((await rpc<{ accepted?: boolean }>('score.submit', anns.gameToken, score)).accepted, true);
    assert.deepEqual(await rpc('ghosts.put', anns.gameToken, { ...track, text }), { kept: true, time });
    assert.equal(stored(ann.id), `ghost/${key} ghost_info/${key}`);
    const mine = await rpc<{ mine: Row }>('ghosts.list', anns.gameToken, track);
    assert.deepEqual(mine.mine, { userId: ann.id, name: ann.name, time });

    // Bob finds it, first among the best and then among his friends, and gets it as Ann's page sent it.
    assert.deepEqual(await best(), [{ userId: ann.id, name: ann.name, time }]);
    const got = await get(ann.id);
    assert.deepEqual(JSON.parse(got.text), { time, text }, game);
    await call('friends.add', { username: bob.name }, ann.token);
    await call('friends.add', { userId: ann.id }, bob.token);
    assert.deepEqual((await rpc<{ friends: Row[] }>('ghosts.list', bobs.gameToken, track)).friends, [{ userId: ann.id, name: ann.name, time }]);
    // Nakama's own storage call gives it to nobody, its owner included.
    const objects = JSON.stringify({ object_ids: ['ghost', 'ghost_info'].map((collection) => ({ collection, key, user_id: ann.id })) });
    for (const token of [ann.token, anns.gameToken, bobs.gameToken]) assert.doesNotMatch((await send('POST', '/v2/storage', token, objects)).text, /"value"/);

    // A block, whoever made it: the answer is the very one for a player without a ghost, and for nobody at all.
    assert.deepEqual([await get(bob.id), await get(crypto.randomUUID())], [NONE, NONE]);
    for (const [by, other] of [[ann, bob], [bob, ann]] as const) {
      assert.deepEqual((await call('friends.block', { userId: other.id }, by.token)).body, { ok: true });
      assert.deepEqual(await get(ann.id), NONE, `${game}: blocked by ${by.name}`);
      assert.deepEqual(await best(), []);
      assert.deepEqual((await call('friends.unblock', { userId: other.id }, by.token)).body, { ok: true });
      assert.deepEqual(await get(ann.id), got);
    }

    // Ann deletes her account: her ghost goes with it.
    await leave(ann.id);
    assert.equal(stored(ann.id), '');
    assert.deepEqual(await get(ann.id), NONE);
    assert.deepEqual(await best(), []);
    console.log(`ok   ${game}: ${text.length} characters stored, listed, fetched, blocked and deleted`);
  }

  // The server's script reads the header of a NOBU text as the browser does: of two times the last one counts.
  const cat = await player('cat');
  const cats = await openGame(cat.token, 'nobu');
  const twice = nobuText({ ms: 40_000 }).replace('"ms":', '"ms":30000,"ms":');
  assert.equal((JSON.parse(twice) as { ms: number }).ms, 40_000);
  assert.equal((await rpc<{ accepted?: boolean }>('score.submit', cats.gameToken, { boardId: 'nobu_trial_time', value: 30_000, meta: { level: '4' } })).accepted, true);
  assert.deepEqual(await rpc('ghosts.put', cats.gameToken, { track: '4', course: NOBU_COURSE, text: twice }), { kept: true, time: 40_000 });
  assert.equal((await rpc<{ error?: string }>('ghosts.put', cats.gameToken, { track: '4', course: NOBU_COURSE, text: twice })).error, 'rate_limited');
  // The page of HPOS10I has not sent one yet.
  const other = await openGame(cat.token, 'hpos10i');
  assert.equal((await rpc<{ error?: string }>('ghosts.put', other.gameToken, { track: 'z1a1', course: HPOS_COURSE, text: HPOS })).error, 'no_score');
  console.log('ok   the header is read as the game reads it, and a second ghost of the same game has to wait');

  // While a ghost of 40 s is on its way into the storage, one of 35 s gets there first. It stays.
  const dan = await player('dan');
  const dans = await openGame(dan.token, 'nobu');
  const put = (ms: number) => rpc('ghosts.put', dans.gameToken, { track: '4', course: NOBU_COURSE, text: nobuText({ ms }) });
  await rpc('score.submit', dans.gameToken, { boardId: 'nobu_trial_time', value: 30_000, meta: { level: '4' } });
  assert.deepEqual(await put(50_000), { kept: true, time: 50_000 });
  await sleep(5_100);
  const first = psqlAsync(`BEGIN; UPDATE storage SET value = jsonb_set(value, '{time}', '35000'), version = md5('35000') WHERE collection = 'ghost_info' AND key = '4' AND user_id = '${sqlId(dan.id)}'; SELECT pg_sleep(4); COMMIT`);
  while (psql("SELECT count(*) FROM pg_stat_activity WHERE wait_event = 'PgSleep' AND query LIKE '%ghost_info%'") === '0') await sleep(100);
  assert.deepEqual(await put(40_000), { kept: false, time: 35_000 });
  await first;
  console.log('ok   of two ghosts at the same moment the faster one stays');
} finally {
  psql("DELETE FROM game.server_flags WHERE key = 'ghost_races'");
  psql(`UPDATE game.server_flags SET state = '${FRIENDS_WAS === 'on' ? 'on' : 'off'}' WHERE key = 'social_friends'`);
  for (const id of here.keys()) await leave(id);
}
console.log('ghosts on the live stack ok');
process.exit(0);
