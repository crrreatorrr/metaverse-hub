// Remembered accounts: only a refused refresh token logs the player out. A throttled (429),
// timed-out (408) or failing (5xx) refresh keeps the account for the next try.
// Sign-out clears this tab's game sessions (HUB-027). A sign-up retry after a failed log-in
// logs in instead of saying the name is taken (HUB-026).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HubSdkError } from '@metaverse/hub-sdk';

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
const {
  AUTH_TIMEOUT_MS, NEW_ACCOUNT_LOGIN_MS, AuthError, PASSWORD_TEXT, SIGN_OUT_WAIT_MS, SIGNED_OUT_HERE, deviceGuest, forgetResetLogin, leaveAccount, logIn, passwordFits,
  REOPEN_WAIT_MS, recheckLogin, refreshRefused, reopen, resume, signOut, signUp, storeMatureYes, takeSignedOutNotice,
} = await import('../src/auth');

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

// What Nakama 3.41 answers when it turns the login itself down.
for (const [status, code, message] of [[400, 3, 'Refresh token invalid'], [401, 16, 'Refresh token invalid or expired.'], [403, 7, 'User account banned.'], [404, 5, 'User account not found.']] as const) {
  remember();
  answer(status, { error: message, message, code });
  assert.equal(await resume(), null);
  assert.equal(store.has('hub:account'), false, `a ${status} refusal forgets the account`);
}
// Anything else is not about the login: a proxy's page, a proxy's own JSON, or a refusal of the request.
for (const status of [400, 401, 403, 404, 407, 409, 451]) {
  const bodies = ['<html>Forbidden</html>', '', 'null', '"no"', '{"message":"Forbidden"}', '{"code":"forbidden","message":"Forbidden"}'];
  if (status > 404) bodies.push(JSON.stringify({ code: 9, message: 'Not now.' }));
  for (const body of bodies) {
    remember();
    globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch;
    await assert.rejects(resume(), (e: unknown) => e instanceof AuthError && !refreshRefused(e));
    assert.ok(store.has('hub:account'), `${status} ${body} keeps the account`);
  }
}
// The same page on the log-in form is no "Wrong username or password.", and no reason to make an account.
globalThis.fetch = (async () => new Response('<html>Not found</html>', { status: 404 })) as typeof fetch;
await assert.rejects(logIn('ada', 'password1'), (e: unknown) => e instanceof AuthError && /reach the hub server/.test(e.message) && e.status === undefined);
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
const PLAYER = ['hub.look.v1', 'hub:look-found', 'hub:relics:hidden', 'hub:pet', 'hub:last-game'];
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
const wrong = (status: number): Reply => ({ status, body: status === 404 ? { code: 5, message: 'User account not found.' } : { code: 16, message: 'Invalid credentials.' } });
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
  server({ [DEVICE]: [guest('g7')], [CLAIM]: [claimError('account_claimed')], [LOGIN]: [wrong(401)], [CREATE]: [{ status: 409, body: { code: 6, message: 'Username is already in use.' } }] });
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
    await silent(() => resume(), new Response('{"code":16,"message":"refresh token invalid"}', { status: 401 }));
    assert.ok(store.has('hub:account'), 'the remembered account is kept');
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  assert.equal(AUTH_TIMEOUT_MS, 12_000);
}

// A slow line: the log-in into an account that was just made waits behind the plaza's files. It gets more
// time, not for ever, and the next try finds the same account.
{
  const realTimeout = globalThis.setTimeout;
  const timers: { run: () => void; ms: number }[] = [];
  const settled = () => new Promise<void>((resolve) => void realTimeout(resolve, 5));
  const claimed = () => server({ [DEVICE]: [guest('g8')], [CLAIM]: [{ status: 200, body: {} }] });
  /** Answers everything but the log-in, which waits for the test. */
  const slowLogin = (): ReturnType<typeof heldReply> => {
    claimed();
    const rest = globalThis.fetch;
    const reply = heldReply();
    globalThis.fetch = ((input: string, init?: RequestInit) => (String(input).startsWith(LOGIN) ? reply.promise : rest(input, init))) as typeof fetch;
    return reply;
  };
  globalThis.setTimeout = ((run: () => void, ms: number) => timers.push({ run, ms })) as unknown as typeof setTimeout;
  try {
    store.clear();
    const late = slowLogin();
    const made = signUp('slowada', 'password1', 'slow@example.test');
    await settled();
    assert.equal(timers.at(-1)?.ms, NEW_ACCOUNT_LOGIN_MS);
    late.resolve(new Response(JSON.stringify(session.body)));
    assert.equal((await made).username, 'slowada');

    timers.length = 0;
    slowLogin();
    const failed = assert.rejects(signUp('slowbob', 'password1', 'slow@example.test'), isAuth('form', /reach the hub server/));
    await settled();
    timers.at(-1)!.run();
    await failed;
    const calls = server({ [LOGIN]: [session] });
    assert.equal((await logIn('slowbob', 'password1')).username, 'slowbob');
    assert.deepEqual(calls, [LOGIN], 'no second account');
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  assert.ok(NEW_ACCOUNT_LOGIN_MS > AUTH_TIMEOUT_MS && NEW_ACCOUNT_LOGIN_MS <= 60_000);
}

// ---------- docs/contracts/sign-in-import.md

// §4.7: 8 characters to 72 bytes in UTF-8, for a new password only.
assert.deepEqual(['1234567', '12345678', 'a'.repeat(72), 'a'.repeat(73), 'é'.repeat(36), 'é'.repeat(37), '🙂'.repeat(18), '🙂'.repeat(19)].map(passwordFits),
  [false, true, true, false, true, false, true, false]);
for (const message of ['bad_password', PASSWORD_TEXT, 'Password must be at least 8 characters long.']) {
  server({ [DEVICE]: [guest('g8')], [CLAIM]: [claimError('account_claimed')], [LOGIN]: [wrong(404)], [CREATE]: [{ status: 400, body: { code: 3, message } }] });
  await assert.rejects(signUp('newname', 'password1', 'new@example.test'), isAuth('password', /^Passwords are 8 to 72 characters\. Accents and emoji count as more than one\.$/));
}

// The email hint and the sign-up ask at the same moment on a new device: that must not make two guests.
{
  const calls = server({ [DEVICE]: [guest('g9')] });
  const [first, second] = await Promise.all([deviceGuest(), deviceGuest()]);
  assert.equal(first.token, second.token);
  assert.deepEqual(calls, [DEVICE], 'one login for both');
}

// A login the hub has turned down is renewed, whatever time its token has left; if that is refused too, it is forgotten.
{
  const good = jwt(now + 7200);
  const keep = () => store.set('hub:account', JSON.stringify({ token: good, refreshToken: jwt(now + 86400), username: 'ada' }));
  const REFRESH = '/v2/account/session/refresh';
  keep();
  let calls = server({});
  assert.equal((await resume())?.token, good);
  assert.deepEqual(calls, [], 'a good token asks nothing');
  assert.equal((await resume(undefined, 'an older token'))?.token, good, 'another tab has renewed it already');
  calls = server({ [REFRESH]: [{ status: 401, body: { code: 16, message: 'Refresh token invalid or expired.' } }] });
  assert.equal(await resume(undefined, good), null);
  assert.deepEqual(calls, [REFRESH]);
  assert.equal(store.has('hub:account'), false);

  // After a reset whose answer was lost: checked, and kept while nobody can say.
  keep();
  server({ [REFRESH]: [{ status: 503, body: {} }, { status: 401, body: { code: 16, message: 'Refresh token invalid or expired.' } }] });
  tab.set('hub:guest', '1');
  await recheckLogin();
  assert.ok(store.has('hub:account'));
  assert.ok(tab.delete('hub:guest'), 'only asked: nobody has gone on as that account');
  await recheckLogin();
  assert.equal(store.has('hub:account'), false);
  keep();
  forgetResetLogin('bob');
  assert.ok(store.has('hub:account'), "somebody else's reset");
  forgetResetLogin('Ada');
  assert.equal(store.has('hub:account'), false);
}

// Two tabs open at once with the same login. The hub takes a refresh token more than once; should it ever
// refuse the slower tab, that one uses what the first has stored.
{
  const REFRESH = '/v2/account/session/refresh';
  const renewed = (n: number) => ({ status: 200, body: { token: jwt(now + 7000 + n), refresh_token: jwt(now + 86400 + n) } });
  for (const second of [renewed(2), { status: 401, body: { code: 16, message: 'Refresh token invalid or expired.' } }]) {
    store.set('hub:account', JSON.stringify({ token: jwt(now + 7200), refreshToken: jwt(now + 86400), username: 'ada' }));
    const calls = server({ [REFRESH]: [renewed(1), second] });
    const [one, two] = await Promise.all([reopen(), reopen()]);
    assert.deepEqual(calls, [REFRESH, REFRESH]);
    assert.equal(one?.username, 'ada');
    assert.equal(two?.username, 'ada');
    const { token } = JSON.parse(store.get('hub:account')!) as { token: string };
    assert.ok([one?.token, two?.token].includes(token), 'the stored login is one that works');
  }
  store.delete('hub:account');
  assert.equal(await reopen(), null);
}

// A hub that does not answer holds a returning player for 4 s, when the stored token still has time left. The
// request goes on, and its answer is taken unless the browser has moved on to another login by then.
{
  const realTimeout = globalThis.setTimeout;
  const timers: { run: () => void; ms: number }[] = [];
  const settled = () => new Promise<void>((resolve) => void realTimeout(resolve, 5));
  const login = (uid: string, left: number, n = 0) => ({ token: jwt(now + left, uid), refreshToken: jwt(now + 86400 + n, uid), username: uid });
  const kept = () => (store.has('hub:account') ? (JSON.parse(store.get('hub:account')!) as { token: string }).token : null);
  const late = new Response(JSON.stringify({ token: jwt(now + 7777, 'kenji'), refresh_token: jwt(now + 90000, 'kenji') }));
  const refused = () => new Response('{"code":16,"message":"Refresh token invalid or expired."}', { status: 401 });
  globalThis.setTimeout = ((run: () => void, ms: number) => timers.push({ run, ms })) as unknown as typeof setTimeout;
  try {
    assert.equal(REOPEN_WAIT_MS, 4_000);
    for (const [name, answer, meanwhile, then] of [
      ['a late answer is stored', () => late.clone(), undefined, jwt(now + 7777, 'kenji')],
      ['a late refusal forgets the login', refused, undefined, null],
      ['a late answer after a switch', () => late.clone(), login('ada', 7200), jwt(now + 7200, 'ada')],
      ['a late refusal after a switch', refused, login('ada', 7200), jwt(now + 7200, 'ada')],
      ['a late answer after a new log-in', () => late.clone(), login('kenji', 7100, 1), jwt(now + 7100, 'kenji')],
      ['a late refusal after a new log-in', refused, login('kenji', 7100, 1), jwt(now + 7100, 'kenji')],
      ['a late answer after a sign-out', () => late.clone(), null, null],
    ] as const) {
      timers.length = 0;
      store.set('hub:account', JSON.stringify(login('kenji', 7200)));
      const reply = heldReply();
      let asked = 0;
      globalThis.fetch = (() => { asked += 1; return reply.promise; }) as typeof fetch;
      const opening = reopen();
      await settled();
      assert.deepEqual(timers.map((timer) => timer.ms).sort(), [AUTH_TIMEOUT_MS, 4_000], name);
      timers.find((timer) => timer.ms === 4_000)!.run();
      assert.equal((await opening)?.token, jwt(now + 7200, 'kenji'), `${name}: goes on with the token it has`);
      if (meanwhile) store.set('hub:account', JSON.stringify(meanwhile));
      if (meanwhile === null) store.delete('hub:account');
      reply.resolve(answer());
      await settled();
      assert.equal(kept(), then, name);
      assert.equal(asked, 1, name);
    }
    // With minutes left there is nothing to go on with: the full wait, then the form.
    timers.length = 0;
    store.set('hub:account', JSON.stringify(login('kenji', 60)));
    globalThis.fetch = (() => new Promise(() => undefined)) as typeof fetch;
    const opening = assert.rejects(reopen(), isAuth('form', /reach the hub server/));
    await settled();
    assert.deepEqual(timers.map((timer) => timer.ms), [AUTH_TIMEOUT_MS]);
    timers[0]!.run();
    await opening;
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  store.clear();
  tab.clear();
}

// §6: without an answer nobody knows whether the yes was stored, so the launch stops. A hub without the call goes on.
{
  const says = (error: unknown) => storeMatureYes({ rpc: async () => { throw error; } }, 'token');
  for (const error of [new TypeError('Failed to fetch'), new HubSdkError('timeout', 'x'), new HubSdkError('rpc_failed', 'x', 503), new HubSdkError('unauthorized', 'x')]) {
    await assert.rejects(says(error), (thrown: unknown) => thrown === error);
  }
  await says(new HubSdkError('rpc_failed', 'RPC function not found', 404));
}

// An old tab signs out after another tab has switched to ada: ada and ada's look stay, this tab's games go.
{
  const uid = (id: string) => `h.${Buffer.from(JSON.stringify({ exp: now + 7200, uid: id })).toString('base64url')}.s`;
  const ada = JSON.stringify({ token: uid('ada'), refreshToken: jwt(now + 86400), username: 'ada' });
  for (const [name, leave] of [
    ['an account', () => leaveAccount(async () => undefined, 'kenji')],
    ['a guest', async () => signOut(true, 'guest-1')],
  ] as const) {
    store.set('hub:account', ada);
    store.set('hub.look.v1', 'ada’s look');
    tab.set('hub:trip', 'the old tab’s trip');
    await leave();
    assert.equal(store.get('hub:account'), ada, name);
    assert.equal(store.get('hub.look.v1'), 'ada’s look', name);
    assert.equal(tab.has('hub:trip'), false, name);
  }
  tab.set('hub:trip', 'x');
  signOut(false, 'ada');
  assert.deepEqual([store.has('hub:account'), store.has('hub.look.v1'), tab.has('hub:trip')], [false, false, false], 'ada signs out');
}

// §3.6: signing out ends the game sessions first, waits 3 s at most, and clears this browser either way.
{
  const HERE = 'You are signed out here. Close any open game tabs on this computer.';
  const realTimeout = globalThis.setTimeout;
  const settled = () => new Promise<void>((resolve) => void realTimeout(resolve, 5));
  const player = () => {
    remember();
    store.set('hub.look.v1', 'x');
    tab.set('hub:nobu:session', '{"token":"t"}');
  };
  const cleared = () => !store.has('hub:account') && !store.has('hub.look.v1') && !tab.has('hub:nobu:session');

  player();
  let asked = 0;
  await leaveAccount(async () => { asked += 1; assert.ok(store.has('hub:account'), 'the hub is told first'); });
  assert.equal(asked, 1);
  assert.ok(cleared());
  assert.equal(takeSignedOutNotice(), '', 'the hub ended the games: nothing to say');

  player();
  await leaveAccount(async () => { throw new TypeError('Failed to fetch'); });
  assert.ok(cleared(), 'signed out here even if the hub did not answer');
  assert.equal(takeSignedOutNotice(), HERE);
  assert.equal(SIGNED_OUT_HERE, HERE);
  assert.equal(takeSignedOutNotice(), '', 'once');

  player();
  const timers: { run: () => void; ms: number }[] = [];
  globalThis.setTimeout = ((run: () => void, ms: number) => timers.push({ run, ms })) as unknown as typeof setTimeout;
  try {
    let done = false;
    void leaveAccount(() => new Promise(() => undefined)).then(() => { done = true; });
    await settled();
    assert.deepEqual([done, timers.map((timer) => timer.ms)], [false, [3_000]]);
    assert.equal(SIGN_OUT_WAIT_MS, 3_000);
    timers[0]!.run();
    await settled();
    assert.ok(done && cleared(), 'a call that hangs ends after 3 s');
    assert.equal(takeSignedOutNotice(), HERE);
  } finally {
    globalThis.setTimeout = realTimeout;
  }

  // The button in core/shell.ts, which needs WebGL to run: a guest is not signing out, so nobody is told.
  const shell = readFileSync(new URL('../src/core/shell.ts', import.meta.url), 'utf8');
  const button = /signOutButton\.addEventListener\('click'[\s\S]*?\n {6}\}\);/.exec(shell)?.[0] ?? '';
  assert.match(button, /if \(!session\.username\) \{[^}]*leaveGuest\(session\.userId\);\s+window\.location\.reload\(\);\s+return;\s+\}/);
  assert.match(button, /leaveAccount\(async \(\) => session\.client\.rpc\('account\.sign_out'[\s\S]*, session\.userId\)\s+\.then\(\(\) => window\.location\.reload\(\)\)/);
}
console.log('auth resume ok');
