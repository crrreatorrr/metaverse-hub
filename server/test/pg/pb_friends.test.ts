// One friends list in The People's Bitcoin, on Postgres (docs/contracts/social-travel.md §10.1): pb.friends_move, and the
// SQL with which a world reads the friends in the hub. What a world does with them is in test/games/pb_social.test.ts.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { plain, presence } from '../unit/harness';
import { freshPg, gameCtx, hubCtx, keepOpen, openGameSession, setFlag, uuid } from './rig';
import { friendCalls, makeFriends, newMinute, ok, person as account, plaza, sentTo, socialOn } from './social_kit';

const GAME = 'peoples-bitcoin';
const HOUR = 3_600_000;
const pg = freshPg('pb_friends');
socialOn(pg);
const { nk, logger } = pg.mod;
const kept = keepOpen(pg);
interface Named { userId: string; name: string; state: string; retryAt?: number }
interface Asked { userId: string; state?: string; error?: string; retryAt?: number }
interface Answer { names?: Named[]; asked?: Asked[]; left?: number; error?: string }

/** The email is in the table too, where the SQL looks. */
const signedUp = (...ids: string[]) => pg.run("UPDATE users SET email = id || '@example.test' WHERE id = ANY ($1::uuid[])", [`{${ids.join(',')}}`]);
/** An account with an email, or a guest. */
const person = (name: string, { guest = false } = {}): string => {
  const id = account(pg, name, { guest });
  if (!guest) signedUp(id);
  return id;
};
const sids = new Map<string, string>();
const sidOf = (me: string): string => {
  if (!sids.has(me)) sids.set(me, openGameSession(pg, me, GAME));
  return sids.get(me)!;
};
/** One call from the game's page. */
const move = (me: string, body: object | string = {}): Answer => {
  newMinute(pg);
  return pg.mod.call<Answer>('pb.friends_move', gameCtx(me, GAME, sidOf(me)), body);
};
const ask = (me: string, ...ids: string[]): Asked[] => plain(ok<{ asked: Asked[] }>(move(me, { ask: ids })).asked);
const states = (me: string): Record<string, string> => Object.fromEntries(ok<{ names: Named[] }>(move(me)).names.map((one) => [one.name, one.state]));
const left = (me: string): number => ok<{ left: number }>(move(me)).left;
/** Their old names, as a world has saved them, and whom the hub has put on the same list. */
function old(me: string, friends: [name: string, id: string][], hubs: string[] = []): void {
  const row = (value: object) => ({ value: value as Record<string, unknown>, version: 'v', permissionRead: 0, permissionWrite: 0 });
  nk.storage.set(`pb_character/main/${me}`, row({ save: { player: { social: { friends: friends.map(([name, id]) => ({ id, name })), ignores: [] } } } }));
  if (hubs.length) nk.storage.set(`pb_social/main/${me}`, row({ only: [], hub: [], friends: hubs }));
}
const listed = (me: string, other: string) => ok<{ friends: { userId: string; state: number }[] }>((newMinute(pg), plaza(pg, me, 'friends.list'))).friends.find((one) => one.userId === other)?.state;
const later = (me: string) => pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '25 hours' WHERE from_user = $1::uuid", [me]);

// ---------------------------------------------------------------- who may call it

{
  const [ann, ben, guest] = [person('who_ann'), person('who_ben'), person('who_guest', { guest: true })];
  old(ann, [['ben', ben]]);
  old(guest, [['ben', ben]]);
  const call = (ctx: object, body: unknown = {}) => pg.mod.call<Answer>('pb.friends_move', ctx, body as object).error;
  const mine = gameCtx(ann, GAME, sidOf(ann));
  for (const body of [{}, { ask: [ben] }]) {
    assert.equal(call({}, body), 'unauthorized');
    assert.equal(call(hubCtx(ann), body), 'wrong_scope');
    assert.equal(call(gameCtx(ann, 'nobu', sidOf(ann)), body), 'wrong_scope');
    assert.equal(call(gameCtx(ann, GAME, uuid(7)), body), 'session_closed');
    assert.equal(call(gameCtx(guest, GAME, sidOf(guest)), body), 'sign_in_required');
  }
  const eleven = Array.from({ length: 11 }, () => uuid(7));
  for (const body of ['[]', '7', { ask: [] }, { ask: ben }, { ask: [7] }, { ask: [null] }, { ask: [''] }, { ask: ['ben'] }, { ask: [ben, `${ben} `] }, { ask: null }, { ask: { 0: ben, length: 1 } }, { ask: eleven }]) {
    assert.equal(call(mine, body), 'bad_json', JSON.stringify(body));
  }
  setFlag(pg, 'social_friends', 'off');
  for (const body of [{}, { ask: [ben] }]) for (const ctx of [mine, hubCtx(ann)]) assert.equal(call(ctx, body), 'unsupported');
  setFlag(pg, 'social_friends', 'on');
  assert.equal(pg.run('SELECT 1 AS x FROM game.friend_ask').length, 0, 'none of them has asked anybody');
  newMinute(pg);
  for (let n = 1; n <= 20; n += 1) assert.equal(call(mine), undefined, `call ${n}`);
  assert.equal(call(mine), 'rate_limited');
}

// ---------------------------------------------------------------- the list

{
  const me = person('list_me');
  const [stranger, friend, asked, asking, blocked, blocking, declined, guest, hubs] = ['stranger', 'friend', 'asked', 'asking', 'blocked', 'blocking', 'declined', 'guest', 'hubs']
    .map((name) => person(`list_${name}`, { guest: name === 'guest' })) as [string, string, string, string, string, string, string, string, string];
  makeFriends(pg, me, friend);
  makeFriends(pg, me, hubs);
  ok(plaza(pg, me, 'friends.add', { userId: asked }));
  ok(plaza(pg, asking, 'friends.add', { userId: me }));
  ok(plaza(pg, me, 'friends.block', { userId: blocked }));
  ok(plaza(pg, blocking, 'friends.block', { userId: me }));
  ok(plaza(pg, me, 'friends.add', { userId: declined }));
  ok(plaza(pg, declined, 'friends.remove', { userId: me }));
  old(me, [
    ['<b>Stranger</b>', stranger], ['friend', friend], ['asked', asked], ['asking', asking], ['blocked', blocked], ['blocking', blocking],
    ['declined', declined], ['guest', guest], ['gone', uuid(9)], ['me', me], ['from the hub', hubs],
  ], [hubs]);
  const calls = nk.friendCalls.length;
  const answer = ok<{ names: Named[]; left: number }>(move(me));
  assert.deepEqual(plain(answer.names.map(({ userId, name, state }) => [userId, name, state])), [
    [stranger, 'bStrangerb', 'ask'], [friend, 'friend', 'friends'], [asked, 'asked', 'waits'], [asking, 'asking', 'ask'], [blocked, 'blocked', 'no'],
    // Nothing says so: they look like anybody else.
    [blocking, 'blocking', 'ask'],
    [declined, 'declined', 'no'], [guest, 'guest', 'no'], [plain(answer.names)[8]!.userId, 'gone', 'no'], [me, 'me', 'no'],
  ]);
  assert.deepEqual(answer.names.filter((one) => one.retryAt).map((one) => one.name), ['declined']);
  assert.ok(Math.abs(answer.names[6]!.retryAt! - Date.now() - 24 * HOUR) < 60_000);
  assert.equal(answer.left, 50);
  assert.equal(nk.friendCalls.length, calls, 'a look asks nobody');
  // No character, one from an old save, and more names than the game keeps.
  const nobody = person('list_nobody');
  assert.deepEqual(plain(move(nobody)), { names: [], left: 50 });
  nk.storage.set(`pb_character/main/${nobody}`, { value: { save: { player: { social: { friends: [null, 7, { name: 'x' }, { id: 'x' }, { id: stranger }] } } } }, version: 'v', permissionRead: 0, permissionWrite: 0 });
  assert.deepEqual(plain(move(nobody)).names, [{ userId: stranger, name: 'player', state: 'ask' }]);
  old(nobody, Array.from({ length: 201 }, (_, n) => [`n${n}`, uuid(8)]));
  assert.equal(move(nobody).names!.length, 200);
}

// ---------------------------------------------------------------- asking

// Both sides say yes, one by one. And a second time nothing is sent again.
{
  const [ann, ben, cat] = [person('yes_ann'), person('yes_ben'), person('yes_cat')];
  old(ann, [['ben', ben], ['cat', cat]]);
  old(ben, [['ann', ann]]);
  ok(plaza(pg, cat, 'friends.add', { userId: ann }));
  for (const one of [ann, ben, cat]) sentTo(pg, one);
  // Whoever has asked already becomes a friend at once, and that is no new request.
  assert.deepEqual(plain(move(ann, { ask: [ben, cat.toUpperCase(), ben] })), { asked: [{ userId: ben, state: 'waits' }, { userId: cat, state: 'friends' }], left: 49 });
  assert.deepEqual(states(ann), { ben: 'waits', cat: 'friends' });
  assert.deepEqual([listed(ann, ben), listed(ben, ann), listed(ann, cat)], [1, 2, 0]);
  assert.deepEqual(sentTo(pg, ben).map(([code]) => code), [-2, 1104], 'as for any request');
  assert.deepEqual(ask(ann, ben), [{ userId: ben, state: 'waits' }]);
  assert.deepEqual([left(ann), sentTo(pg, ben)], [49, []]);
  assert.deepEqual(ask(ben, ann), [{ userId: ann, state: 'friends' }]);
  assert.deepEqual([states(ann).ben, states(ben).ann, left(ben)], ['friends', 'friends', 50]);
  assert.deepEqual(ask(ann, ben), [{ userId: ben, state: 'friends' }]);
}

// Only names of the player's own old list: not a stranger, not whom the hub has put there, and nobody else's.
{
  const [ann, ben, cat, dan] = [person('own_ann'), person('own_ben'), person('own_cat'), person('own_dan')];
  old(ann, [['ben', ben], ['dan', dan]], [dan]);
  old(ben, [['cat', cat]]);
  const gone = uuid(9);
  assert.deepEqual(ask(ann, cat, gone, dan, ben), [{ userId: cat, error: 'not_found' }, { userId: gone, error: 'not_found' }, { userId: dan, error: 'not_found' }, { userId: ben, state: 'waits' }]);
  assert.equal(pg.run('SELECT 1 AS x FROM game.friend_ask WHERE from_user = $1::uuid', [ann]).length, 1);
}

// All the checks of friends.add, also for somebody who is on the list.
{
  const [ann, ben, cat, dan, eve] = [person('check_ann'), person('check_ben'), person('check_cat'), person('check_dan'), person('check_eve')];
  const guest = person('check_guest', { guest: true });
  const gone = uuid(9);
  old(ann, [['me', ann], ['guest', guest], ['gone', gone], ['ben', ben], ['cat', cat], ['dan', dan], ['eve', eve]]);
  ok(plaza(pg, ann, 'friends.block', { userId: ben }));
  ok(plaza(pg, ann, 'friends.add', { userId: eve }));
  ok(plaza(pg, eve, 'friends.remove', { userId: ann }));
  const [self, a, b, c, again] = ask(ann, ann, guest, gone, ben, eve);
  assert.deepEqual([self, a, b, c], [{ userId: ann, error: 'self' }, { userId: guest, error: 'not_found' }, { userId: gone, error: 'not_found' }, { userId: ben, error: 'blocked_by_you' }]);
  assert.deepEqual([again!.error, Math.round((again!.retryAt! - Date.now()) / HOUR)], ['rate_limited', 24]);
  assert.equal(left(ann), 50, 'a refusal costs nothing');
  // A muted player asks nobody new, and still answers who asked them.
  ok(plaza(pg, cat, 'friends.add', { userId: ann }));
  pg.run("INSERT INTO game.chat_mute (user_id, until) VALUES ($1::uuid, now() + interval '1 hour')", [ann]);
  nk.localcache.delete(`mute:${ann}`);
  assert.deepEqual(ask(ann, dan, cat), [{ userId: dan, error: 'muted' }, { userId: cat, state: 'friends' }]);
  assert.deepEqual([listed(ann, dan), listed(ann, cat)], [undefined, 0]);
}

// Fifty people once per account, whatever becomes of them. The fifty-first is for the plaza.
{
  const ann = person('many_ann');
  const crowd = Array.from({ length: 52 }, (_, n) => person(`many_${n}`));
  old(ann, crowd.map((id, n) => [`many ${n}`, id]));
  const sent: Asked[] = [];
  for (let n = 0; n < 40; n += 10) sent.push(...ask(ann, ...crowd.slice(n, n + 10)));
  assert.ok(sent.every((one) => one.state === 'waits'), 'no limit of an hour');
  // Fifty requests may wait at once, also counted with those from the plaza.
  ok(plaza(pg, ann, 'friends.add', { userId: crowd[51]! }));
  const last = ask(ann, ...crowd.slice(40, 50));
  assert.deepEqual([last.filter((one) => one.state === 'waits').length, last.at(-1)], [9, { userId: crowd[49], error: 'requests_full' }]);
  assert.equal(left(ann), 1);
  ok(plaza(pg, crowd[0]!, 'friends.remove', { userId: ann }));
  ok(plaza(pg, crowd[1]!, 'friends.add', { userId: ann }));
  assert.deepEqual(ask(ann, crowd[49]!, crowd[50]!), [{ userId: crowd[49], state: 'waits' }, { userId: crowd[50], error: 'rate_limited' }], 'and no time to try again');
  assert.equal(left(ann), 0);
  // Who had asked is still accepted, a waiting one still waits, and time brings none back.
  later(ann);
  makeFriends(pg, ann, person('many_other'));
  ok(plaza(pg, crowd[50]!, 'friends.add', { userId: ann }));
  assert.deepEqual(ask(ann, crowd[50]!, crowd[2]!, crowd[0]!), [{ userId: crowd[50], state: 'friends' }, { userId: crowd[2], state: 'waits' }, { userId: crowd[0], error: 'rate_limited' }]);
  // The plaza's own limit is untouched by all of it.
  assert.deepEqual(plaza(pg, ann, 'friends.add', { userId: crowd[0]! }), { state: 1 });
}

// Somebody who has blocked the player, and somebody who never answers: the same all the way.
{
  const views = ['blocks', 'ignores'].map((how) => {
    const [me, other, third] = [person(`${how}_me`), person(`${how}_other`), person(`${how}_third`)];
    old(me, [['other', other], ['third', third]]);
    if (how === 'blocks') ok(plaza(pg, other, 'friends.block', { userId: me }));
    sentTo(pg, other);
    const name = (id: string) => (id === other ? 'other' : id === me ? 'me' : 'third');
    const short = (list: Asked[]) => list.map(({ userId, retryAt, ...rest }) => ({ ...rest, who: name(userId), ...(retryAt ? { hours: Math.round((retryAt - Date.now()) / HOUR) } : {}) }));
    const from = logger.lines.length;
    const calls = nk.friendCalls.length;
    const seen: unknown[] = [states(me)];
    seen.push(short(ask(me, other, third)), states(me), left(me));
    // The same work in the hub, so that it takes as long.
    seen.push(nk.friendCalls.slice(calls).map((one) => [(one as { call: string }).call, name((one as { userId: string }).userId), (one as { ids: string[] }).ids.map(name)]));
    seen.push(short(ask(me, other)), listed(me, other), sentTo(pg, me));
    pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '3 days' WHERE from_user = $1::uuid", [me]);
    seen.push(states(me), short(ask(me, other)), left(me));
    ok(plaza(pg, me, 'friends.remove', { userId: other }));
    seen.push(states(me), listed(me, other));
    // Taken back days after it was sent, so it can go out once more. And taken back again, it cannot for a day.
    seen.push(short(ask(me, other)), left(me), listed(me, other));
    ok(plaza(pg, me, 'friends.remove', { userId: other }));
    seen.push(short(ask(me, other)), states(me), left(me), logger.lines.slice(from).map((line) => line.message));
    if (how === 'blocks') assert.deepEqual(sentTo(pg, other), [], 'the one who blocks hears nothing');
    return seen;
  });
  assert.deepEqual(plain(views[0]), plain(views[1]));
  assert.deepEqual(plain(views[0]!.slice(-4)), [[{ who: 'other', error: 'rate_limited', hours: 24 }], { other: 'no', third: 'waits' }, 47, []]);
  assert.deepEqual(plain(views[0]!.slice(0, 4)), [{ other: 'ask', third: 'ask' }, [{ who: 'other', state: 'waits' }, { who: 'third', state: 'waits' }], { other: 'waits', third: 'waits' }, 48]);
}

// The block ends while the request is on its way: then it is one like any other, on both sides.
{
  const [ann, ben] = [person('lift_ann'), person('lift_ben')];
  old(ann, [['ben', ben]]);
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  const calls = friendCalls(pg);
  const real = calls.friendsAdd;
  calls.friendsAdd = (...args) => {
    calls.friendsAdd = real;
    ok(plaza(pg, ben, 'friends.unblock', { userId: ann }));
    real(...args);
  };
  assert.deepEqual(ask(ann, ben), [{ userId: ben, state: 'waits' }]);
  assert.deepEqual([listed(ann, ben), listed(ben, ann)], [1, 2]);
  assert.equal(pg.run('SELECT 1 AS x FROM game.friend_ask WHERE hidden AND from_user = $1::uuid', [ann]).length, 0);
}

// Nakama is away: the call fails, the one that was on its way costs nothing, and the page can ask again.
{
  const [ann, ben, cat] = [person('away_ann'), person('away_ben'), person('away_cat')];
  old(ann, [['ben', ben], ['cat', cat]]);
  const calls = friendCalls(pg);
  const real = calls.friendsAdd;
  calls.friendsAdd = (...args) => {
    if (args[2][0] === cat) throw new Error('nakama is away');
    real(...args);
  };
  assert.equal(move(ann, { ask: [ben, cat] }).error, 'rpc_failed');
  calls.friendsAdd = real;
  assert.deepEqual([states(ann), left(ann)], [{ ben: 'waits', cat: 'ask' }, 49]);
  assert.deepEqual(plain(move(ann, { ask: [ben, cat] })), { asked: [{ userId: ben, state: 'waits' }, { userId: cat, state: 'waits' }], left: 48 });
}

// ---------------------------------------------------------------- the list in a world

{
  const [ann, ben, cat, dan] = [person('world_ann'), person('world_ben'), person('<world_cat>'), person('world_dan')];
  const open = (id: string) => pg.mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', gameCtx(id, GAME, sidOf(id))).worlds[0]!.matchId;
  const world = pg.mod.driver(open(ann));
  const sim = (pg.mod.global.PbSim as { version: string }).version;
  const seats = [ann, ben].map((id) => presence(id, id === ann ? 'ann' : 'ben'));
  for (const p of seats) world.join([p], gameCtx(p.userId, GAME, sidOf(p.userId)));
  world.loop(seats.map((sender) => ({ sender, opCode: 1, data: { proto: 1, sim } })));
  world.loop([{ sender: seats[0]!, opCode: 5, data: { op: 'addFriend', name: 'ben', id: `p:${ben}` } }]);
  const { host } = world.state as { host: { viewOf(id: string): { player: { social: { friends: { id: string; name: string }[] } } } } };
  const friends = (id: string) => plain(host.viewOf(id).player.social.friends);
  const shown = (id: string) => plain(world.dispatcher.sent<{ friends: { name: string; world: number | null }[] }>(106).filter((one) => one.to?.some((p) => p.userId === id)).at(-1)!.body.friends);
  // The character is saved within a minute, and its old name can be asked from then on.
  world.ticks(310);
  assert.deepEqual(ask(ann, ben), [{ userId: ben, state: 'waits' }]);
  world.ticks(150);
  assert.deepEqual([friends(ann).map((one) => one.id), friends(ben)], [[ben], []], 'a request that waits puts nobody on a list');
  ok(plaza(pg, ben, 'friends.add', { userId: ann }));
  pg.run("UPDATE user_edge SET update_time = now() - interval '1 hour' WHERE state = 0 AND $1::uuid IN (source_id, destination_id)", [ann]);
  makeFriends(pg, ann, cat);
  pg.run("UPDATE user_edge SET update_time = now() - interval '1 minute' WHERE state = 0 AND source_id = $1::uuid AND destination_id = $2::uuid", [ann, cat]);
  makeFriends(pg, ann, dan);
  ok(plaza(pg, ben, 'social.prefs', { set: { presence: 'nobody' } }));
  world.ticks(150);
  assert.deepEqual(friends(ann).map((one) => [one.id, one.name]), [[ben, 'ben'], [dan, 'world_dan'], [cat, 'world_cat']], 'the old name first, then the newest friend');
  assert.deepEqual(friends(ben).map((one) => one.id), [ann]);
  assert.deepEqual([shown(ann)[0], shown(ben)], [{ name: 'ben', world: null }, [{ name: 'world_ann', world: 1 }]], 'Ben hides where he is');
  assert.deepEqual([(nk.storage.get(`pb_social/main/${ann}`)!.value as { friends: string[] }).friends.sort(), Object.keys(states(ann))], [[cat, dan].sort(), ['ben']], 'the hub\'s are no old names');
  assert.deepEqual(ask(ann, cat), [{ userId: cat, error: 'not_found' }]);
  // Removed in the plaza, by either of them.
  ok(plaza(pg, ann, 'friends.remove', { userId: cat }));
  ok(plaza(pg, ben, 'friends.remove', { userId: ann }));
  world.ticks(150);
  assert.deepEqual([friends(ann).map((one) => one.id), friends(ben)], [[ben, dan], []]);
  assert.deepEqual(logger.lines.filter((line) => /pb_social/.test(line.message)), []);
}

// How long the one query of a full world takes when everybody has as many friends as there can be. No limit is asserted.
{
  const people = pg.run("INSERT INTO users (id, username) SELECT gen_random_uuid(), 'load_' || n FROM generate_series(1, 700) n RETURNING id::text AS id").map((one) => one.id!);
  const sql = nk.sqlCalls.filter((call) => /json_agg.*FROM user_edge/s.test(call.sql)).at(-1)!.sql;
  pg.run('CREATE INDEX user_edge_auto_index_fk_destination_id_ref_users ON user_edge (destination_id)'); // Nakama's own.
  const uids = `{${people.slice(0, 100).join(',')}}`;
  for (const each of [20, 200]) {
    pg.run(
      `INSERT INTO user_edge (source_id, destination_id, state, position)
       SELECT a.id, b.id, 0, row_number() OVER () FROM (SELECT id, row_number() OVER (ORDER BY username) n FROM users WHERE username LIKE 'load\\_%') a
       JOIN (SELECT id, row_number() OVER (ORDER BY username) n FROM users WHERE username LIKE 'load\\_%') b ON (b.n - a.n + 700) % 700 BETWEEN 1 AND $1
       ON CONFLICT DO NOTHING`,
      [each],
    );
    pg.run('ANALYZE user_edge');
    const times = Array.from({ length: 20 }, () => {
      const from = performance.now();
      const rows = kept.run(sql, [uids]);
      assert.equal((JSON.parse(rows[0]!.friends!) as unknown[]).length, each);
      return performance.now() - from;
    }).sort((a, b) => a - b);
    console.log(`friends of 100 players, ${each} each: median ${times[10]!.toFixed(1)} ms, worst ${times[19]!.toFixed(1)} ms`);
  }
}

void kept.close();
console.log('pb friends on Postgres ok');
