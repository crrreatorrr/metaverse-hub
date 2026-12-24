// When a bot's page beats and reads (scripts/load/social.ts and player.ts): at the times of a real page, with
// the pause the hub names, and never while it is closed. The clock here is made up.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { HubSdkError, type HubRealtime } from '../../../packages/hub-sdk/src/index';
import { Offered } from '../../../scripts/load/features';
import { FriendWatch } from '../../../scripts/load/friend-watch';
import { Meter } from '../../../scripts/load/meter';
import { Player, Seen, Stop, type Field } from '../../../scripts/load/player';
import { RewardBook } from '../../../scripts/load/rewards';
import { PlazaPage } from '../../../scripts/load/social';

let now = 0;
Object.defineProperty(performance, 'now', { value: () => now });
mock.timers.enable({ apis: ['setTimeout'] });
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
async function pass(ms: number): Promise<void> {
  for (const end = now + ms; now < end;) {
    now += 100;
    mock.timers.tick(100);
    await settle();
  }
}

/** Every call with its time in seconds. */
let calls: [number, string, object][] = [];
const at = (id: string): number[] => calls.filter(([, name]) => name === id).map(([s]) => s);
let beat = { party: null as object | null, invites: 0, requests: 0, nextMs: 45_000 };
let friends: object[] = [];
let parties: { party: object | null; invites: object[] } = { party: null, invites: [] };
let slow: Promise<void> | null = null;
/** So many of the next calls with this name fail. */
const fail = new Map<string, number>();
const token = `x.${Buffer.from(JSON.stringify({ uid: 'me', exp: Date.now() / 1000 + 7200 })).toString('base64url')}.x`;
const client = {
  authenticateDevice: async () => ({ token, userId: 'me' }),
  logIn: async () => ({ token, refreshToken: 'r', userId: 'me' }),
  async rpc(id: string, body: object): Promise<unknown> {
    calls.push([Math.round(now / 1000), id, body]);
    const left = fail.get(id) ?? 0;
    fail.set(id, left - 1);
    if (left > 0) throw new HubSdkError('rpc_failed', 'no', 500);
    if (id === 'social.beat') {
      await slow;
      return beat;
    }
    if (id === 'friends.list') return { friends };
    if (id === 'party.get') return parties;
    if (id === 'tickets.balances') return { wallets: [] };
    if (id === 'profile.get') return { features: ['friends.v1', 'party.v1'] };
    return {};
  },
} as unknown as Field['client'];
const meter = new Meter(() => now);
meter.phase = 'target';
const field: Field = {
  url: '', client, meter, book: new RewardBook(), stop: new Stop(), bytes: { down: 0, up: 0 }, players: [], playing: new Set(), bossesFallen: new Set(),
  offered: new Offered(true), friends: new FriendWatch(), groups: new Map(), pages: new Set(), seen: new Seen(),
};
let push: (code: number, content?: object) => void = () => undefined;
const rt = { onNotification: (cb: (n: { code: number; content: unknown }) => void) => { push = (code, content = {}) => cb({ code, content }); return () => undefined; } } as unknown as HubRealtime;
const player = new Player(field, 'plaza', 1);
await player.begin();
await settle();
assert.deepEqual(calls.map(([, id]) => id), ['account.claim', 'tickets.balances', 'profile.get'], 'no items on this hub, so none are read');
/** A new page two minutes later, when no call has to wait for its turn. */
async function fresh(options?: ConstructorParameters<typeof PlazaPage>[2]): Promise<PlazaPage> {
  await pass(120_000);
  now = 0;
  calls = [];
  const next = new Player(field, 'plaza', 1);
  await next.begin();
  calls = [];
  const page = new PlazaPage(next, rt, options);
  await pass(100);
  return page;
}

// --- a closed panel: one list and one party at the start, and a beat every 45 s

const { random } = Math;
Math.random = () => 0.5;
let page = await fresh();
Math.random = random;
page.placed('shard-7');
await pass(200_000);
assert.deepEqual([at('friends.list'), at('party.get')], [[0], [0]]);
const beats = at('social.beat');
assert.deepEqual(beats.slice(0, 2), [0, 0], 'at once, and again with the place in the plaza');
assert.deepEqual([calls.find(([, id]) => id === 'social.beat')![2], calls.filter(([, id]) => id === 'social.beat')[1]![2]], [{}, { shard: 'shard-7' }]);
const pauses = beats.slice(2).map((s, i) => s - beats[i + 1]!);
assert.deepEqual(pauses, [27, 45, 45, 45], 'the first pause is another part of 45 s for each page, so that the bots do not beat together');

// The hub names another pause.
beat = { ...beat, nextMs: 20_000 };
await pass(45_000);
const before = at('social.beat').length;
await pass(100_000);
assert.equal(at('social.beat').length - before, 5);
beat = { ...beat, nextMs: 45_000 };

// A closed page is silent, and closing waits for the beat that is on its way: the session must not end before it.
let answer: () => void = () => undefined;
slow = new Promise((resolve) => { answer = resolve; });
page.placed('shard-8');
await settle();
let closed = false;
void page.close().then(() => { closed = true; });
await pass(1000);
assert.equal(closed, false);
slow = null;
answer();
await settle();
assert.equal(closed, true);
const last = calls.length;
push(1104);
push(1101, { partyId: 'p', rev: 1 });
await pass(200_000);
assert.equal(calls.length, last);

// Many pages in a minute: the seventh beat waits, and closing does not wait for it.
await pass(120_000);
const busy = new Player(field, 'plaza', 3);
await busy.begin();
calls = [];
for (let i = 0; i < 4; i += 1) {
  page = new PlazaPage(busy, rt);
  page.placed('shard-1');
  await pass(100);
  if (i < 3) await page.close();
}
assert.equal(at('social.beat').length, 6);
await page.close();
assert.equal(at('social.beat').length, 6);

// --- an open panel: the list every 30 s, and news after 5 s at the earliest

page = await fresh({ panel: true });
await pass(61_000);
assert.deepEqual(at('friends.list'), [0, 30, 60]);
push(1104);
push(-2);
await pass(1000);
assert.deepEqual(at('friends.list'), [0, 30, 60], 'not at once');
await pass(5000);
assert.deepEqual(at('friends.list'), [0, 30, 60, 65], 'both pushes are one read');
await page.close();

// With the panel closed news waits for 30 s. A beat tells it when the push is lost.
page = await fresh();
push(1104);
await pass(25_000);
assert.deepEqual(at('friends.list'), [0]);
await pass(10_000);
assert.deepEqual(at('friends.list'), [0, 30]);
beat = { ...beat, requests: 1 };
await pass(50_000);
assert.equal(at('friends.list').length, 3);
beat = { ...beat, requests: 0 };
await page.close();

// --- it accepts whoever asked, and asks each friend it lacks once

const mate = { userId: 'mate', username: 'load-mate' } as Player;
friends = [{ userId: 'other', state: 2, online: false }];
page = await fresh({ panel: true, ask: () => [mate] });
assert.deepEqual(calls.filter(([, id]) => id === 'friends.add').map(([, , body]) => body), [{ userId: 'other' }, { username: 'load-mate' }]);
friends = [{ userId: 'other', state: 0, online: true }, { userId: 'mate', state: 1, online: false }];
await pass(60_000);
assert.equal(at('friends.add').length, 2);
await page.close();

// --- the party: read after a push that is newer than what the page knows

friends = [];
parties = { party: { partyId: 'p', rev: 5, leaderId: 'me', members: [], travel: null }, invites: [] };
beat = { ...beat, party: parties.party };
page = await fresh();
assert.deepEqual([page.partyKnown, page.party?.rev, at('party.get').length], [true, 5, 1]);
push(1101, { partyId: 'p', rev: 5 });
await settle();
assert.equal(at('party.get').length, 1, 'nothing new');
push(1101, { partyId: 'p', rev: 6 });
push(1103, { partyId: 'p', travelId: 't' });
await settle();
await settle();
assert.ok(at('party.get').length >= 2 && at('party.get').length <= 3, `several pushes at once are one read, or two: ${at('party.get').length}`);
// An answer from before is no news.
parties = { party: { partyId: 'p', rev: 4, leaderId: 'me', members: [], travel: null }, invites: [{ inviteId: 'i', from: { userId: 'mate' } }] };
push(1103);
await settle();
await settle();
assert.equal(page.party?.rev, 5);
assert.deepEqual([...page.invites], [['i', { from: 'mate' }]]);
await page.close();

// --- a hub without friends: the page asks for nothing

const guest = new Player(field, 'plaza', 2);
calls = [];
const quiet = new PlazaPage(guest, rt);
quiet.placed('shard-1');
await pass(100_000);
assert.deepEqual(calls, []);
await quiet.close();

assert.deepEqual([...meter.reasons], []);

// --- a list that does not come: the page's own pauses

/** The same seconds, give or take one. */
const about = (id: string, seconds: number[]): void => {
  const real = at(id);
  assert.ok(real.length === seconds.length && real.every((s, i) => Math.abs(s - seconds[i]!) <= 1), `${id} at ${real.join()} instead of ${seconds.join()}`);
};
parties = { party: null, invites: [] };
beat = { ...beat, party: null };
fail.set('friends.list', 6);
page = await fresh();
await pass(150_000);
about('friends.list', [0, 2, 6, 14, 30, 60, 90]);
await page.close();
page = await fresh({ panel: true });
await pass(20_000);
fail.set('friends.list', 2);
await pass(60_000);
about('friends.list', [0, 30, 35, 65]);
await page.close();
// A request that failed is sent again after the next list, although nobody has news for this page.
friends = [];
fail.set('friends.add', 1);
page = await fresh({ ask: () => [mate] });
await pass(35_000);
about('friends.add', [0, 30]);
await page.close();
meter.reasons.clear();

// --- before the end of a hold: whoever has the panel closed looks twice, so nobody's friends go unseen

/** A page with a closed panel, open for two hours next to its mate's. */
async function twoHours(): Promise<void> {
  page = await fresh();
  field.friends = new FriendWatch();
  field.friends.plan('me', 'mate');
  for (let s = 0; s < 7200; s += 60) {
    for (const who of ['me', 'mate']) field.friends.beat(who);
    await pass(60_000);
  }
  for (const who of ['me', 'mate']) field.friends.beat(who);
}
const faults = (): [string, number][] => [...meter.reasons];
for (const [row, wrong] of [
  [{ userId: 'mate', state: 1, online: false }, 'not friends after 150 s'],
  [{ userId: 'mate', state: 0, online: false }, 'a friend who is there is shown offline'],
  [{ userId: 'mate', state: 0, online: true }, ''],
] as const) {
  friends = [row];
  await twoHours();
  const reads = at('friends.list').length;
  assert.deepEqual([reads, faults()], [1, []], 'the page alone notices nothing');
  assert.ok(field.pages.has(page));
  for (const open of field.pages) void open.look();
  await pass(40_000);
  assert.equal(at('friends.list').length, reads + 2);
  assert.deepEqual(faults(), wrong ? [[`friends: ${wrong}`, 1]] : []);
  assert.equal(field.seen.friendsWrong.length, wrong ? 1 : 0);
  field.seen.friendsWrong.length = 0;
  meter.reasons.clear();
  await page.close();
  assert.equal(field.pages.size, 0);
}
// Nobody else looks: a player without friends in this test has nothing to see.
page = await fresh();
field.friends = new FriendWatch();
void page.look();
await pass(40_000);
assert.equal(at('friends.list').length, 1);
await page.close();
console.log('load social ok');
