// The hub's call limits as the bots keep them (scripts/load/pace.ts). A bot that asked more often would get
// refusals that are its own fault.
import assert from 'node:assert/strict';
import { Pace } from '../../../scripts/load/pace';

let now = 0;
const pace = new Pace(() => now);
/** How many of these calls go out in this time when the bot asks as often as it may. */
const inTime = (id: string, ms: number): number => {
  const from = now;
  let sent = 0;
  for (; now < from + ms; now += 500) {
    while (pace.wait(id) === 0) {
      pace.sent(id);
      sent += 1;
    }
  }
  return sent;
};

// A page may read the friends list 12 times a minute, at whatever moment the hub starts to count.
assert.equal(inTime('friends.list', 60_000), 12);
assert.equal(inTime('friends.list', 5000), 0, 'some seconds to spare: the next call can be faster on its way');
assert.equal(inTime('friends.list', 500), 12);
assert.equal(inTime('social.beat', 60_000), 6);
for (let i = 0; i < 5; i += 1) pace.sent('coop.room_create');
assert.ok(pace.wait('coop.room_create') > 0, 'a team whose rooms fail opens five a minute');
// Another call has its own count, and a call without a limit never waits.
assert.equal(pace.wait('party.get'), 0);
for (let i = 0; i < 1000; i += 1) pace.sent('save.put');
assert.equal(pace.wait('save.put'), 0);

// A trip: four a minute, thirty an hour.
now += 3600_000;
assert.equal(inTime('party.travel', 60_000), 4);
assert.equal(inTime('party.travel', 59 * 60_000), 26);
const left = pace.wait('party.travel');
assert.ok(left > 0 && left <= 65_000, `the hour has passed since the first of them: ${left}`);
console.log('load pace ok');
