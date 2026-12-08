// Remembered accounts: only a refused refresh token logs the player out. A throttled (429),
// timed-out (408) or failing (5xx) refresh keeps the account for the next try.
// Sign-out clears this tab's game sessions (HUB-027). A sign-up retry after a failed log-in
// logs in instead of saying the name is taken (HUB-026).
import assert from 'node:assert/strict';

(globalThis as { __NAKAMA_SERVER_KEY__?: string }).__NAKAMA_SERVER_KEY__ = 'test-key';
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});
const tab = new Map<string, string>();
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => tab.get(k) ?? null,
    setItem: (k: string, v: string) => void tab.set(k, v),
    removeItem: (k: string) => void tab.delete(k),
    key: (i: number) => [...tab.keys()][i] ?? null,
    get length() {
      return tab.size;
    },
  },
});
const { AuthError, refreshRefused, resume, signOut, signUp } = await import('../src/auth');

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

// HUB-027: sign-out used to leave this tab's game sessions (the SDK's hub:<game>:session, which a
// game opened next resumes as the old account), the plaza match and the trip snapshot (the old
// account's Relics and Verse, compared on the next #from= return) in sessionStorage.
remember();
for (const [k, v] of [
  ['hub:guest', '1'],
  ['hub:nobu:session', '{"token":"t"}'],
  ['hub:sproto-duel:session', '{"token":"t"}'],
  ['hub:plaza:match', 'm1'],
  ['hub:plaza:match:bar', 'm2'],
  ['hub:trip', '{"game":"nobu"}'],
  ['other:session', 'keep'],
]) tab.set(k, v);
signOut();
assert.equal(store.has('hub:account'), false);
assert.deepEqual([...tab.keys()], ['other:session'], 'game sessions, the plaza match, the trip and the guest flag are cleared');

// HUB-026: account.claim succeeded, the log-in after it failed, and the retry said "That username
// is taken." The claim unlinks the device, so the retry's device log-in is a fresh guest whose
// claim of the same name is username_taken (account_claimed when the guest already has a password).
type Reply = { status: number; body: object };
function server(routes: Record<string, Reply[]>): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    const route = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    seen.push(route ?? url);
    const reply = route ? routes[route]!.shift() : undefined;
    if (!reply) throw new TypeError(`unexpected ${url}`);
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  return seen;
}
const DEVICE = '/v2/account/authenticate/device';
const CLAIM = '/v2/rpc/account.claim';
const LOGIN = '/v2/account/authenticate/email?create=false';
const CREATE = '/v2/account/authenticate/email?create=true';
const guest = (uid: string): Reply => ({ status: 200, body: { token: jwt(now + 3600, uid), refresh_token: jwt(now + 86400, uid) } });
const session: Reply = { status: 200, body: { token: jwt(now + 7200, 'acct'), refresh_token: jwt(now + 86400, 'acct') } };
const wrong = (status: number): Reply => ({ status, body: { message: status === 404 ? 'User account not found.' : 'Invalid credentials.' } });
const claimError = (error: string): Reply => ({ status: 200, body: { error, message: error } });
const isAuth = (field: string, text: RegExp) => (e: unknown) => e instanceof AuthError && e.field === field && text.test(e.message);

{
  // The first try: the claim works, the log-in after it hits a 503.
  server({ [DEVICE]: [guest('g1')], [CLAIM]: [{ status: 200, body: {} }], [LOGIN]: [{ status: 503, body: {} }] });
  await assert.rejects(signUp('Ada', 'password1', 'ada@example.test'), isAuth('form', /reach the hub server/));
  // The retry: a fresh guest, its claim is username_taken, and the typed password logs in.
  const calls = server({ [DEVICE]: [guest('g2')], [CLAIM]: [claimError('username_taken')], [LOGIN]: [session] });
  const account = await signUp('Ada', 'password1', 'ada@example.test');
  assert.equal(account.username, 'ada');
  assert.equal(account.userId, 'acct');
  assert.deepEqual(calls, [DEVICE, CLAIM, LOGIN]);
}
for (const status of [401, 404]) {
  // Somebody else's name (the password does not open it): still "taken".
  server({ [DEVICE]: [guest('g3')], [CLAIM]: [claimError('username_taken')], [LOGIN]: [wrong(status)] });
  await assert.rejects(signUp('bob', 'password1', 'me@example.test'), isAuth('username', /^That username is taken\.$/));
}
{
  // Offline while checking: say so, not "taken".
  server({ [DEVICE]: [guest('g4')], [CLAIM]: [claimError('username_taken')], [LOGIN]: [{ status: 503, body: {} }] });
  await assert.rejects(signUp('ada', 'password1', 'ada@example.test'), isAuth('form', /reach the hub server/));
}
{
  // A guest that already has a password: the typed name and password log in when they match...
  const calls = server({ [DEVICE]: [guest('g5')], [CLAIM]: [claimError('account_claimed')], [LOGIN]: [session] });
  assert.equal((await signUp('ada', 'password1', 'ada@example.test')).username, 'ada');
  assert.deepEqual(calls, [DEVICE, CLAIM, LOGIN]);
  // ...and otherwise a fresh account is made, as before.
  const fresh = server({ [DEVICE]: [guest('g6')], [CLAIM]: [claimError('account_claimed')], [LOGIN]: [wrong(404)], [CREATE]: [session] });
  assert.equal((await signUp('newname', 'password1', 'new@example.test')).username, 'newname');
  assert.deepEqual(fresh, [DEVICE, CLAIM, LOGIN, CREATE]);
  // A taken name on that path is still "taken".
  server({ [DEVICE]: [guest('g7')], [CLAIM]: [claimError('account_claimed')], [LOGIN]: [wrong(401)], [CREATE]: [{ status: 409, body: { message: 'Username is already in use.' } }] });
  await assert.rejects(signUp('bob', 'password1', 'me@example.test'), isAuth('username', /^That username is taken\.$/));
}
console.log('auth resume ok');
