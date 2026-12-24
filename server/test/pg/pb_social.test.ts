// Blocks of the hub in The People's Bitcoin's worlds on Postgres: the SQL of pb_social.ts against the real tables.
// What a world does with it is in test/games/pb_social.test.ts.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { plain, presence } from '../unit/harness';
import { freshPg, gameCtx, keepOpen, openGameSession, setEdge, uuid } from './rig';
import { makeFriends, makeParty, ok, person, plaza, sentTo, socialOn } from './social_kit';

const GAME = 'peoples-bitcoin';
const pg = freshPg('pb_social');
socialOn(pg);
const { nk } = pg.mod;
const sim = (pg.mod.global.PbSim as { version: string }).version;
interface Named { id: string; name: string }

const [ann, ben, cat, dan, eve, fay] = ['ann', 'ben', '<cat>', 'dan', 'eve', 'fay'].map((name) => person(pg, name)) as [string, string, string, string, string, string];
const sid = new Map([ann, ben].map((id) => [id, openGameSession(pg, id, GAME)]));
const open = (id: string) => pg.mod.call<{ worlds: { matchId: string }[] }>('pb.worlds', gameCtx(id, GAME, sid.get(id)!)).worlds;
const blocks = (me: string) => pg.run('SELECT destination_id::text AS id FROM user_edge WHERE source_id = $1::uuid AND state = 3', [me]).map((one) => one.id!).sort();
const row = (id: string) => {
  const { only, hub } = plain(nk.storage.get(`pb_social/main/${id}`)!.value) as { only: string[]; hub: string[] };
  return { only: only.sort(), hub: hub.sort() };
};

// The copy: a stranger is blocked, also one who has asked the player. A hub friend, a member of the party and somebody whom
// the player has asked stay in the game, and so do the friendship, the party and the request.
makeFriends(pg, ann, dan);
makeParty(pg, [ann, eve]);
for (const [from, to] of [[ann, fay], [ben, ann]] as const) {
  setEdge(pg, from, to, 1);
  setEdge(pg, to, from, 2);
}
const state = (from: string, to: string) => pg.run('SELECT state FROM user_edge WHERE source_id = $1::uuid AND destination_id = $2::uuid', [from, to]).map((one) => Number(one.state));
for (const one of [ben, cat, dan, eve, fay]) sentTo(pg, one);
const gone = uuid(9);
const ignores = [ben, gone, ann, dan, cat, eve, fay].map((id, n) => ({ id, name: `name ${n}` }));
nk.storage.set(`pb_character/main/${ann}`, { value: { save: { player: { social: { ignores } } } }, version: 'v', permissionRead: 0, permissionWrite: 0 });
open(ann);
assert.deepEqual(blocks(ann), [ben, cat].sort());
assert.deepEqual(row(ann), { only: [dan, eve, fay].sort(), hub: [ben, gone, ann, cat].sort() });
assert.deepEqual([state(ann, dan), state(dan, ann), state(ann, fay), state(fay, ann)], [[0], [0], [1], [2]]);
assert.equal(pg.run('SELECT 1 AS x FROM game.party_member WHERE user_id IN ($1::uuid, $2::uuid)', [ann, eve]).length, 2);
// Nobody hears of it. The request that waited ends as after any "no".
assert.deepEqual(sentTo(pg, ben), [[-9, 'ann removed you as a friend'], [1104, 'friends_changed']]);
for (const one of [cat, dan, eve, fay]) assert.deepEqual(sentTo(pg, one), []);
open(ann);
assert.deepEqual(blocks(ann), [ben, cat].sort());

// The list in a world: the newest block first, with a clean name, and nothing about who has blocked the player.
nk.storage.delete(`pb_character/main/${ann}`);
setEdge(pg, eve, ann, 3);
const world = pg.mod.driver(open(ann)[0]!.matchId);
const seats = [ann, ben].map((id) => presence(id, id === ann ? 'ann' : 'ben'));
for (const p of seats) world.join([p], gameCtx(p.userId, GAME, sid.get(p.userId)!));
const host = (world.state as { host: { viewOf(id: string): { player: { social: { ignores: Named[] } } } } }).host;
const list = (id: string) => plain(host.viewOf(id).player.social.ignores);
assert.deepEqual(list(ben), []);
assert.deepEqual(new Set(list(ann).map((one) => `${one.id} ${one.name}`)), new Set([`${ben} ben`, `${cat} cat`]));
assert.equal(list(ann).length, 2);

// A message to somebody who has blocked the sender, and an unblock in the plaza.
world.loop(seats.map((sender) => ({ sender, opCode: 1, data: { proto: 1, sim } })));
world.dispatcher.clear();
world.loop([{ sender: seats[1]!, opCode: 3, data: { ch: 'pm', to: 'ann', text: 'hello' } }]);
const texts = () => world.dispatcher.sent<{ ch: string; text: string }>(104).map((one) => `${one.body.ch}: ${one.body.text}`);
assert.deepEqual(texts(), ['system: ann is currently offline.']);
ok(plaza(pg, ann, 'friends.unblock', { userId: ben }));
world.ticks(150);
assert.deepEqual(list(ann), [{ id: cat, name: 'cat' }]);
world.dispatcher.clear();
world.loop([{ sender: seats[1]!, opCode: 3, data: { ch: 'pm', to: 'ann', text: 'hello again' } }]);
assert.deepEqual(texts(), ['pm_in: hello again', 'pm_out: hello again']);
// An ignore in the game, by the id of somebody in the world, is a block with everything that belongs to it.
world.loop([{ sender: seats[0]!, opCode: 5, data: { op: 'addIgnore', name: 'ben', id: `p:${ben}` } }]);
assert.deepEqual(blocks(ann), [ben, cat].sort());
assert.deepEqual(list(ann)[0], { id: ben, name: 'ben' });
world.ticks(30);
assert.deepEqual(row(ann), { only: [], hub: [ben, cat].sort() });
assert.deepEqual(pg.mod.logger.lines.filter((line) => /pb_social/.test(line.message)), []);

// How long the one query of a full world takes, with few blocks and with the most there can be. No limit is asserted.
{
  const people = pg.run("INSERT INTO users (id, username) SELECT gen_random_uuid(), 'load_' || n FROM generate_series(1, 700) n RETURNING id::text AS id").map((one) => one.id!);
  const sql = nk.sqlCalls.filter((call) => /json_agg.*FROM user_edge/s.test(call.sql)).at(-1)!.sql;
  pg.run('CREATE INDEX user_edge_auto_index_fk_destination_id_ref_users ON user_edge (destination_id)'); // Nakama's own.
  const kept = keepOpen(pg);
  const uids = `{${people.slice(0, 100).join(',')}}`;
  for (const each of [20, 500]) {
    pg.run(
      `INSERT INTO user_edge (source_id, destination_id, state, position)
       SELECT a.id, b.id, 3, row_number() OVER () FROM (SELECT id, row_number() OVER (ORDER BY username) n FROM users WHERE username LIKE 'load\\_%') a
       JOIN (SELECT id, row_number() OVER (ORDER BY username) n FROM users WHERE username LIKE 'load\\_%') b ON (b.n - a.n + 700) % 700 BETWEEN 1 AND $1
       ON CONFLICT DO NOTHING`,
      [each],
    );
    pg.run('ANALYZE user_edge');
    const times = Array.from({ length: 20 }, () => {
      const from = performance.now();
      assert.equal(kept.run(sql, [uids]).length, 100);
      return performance.now() - from;
    }).sort((a, b) => a - b);
    console.log(`blocks of 100 players, ${each} each: median ${times[10]!.toFixed(1)} ms, worst ${times[19]!.toFixed(1)} ms`);
  }
  void kept.close();
}

console.log('pb social on Postgres ok');
