// The mixed load test's measuring (scripts/load/meter.ts): the stop rule and the pass rule.
import assert from 'node:assert/strict';
import { errorShare, Meter, misses, verdict, type Ran } from '../../../scripts/load/meter';

let now = 0;
const meter = new Meter(() => now);

// Outside a phase nothing counts: the sign-ins before the start and the wallet reads after the end.
meter.answer('sign-in', 9999);
meter.error('sign-in', 'late');
meter.lost('plaza', 'late');
assert.deepEqual(meter.kinds(), []);
assert.equal(meter.stopReason(), null);

meter.phase = 'target';
for (let i = 1; i <= 100; i += 1) meter.answer('save.put', i);
meter.answer('sign-in', 40);
const saves = meter.kinds()[0]!;
assert.deepEqual([saves.kind, saves.answers, saves.errors, saves.p50, saves.p95, saves.p99], ['save.put', 100, 0, 51, 96, 100]);

// Four errors in a quiet minute are far over 1%, but too few to say anything. The fifth stops the test.
for (let i = 0; i < 4; i += 1) meter.error('save.put', 'timeout');
assert.equal(meter.stopReason(), null);
meter.lost('pb', 'connection closed (1006)');
assert.match(meter.stopReason()!, /errors over 1%: 5 of 106 in the last minute/);

// The rule looks at the last minute only.
now = 61_000;
assert.equal(meter.stopReason(), null);
// Exactly 1% is not over 1%.
for (let i = 0; i < 495; i += 1) meter.answer('save.put', 10);
for (let i = 0; i < 5; i += 1) meter.error('save.put', 'timeout');
assert.equal(meter.stopReason(), null);
meter.error('save.put', 'timeout');
assert.match(meter.stopReason()!, /6 of 501/);

// Phases are kept apart; a lost connection counts as an error.
meter.phase = 'step 1';
for (let i = 0; i < 1000; i += 1) meter.answer('save.get', 20);
assert.equal(meter.phaseRow('step 1').errors, 0);
assert.deepEqual(misses(meter.phaseRow('step 1')), []);
meter.lost('plaza', 'kicked');
assert.ok(Math.abs(errorShare(meter.phaseRow('step 1')) - 1 / 1001) < 1e-9);
assert.deepEqual(misses(meter.phaseRow('step 1')), [], '0.0999% is under 0.1%');
meter.error('save.get', 'timeout');
assert.match(misses(meter.phaseRow('step 1')).join(), /0\.20% errors, the limit is 0\.1%/);
assert.equal(meter.phaseRow('target').lost, 1);

// 95% under 0.25 s.
meter.phase = 'step 2';
for (let i = 0; i < 100; i += 1) meter.answer('save.get', i < 94 ? 20 : 250);
assert.match(misses(meter.phaseRow('step 2')).join(), /95% of answers took up to 250 ms/);

// The verdict on a number of players: joining and holding together.
meter.phase = 'step 1, joining';
meter.answer('sign-in', 20);
const none = meter.phaseRow('never ran');
const good = meter.phaseRow('step 1, joining');
const ran = (name: string, row: typeof none, whole = true): Ran => ({ name, joining: name.endsWith('joining'), whole, row });
assert.deepEqual(verdict([ran('step 1, joining', good), ran('step 1', none)]), [], 'nobody had to ask anything after joining');
assert.deepEqual(verdict([ran('step 1, joining', none), ran('step 1', none)]), ['no answers were measured']);
assert.deepEqual(verdict([ran('step 1, joining', good), ran('step 1', none, false)]), ['step 1: it was cut short']);
assert.deepEqual(verdict([ran('step 1, joining', good)]), ['this number of players was not held']);
assert.match(verdict([ran('step 2, joining', meter.phaseRow('step 2')), ran('step 2', good)]).join(), /^step 2, joining: 95% of answers took up to 250 ms/);
console.log('load meter ok');
