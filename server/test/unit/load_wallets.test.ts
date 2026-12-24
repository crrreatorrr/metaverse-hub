// Reading every wallet at the end of the mixed load test (scripts/load/wallets.ts): all of them when the
// server answers, and an early end when it does not.
import assert from 'node:assert/strict';
import { readWallets, WALLETS } from '../../../scripts/load/wallets';

const players = (n: number): { name: string }[] => Array.from({ length: n }, (_, i) => ({ name: `bot-${i + 1}` }));
const quick = { ...WALLETS, pauseMs: 1 };
const reason = (error: unknown): string => (error as Error).message;
const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// All of them, ten at a time.
let atOnce = 0;
let most = 0;
assert.deepEqual(await readWallets(players(35), async () => {
  most = Math.max(most, (atOnce += 1));
  await after(2);
  atOnce -= 1;
}, reason, quick), { read: 35, unread: [] });
assert.equal(most, 10);
assert.deepEqual(await readWallets([], async () => undefined, reason, quick), { read: 0, unread: [] });

// A wallet gets three tries, and one that fails is named with its reason. The others go on.
const tries = new Map<string, number>();
assert.deepEqual(await readWallets(players(12), async ({ name }) => {
  const n = (tries.get(name) ?? 0) + 1;
  tries.set(name, n);
  if (name === 'bot-2' || (name === 'bot-11' && n < 3)) throw new Error('timeout');
}, reason, quick), { read: 11, unread: ['bot-2: timeout'] });
assert.deepEqual([tries.get('bot-1'), tries.get('bot-2'), tries.get('bot-11')], [1, 3, 3]);

// A dead server: after the first ten it stops, instead of three tries for each of 1,000 wallets.
let asked = 0;
const dead = await readWallets(players(1000), async () => {
  asked += 1;
  throw new Error('timeout');
}, reason, quick);
assert.equal(asked, 30);
assert.equal(dead.read, 0);
assert.equal(dead.unread.length, 1000);
assert.deepEqual([dead.unread[0], dead.unread[10]], ['bot-1: timeout', 'bot-11: not tried: the first 10 wallets could not be read']);

// A server that crawls: the time is limited for all wallets together, and what was read counts.
const from = performance.now();
const slow = await readWallets(players(200), () => after(50), reason, { ...quick, limitMs: 180 });
assert.ok(performance.now() - from < 1000, 'it does not wait for the rest');
assert.ok(slow.read >= 10 && slow.read < 60, `${slow.read} read`);
assert.equal(slow.read + slow.unread.length, 200);
assert.match(slow.unread.at(-1)!, /^bot-200: not read within 0 s$/);
console.log('load wallets ok');
