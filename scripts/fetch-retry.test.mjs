import assert from 'node:assert/strict';
import { WAITS, fetchRetry } from './fetch-retry.mjs';

/** Answers with one entry after the other: a status, or an error to throw. */
async function play(...answers) {
  const slept = [], seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init.headers.A]);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return new Response(`body ${next}`, { status: next });
  };
  const result = await fetchRetry('https://x.test/f', { A: '1' }, { fetchImpl, sleep: async (ms) => void slept.push(ms) }).catch((error) => error);
  assert.ok(seen.every(([url, a]) => url === 'https://x.test/f' && a === '1'));
  return { result, slept, tries: seen.length, left: answers.length };
}

const good = await play(200);
assert.equal(good.result.status, 200);
assert.equal(good.result.bytes.toString(), 'body 200');
assert.deepEqual(good.slept, []);

const later = await play(503, new Error('reset'), 429, 200);
assert.equal(later.result.status, 200);
assert.deepEqual(later.slept, WAITS);

// It gives up, and says what the last try said.
const down = await play(503, 503, 503, 502, 200);
assert.equal(down.result.status, 502);
assert.equal(down.left, 1);
const dead = await play(503, 503, 503, new Error('no line'));
assert.equal(dead.result.message, 'no line');

// An answer that says no is not asked again.
for (const status of [301, 401, 403, 404]) {
  const { result, tries } = await play(status, 200);
  assert.deepEqual([result.status, tries], [status, 1]);
}
console.log('fetch retry ok');
