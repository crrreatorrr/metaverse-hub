// When a friend who is not shown online is the hub's fault (scripts/load/friend-watch.ts), and when it is not.
import assert from 'node:assert/strict';
import { FriendWatch } from '../../../scripts/load/friend-watch';

let now = 0;
let watch = new FriendWatch(() => now);
/** `ann` reads her list, which shows `bob` in this way. */
const read = (state: number | null, online = false): string[] => watch.listed('ann', state === null ? [] : [{ userId: 'bob', state, online }], now - 10);
const OFFLINE = ['a friend who is there is shown offline'];
const later = (ms: number): void => {
  now += ms;
  for (const who of ['ann', 'bob']) watch.beat(who);
};

watch.plan('bob', 'ann');
watch.plan('ann', 'bob');
assert.deepEqual(watch.counts, { planned: 1, made: 0, shown: 0, open: 1 }, 'one pair, whoever asks');
assert.deepEqual([watch.expects('ann'), watch.expects('bob'), watch.expects('eve')], [true, true, false]);

// Bob's page has not told the hub yet that he is there.
now = 1000;
assert.deepEqual([read(0), read(0)], [[], []]);
assert.deepEqual(watch.counts, { planned: 1, made: 1, shown: 0, open: 0 });
// Now it has. Once can be an answer that was already on its way; twice in a row is an error, and only one.
later(0);
later(1000);
assert.deepEqual([read(0), read(0), read(0)], [[], OFFLINE, []]);
// Shown at last. If he is gone again after that, it is a new error.
later(1000);
assert.deepEqual([read(0, true), read(0), read(0)], [[], [], OFFLINE]);
assert.deepEqual(watch.counts, { planned: 1, made: 1, shown: 1, open: 0 });
// Between two times that he is shown, a single miss is none.
assert.deepEqual([read(0, true), read(0), read(0, true), read(0)], [[], [], [], []]);

// Nothing is expected of a page that is closed, or that the hub has not heard of for two minutes.
watch.gone('bob');
assert.deepEqual([read(0), read(0), read(0)], [[], [], []]);
watch.beat('bob');
now += 130_000;
assert.deepEqual([read(0), read(0), read(0)], [[], [], []]);
// Back after a long silence: a list that was asked for before that says nothing.
watch.beat('bob');
assert.deepEqual([read(0), read(0), read(0)], [[], [], []]);

// Two who are both there and do not become friends.
now = 0;
watch = new FriendWatch(() => now);
watch.plan('ann', 'bob');
later(0);
for (let i = 0; i < 5; i += 1) {
  later(30_000);
  assert.deepEqual(read(2), [], `after ${now} ms there is still time`);
}
assert.equal(watch.counts.open, 1, 'nobody can say yet whether they become friends');
later(30_000);
assert.deepEqual([read(2), read(null)], [['not friends after 150 s'], []]);
assert.deepEqual(watch.counts, { planned: 1, made: 0, shown: 0, open: 0 });
// Another bot is not in these lists on purpose.
assert.deepEqual(watch.listed('eve', [], now), []);
console.log('load friend watch ok');
