// HubFriends.blockFor: one player blocks many at once, for server code outside the RPC (docs/contracts/social-travel.md
// §10). The RPC friends.block uses it for one person; social.test.ts has its cases.
import assert from 'node:assert/strict';
import { plain } from '../unit/harness';
import { addUser, freshPg, setEdge, uuid } from './rig';
import { friendCalls, makeFriends, makeParty, newMinute, ok, person, plaza, sentTo, socialOn } from './social_kit';

const pg = freshPg('social_block_for');
socialOn(pg);
const friends = pg.mod.global.HubFriends as { blockFor(at: unknown, me: string, others: string[]): string[]; blockedIds(nk: unknown, me: string): string[] };
/** Whom it left out, because the list is full. */
const blockFor = (me: string, others: string[]) => plain(friends.blockFor({ nk: pg.mod.nk, logger: pg.mod.logger }, me, others));
const blocks = (me: string) => pg.run('SELECT destination_id::text AS id FROM user_edge WHERE source_id = $1::uuid AND state = 3', [me]).map((one) => one.id!).sort();
const edge = (from: string, to: string) => pg.run('SELECT state FROM user_edge WHERE source_id = $1::uuid AND destination_id = $2::uuid', [from, to])[0]?.state;
const blockCalls = () => pg.mod.nk.friendCalls.filter((one) => (one as { call: string }).call === 'block').length;

// Strangers, a friend, a request each way, someone blocked before, a player who is gone, one named twice, and the caller.
{
  /** A friend, somebody `me` has asked, and somebody who has asked `me`. */
  const knows = (me: string, tag: string) => {
    const [friend, asked, asking] = ['friend', 'asked', 'asking'].map((name) => person(pg, `${tag}_${name}`)) as [string, string, string];
    makeFriends(pg, me, friend);
    ok(plaza(pg, me, 'friends.add', { userId: asked }));
    ok(plaza(pg, asking, 'friends.add', { userId: me }));
    return [friend, asked, asking] as const;
  };
  const ann = person(pg, 'many_ann');
  const [stranger, before] = [person(pg, 'many_stranger'), person(pg, 'many_before')];
  const known = knows(ann, 'many');
  const [friend, asked, asking] = known;
  ok(plaza(pg, ann, 'friends.block', { userId: before }));
  const all = [stranger, friend, asked, asking, before];
  for (const one of [ann, ...all]) sentTo(pg, one);
  assert.deepEqual(friends.blockedIds(pg.mod.nk, friend).length, 0, 'the kept list from before');
  const calls = blockCalls();
  assert.deepEqual(blockFor(ann, [stranger, friend, uuid(9), asked, ann, asking, before, stranger]), []);
  assert.equal(blockCalls() - calls, 1, 'one call for everybody');
  assert.deepEqual(blocks(ann), [...all].sort());
  for (const one of all) assert.equal(edge(one, ann), undefined);
  // As with the RPC: a stranger is told nothing, and somebody who knew the player hears what a removal sends (§5.1).
  assert.deepEqual([stranger, before].map((one) => sentTo(pg, one)), [[], []]);
  const bob = person(pg, 'gone_bob');
  const removed = knows(bob, 'gone').map((one) => {
    sentTo(pg, one);
    ok(plaza(pg, bob, 'friends.remove', { userId: one }));
    return sentTo(pg, one);
  });
  assert.ok(removed.every((list) => list.length > 0), 'control: a removal is heard');
  assert.deepEqual(known.map((one) => sentTo(pg, one)), JSON.parse(JSON.stringify(removed).replaceAll('gone_bob', 'many_ann')));
  assert.deepEqual(plain(friends.blockedIds(pg.mod.nk, friend)), [ann], 'no kept list misses it');
  // A request that was open has ended, and never waits again.
  assert.equal(pg.run('SELECT 1 AS x FROM game.friend_ask WHERE NOT ended AND $1::uuid IN (from_user, to_user)', [ann]).length, 0);
  assert.deepEqual(blockFor(ann, []), []);
  assert.deepEqual(blockFor(ann, [ann, uuid(9)]), []);
  assert.equal(blockCalls() - calls, 1);
}

// A block ends the party of the two, whoever of the many it is.
{
  const [ann, ben, cat] = [person(pg, 'party_ann'), person(pg, 'party_ben'), person(pg, 'party_cat')];
  makeParty(pg, [ann, ben, cat]);
  assert.deepEqual(blockFor(ann, [person(pg, 'party_no'), cat]), []);
  assert.deepEqual(pg.run('SELECT user_id::text AS id FROM game.party_member WHERE user_id IN ($1::uuid, $2::uuid, $3::uuid)', [ann, ben, cat]).map((one) => one.id).sort(), [ann, ben].sort());
}

// The limit of 500 counts everybody, and those who are blocked already take no new place. The first ones get in.
{
  const ann = person(pg, 'full_ann');
  const crowd = pg.run("INSERT INTO users (id, username) SELECT gen_random_uuid(), 'full_' || n FROM generate_series(1, 498) n RETURNING id::text AS id").map((one) => one.id!);
  assert.deepEqual(blockFor(ann, crowd), []);
  assert.equal(blocks(ann).length, 498);
  const [ben, cat, dan] = [person(pg, 'full_ben'), person(pg, 'full_cat'), person(pg, 'full_dan')];
  makeFriends(pg, ann, dan);
  assert.deepEqual(blockFor(ann, [crowd[7]!, ben, cat, dan, crowd[8]!]), [dan]);
  assert.equal(blocks(ann).length, 500);
  assert.equal(edge(ann, dan), '0', 'who did not fit is untouched');
  assert.deepEqual(blockFor(ann, [crowd[7]!]), []);
  newMinute(pg);
  assert.equal(plaza<{ error?: string }>(pg, ann, 'friends.block', { userId: dan }).error, 'blocks_full');
  ok(plaza(pg, ann, 'friends.block', { userId: ben }));
}

// Nakama refuses: nobody is blocked, and a removal that follows is only a removal.
{
  const [ann, ben, cat] = [person(pg, 'throw_ann'), person(pg, 'throw_ben'), person(pg, 'throw_cat')];
  makeFriends(pg, ann, ben);
  const nk = friendCalls(pg);
  const real = nk.friendsBlock;
  nk.friendsBlock = () => { throw new Error('nakama is away'); };
  assert.throws(() => blockFor(ann, [ben, cat]), /nakama is away/);
  nk.friendsBlock = real;
  assert.deepEqual(blocks(ann), []);
  for (const one of [ben, cat]) {
    makeFriends(pg, ann, one);
    ok(plaza(pg, ann, 'friends.remove', { userId: one }));
  }
  assert.deepEqual(blocks(ann), []);
  // The next try does everything.
  assert.deepEqual(blockFor(ann, [ben, cat]), []);
  assert.deepEqual(blocks(ann), [ben, cat].sort());
}

// The two block each other, and each of them unblocks for themselves.
{
  const [ann, ben] = [person(pg, 'both_ann'), person(pg, 'both_ben')];
  setEdge(pg, ben, ann, 3);
  assert.deepEqual(blockFor(ann, [ben]), []);
  assert.deepEqual([edge(ann, ben), edge(ben, ann)], ['3', '3']);
  ok(plaza(pg, ann, 'friends.unblock', { userId: ben }));
  assert.deepEqual([edge(ann, ben), edge(ben, ann)], [undefined, '3']);
}

// It has no limit per hour: that is the caller's.
{
  const ann = person(pg, 'hour_ann');
  const crowd = Array.from({ length: 35 }, (_, n) => addUser(pg, `hour_${n}`));
  for (const one of crowd) blockFor(ann, [one]);
  assert.equal(blocks(ann).length, 35);
  const other = addUser(pg, 'hour_other');
  ok(plaza(pg, ann, 'friends.block', { userId: other }));
}

console.log('social_block_for ok');
