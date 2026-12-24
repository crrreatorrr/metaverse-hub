// The mixed load test's measuring (scripts/load/meter.ts): the stop rule and the pass rule.
import assert from 'node:assert/strict';
import { errorShare, FRIENDS, Meter, misses, ownFault, TRIP, verdict, type Ran } from '../../../scripts/load/meter';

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
const ran = (name: string, row: typeof none, whole = true, count = 25, missing = ''): Ran => ({ name, joining: name.endsWith('joining'), whole, row, players: 25, inPlace: { count, missing } });
assert.deepEqual(verdict([ran('step 1, joining', good), ran('step 1', none)]), [], 'nobody had to ask anything after joining');
assert.deepEqual(verdict([ran('step 1, joining', none), ran('step 1', none)]), ['no answers were measured']);
assert.deepEqual(verdict([ran('step 1, joining', good), ran('step 1', none, false)]), ['step 1: it was cut short']);
assert.deepEqual(verdict([ran('step 1, joining', good)]), ['this number of players was not held']);
assert.match(verdict([ran('step 2, joining', meter.phaseRow('step 2')), ran('step 2', good)]).join(), /^step 2, joining: 95% of answers took up to 250 ms/);
// Players who never got in: quick answers and no errors do not make up for them. While they join, they may still come.
assert.deepEqual(verdict([ran('step 1, joining', good, true, 5), ran('step 1', good, true, 5, "20 of 20 in The People's Bitcoin")]), [
  "step 1: only 5 of 25 players were in place (missing: 20 of 20 in The People's Bitcoin)",
]);

// Inside running matches: times are kept per phase, so matches that fall behind as players join show it.
meter.phase = 'hold';
for (let i = 0; i < 4800; i += 1) meter.world('pb ping', 120);
meter.phase = 'last step';
for (let i = 0; i < 200; i += 1) meter.world('pb ping', 4000);
assert.deepEqual(meter.worlds('hold').map((r) => [r.kind, r.answers, r.errors, r.p50, r.p95]), [['pb ping', 4800, 0, 120, 120]]);
assert.deepEqual(meter.worlds('last step').map((r) => [r.kind, r.answers, r.errors, r.p50, r.p95]), [['pb ping', 200, 0, 4000, 4000]]);
assert.deepEqual(meter.worlds('never ran'), []);
assert.deepEqual(misses(meter.phaseRow('last step')), [], 'they wait for the next turn, so a time alone is no miss');
// A match that says nothing is one.
meter.silent('pb ping', 'no answer within 5 s');
assert.deepEqual(misses(meter.phaseRow('last step')), ['running matches were silent, 1 of 201 times (0.50%), the limit is 0.1%']);
assert.equal(meter.worlds('last step')[0]!.errors, 1);
assert.equal(meter.reasons.get('pb ping: no answer within 5 s'), 1);
// The two shares do not hide each other: many answers from matches next to a few failing requests.
now += 120_000;
for (let i = 0; i < 5000; i += 1) meter.world('pb ping', 120);
for (let i = 0; i < 95; i += 1) meter.answer('save.put', 10);
assert.equal(meter.stopReason(), null);
for (let i = 0; i < 5; i += 1) meter.error('save.put', 'timeout');
assert.match(meter.stopReason()!, /errors over 1%: 5 of 100 in the last minute/);
assert.match(misses(meter.phaseRow('last step')).join(), /^5\.00% errors/);
// And dead matches stop the test, even when every request is answered.
now += 120_000;
for (let i = 0; i < 1000; i += 1) meter.answer('save.put', 10);
for (let i = 0; i < 4; i += 1) meter.silent('plaza ping', 'no answer within 5 s');
assert.equal(meter.stopReason(), null);
meter.silent('plaza ping', 'no answer within 5 s');
assert.match(meter.stopReason()!, /matches stopped answering, silences over 1%: 5 of 5 in the last minute/);
// Passwords are hashed, which is slow on purpose: they have a limit of their own. Their errors count with the others.
meter.phase = 'accounts';
for (let i = 0; i < 80; i += 1) meter.answer('save.put', 10);
for (let i = 0; i < 10; i += 1) for (const kind of ['account.claim', 'log-in']) meter.answer(kind, 600);
const accounts = meter.phaseRow('accounts');
assert.deepEqual([accounts.answers, accounts.p99, misses(accounts)], [100, 10, []]);
assert.equal(meter.kinds().find(({ kind }) => kind === 'log-in')!.p95, 600, 'their own line has it');
meter.error('log-in', 'timeout');
assert.match(misses(meter.phaseRow('accounts')).join(), /^0\.99% errors/);
// Any other slow twentieth is a miss.
for (let i = 0; i < 10; i += 1) meter.answer('friends.list', 600);
assert.match(misses(meter.phaseRow('accounts')).join(), /up to 600 ms/);
// Players who wait two seconds to log in: that server has no processor left for them.
meter.phase = 'slow accounts';
for (let i = 0; i < 40; i += 1) meter.answer('account.claim', 500);
for (let i = 0; i < 40; i += 1) meter.answer('log-in', i < 35 ? 500 : 2000);
assert.deepEqual(misses(meter.phaseRow('slow accounts')), ['95% of the answers to account.claim and log-in took up to 2000 ms, their limit is 2000 ms']);
meter.phase = 'quick enough';
for (let i = 0; i < 40; i += 1) meter.answer('log-in', 1999);
assert.deepEqual(misses(meter.phaseRow('quick enough')), []);

// One party of 131 that did not come together, in a run of two hours. Among all requests it is nothing, and still it does not pass.
meter.phase = 'two hours';
for (let i = 0; i < 144_000; i += 1) meter.answer('save.put', 10);
assert.deepEqual(misses(meter.phaseRow('two hours')), []);
meter.error(TRIP, 'the team did not end up in one room (2 different rooms)');
assert.ok(errorShare(meter.phaseRow('two hours')) < 0.00001);
assert.deepEqual(misses(meter.phaseRow('two hours')), ['parties: 1 trip did not bring the whole team to one room']);
// It counts for the number of players it happened at, and no other.
assert.deepEqual(misses(meter.phaseRow('quick enough')), []);
meter.error(FRIENDS, 'not friends after 150 s');
meter.error(FRIENDS, 'a friend who is there is shown offline');
assert.deepEqual(misses(meter.phaseRow('two hours')).slice(1), ['friends: 2 times a friend was not there or shown offline']);

// This computer stands still for a while: a stopped process, or one that gets no processor. Every 100 ms a request leaves, and
// the server takes `serverMs` for it. In `still` nothing runs here: what came in the meantime is seen after it, before the next look.
function part(name: string, seconds: number, serverMs: number, still: { at: number; ms: number }[], errorsAt: number[] = []): string | null {
  const start = now;
  const sent: number[] = [];
  let look = 0;
  let send = 0;
  meter.phase = name;
  for (let t = 0; t < seconds * 1000; t += 1) {
    if (still.some(({ at, ms }) => t >= at && t < at + ms)) continue;
    now = start + t;
    while (sent.length && t >= sent[0]! + serverMs) meter.answer('save.get', t - sent.shift()!);
    if (errorsAt.includes(t)) meter.error('save.put', 'ECONNRESET');
    if (t >= look) {
      meter.look();
      look = t + 20;
    }
    if (t >= send) {
      sent.push(t);
      send = t + 100;
    }
  }
  now = start + seconds * 1000;
  return ownFault(meter.phaseRow(name), meter.own(name));
}
const times = (count: number, everyMs: number, ms: number): { at: number; ms: number }[] => Array.from({ length: count }, (_, i) => ({ at: 510 + i * everyMs, ms }));
now += 60_000;
assert.equal(part('quiet', 30, 90, []), null);
assert.deepEqual([meter.own('quiet').lateMs, meter.own('quiet').p95], [0, 90]);
assert.equal(part('slow server', 30, 300, []), null, 'nothing to say about this computer');
// Timers are always a little late. All that together must not excuse a server that is a little too slow.
assert.equal(part('small delays', 30, 255, times(290, 100, 25)), null);
assert.equal(misses(meter.phaseRow('small delays')).length, 1);
// A slow server, and this computer stands still for 3% of the time: that must not excuse the server.
assert.equal(part('slow server, short breaks', 30, 300, times(4, 6000, 200)), 'it stood still for up to 200 ms at once. Also without that time 95% of answers took up to 300 ms, the limit is 250 ms: this computer is not the reason.');
// A quick server, and only this computer makes the answers late. It does not pass all the same.
assert.equal(part('quick server, many breaks', 30, 120, times(29, 1000, 400)), 'it stood still for up to 400 ms at once. Its slow answers can come from that: they do not show whether the server is too slow.');
assert.deepEqual(misses(meter.phaseRow('quick server, many breaks')), ['95% of answers took up to 500 ms, the limit is 250 ms']);
assert.equal(meter.own('quick server, many breaks').p95, 120);
// Never late by 50 ms, but twice or more in every answer.
assert.equal(part('quick server, short breaks', 30, 230, times(290, 100, 45)), 'it stood still for up to 40 ms at once. Its slow answers can come from that: they do not show whether the server is too slow.');
// One long time in 1500 looks. It counts for as long as it was, and the errors right after it are named, not those before it.
assert.equal(part('one long break', 30, 90, [{ at: 10_010, ms: 6000 }], [5000, 16_010, 16_011]), 'it stood still for up to 5990 ms at once. 2 of 3 errors, lost connections and silences came within 10 s after it stood still for 1 s or more, which can be their reason.');
assert.ok(meter.own('one long break').lateMs > 5000);
// Under 1% of a long part, and it can still have broken connections.
assert.equal(part('two seconds of an hour', 3600, 90, [{ at: 3_598_000, ms: 1500 }]), 'it stood still for up to 1500 ms at once.');
assert.equal(meter.own('two seconds of an hour').lateMs, 0);
// Its errors come in the next part of the test. That one says so too.
assert.equal(part('the part after it', 30, 90, [], [3000, 20_000]), 'it stood still for up to 1500 ms at once. 1 of 2 errors, lost connections and silences came within 10 s after it stood still for 1 s or more, which can be their reason.');
// What leaves right after it, and before the next look, did not wait for it.
meter.phase = 'just after it';
now += 1000;
meter.look();
now += 2000;
const leaves = now;
now += 10;
meter.look();
now += 20;
meter.look();
meter.answer('save.get', now - leaves);
assert.equal(meter.own('just after it').p95, 20);
assert.equal(ownFault(meter.phaseRow('never ran'), meter.own('never ran')), null);
console.log('load meter ok');
