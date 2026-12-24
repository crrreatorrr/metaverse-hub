// Friends, blocks, reports and status through the RPCs, on Postgres (docs/contracts/social-travel.md §4.2,
// §4.3, §5.1 to §5.3). social_samples.test.ts has one case per answer; this file has what needs a story.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { plain } from '../unit/harness';
import { freshPg, openGameSession } from './rig';
import { friendCalls, makeFriends, newMinute, ok, page, person, plaza, sentTo, socialOn } from './social_kit';

interface Row { userId: string; username: string; online: boolean; state: number; place?: { where: string; game?: string; joinable: boolean } }
const pg = freshPg('social');
socialOn(pg);
const cache = pg.mod.nk.localcache;
const HOUR = 3_600_000;
const list = (me: string): Row[] => ok<{ friends: Row[] }>(plaza(pg, me, 'friends.list')).friends;
const row = (me: string, other: string): Row | undefined => list(me).find((one) => one.userId === other);
const edges = (a: string, b: string): string[] =>
  pg.run('SELECT source_id::text AS f, state FROM user_edge WHERE (source_id, destination_id) IN (($1::uuid, $2::uuid), ($2::uuid, $1::uuid))', [a, b]).map((one) => `${one.f === a ? 'a' : 'b'}${one.state}`).sort();
const add = (me: string, userId: string) => plaza(pg, me, 'friends.add', { userId });

// ---------------------------------------------------------------- requests

// Asking and accepting. Nakama gets the clean name and an empty metadata object, or it throws.
{
  const [ann, ben] = [person(pg, '<b>ann</b>\u202e'), person(pg, 'ben')];
  assert.deepEqual(add(ann, ben), { state: 1 });
  const call = pg.mod.nk.friendCalls.at(-1)! as { call: string; username: string; metadata?: unknown };
  assert.deepEqual(plain([call.call, call.metadata]), ['add', {}]);
  assert.equal(call.username, 'bannb');
  assert.deepEqual([row(ann, ben)?.state, row(ben, ann)?.state], [1, 2]);
  assert.equal(row(ben, ann)!.username, 'bannb');
  assert.deepEqual(add(ann, ben), { state: 1 }, 'asking twice writes nothing');
  assert.equal(pg.mod.nk.friendCalls.at(-1), call);
  assert.deepEqual(add(ben, ann), { state: 0 });
  assert.deepEqual([row(ann, ben)?.state, row(ben, ann)?.state], [0, 0]);
  assert.deepEqual(row(ann, ben)?.place, { where: 'offline', joinable: false });
}

// By name, from the plaza only. What was typed can be an email, so it is in no argument of a query in clear.
{
  const [ann, ben] = [person(pg, 'name_ann'), person(pg, 'Zoë_名前')];
  const byName = (username: string) => plaza<{ error?: string; state?: number }>(pg, ann, 'friends.add', { username });
  const from = pg.mod.nk.sqlCalls.length;
  assert.deepEqual(byName('Zoë_名前'), { state: 1 });
  assert.deepEqual([row(ann, ben)?.state, row(ben, ann)?.state], [1, 2]);
  for (const nobody of ['zoë_名前', 'ann@example.test', '', 'a\u0000b', 'x'.repeat(129), "'"]) assert.equal(byName(nobody).error, 'not_found', nobody);
  const typed = pg.mod.nk.sqlCalls.slice(from).flatMap((one) => one.args.map(String));
  assert.deepEqual(typed.filter((arg) => /名前|@example/.test(arg)), []);
  assert.equal(page<{ error?: string }>(pg, ann, 'nobu', openGameSession(pg, ann, 'nobu'), 'friends.add', { username: 'Zoë_名前' }).error, 'wrong_scope');
}

// A throw from Nakama undoes the row, so the player can try again at once.
{
  const [ann, ben] = [person(pg, 'throw_ann'), person(pg, 'throw_ben')];
  const nk = friendCalls(pg);
  const real = nk.friendsAdd;
  nk.friendsAdd = () => { throw new Error('nakama is away'); };
  assert.equal((add(ann, ben) as { error?: string }).error, 'rpc_failed');
  nk.friendsAdd = real;
  assert.equal(pg.run('SELECT 1 AS x FROM game.friend_ask WHERE from_user = $1::uuid', [ann]).length, 0);
  assert.deepEqual(add(ann, ben), { state: 1 });
}

// A muted player asks nobody new, and still answers who asked them.
{
  const [ann, ben, cat] = [person(pg, 'mute_ann'), person(pg, 'mute_ben'), person(pg, 'mute_cat')];
  add(ben, ann);
  pg.run("INSERT INTO game.chat_mute (user_id, until) VALUES ($1::uuid, now() + interval '1 hour')", [ann]);
  cache.delete(`mute:${ann}`);
  assert.equal((add(ann, cat) as { error?: string }).error, 'muted');
  assert.deepEqual(add(ann, ben), { state: 0 });
}

// Asking again after a "no" waits for 24 hours. Ten new requests an hour.
{
  const [ann, ben] = [person(pg, 'again_ann'), person(pg, 'again_ben')];
  add(ann, ben);
  ok(plaza(pg, ben, 'friends.remove', { userId: ann }));
  const no = add(ann, ben) as { error?: string; retryAt?: number };
  assert.equal(no.error, 'rate_limited');
  assert.ok(Math.abs(no.retryAt! - Date.now() - 24 * HOUR) < 60_000);
  for (let n = 1; n < 10; n += 1) assert.deepEqual(add(ann, person(pg, `ten_${n}`)), { state: 1 });
  assert.equal((add(ann, person(pg, 'eleventh')) as { error?: string }).error, 'rate_limited');
}

// ---------------------------------------------------------------- blocks

// A blocked sender sees what an ignored sender sees: from add, list and remove, from add after remove, in the
// order of the list, and in what is sent to them.
{
  const views = ['blocks', 'ignores'].map((how) => {
    const [me, other, before, after] = [person(pg, `${how}_me`), person(pg, `${how}_other`), person(pg, `${how}_x`), person(pg, `${how}_y`)];
    if (how === 'blocks') ok(plaza(pg, other, 'friends.block', { userId: me }));
    const short = (id: string) => (id === other ? 'other' : id === before ? 'before' : 'after');
    const seen: unknown[] = [add(me, before), add(me, other), add(me, after), add(me, other)];
    seen.push(list(me).map((one) => [short(one.userId), one.state, one.online, one.place]));
    seen.push(plaza(pg, me, 'friends.remove', { userId: other }), list(me).map((one) => short(one.userId)));
    const later = add(me, other) as { error?: string; retryAt?: number };
    seen.push([later.error, Math.round((later.retryAt! - Date.now()) / HOUR)], plaza(pg, me, 'friends.remove', { userId: other }));
    seen.push(sentTo(pg, me));
    // The other person knows nothing of a request that was blocked.
    assert.equal(list(other).filter((one) => one.state === 2).length, 0);
    return seen;
  });
  assert.deepEqual(views[0], views[1]);
}

// Two calls of the sender at the same moment. Between the hub's note of a request and Nakama's there is a gap, and
// what happens in it must not show whether the other person ignores the sender or blocks them.
{
  /** Runs `then` right after the hub has noted the next request, before Nakama hears of it. */
  const inTheGap = (then: () => void): void => {
    const nk = pg.mod.nk as unknown as { sqlQuery(sql: string, args?: unknown[]): unknown };
    const real = nk.sqlQuery;
    nk.sqlQuery = (sql, args) => {
      const rows = real(sql, args);
      if (!sql.includes('friend_ask_claim')) return rows;
      nk.sqlQuery = real;
      then();
      return rows;
    };
  };
  type Call = (rpc: string) => unknown;
  const stories: Record<string, (call: Call) => unknown[]> = {
    'asks twice': (call) => [call('add')],
    'looks at the list': (call) => [call('list')],
    'takes it back': (call) => [call('remove'), call('list')],
    'takes it back and asks again': (call) => [call('remove'), call('add')],
    'blocks them': (call) => [call('block'), call('add')],
    'blocks them for a moment': (call) => [call('block'), call('unblock'), call('list')],
  };
  for (const [story, during] of Object.entries(stories)) {
    const views = ['blocks', 'ignores'].map((how) => {
      const [me, other] = [person(pg, `${story}, ${how}, me`), person(pg, `${story}, ${how}, other`)];
      if (how === 'blocks') ok(plaza(pg, other, 'friends.block', { userId: me }));
      const call: Call = (rpc) => {
        if (rpc === 'list') return row(me, other)?.state ?? 'not in the list';
        const { retryAt, ...answer } = plaza(pg, me, `friends.${rpc}`, { userId: other }) as Refused & { retryAt?: number };
        return { ...answer, ...(retryAt ? { hours: Math.round((retryAt - Date.now()) / HOUR) } : {}) };
      };
      const seen: unknown[] = [];
      inTheGap(() => seen.push(...during(call)));
      const first = call('add');
      assert.ok(seen.length, 'nothing ran in the gap');
      seen.push(first, call('list'), call('add'));
      // A block of their own is lifted: nothing of the old request comes up.
      if (edges(me, other).includes('a3')) seen.push(call('unblock'), call('list'), call('add'));
      seen.push(call('remove'), call('list'), call('add'));
      return seen;
    });
    assert.deepEqual(views[0], views[1], story);
  }
}

// The sender blocks someone, and another tab asks the same person in the middle of it. Lifting the block brings no
// request up, whatever the other person did.
{
  const views = ['blocks', 'ignores'].map((how) => {
    const [me, other] = [person(pg, `middle ${how} me`), person(pg, `middle ${how} other`)];
    if (how === 'blocks') ok(plaza(pg, other, 'friends.block', { userId: me }));
    const nk = friendCalls(pg);
    const real = nk.friendsBlock;
    const seen: unknown[] = [];
    nk.friendsBlock = (...args) => {
      nk.friendsBlock = real;
      seen.push(add(me, other));
      real(...args);
    };
    ok(plaza(pg, me, 'friends.block', { userId: other }));
    seen.push(row(me, other)?.state, (add(me, other) as Refused).error);
    ok(plaza(pg, me, 'friends.unblock', { userId: other }));
    return [...seen, row(me, other), (add(me, other) as Refused).error];
  });
  assert.deepEqual(views, [[{ state: 1 }, 3, 'blocked_by_you', undefined, 'rate_limited'], [{ state: 1 }, 3, 'blocked_by_you', undefined, 'rate_limited']]);
}

// Taken back while Nakama gets it: the edge that came after the first look goes too.
{
  const [ann, ben] = [person(pg, 'look_ann'), person(pg, 'look_ben')];
  const nk = pg.mod.nk as unknown as { sqlExec(sql: string, args?: unknown[]): unknown; friendsAdd(...args: unknown[]): void };
  pg.run('SELECT game.friend_ask_claim($1::uuid, $2::uuid, false)', [ann, ben]);
  const real = nk.sqlExec;
  let came = false;
  nk.sqlExec = (sql, args) => {
    if (sql.startsWith('UPDATE game.friend_ask')) {
      nk.sqlExec = real;
      came = true;
      nk.friendsAdd(ann, 'look_ann', [ben], null, {});
      assert.deepEqual(edges(ann, ben), ['a1', 'b2']);
    }
    return real(sql, args);
  };
  ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  assert.ok(came);
  assert.deepEqual(edges(ann, ben), []);
  assert.equal(row(ann, ben), undefined);
}

// Taken back twice at the same moment: the second call runs between the first one's look and what it writes.
{
  const views = ['blocks', 'ignores'].map((how) => {
    const [me, other] = [person(pg, `twice back ${how} me`), person(pg, `twice back ${how} other`)];
    if (how === 'blocks') ok(plaza(pg, other, 'friends.block', { userId: me }));
    assert.deepEqual(add(me, other), { state: 1 });
    sentTo(pg, me);
    const nk = pg.mod.nk as unknown as { sqlQuery(sql: string, args?: unknown[]): unknown };
    const real = nk.sqlQuery;
    const back = () => plaza(pg, me, 'friends.remove', { userId: other });
    const seen: unknown[] = [];
    nk.sqlQuery = (sql, args) => {
      const rows = real(sql, args);
      if (!sql.startsWith('SELECT state FROM user_edge')) return rows;
      nk.sqlQuery = real;
      seen.push(back());
      return rows;
    };
    seen.push(back(), back(), row(me, other), sentTo(pg, me));
    return seen;
  });
  assert.deepEqual(views[0], views[1]);
  assert.deepEqual(views[0]!.slice(0, 4), [{ ok: true }, { ok: true }, { ok: true }, undefined]);
}

// Blocked in one tab while another tab lifts a block of the same person. Whichever wins, a request that is taken back
// in the next minute is only that.
{
  const [ann, ben] = [person(pg, 'both_ann'), person(pg, 'both_ben')];
  const nk = friendCalls(pg);
  const real = nk.friendsDelete;
  ok(plaza(pg, ann, 'friends.block', { userId: ben }));
  nk.friendsDelete = (...args) => {
    nk.friendsDelete = real;
    ok(plaza(pg, ann, 'friends.block', { userId: ben }));
    real(...args);
  };
  ok(plaza(pg, ann, 'friends.unblock', { userId: ben }));
  assert.deepEqual(edges(ann, ben), []);
  assert.deepEqual(add(ann, ben), { state: 1 });
  ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  assert.deepEqual(edges(ann, ben), []);
}

// Someone who is blocked hears what someone who was removed or declined hears.
for (const start of ['friends', 'a waiting request']) {
  const heard = ['block', 'remove'].map((how) => {
    const [me, other] = [person(pg, `${how}_${start.length}_a`), person(pg, `${how}_${start.length}_b`)];
    if (start === 'friends') makeFriends(pg, me, other);
    else ok(add(me, other));
    sentTo(pg, me);
    ok(plaza(pg, other, `friends.${how}`, { userId: me }));
    const heardOf = sentTo(pg, me).map(([code, subject]) => [code, subject.replace(`${how}_`, '')]);
    return [heardOf, list(me).length, (add(me, other) as { error?: string }).error];
  });
  assert.deepEqual(heard[0], heard[1], start);
}

// Removing never lifts a block, and blocking removes the blocker's own request too.
{
  const [ann, ben] = [person(pg, 'lift_ann'), person(pg, 'lift_ben')];
  add(ann, ben);
  ok(plaza(pg, ann, 'friends.block', { userId: ben }));
  assert.deepEqual(edges(ann, ben), ['a3']);
  assert.equal(plaza<{ error?: string }>(pg, ann, 'friends.remove', { userId: ben }).error, 'not_found');
  assert.deepEqual(edges(ann, ben), ['a3']);
  assert.equal((add(ann, ben) as { error?: string }).error, 'blocked_by_you');
  // Both block. One of them unblocks: the other block stays.
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  assert.deepEqual(edges(ann, ben), ['a3', 'b3']);
  ok(plaza(pg, ann, 'friends.unblock', { userId: ben }));
  assert.deepEqual(edges(ann, ben), ['b3']);
  assert.equal(plaza<{ error?: string }>(pg, ann, 'friends.unblock', { userId: ben }).error, 'not_found');
}

// A block that lands between the check and Nakama's call: the sender sees a waiting request all the same.
{
  const [ann, ben] = [person(pg, 'race_ann'), person(pg, 'race_ben')];
  const nk = friendCalls(pg);
  const real = nk.friendsAdd;
  nk.friendsAdd = (...args) => {
    nk.friendsBlock(ben, 'x', [ann]);
    real(...args);
  };
  assert.deepEqual(add(ann, ben), { state: 1 });
  nk.friendsAdd = real;
  pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '11 seconds' WHERE from_user = $1::uuid", [ann]);
  assert.equal(row(ann, ben)?.state, 1);
  assert.equal(row(ben, ann)?.state, 3);
}

// The player blocks someone in one tab while another tab's call about the same person is on its way. The
// other call read the state from before the block, and Nakama's own delete would lift it.
{
  const [ann, ben] = [person(pg, 'tabs_block_ann'), person(pg, 'tabs_block_ben')];
  makeFriends(pg, ann, ben);
  const nk = friendCalls(pg);
  const real = nk.friendsDelete;
  nk.friendsDelete = (...args) => {
    nk.friendsDelete = real;
    ok(plaza(pg, ann, 'friends.block', { userId: ben }));
    real(...args);
  };
  ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  assert.deepEqual(edges(ann, ben), ['a3']);
  // Lifted on purpose, it stays lifted.
  ok(plaza(pg, ann, 'friends.unblock', { userId: ben }));
  makeFriends(pg, ann, ben);
  ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  assert.deepEqual(edges(ann, ben), []);
}

// A request that arrives while the other person blocks the sender: to the sender it waits, like any other.
for (const [when, name] of [['sqlExec', 'soon'], ['friendsBlock', 'late']] as const) {
  const [ann, ben] = [person(pg, `cross_${name}_ann`), person(pg, `cross_${name}_ben`)];
  const nk = pg.mod.nk as unknown as Record<string, (...args: unknown[]) => unknown>;
  const real = nk[when]!;
  // The first write of the block itself, or Nakama's own part of it.
  nk[when] = (...args) => {
    nk[when] = real;
    assert.deepEqual(add(ann, ben), { state: 1 });
    return real(...args);
  };
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  assert.deepEqual(edges(ann, ben), ['b3']);
  // Also when it can no longer be on its way to Nakama.
  pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '11 seconds' WHERE from_user = $1::uuid", [ann]);
  assert.equal(row(ann, ben)?.state, 1);
  assert.deepEqual(add(ann, ben), { state: 1 });
  assert.equal(list(ben).filter((one) => one.state === 2).length, 0);
}

// The same, and the block begins between the two halves of the request: the hub has noted it, Nakama not yet.
{
  const [ann, ben] = [person(pg, 'split_ann'), person(pg, 'split_ben')];
  const nk = friendCalls(pg);
  const real = nk.friendsBlock;
  // An older request that was declined plays no part in it.
  assert.deepEqual(add(ann, ben), { state: 1 });
  ok(plaza(pg, ben, 'friends.remove', { userId: ann }));
  pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '25 hours' WHERE from_user = $1::uuid", [ann]);
  assert.match(String(pg.run('SELECT game.friend_ask_claim($1::uuid, $2::uuid, false)::text AS v', [ann, ben])[0]!.v), /"new"/);
  nk.friendsBlock = (...args) => {
    nk.friendsBlock = real;
    (pg.mod.nk as unknown as { friendsAdd(...args: unknown[]): void }).friendsAdd(ann, 'split_ann', [ben], null, {});
    assert.deepEqual(edges(ann, ben), ['a1', 'b2']);
    real(...args);
  };
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  assert.equal(row(ann, ben)?.state, 1);
  assert.deepEqual(add(ann, ben), { state: 1 });
}

// Answered so fast that the hub has not told the sender yet. Declined or blocked: the request is over, and nothing waits for ever.
for (const rpc of ['friends.remove', 'friends.block']) {
  const [ann, ben] = [person(pg, `fast_ann_${rpc.slice(8)}`), person(pg, `fast_ben_${rpc.slice(8)}`)];
  const nk = friendCalls(pg);
  const real = nk.friendsAdd;
  nk.friendsAdd = (...args) => {
    nk.friendsAdd = real;
    real(...args);
    ok(plaza(pg, ben, rpc, { userId: ann }));
  };
  assert.deepEqual(add(ann, ben), { state: 1 });
  assert.equal(row(ann, ben), undefined, rpc);
  assert.equal((add(ann, ben) as Refused).error, 'rate_limited', rpc);
}

// Taken back at the moment the other one accepts it. Accepting is no request, and does not become one that waits.
{
  const [ann, ben] = [person(pg, 'late_yes_ann'), person(pg, 'late_yes_ben')];
  const nk = friendCalls(pg);
  const real = nk.friendsAdd;
  assert.deepEqual(add(ben, ann), { state: 1 });
  nk.friendsAdd = (...args) => {
    nk.friendsAdd = real;
    real(...args);
    assert.deepEqual(edges(ann, ben), ['a0', 'b0']);
    ok(plaza(pg, ben, 'friends.remove', { userId: ann }));
  };
  assert.deepEqual(add(ann, ben), { state: 1 });
  assert.equal(row(ann, ben), undefined);
  assert.equal(row(ben, ann), undefined);
}

// Accepting, while the other person takes the request back, ends the friendship or blocks: before Nakama has the yes, or
// right after. Each time nothing waits, and the next request is a first one.
for (const when of ['before', 'after'] as const) {
  const views = ['friends.block', 'friends.remove'].map((rpc) => {
    const [ann, ben] = [person(pg, `yes ${when} ${rpc} ann`), person(pg, `yes ${when} ${rpc} ben`)];
    const nk = friendCalls(pg);
    const real = nk.friendsAdd;
    assert.deepEqual(add(ben, ann), { state: 1 });
    nk.friendsAdd = (...args) => {
      nk.friendsAdd = real;
      if (when === 'after') real(...args);
      ok(plaza(pg, ben, rpc, { userId: ann }));
      if (when === 'before') real(...args);
    };
    return [add(ann, ben), row(ann, ben)?.state, add(ann, ben), row(ann, ben)?.state];
  });
  assert.deepEqual(views, [[{ state: 1 }, undefined, { state: 1 }, 1], [{ state: 1 }, undefined, { state: 1 }, 1]], when);
}

// The same with an old request of their own that never reached Nakama, because the hub stopped: saying yes does not bring it up.
{
  const [ann, ben] = [person(pg, 'stopped_ann'), person(pg, 'stopped_ben')];
  pg.run('SELECT game.friend_ask_claim($1::uuid, $2::uuid, false)', [ann, ben]);
  pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '61 seconds' WHERE from_user = $1::uuid", [ann]);
  assert.deepEqual(add(ben, ann), { state: 1 });
  const nk = friendCalls(pg);
  const real = nk.friendsAdd;
  nk.friendsAdd = (...args) => {
    nk.friendsAdd = real;
    real(...args);
    nk.friendsBlock(ben, 'x', [ann]);
  };
  assert.deepEqual(add(ann, ben), { state: 1 });
  assert.equal(row(ann, ben), undefined);
}

// A request to someone who blocks waits. Then the block is lifted, they ask in turn, and that ends too: all of it is over.
for (const end of ['declined', 'taken back', 'blocked again'] as const) {
  const [ann, ben] = [person(pg, `turn_${end.replace(' ', '_')}_a`), person(pg, `turn_${end.replace(' ', '_')}_b`)];
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  assert.deepEqual(add(ann, ben), { state: 1 });
  ok(plaza(pg, ben, 'friends.unblock', { userId: ann }));
  assert.equal(row(ann, ben)?.state, 1);
  assert.deepEqual(add(ben, ann), { state: 0 });
  assert.equal(row(ann, ben)?.state, 0);
  if (end === 'declined') ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  else ok(plaza(pg, ben, end === 'taken back' ? 'friends.remove' : 'friends.block', { userId: ann }));
  assert.equal(row(ann, ben), undefined, end);
  assert.equal((add(ann, ben) as Refused).error, 'rate_limited', end);
}

// They asked while the other one blocked them, or were only ignored. Then the other one asks them. Both are friends at
// once in both cases, and hear the same: anything else would show that there was a block.
{
  /** Codes only: the text has the sender's name in it. */
  const heard = (who: string) => sentTo(pg, who).map(([code]) => code);
  const views = ['blocks', 'ignores'].map((how) => {
    const [me, other, third] = ['me', 'other', 'third'].map((one) => person(pg, `crossed ${how} ${one}`)) as [string, string, string];
    /** Which friend came last. */
    const newest = (who: string) => plaza<{ friends: { userId: string }[] }>(pg, who, 'friends.list', { state: 0 }).friends.map((one) => (one.userId === third ? 'third' : 'the other'));
    if (how === 'blocks') ok(plaza(pg, other, 'friends.block', { userId: me }));
    const seen: unknown[] = [add(me, other)];
    if (how === 'blocks') ok(plaza(pg, other, 'friends.unblock', { userId: me }));
    seen.push(row(me, other)?.state, heard(me));
    makeFriends(pg, third, me);
    makeFriends(pg, third, other);
    heard(me);
    assert.deepEqual(add(other, me), { state: 0 });
    seen.push(row(me, other)?.state, heard(me), edges(me, other));
    assert.deepEqual(pg.run('SELECT 1 AS found FROM game.friend_ask WHERE hidden AND from_user = $1::uuid', [me]), [], 'the clean-up would keep a hidden row for good');
    assert.deepEqual([newest(me), newest(other)], [['the other', 'third'], ['the other', 'third']], how);
    // And afterwards.
    ok(plaza(pg, other, 'friends.remove', { userId: me }));
    seen.push(row(me, other), heard(me), typeof (add(me, other) as { retryAt?: number }).retryAt);
    return seen;
  });
  assert.deepEqual(views[0], views[1]);
  assert.deepEqual(views[0]!.slice(3, 6), [0, [-3, 1104], ['a0', 'b0']]);
}

// The hub stops in the middle of two requests that meet: the hidden one has gone out, and the note about it is old. A
// "no" to it is a "no": to the sender it does not go on looking like one that waits.
{
  const [ann, ben] = [person(pg, 'stop_meet_ann'), person(pg, 'stop_meet_ben')];
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  assert.deepEqual(add(ann, ben), { state: 1 });
  ok(plaza(pg, ben, 'friends.unblock', { userId: ann }));
  const nk = pg.mod.nk as unknown as { friendsAdd(...args: unknown[]): void };
  const real = nk.friendsAdd;
  nk.friendsAdd = (...args) => {
    nk.friendsAdd = real;
    real(...args);
    throw new Error('the hub stops');
  };
  assert.equal((add(ben, ann) as { error?: string }).error, 'rpc_failed');
  assert.deepEqual(list(ben).map((one) => [one.userId, one.state]), [[ann, 2]]);
  ok(plaza(pg, ben, 'friends.remove', { userId: ann }));
  assert.deepEqual([list(ann), list(ben)], [[], []]);
  assert.equal((add(ann, ben) as { error?: string }).error, 'rate_limited');
}

// The same while something else happens: they take their request back, the other tab asks too, Nakama is away.
for (const during of ['taken back', 'asked twice', 'nakama is away', 'blocked back'] as const) {
  const name = during.replaceAll(' ', '_');
  const [ann, ben] = [person(pg, `meet_${name}_a`), person(pg, `meet_${name}_b`)];
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  assert.deepEqual(add(ann, ben), { state: 1 });
  ok(plaza(pg, ben, 'friends.unblock', { userId: ann }));
  const nk = friendCalls(pg);
  const real = nk.friendsAdd;
  nk.friendsAdd = (...args) => {
    nk.friendsAdd = real;
    if (during === 'taken back') ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
    if (during === 'asked twice') assert.deepEqual(add(ben, ann), { state: 0 });
    if (during === 'nakama is away') throw new Error(during);
    if (during === 'blocked back') ok(plaza(pg, ann, 'friends.block', { userId: ben }));
    real(...args);
  };
  const answer = add(ben, ann) as Refused;
  nk.friendsAdd = real;
  if (during === 'taken back') {
    // Ann wants nothing any more, so this is a request of Ben's like any other.
    assert.deepEqual([answer, edges(ann, ben)], [{ state: 1 }, ['a2', 'b1']]);
  } else if (during === 'blocked back') {
    assert.deepEqual([answer, edges(ann, ben), row(ben, ann)?.state], [{ state: 1 }, ['a3'], 1]);
  } else if (during === 'nakama is away') {
    assert.deepEqual([answer.error, edges(ann, ben), row(ann, ben)?.state], ['rpc_failed', [], 1]);
    assert.deepEqual(add(ben, ann), { state: 0 });
  } else assert.deepEqual([answer, edges(ann, ben)], [{ state: 0 }, ['a0', 'b0']]);
}

// A request that never went out: the hub stopped after noting it, and the sender saw an error. A block does not make it wait.
{
  const [ann, ben] = [person(pg, 'never_ann'), person(pg, 'never_ben')];
  pg.run('SELECT game.friend_ask_claim($1::uuid, $2::uuid, false)', [ann, ben]);
  pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '61 seconds' WHERE from_user = $1::uuid", [ann]);
  assert.equal(row(ann, ben), undefined);
  ok(plaza(pg, ben, 'friends.block', { userId: ann }));
  assert.equal(row(ann, ben), undefined);
  assert.equal((add(ann, ben) as Refused).error, 'rate_limited');
}

// What has ended before the block stays gone: the sender has seen it go, or took it back.
for (const how of ['declined', 'taken back', 'friends no more', 'blocked while it waited', 'taken back while blocked'] as const) {
  const [ann, ben] = [person(pg, `gone_${how.replace(/ /g, '_')}_a`), person(pg, `gone_${how.replace(/ /g, '_')}_b`)];
  const [block, unblock] = ['friends.block', 'friends.unblock'].map((rpc) => () => ok(plaza(pg, ben, rpc!, { userId: ann })));
  if (how === 'taken back while blocked') block!();
  assert.deepEqual(add(ann, ben), { state: 1 });
  if (how === 'friends no more') assert.deepEqual(add(ben, ann), { state: 0 });
  if (how === 'blocked while it waited') block!();
  else if (how === 'taken back' || how === 'taken back while blocked') ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  else ok(plaza(pg, ben, 'friends.remove', { userId: ann }));
  assert.equal(row(ann, ben), undefined, how);
  if (how === 'blocked while it waited' || how === 'taken back while blocked') unblock!();
  block!();
  assert.equal(row(ann, ben), undefined, `${how}, then a block`);
  // A day later a new request is a new one, and to someone who blocks it waits.
  pg.run("UPDATE game.friend_ask SET asked_at = asked_at - interval '25 hours' WHERE from_user = $1::uuid", [ann]);
  assert.deepEqual(add(ann, ben), { state: 1 });
  assert.equal(row(ann, ben)?.state, 1, `${how}, and asked again`);
}

// A block that Nakama did not take is no block, so a removal after it is only that.
{
  const [ann, ben] = [person(pg, 'half_ann'), person(pg, 'half_ben')];
  makeFriends(pg, ann, ben);
  const nk = friendCalls(pg);
  const real = nk.friendsDelete;
  nk.friendsDelete = () => { nk.friendsDelete = real; throw new Error('nakama is away'); };
  assert.equal((plaza(pg, ann, 'friends.block', { userId: ben }) as { error?: string }).error, 'rpc_failed');
  assert.deepEqual(edges(ann, ben), ['a0', 'b0']);
  ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  assert.deepEqual(edges(ann, ben), []);
}

// From a game's page: a stranger's request can go, a friend cannot, and nobody is unblocked.
{
  const [ann, ben, cat] = [person(pg, 'page_ann'), person(pg, 'page_ben'), person(pg, 'page_cat')];
  makeFriends(pg, ann, ben);
  add(cat, ann);
  const sid = openGameSession(pg, ann, 'nobu');
  const from = (rpc: string, userId: string) => page<{ error?: string }>(pg, ann, 'nobu', sid, rpc, { userId });
  assert.equal(from('friends.remove', ben).error, 'wrong_scope');
  assert.deepEqual(edges(ann, ben), ['a0', 'b0']);
  assert.deepEqual(from('friends.remove', cat), { ok: true });
  assert.deepEqual(from('friends.block', ben), { ok: true });
  assert.equal(from('friends.unblock', ben).error, 'wrong_scope');
}

// A block works from a game's page too, because it protects people. Five friends an hour, so that a broken page cannot
// empty the list. Strangers do not count, and the plaza has only the common limit.
{
  const ann = person(pg, 'broken_ann');
  const friends = Array.from({ length: 7 }, (_, n) => person(pg, `broken_friend_${n}`));
  for (const one of friends) makeFriends(pg, ann, one);
  const sid = openGameSession(pg, ann, 'nobu');
  const block = (userId: string) => page<Refused>(pg, ann, 'nobu', sid, 'friends.block', { userId }).error;
  assert.deepEqual(friends.map(block), [undefined, undefined, undefined, undefined, undefined, 'rate_limited', 'rate_limited']);
  assert.deepEqual(friends.map((one) => row(ann, one)!.state), [3, 3, 3, 3, 3, 0, 0]);
  assert.equal(block(person(pg, 'broken_stranger')), undefined);
  ok(plaza(pg, ann, 'friends.block', { userId: friends[5] }));
}

// What a broken game page uses up is its own. The player still blocks, unfriends, declines and reports in the plaza.
{
  const [ann, ben, cat] = [person(pg, 'own_ann'), person(pg, 'own_ben'), person(pg, 'own_cat')];
  makeFriends(pg, ann, ben);
  add(cat, ann);
  const sid = openGameSession(pg, ann, 'nobu');
  const nobody = '00000000-0000-4000-8000-00000000dead';
  for (const [rpc, times, body] of [
    ['friends.block', 31, { userId: nobody }],
    ['friends.remove', 301, { userId: nobody }],
    ['social.report', 11, { userId: ben, reason: 'spam' }],
  ] as const) {
    const answers = Array.from({ length: times }, () => page<Refused>(pg, ann, 'nobu', sid, rpc, body).error);
    assert.equal(answers.at(-1), 'rate_limited', rpc);
    assert.notEqual(answers[0], 'rate_limited', rpc);
  }
  ok(plaza(pg, ann, 'friends.remove', { userId: cat }));
  ok(plaza(pg, ann, 'friends.remove', { userId: ben }));
  ok(plaza(pg, ann, 'friends.block', { userId: ben }));
  ok(plaza(pg, ann, 'social.report', { userId: ben, reason: 'spam' }));
  ok(plaza(pg, ann, 'chat.report', { messageId: 'm1', channelId: 'Raum', userId: ben, reason: 'spam' }));
}

// Two people ask each other in the same moment, and Nakama gets both requests at once: it keeps the first one, and the
// second caller finds a request that waits for them. Both asked, so they are friends.
{
  const [ann, ben] = [person(pg, 'moment_ann'), person(pg, 'moment_ben')];
  const nk = friendCalls(pg);
  const real = nk.friendsAdd;
  let calls = 0;
  nk.friendsAdd = (from, name, to, ...rest) => {
    calls += 1;
    // Ann's request lands in the middle of Ben's, which then changes nothing.
    if (calls === 1) real(ann, 'moment_ann', [ben], ...rest);
    else real(from, name, to, ...rest);
  };
  assert.deepEqual(add(ben, ann), { state: 0 });
  nk.friendsAdd = real;
  assert.deepEqual([calls, edges(ann, ben)], [2, ['a0', 'b0']]);
}

// Saying no to many people is not held up by the limit for taking back and unfriending, nor the other way round.
{
  const ann = person(pg, 'many_ann');
  const crowd = pg.run("INSERT INTO users (id, username) SELECT gen_random_uuid(), 'many_' || n FROM generate_series(1, 121) n RETURNING id::text AS id").map((one) => one.id!);
  for (const one of crowd) friendCalls(pg).friendsAdd(one, 'many', [ann], null, {});
  const remove = (userId: string) => plaza<Refused>(pg, ann, 'friends.remove', { userId }).error;
  assert.equal(crowd.slice(0, 120).map(remove).indexOf('rate_limited'), -1);
  assert.equal(remove(crowd[120]!), 'rate_limited');
  const nobody = person(pg, 'many_nobody');
  assert.deepEqual([...new Set(Array.from({ length: 30 }, () => remove(nobody)))], [undefined]);
  assert.equal(remove(nobody), 'rate_limited');
}

// For a game's server code: friends and blocks are kept for a while, and never an answer from before a change.
{
  const [ann, ben] = [person(pg, 'kept_ann'), person(pg, 'kept_ben')];
  const lists = pg.mod.global.HubFriends as Record<'friendIds' | 'blockedIds', (nk: unknown, userId: string) => string[]>;
  const read = (which: 'friendIds' | 'blockedIds', who: string) => plain(lists[which](pg.mod.nk, who));
  const nk = pg.mod.nk as unknown as { sqlQuery(sql: string, args?: unknown[]): unknown };
  makeFriends(pg, ann, ben);
  assert.deepEqual([read('friendIds', ann), read('blockedIds', ben)], [[ben], []]);
  const before = pg.mod.nk.sqlCalls.length;
  assert.deepEqual([read('friendIds', ann), read('blockedIds', ben)], [[ben], []]);
  assert.equal(pg.mod.nk.sqlCalls.length, before, 'read once');
  // The block comes just after both lists were read, and before they are kept.
  cache.clear();
  for (const [which, who] of [['friendIds', ann], ['blockedIds', ben]] as const) {
    const real = nk.sqlQuery;
    nk.sqlQuery = (sql, args) => {
      const rows = real(sql, args);
      if (!/^SELECT destination_id::text AS id FROM user_edge/.test(sql)) return rows;
      nk.sqlQuery = real;
      ok(plaza(pg, ann, 'friends.block', { userId: ben }));
      return rows;
    };
    read(which, who);
    nk.sqlQuery = real;
    assert.deepEqual([read('friendIds', ann), read('blockedIds', ben), read('blockedIds', ann)], [[], [ann], [ben]], which);
    ok(plaza(pg, ann, 'friends.unblock', { userId: ben }));
    assert.deepEqual([read('blockedIds', ben), read('blockedIds', ann)], [[], []], which);
    makeFriends(pg, ann, ben);
    cache.clear();
  }
  // The block is there, and what comes after it fails.
  read('friendIds', ann);
  const real = nk.sqlQuery;
  nk.sqlQuery = (sql, args) => {
    if (sql.includes('game.party_block(')) throw new Error('the database is away');
    return real(sql, args);
  };
  assert.equal(plaza<Refused>(pg, ann, 'friends.block', { userId: ben }).error, 'rpc_failed');
  nk.sqlQuery = real;
  assert.deepEqual([read('friendIds', ann), read('blockedIds', ben)], [[], [ann]]);
}

// ---------------------------------------------------------------- reports

{
  const [ann, ben] = [person(pg, 'report_ann'), person(pg, 'report_ben')];
  const sid = openGameSession(pg, ann, 'nobu');
  const last = () => pg.run('SELECT target::text AS target, channel_id, message_id, text, reason FROM game.chat_report ORDER BY id DESC LIMIT 1')[0]!;
  ok(plaza(pg, ann, 'social.report', { userId: ben, reason: 'spam', text: 'x'.repeat(600), channelId: 'c'.repeat(200), messageId: 'm'.repeat(80), origin: 'game:forged:' }));
  assert.deepEqual(last(), { target: ben, channel_id: `plaza:${'c'.repeat(122)}`, message_id: 'm'.repeat(64), text: 'x'.repeat(512), reason: 'spam' });
  ok(page(pg, ann, 'nobu', sid, 'social.report', { userId: ben, reason: 'cheating', game: 'sproto-fighter' }));
  assert.equal(last().channel_id, 'game:nobu:');
  // PostgreSQL has no NUL character. A call that threw on it would put the text into the log.
  ok(plaza(pg, ann, 'social.report', { userId: ben, reason: 'spam', text: 'a\u0000b', channelId: 'c\u0000', messageId: '\u0000m' }));
  assert.deepEqual(last(), { target: ben, channel_id: 'plaza:c', message_id: 'm', text: 'ab', reason: 'spam' });
  // The texts arrive as they were, and none of them is an argument in clear: Nakama logs those when a query fails.
  const nk = pg.mod.nk;
  const said = { text: 'Grüße, "du" \\ 😀', channelId: 'Raum', messageId: 'nr-7' };
  nk.sqlCalls.length = 0;
  ok(plaza(pg, ann, 'social.report', { userId: ben, reason: 'spam', ...said }));
  assert.deepEqual(last(), { target: ben, channel_id: 'plaza:Raum', message_id: 'nr-7', text: said.text, reason: 'spam' });
  assert.throws(() => pg.mod.rtBefore('ChannelMessageSend', { userId: ann, vars: { scope: 'hub' } }, { channelMessageSend: { channelId: 'Raum', content: JSON.stringify({ text: 'you n1gg3r' }) } }), /chat_rejected/);
  assert.deepEqual(last(), { target: ann, channel_id: 'Raum', message_id: '', text: 'you n1gg3r', reason: 'auto' });
  const stored = nk.sqlCalls.filter((call) => call.sql.includes('INTO game.chat_report'));
  assert.equal(stored.length, 2);
  assert.doesNotMatch(JSON.stringify(stored.map((call) => call.args)), /Gr|Raum|nr-7|n1gg3r/);
}

// A setting is one word, not a list with one word in it.
{
  const ann = person(pg, 'prefs_ann');
  for (const presence of [['nobody'], { nobody: 1 }, null, 1, 'x']) assert.equal(plaza<{ error?: string }>(pg, ann, 'social.prefs', { set: { presence } }).error, 'bad_json', JSON.stringify(presence));
}

// ---------------------------------------------------------------- where players are

const age = (key: string, seconds: number): void => {
  const beat = JSON.parse(String(cache.get(key))) as { at: number };
  cache.set(key, JSON.stringify({ ...beat, at: beat.at - seconds * 1000 }));
};
{
  const [ann, ben] = [person(pg, 'where_ann'), person(pg, 'where_ben')];
  makeFriends(pg, ann, ben);
  const place = () => {
    newMinute(pg);
    const one = row(ann, ben)!;
    assert.equal(one.online, one.place!.where !== 'offline');
    return [one.place!.where, one.place!.game].filter(Boolean).join(' ');
  };
  assert.equal(place(), 'offline');

  // The plaza, for 150 seconds after the last beat.
  ok(plaza(pg, ben, 'social.beat', { shard: 'match.1' }));
  assert.equal(place(), 'plaza');
  age(`soc:h:${ben}`, 151);
  assert.equal(place(), 'offline');

  // A game hides a plaza tab that is still open, and the game is the session's.
  ok(plaza(pg, ben, 'social.beat'));
  const nobu = openGameSession(pg, ben, 'nobu');
  ok(page(pg, ben, 'nobu', nobu, 'social.beat', { game: 'sproto-fighter' }));
  assert.equal(place(), 'game nobu');

  // Hidden from friends, too.
  ok(plaza(pg, ben, 'social.prefs', { set: { presence: 'nobody' } }));
  assert.equal(place(), 'offline');
  ok(plaza(pg, ben, 'social.prefs', { set: { presence: 'everyone' } }));
  assert.equal(place(), 'game nobu');

  // The next game. The first page closes its session late: that must not clear the new game's entry.
  const fighter = openGameSession(pg, ben, 'sproto-fighter');
  ok(page(pg, ben, 'sproto-fighter', fighter, 'social.beat'));
  page(pg, ben, 'nobu', nobu, 'session.close');
  assert.equal(place(), 'game sproto-fighter');
  // The old page is told that it is over, and its beat does not count.
  assert.equal(page<{ error?: string }>(pg, ben, 'nobu', nobu, 'social.beat').error, 'session_closed');
  assert.equal(place(), 'game sproto-fighter');
  ok(page(pg, ben, 'sproto-fighter', fighter, 'session.close'));
  assert.equal(place(), 'plaza', 'the tab in the plaza is still there');

  // A game from before the heartbeat: a socket, and a session whose ticket was used.
  age(`soc:h:${ben}`, 151);
  const old = openGameSession(pg, ben, 'nobu');
  assert.equal(place(), 'offline', 'a session alone is no proof');
  pg.mod.nk.connect(ben, '99999999-9999-4999-8999-999999999999');
  assert.equal(place(), 'game nobu');
  pg.run('UPDATE game.game_session SET ticket_redeemed_at = NULL WHERE session_id = $1::uuid', [old]);
  assert.equal(place(), 'offline');
  pg.mod.nk.streams.clear();

  // A block ends it for both.
  ok(plaza(pg, ben, 'social.beat'));
  ok(plaza(pg, ann, 'friends.block', { userId: ben }));
  newMinute(pg);
  assert.equal(row(ann, ben)?.place, undefined);
  assert.equal(row(ben, ann), undefined);
}

// An 18+ game has no name for someone who has not said they are 18.
{
  const [ann, ben] = [person(pg, 'adult_ann'), person(pg, 'adult_ben')];
  makeFriends(pg, ann, ben);
  const mature = (pg.mod.global.GameRegistry as { liveIds(): string[]; get(id: string): { mature: boolean } });
  const game = mature.liveIds().find((id) => mature.get(id).mature)!;
  ok(page(pg, ben, game, openGameSession(pg, ben, game), 'social.beat'));
  assert.deepEqual(row(ann, ben)!.place, { where: 'game', joinable: false });
  pg.run('INSERT INTO game.account_identity (user_id, mature_ok_at) VALUES ($1::uuid, now())', [ann]);
  assert.deepEqual(row(ann, ben)!.place, { where: 'game', game, joinable: false });
}

// Signed out everywhere, or a new password: offline at once, and nothing of the old page is left.
for (const how of ['sign-out', 'reset'] as const) {
  const [ann, ben] = [person(pg, `${how}_ann`), person(pg, `${how}_ben`)];
  makeFriends(pg, ann, ben);
  ok(plaza(pg, ben, 'social.beat'));
  const sid = openGameSession(pg, ben, 'nobu');
  ok(page(pg, ben, 'nobu', sid, 'social.beat'));
  assert.equal(row(ann, ben)!.place!.where, 'game');
  if (how === 'sign-out') {
    ok(plaza(pg, ben, 'account.sign_out'));
  } else {
    // The link the mail worker would have sent.
    const token = 'ab'.repeat(32);
    pg.run("UPDATE users SET email = 'ben@example.test' WHERE id = $1::uuid", [ben]);
    pg.run(`INSERT INTO game.account_mail (id, kind, user_id, email, state, token_hash, token_expires_at)
      VALUES (gen_random_uuid(), 'password_reset', $1::uuid, 'ben@example.test', 'sent', decode($2, 'hex'), now() + interval '10 minutes')`,
    [ben, createHash('sha256').update(`test-pepper:reset:${token}`).digest('hex')]);
    ok(plaza(pg, person(pg, 'reset_visitor'), 'account.reset_confirm', { token, password: 'a brand new password' }));
  }
  assert.equal(row(ann, ben)!.place!.where, 'offline', how);
  assert.deepEqual([...cache.keys()].filter((key) => key.includes(ben) && /^soc:[hgb]:/.test(key)), [], how);
  // The game page that is still open brings nothing back.
  assert.equal(page<{ error?: string }>(pg, ben, 'nobu', sid, 'social.beat').error, 'session_closed', how);
  assert.equal(row(ann, ben)!.place!.where, 'offline', how);
}

type Refused = { error?: string };
const login = (userId: string, auth_at: number) => ({ userId, vars: { scope: 'hub', auth_at: String(auth_at) } });
const now = Math.floor(Date.now() / 1000);

// Another tab with the login that signed out brings nothing back. A login on another device goes on.
{
  const [ann, ben] = [person(pg, 'tabs_ann'), person(pg, 'tabs_ben')];
  makeFriends(pg, ann, ben);
  const [here, phone] = [login(ben, now - 500), login(ben, now - 900)];
  const beat = (ctx: object) => { newMinute(pg); return pg.mod.call<Refused>('social.beat', ctx, {}).error; };
  assert.equal(beat(here), undefined);
  ok(pg.mod.call('account.sign_out', here, {}));
  assert.equal(beat(here), 'unauthorized');
  assert.equal(pg.mod.call<Refused>('friends.list', here, {}).error, 'unauthorized');
  assert.equal(row(ann, ben)!.place!.where, 'offline');
  assert.equal(beat(phone), undefined);
  assert.equal(row(ann, ben)!.place!.where, 'plaza');
  assert.equal(beat(login(ben, now)), undefined, 'a new log-in');
  // The hub starts again and its memory is empty.
  cache.clear();
  assert.equal(beat(here), 'unauthorized', 'after a restart');
  assert.equal(row(ann, ben)!.place!.where, 'offline');
  assert.equal(beat(phone), undefined);
}

// Signing out matters more than the note about it and the hourly clean-up. Neither can fail it, and it is not left half done.
for (const [what, breaks] of [
  ['the note', /social_signed_out/],
  ['the clean-up', /^UPDATE game\.maint_sweep SET ran_at = now\(\) WHERE name = 'social'/],
  ['the memory of the clean-up', /^soc:sweep$/],
] as const) {
  const name = what.replaceAll(' ', '_');
  const [ann, ben] = [person(pg, `firm_${name}_a`), person(pg, `firm_${name}_b`)];
  makeFriends(pg, ann, ben);
  const here = login(ben, now - 500);
  const sid = openGameSession(pg, ben, 'nobu');
  ok(page(pg, ben, 'nobu', sid, 'social.beat'));
  cache.delete('soc:sweep');
  const nk = pg.mod.nk as unknown as Record<'sqlExec' | 'sqlQuery' | 'localcacheGet', (first: string, ...more: unknown[]) => unknown>;
  const real = { ...nk };
  let broken = 0;
  for (const call of ['sqlExec', 'sqlQuery', 'localcacheGet'] as const) {
    nk[call] = (first, ...more) => {
      if (!breaks.test(first)) return real[call].call(pg.mod.nk, first, ...more);
      broken += 1;
      throw new Error('the database is away');
    };
  }
  const answer = pg.mod.call<Refused>('account.sign_out', here, {});
  Object.assign(nk, real);
  assert.deepEqual([broken, answer.error], [1, undefined], what);
  assert.equal(pg.run("SELECT 1 AS x FROM game.game_session WHERE user_id = $1::uuid AND state = 'open'", [ben]).length, 0, what);
  assert.equal(row(ann, ben)!.place!.where, 'offline', what);
}

// The hub or its database fails in the middle of a sign-out. The page has forgotten the account and does not ask again.
{
  const [ann, ben] = [person(pg, 'stop_ann'), person(pg, 'stop_ben')];
  makeFriends(pg, ann, ben);
  const here = login(ben, now - 500);
  const nk = pg.mod.nk as unknown as { sqlExec(sql: string, args: unknown[]): unknown };
  const real = nk.sqlExec;
  ok(pg.mod.call('social.beat', here, {}));
  assert.equal(row(ann, ben)!.place!.where, 'plaza');
  let done = '';
  nk.sqlExec = (sql, args) => {
    if (done) throw new Error('the hub stopped');
    if (/account_sign_out|social_signed_out/.test(sql)) done = sql;
    return real(sql, args);
  };
  assert.throws(() => assert.equal(pg.mod.call<Refused>('account.sign_out', here, {}).error, undefined));
  nk.sqlExec = real;
  cache.clear();
  newMinute(pg);
  assert.equal(pg.mod.call<Refused>('social.beat', here, {}).error, 'unauthorized');
  assert.equal(row(ann, ben)!.place!.where, 'offline');
}

// After a password reset no older login does anything here, also when the reset could not finish.
{
  const [ann, ben] = [person(pg, 'cut_ann'), person(pg, 'cut_ben')];
  makeFriends(pg, ann, ben);
  const old = login(ben, now - 500);
  ok(pg.mod.call('social.beat', old, {}));
  assert.equal(row(ann, ben)!.place!.where, 'plaza');
  const token = 'cd'.repeat(32);
  pg.run("UPDATE users SET email = 'cut@example.test' WHERE id = $1::uuid", [ben]);
  pg.run(`INSERT INTO game.account_mail (id, kind, user_id, email, state, token_hash, token_expires_at)
    VALUES (gen_random_uuid(), 'password_reset', $1::uuid, 'cut@example.test', 'sent', decode($2, 'hex'), now() + interval '10 minutes')`,
  [ben, createHash('sha256').update(`test-pepper:reset:${token}`).digest('hex')]);
  const nk = pg.mod.nk as unknown as { linkEmail: unknown };
  const real = nk.linkEmail;
  nk.linkEmail = () => { throw new Error('nakama is away'); };
  assert.equal(plaza<Refused>(pg, person(pg, 'cut_visitor'), 'account.reset_confirm', { token, password: 'a brand new password' }).error, 'reset_failed');
  nk.linkEmail = real;
  assert.equal(row(ann, ben)!.place!.where, 'offline');
  for (const [rpc, body] of [['social.beat', {}], ['friends.list', {}], ['friends.remove', { userId: ann }], ['party.get', {}]] as const) assert.equal(pg.mod.call<Refused>(rpc, old, body).error, 'unauthorized', rpc);
  assert.equal(row(ann, ben)!.place!.where, 'offline');
}

// A beat that has passed the checks when the player signs out: it leaves nothing behind.
for (const where of ['plaza', 'game'] as const) {
  const [ann, ben] = [person(pg, `late_${where}_ann`), person(pg, `late_${where}_ben`)];
  makeFriends(pg, ann, ben);
  const sid = where === 'game' ? openGameSession(pg, ben, 'nobu') : '';
  const nk = pg.mod.nk as unknown as { localcachePut(...args: unknown[]): void };
  const real = nk.localcachePut;
  nk.localcachePut = (...args) => {
    if (!/^soc:[hg]:/.test(String(args[0]))) return real(...args);
    nk.localcachePut = real;
    ok(plaza(pg, ben, 'account.sign_out'));
    real(...args);
  };
  if (where === 'game') page(pg, ben, 'nobu', sid, 'social.beat');
  else plaza(pg, ben, 'social.beat');
  nk.localcachePut = real;
  assert.equal(row(ann, ben)!.place!.where, 'offline', where);
  assert.deepEqual([...cache.keys()].filter((key) => key.includes(ben) && /^soc:[hgb]:/.test(key)), [], where);
}

// The late session.close of a page that is over, while the next game's beat is on its way: the game stays.
{
  const [ann, ben] = [person(pg, 'gap_ann'), person(pg, 'gap_ben')];
  makeFriends(pg, ann, ben);
  const old = openGameSession(pg, ben, 'nobu');
  const sid = openGameSession(pg, ben, 'sproto-fighter');
  const nk = pg.mod.nk as unknown as { localcachePut(...args: unknown[]): void };
  const real = nk.localcachePut;
  nk.localcachePut = (...args) => {
    if (!String(args[0]).startsWith('soc:g:')) return real(...args);
    nk.localcachePut = real;
    ok(page(pg, ben, 'nobu', old, 'session.close'));
    real(...args);
  };
  ok(page(pg, ben, 'sproto-fighter', sid, 'social.beat'));
  assert.equal(nk.localcachePut, real);
  assert.deepEqual(row(ann, ben)!.place, { where: 'game', game: 'sproto-fighter', joinable: false });
}

// A beat of someone without a party asks one thing: is the login still good. What changes the counts is told.
{
  const [ann, ben] = [person(pg, 'beat_ann'), person(pg, 'beat_ben')];
  const beat = () => { newMinute(pg); return ok<{ requests: number; invites: number; rev: number }>(plaza(pg, ann, 'social.beat')); };
  assert.equal(beat().requests, 0);
  const sql = pg.mod.nk.sqlQuery as (...args: unknown[]) => unknown;
  let asked: string[] = [];
  (pg.mod.nk as unknown as { sqlQuery: unknown }).sqlQuery = (...args: unknown[]) => { asked.push(String(args[0])); return sql(...args); };
  // Beats are 45 seconds apart, and the answer about the login is kept for 10.
  for (const key of [...cache.keys()]) if (key.startsWith(`soc:login:${ann}`)) cache.delete(key);
  beat();
  (pg.mod.nk as unknown as { sqlQuery: unknown }).sqlQuery = sql;
  asked = asked.filter((one) => !/server_flags/.test(one));
  assert.equal(asked.length, 1, asked.join('\n'));
  assert.match(asked[0]!, /game\.login_ok/);
  add(ben, ann);
  assert.equal(beat().requests, 1);
  // A request that comes while a beat is counting: the old number is not kept.
  const cat = person(pg, 'beat_cat');
  cache.delete(`soc:c:${ann}`);
  (pg.mod.nk as unknown as { sqlQuery: unknown }).sqlQuery = (...args: unknown[]) => {
    const answer = sql(...args);
    if (!String(args[0]).includes("'requests'")) return answer;
    (pg.mod.nk as unknown as { sqlQuery: unknown }).sqlQuery = sql;
    add(cat, ann);
    return answer;
  };
  beat();
  assert.equal(beat().requests, 2);
  // An account that is gone cannot tell anybody that its request went with it.
  pg.run('DELETE FROM user_edge WHERE $1::uuid IN (source_id, destination_id)', [cat]);
  assert.equal(beat().requests, 1);
}

// Once an hour a beat removes what nobody needs any more. Never more often, and nothing younger.
{
  const [ann, ben, cat] = [person(pg, 'clean_ann'), person(pg, 'clean_ben'), person(pg, 'clean_cat')];
  const beat = () => { newMinute(pg); cache.delete('soc:sweep'); ok(plaza(pg, ann, 'social.beat')); };
  const lost = () => pg.run('INSERT INTO game.party (party_id, leader_id) VALUES (gen_random_uuid(), $1::uuid)', [cat]);
  const rows = () => pg.run(`SELECT 'ask ' || CASE WHEN hidden THEN 'hidden' ELSE 'plain' END || ' ' || (now()::date - asked_at::date) AS v FROM game.friend_ask WHERE from_user = $1::uuid
    UNION ALL SELECT 'invite ' || (now()::date - asked_at::date) FROM game.party_ask WHERE from_user = $1::uuid
    UNION ALL SELECT 'login ' || login_at FROM game.social_signed_out WHERE user_id = $1::uuid
    UNION ALL SELECT 'notice ' || code || ' ' || (now()::date - create_time::date) FROM notification WHERE sender_id = $1::uuid
    UNION ALL SELECT 'party' FROM game.party WHERE leader_id = $1::uuid ORDER BY v`, [cat]).map((one) => one.v);
  pg.run(`INSERT INTO game.friend_ask (from_user, to_user, asked_at, hidden) VALUES ($1::uuid, $2::uuid, now() - interval '2 days', true), ($1::uuid, $3::uuid, now() - interval '2 days', false),
      ($1::uuid, $1::uuid, now(), false);
    INSERT INTO game.party_ask (from_user, to_user, asked_at) VALUES ($1::uuid, $2::uuid, now() - interval '2 days'), ($1::uuid, $2::uuid, now());
    INSERT INTO game.social_signed_out (user_id, login_at, signed_out_at) VALUES ($1::uuid, 1, now() - interval '91 days'), ($1::uuid, 2, now() - interval '89 days')`, [cat, ann, ben]);
  // Nakama's own notices, with the sender's name. Those of others are not ours to delete.
  pg.run(`INSERT INTO notification (id, user_id, subject, code, sender_id, create_time) SELECT gen_random_uuid(), $2::uuid, 'clean_cat', c.code, $1::uuid, now() - d.days * interval '1 day'
    FROM (VALUES (-2), (-3), (-9), (-1), (7)) c (code), (VALUES (0), (2)) d (days)`, [cat, ann]);
  lost();
  const all = rows();
  assert.equal(all.length, 18);
  pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '59 minutes' WHERE name = 'social'");
  beat();
  assert.deepEqual(rows(), all, 'not yet');
  pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '61 minutes' WHERE name = 'social'");
  beat();
  const kept = ['ask hidden 2', 'ask plain 0', 'invite 0', 'login 2', 'notice -1 0', 'notice -1 2', 'notice -2 0', 'notice -3 0', 'notice 7 0', 'notice 7 2', 'notice -9 0'];
  assert.deepEqual(rows().sort(), [...kept].sort());
  lost();
  beat();
  assert.deepEqual(rows().sort(), [...kept, 'party'].sort());
  pg.run('DELETE FROM game.party WHERE leader_id = $1::uuid', [cat]);

  // With the switches off there is no beat, but signing out still stores a row. So that cleans up as well.
  pg.run("UPDATE game.server_flags SET state = 'off' WHERE key IN ('social_friends', 'social_party'); UPDATE game.maint_sweep SET ran_at = now() - interval '61 minutes' WHERE name = 'social'");
  pg.run("INSERT INTO game.social_signed_out (user_id, login_at, signed_out_at) VALUES ($1::uuid, 3, now() - interval '91 days')", [cat]);
  cache.clear();
  newMinute(pg);
  assert.equal(plaza<Refused>(pg, ann, 'social.beat').error, 'unsupported');
  ok(plaza(pg, ann, 'account.sign_out'));
  assert.deepEqual(rows().sort(), [...kept].sort());
  pg.run("UPDATE game.server_flags SET state = 'on' WHERE key IN ('social_friends', 'social_party')");
  cache.clear();
}

pg.audit();
console.log('friends and status on Postgres ok');
