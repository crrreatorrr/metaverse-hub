// Remembered accounts: only a refused refresh token logs the player out. A throttled (429),
// timed-out (408) or failing (5xx) refresh keeps the account for the next try.
import assert from 'node:assert/strict';

(globalThis as { __NAKAMA_SERVER_KEY__?: string }).__NAKAMA_SERVER_KEY__ = 'test-key';
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true,
  value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
});
const { AuthError, refreshRefused, resume } = await import('../src/auth');

const jwt = (expSec: number, uid = 'u1') => `e30.${Buffer.from(JSON.stringify({ exp: expSec, uid })).toString('base64url')}.sig`;
const now = Math.floor(Date.now() / 1000);
function remember(): void {
  store.set('hub:account', JSON.stringify({ token: jwt(now + 60), refreshToken: jwt(now + 86400), username: 'ada' }));
}
function answer(status: number, body: object): void {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

for (const status of [429, 408, 503]) {
  remember();
  answer(status, status === 503 ? {} : { message: 'slow down' });
  await assert.rejects(resume(), (e: unknown) => e instanceof AuthError && e.status === status);
  assert.ok(store.has('hub:account'), `a ${status} keeps the account`);
}
remember();
globalThis.fetch = (async () => { throw new TypeError('offline'); }) as typeof fetch;
await assert.rejects(resume(), (e: unknown) => e instanceof AuthError);
assert.ok(store.has('hub:account'), 'offline keeps the account');

for (const status of [401, 400]) {
  remember();
  answer(status, { message: 'refresh token invalid' });
  assert.equal(await resume(), null);
  assert.equal(store.has('hub:account'), false, `a ${status} refusal forgets the account`);
}
remember();
answer(200, { token: jwt(now + 7200), refresh_token: jwt(now + 86400) });
assert.equal((await resume())?.username, 'ada');
assert.equal(refreshRefused(new AuthError('form', 'x', 429)), false);
assert.equal(refreshRefused(new AuthError('form', 'x', 401)), true);
assert.equal(refreshRefused(new AuthError('form', 'x')), false);
console.log('auth resume ok');
