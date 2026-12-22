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
const { AUTH_TIMEOUT_MS, AuthError, logIn, refreshRefused, resume, signOut, signUp } = await import('../src/auth');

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
// HUB-28: the next guest used to chat under the old player's display name.
const PLAYER = ['hub.look.v1', 'hub:relics:hidden', 'hub:pet', 'hub:last-game'];
const DEVICE_SETTINGS = ['hub:audio:muted', 'hub:pad-move-stick', 'hub:look:invert'];
for (const k of [...PLAYER, ...DEVICE_SETTINGS]) store.set(k, 'x');
signOut(true);
assert.ok(PLAYER.every((k) => store.has(k)), 'a guest on the way to signing up keeps their look');
remember();
signOut();
assert.ok(PLAYER.every((k) => !store.has(k)), 'nothing of the old player is left');
assert.ok(DEVICE_SETTINGS.every((k) => store.has(k)), 'device settings stay');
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
// HUB-20: a proxy's HTML page with status 200 is the server being away, not a parser error.
globalThis.fetch = (async () => new Response('<!doctype html><p>gateway</p>', { status: 200 })) as typeof fetch;
await assert.rejects(logIn('ada', 'password1'), isAuth('form', /reach the hub server/));
remember();
await assert.rejects(resume(), isAuth('form', /reach the hub server/));
assert.ok(store.has('hub:account'));

/** An answer the test sends when it wants to. */
function heldReply(): { promise: Promise<Response>; resolve: (response: Response) => void } {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

// HUB-18: every tab shares the remembered account. A page signed in as u1 must not refresh, or take, u2's.
{
  const keep = (uid: string, exp: number) => store.set('hub:account', JSON.stringify({ token: jwt(exp, uid), refreshToken: jwt(now + 86400, uid), username: uid }));
  const calls = server({});
  keep('u2', now + 60);
  assert.equal((await resume('u1'))?.userId, 'u2', 'the caller sees whose account it is now');
  assert.deepEqual(calls, [], 'no request carries the other account');
  const REFRESH = '/v2/account/session/refresh';
  const renewed: Reply = { status: 200, body: { token: jwt(now + 7200, 'u1'), refresh_token: jwt(now + 90000, 'u1') } };
  keep('u1', now + 60);
  server({ [REFRESH]: [renewed] });
  assert.equal((await resume('u1'))?.userId, 'u1');
  // Another tab switches or signs out while this refresh is out: its choice stands.
  for (const next of ['u2', null]) {
    keep('u1', now + 60);
    const reply = heldReply();
    globalThis.fetch = (() => reply.promise) as typeof fetch;
    const pending = resume('u1');
    if (next) keep(next, now + 7200);
    else store.delete('hub:account');
    reply.resolve(new Response(JSON.stringify(renewed.body)));
    assert.equal((await pending)?.userId ?? null, next);
    assert.equal(store.get('hub:account')?.includes(jwt(now + 7200, 'u1')) ?? false, false, 'the late answer is not stored');
  }
}

// HUB-15: a server that accepts and never answers. 12 s, then the offline message; the answer that
// arrives after that neither signs the player in nor drops the remembered account.
{
  const realTimeout = globalThis.setTimeout;
  const timers: { run: () => void; ms: number }[] = [];
  const settled = () => new Promise<void>((resolve) => void realTimeout(resolve, 5));
  globalThis.setTimeout = ((run: () => void, ms: number) => timers.push({ run, ms })) as unknown as typeof setTimeout;
  try {
    const silent = async (start: () => Promise<unknown>, late: Response) => {
      timers.length = 0;
      const reply = heldReply();
      globalThis.fetch = (() => reply.promise) as typeof fetch;
      const pending = start();
      const failed = assert.rejects(pending, isAuth('form', /reach the hub server/));
      await settled();
      assert.deepEqual(timers.map((t) => t.ms), [AUTH_TIMEOUT_MS]);
      timers[0]!.run();
      await failed;
      const before = store.get('hub:account');
      reply.resolve(late);
      await settled();
      assert.equal(store.get('hub:account'), before, 'a late answer changes nothing');
    };
    const good = () => new Response(JSON.stringify(session.body));
    store.clear();
    await silent(() => logIn('ada', 'password1'), good());
    assert.equal(store.has('hub:account'), false);
    await silent(() => signUp('ada', 'password1', 'ada@example.test'), good());
    assert.equal(store.has('hub:account'), false);
    remember();
    await silent(() => resume(), good());
    await silent(() => resume(), new Response('{"message":"refresh token invalid"}', { status: 401 }));
    assert.ok(store.has('hub:account'), 'the remembered account is kept');
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  assert.equal(AUTH_TIMEOUT_MS, 12_000);
}
console.log('auth resume ok');
