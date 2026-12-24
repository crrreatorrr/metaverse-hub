// Who was in place in the mixed load test (scripts/load/places.ts), and who was not.
import assert from 'node:assert/strict';
import { inPlace, longestAway, stayedAway, type Placed, type Stay } from '../../../scripts/load/places';

const S = 1000;
const stays = (...rows: [number, number][]): Stay[] => rows.map(([from, to]) => ({ from: from * S, to: to * S }));

assert.equal(longestAway([], 0, 100), 100);
assert.equal(longestAway(stays([0, Infinity]), 10 * S, 90 * S), 0);
assert.equal(longestAway(stays([0, 20], [25, 60], [70, 80]), 10 * S, 100 * S), 20 * S);
assert.equal(longestAway(stays([0, 5], [95, 99]), 10 * S, 90 * S), 80 * S, 'stays outside the time do not count');

// Two hours. A solo player is away for a few seconds between trips, a coop team for some 20.
const HOLD = [300 * S, 7500 * S] as const;
const trips = stays(...Array.from({ length: 200 }, (_, i): [number, number] => [300 + i * 36, 300 + i * 36 + 28]));
assert.equal(stayedAway(trips, ...HOLD), false);
assert.equal(stayedAway(stays([10, Infinity]), ...HOLD), false);
assert.equal(stayedAway([], ...HOLD), true);
assert.equal(stayedAway(stays([10, 4000], [4059, Infinity]), ...HOLD), false);
assert.equal(stayedAway(stays([10, 4000], [4061, Infinity]), ...HOLD), true, 'away for over a minute');
assert.equal(stayedAway(stays([10, 7000]), ...HOLD), true, 'gone, and never back');

// A short hold: a minute away would be all of it.
assert.equal(stayedAway(stays([0, 5], [30, 60]), 0, 60 * S), false);
assert.equal(stayedAway(stays([0, 5], [36, 60]), 0, 60 * S), true);
assert.equal(stayedAway(stays([8, 9]), 0, 10 * S), false);
assert.equal(stayedAway(stays([20, 30]), 0, 10 * S), true, 'a very short one: only who was never there');

// Counted per part, so a small part cannot hide behind a big one.
const crowd: Placed[] = [
  ...Array.from({ length: 5 }, (): Placed => ({ part: 'plaza', stays: stays([1, Infinity]) })),
  ...Array.from({ length: 19 }, (): Placed => ({ part: 'pb', stays: [] })),
  { part: 'pb', stays: stays([50, Infinity]) },
];
assert.deepEqual(inPlace(crowd, 300 * S, 900 * S, false), { count: 6, missing: "19 of 20 in The People's Bitcoin" });
assert.deepEqual(inPlace(crowd.slice(0, 5), 300 * S, 900 * S, false), { count: 5, missing: '' });
// While they join: everybody who got in, even at the last moment.
assert.equal(inPlace(crowd, 0, 51 * S, true).count, 6);
assert.equal(inPlace(crowd, 0, 49 * S, true).count, 5);
console.log('load places ok');
