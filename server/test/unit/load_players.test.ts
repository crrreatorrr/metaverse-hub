// The mixed load test's bots (scripts/load/player.ts): when being asked to wait becomes an error, and
// when a bot counts as being somewhere.
import assert from 'node:assert/strict';
import { HubSdkError } from '../../../packages/hub-sdk/src/index';
import { Offered } from '../../../scripts/load/features';
import { FriendWatch } from '../../../scripts/load/friend-watch';
import { Meter } from '../../../scripts/load/meter';
import { Player, Seen, Stop, type Field } from '../../../scripts/load/player';
import { RewardBook } from '../../../scripts/load/rewards';

let now = 1000;
Object.defineProperty(performance, 'now', { value: () => now });

const meter = new Meter(() => now);
meter.phase = 'target';
let code = 'match_rejected:world_full';
const client = { rpc: async () => { throw new HubSdkError(code, 'no'); } } as unknown as Field['client'];
const field: Field = {
  url: '', client, meter, book: new RewardBook(), stop: new Stop(), bytes: { down: 0, up: 0 }, players: [], playing: new Set(), bossesFallen: new Set(),
  offered: new Offered(true), friends: new FriendWatch(), groups: new Map(), pages: new Set(), seen: new Seen(),
};
const bot = new Player(field, 'pb', 1);
const ask = (): Promise<void> => assert.rejects(bot.rpc('join', {}, ''));
const errors = (): number => meter.phaseRow('target').errors;
const notes = (): number => meter.noted().reduce((sum, [, n]) => sum + n, 0);

// A full world for a minute is normal while others join. After that this player is not in the test.
await ask();
now += 60_000;
await ask();
assert.deepEqual([errors(), notes()], [0, 2]);
now += 1;
await ask();
assert.deepEqual([errors(), notes()], [1, 2]);
assert.equal(meter.reasons.get('join: still asked to wait after 60 s (match_rejected:world_full)'), 1);

// Another player has its own minute, and getting in ends the wait.
await assert.rejects(new Player(field, 'pb', 2).rpc('join', {}, ''));
assert.deepEqual([errors(), notes()], [1, 3]);
bot.arrive();
bot.arrive();
code = 'too_soon';
now += 90_000;
await ask();
now += 90_000;
await ask();
assert.deepEqual([errors(), notes()], [1, 5], 'a player who is in may be asked to wait');
bot.depart();
bot.depart();
assert.deepEqual(bot.stays, [{ from: 61_001, to: 241_001 }]);
await ask();
assert.deepEqual([errors(), notes()], [1, 6]);

// Any other refusal is an error at once.
code = 'capacity_dark';
await ask();
assert.equal(errors(), 2);
console.log('load players ok');
