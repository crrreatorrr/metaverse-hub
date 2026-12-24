// What the bots ask on their way into a game, and how Coop Battle teams come together match after match
// (scripts/load/players.ts and trip.ts), against the made-up hub (load_fake_hub.ts).
import assert from 'node:assert/strict';
import { botClient, PLAZA_OP } from '../../../scripts/load/bots';
import { Offered } from '../../../scripts/load/features';
import { FriendWatch } from '../../../scripts/load/friend-watch';
import { Meter } from '../../../scripts/load/meter';
import { Link, Player, Seen, Stop, type Field } from '../../../scripts/load/player';
import { coopTeam, pbPlayer } from '../../../scripts/load/players';
import { RewardBook } from '../../../scripts/load/rewards';
import { ALL_ON, fakeHub, type FakeHub, type Faults } from './load_fake_hub';

/** The timers of players.ts that still run. */
const ticking = new Set<unknown>();
const { setInterval: begin, clearInterval: end } = globalThis;
globalThis.setInterval = ((run: () => void, ms: number) => {
  const timer = begin(run, ms);
  if (/scripts\/load\/players\.ts/.test(new Error().stack ?? '')) ticking.add(timer);
  return timer;
}) as typeof setInterval;
globalThis.clearInterval = ((timer: ReturnType<typeof begin>) => {
  ticking.delete(timer);
  end(timer);
}) as typeof clearInterval;

/** Lets bots play on a hub of their own until `enough`, then ends the test for them and waits for all. */
async function play(
  faults: Faults, start: (field: Field) => Promise<void>[], enough: (field: Field, hub: FakeHub) => boolean, social = true,
): Promise<{ field: Field; calls: FakeHub['calls'] }> {
  const hub = await fakeHub(faults);
  const field: Field = {
    url: hub.url, client: botClient(hub.url, 'defaultkey'), meter: new Meter(), book: new RewardBook(), stop: new Stop(), bytes: { down: 0, up: 0 },
    players: [], playing: new Set(), bossesFallen: new Set(), offered: new Offered(social), friends: new FriendWatch(), groups: new Map(), pages: new Set(), seen: new Seen(),
  };
  field.meter.phase = 'target';
  const running = start(field);
  const giveUpAt = Date.now() + 60_000;
  while (!enough(field, hub) && Date.now() < giveUpAt) await new Promise((next) => setTimeout(next, 50));
  const inTime = Date.now() < giveUpAt;
  field.stop.now('enough');
  await Promise.all(running);
  hub.close();
  assert.ok(inTime, `it never came to that: ${JSON.stringify([field.offered.line(), field.seen, [...field.meter.reasons], [...hub.calls]])}`);
  return { field, calls: hub.calls };
}
/** The team with this place. The first, third, ... set out from the plaza, the second, fourth, ... have a room code. */
const team = (field: Field, place: number): Promise<void> => coopTeam(field, [1, 2].map((seat) => new Player(field, 'coop', (place - 1) * 4 + seat)));

const cases: Record<string, () => Promise<void>> = {
  // A real player comes through the hub's page, which reads both once. These bots go straight into their game.
  'without a stay in the plaza': async () => {
    const start = (field: Field): Promise<void>[] => [team(field, 2), pbPlayer(new Player(field, 'pb', 1))];
    const { calls, field } = await play({ on: ALL_ON }, start, ({ playing }) => playing.size === 3);
    assert.deepEqual([calls.get('friends.list'), calls.get('party.get'), calls.get('hub.join')], [3, 3, undefined]);
    assert.deepEqual([...field.meter.reasons], []);
    const without = await play({ on: ALL_ON }, start, ({ playing }) => playing.size === 3, false);
    assert.deepEqual([without.calls.get('friends.list'), without.calls.get('party.get')], [undefined, undefined]);
  },
  // Without parties the same team goes the same way, so that two runs differ in nothing else.
  'back to the plaza after each match, also without parties': async () => {
    const { calls, field } = await play({ on: ALL_ON }, (one) => [team(one, 1)], (_field, hub) => (hub.calls.get('hub.join') ?? 0) >= 4, false);
    assert.equal(calls.get('coop.room_create'), 1);
    assert.equal(calls.get('party.travel'), undefined);
    assert.deepEqual([...field.meter.reasons], []);
  },
  // The hub asks the switch for each leader. The team that has it goes on travelling after another one was refused.
  'rooms for the parties of some leaders only': async () => {
    const start = (field: Field): Promise<void>[] => [team(field, 1), new Promise((next) => setTimeout(next, 1500)).then(() => team(field, 3))];
    const { calls, field } = await play({ on: { ...ALL_ON, rooms: 'first' } }, start, ({ offered, seen }) => offered.partyRooms === 'some' && seen.together >= 2);
    assert.match(field.offered.line(), /Coop Battle rooms for parties ON FOR ONLY 1 of 2 teams$/);
    // Each trip, and one that was called off. The second team does not try again.
    assert.ok(calls.get('party.travel')! <= field.seen.together + 3, String(calls.get('party.travel')));
    assert.equal(field.seen.apart, 0);
  },
  // A real page asks again when a request on the way fails.
  'requests fail on the way': async () => {
    const { field } = await play({ on: ALL_ON, shaky: true }, (one) => [team(one, 1)], ({ seen }) => seen.together + seen.apart >= 1);
    assert.deepEqual([field.seen.together, field.seen.apart], [1, 0]);
    assert.deepEqual([...field.meter.reasons.keys()].sort(), ['party.arrival: room_failed', 'party.arrived: timeout'], 'each is an error in the report');
  },
  // As on the real hub. Two bots with one number took each other's moves for their own, and the plaza seemed silent.
  'the made-up plaza gives each player a number of its own, also after somebody has left': async () => {
    const slots: number[] = [];
    await play({}, (field) => [(async () => {
      const join = async (number: number): Promise<() => Promise<void>> => {
        const player = new Player(field, 'plaza', number);
        await player.begin();
        const link = new Link(player, () => player.hub());
        await link.open();
        const match = await link.join('plaza.1');
        slots.push(await new Promise<number>((told) => {
          match.onMessage((msg) => { if (msg.opCode === PLAZA_OP.SNAPSHOT) told(msg.json<{ you: number }>().you); });
        }));
        return () => match.leave();
      };
      const firstLeaves = await join(1);
      await join(2);
      await firstLeaves();
      await join(3);
    })()], () => slots.length === 3);
    assert.deepEqual(slots, [0, 1, 0]);
  },
  'one of a party is turned away at the room': async () => {
    const { field } = await play({ on: ALL_ON, refused: true }, (one) => [team(one, 1)], ({ seen }) => seen.apart >= 2);
    assert.equal(field.seen.together, 0);
    assert.equal(field.meter.reasons.get('party trip: the team did not end up in one room'), field.seen.apart);
  },
};

const names = Object.keys(cases);
const results = await Promise.allSettled(names.map((name) => cases[name]!()));
results.forEach((result, i) => {
  if (result.status === 'rejected') console.error(`FAILED ${names[i]}\n${String((result.reason as Error).message).slice(0, 4000)}\n`);
});
assert.ok(results.every((result) => result.status === 'fulfilled'), 'the teams did not play as they should');
assert.equal(ticking.size, 0, 'a seat whose match never began must not go on pinging');
console.log('load teams ok');
process.exit(0);
