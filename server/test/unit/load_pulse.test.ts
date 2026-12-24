// Whether a running match is alive, seen from inside (scripts/load/pulse.ts).
import assert from 'node:assert/strict';
import { Meter } from '../../../scripts/load/meter';
import { Pulse, SILENT_MS } from '../../../scripts/load/pulse';

let now = 0;
const setup = (pictures: boolean): { meter: Meter; pulse: Pulse; row: () => unknown[] } => {
  const meter = new Meter(() => now);
  meter.phase = 'target';
  return { meter, pulse: new Pulse(meter, 'world', pictures, () => now), row: () => meter.worlds('target').map((r) => [r.kind, r.answers, r.errors, r.p50]) };
};

// Answers are timed. One that takes too long is an error, once, also when it comes after all.
const pings = setup(false);
assert.equal(pings.pulse.waiting, null);
pings.pulse.ping(1);
assert.equal(pings.pulse.waiting, 1);
now += 120;
pings.pulse.pong(1);
assert.equal(pings.pulse.waiting, null);
pings.pulse.pong(1);
pings.pulse.ping(2);
now += SILENT_MS - 1;
pings.pulse.check();
assert.deepEqual(pings.row(), [['world ping', 1, 0, 120]]);
now += 1;
pings.pulse.check();
pings.pulse.check();
pings.pulse.pong(2);
assert.deepEqual(pings.row(), [['world ping', 1, 1, 120]]);
// A match that sends pictures only when something moves may be quiet.
now += 60_000;
pings.pulse.check();
assert.deepEqual(pings.row(), [['world ping', 1, 1, 120]]);

// One that sends them all the time may not, from the start on. Every 5 s of silence counts.
const pictures = setup(true);
now += 4000;
pictures.pulse.picture();
now += 4000;
pictures.pulse.check();
assert.deepEqual(pictures.row(), []);
for (let i = 0; i < 11; i += 1) {
  now += 1000;
  pictures.pulse.check();
}
assert.deepEqual(pictures.row(), [['world pictures', 0, 3, 0]]);
assert.equal(pictures.meter.reasons.get('world pictures: none for 5 s'), 3);

// While the connection is down nothing can arrive; that loss is counted elsewhere.
const down = setup(true);
down.pulse.ping(1);
now += 30_000;
down.pulse.restart();
now += 4000;
down.pulse.check();
assert.deepEqual(down.row(), []);
console.log('load pulse ok');
