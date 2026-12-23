/**
 * Username accounts from the hub login page. Sign-up claims the device guest
 * with `account.claim`; log-in is Nakama email auth by username. Both must
 * mint hub-scoped sessions only, and refresh must keep that scope.
 */
import assert from 'node:assert/strict';
import { SERVER_KEY, authenticate, call, ensureNakama, guest, num, openGame, sqlId } from './harness.ts';

type TestFn = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

const BASE = process.env.NAKAMA_URL ?? 'http://127.0.0.1:7350';
const BASIC = `Basic ${Buffer.from(`${SERVER_KEY}:`).toString('base64')}`;
const PASSWORD = 'correct-horse-1';

interface Session {
  status: number;
  token?: string;
  refresh_token?: string;
  message?: string;
}

function claims(token: string): { uid: string; vrs?: Record<string, string> } {
  const part = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(part, 'base64url').toString()) as { uid: string; vrs?: Record<string, string> };
}

async function post(path: string, body: object): Promise<Session> {
  const response = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: BASIC, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  return { status: response.status, ...(text ? (JSON.parse(text) as object) : {}) };
}

/** A raw Nakama account request with a session token, as a game page holding that token could send it. */
async function account(token: string, method: 'POST' | 'DELETE', path: string, body?: object): Promise<Session> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  return { status: response.status, ...(text ? (JSON.parse(text) as object) : {}) };
}

function devices(userId: string): number {
  return num(`SELECT count(*) FROM user_device WHERE user_id = '${sqlId(userId)}'`);
}

function hasEmail(userId: string): boolean {
  return num(`SELECT count(*) FROM users WHERE id = '${sqlId(userId)}' AND email IS NOT NULL`) === 1;
}

function exists(userId: string): boolean {
  return num(`SELECT count(*) FROM users WHERE id = '${sqlId(userId)}'`) === 1;
}

function assertHubOnly(result: Session, what: string): void {
  assert.ok(result.status >= 400, `${what} answered ${result.status}`);
  assert.match(result.message ?? '', /not_hub_session/, `${what}: ${JSON.stringify(result)}`);
}

function logIn(username: string, password: string, vars?: Record<string, string>): Promise<Session> {
  const query = new URLSearchParams({ create: 'false', username });
  return post(`/v2/account/authenticate/email?${query}`, vars ? { email: '', password, vars } : { email: '', password });
}

function names(): { username: string; email: string } {
  const tag = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  return { username: `u${tag}`, email: `u${tag}@example.com` };
}

export async function runAccounts(test: TestFn): Promise<void> {
  await ensureNakama();

  await test('accounts', 'claim keeps the guest and logs in by username', async () => {
    const deviceId = crypto.randomUUID();
    const before = await authenticate(deviceId);
    const { username, email } = names();
    const claimed = await call('account.claim', { username: username.toUpperCase(), email, password: PASSWORD }, before.token);
    assert.equal(claimed.body.claimed, true, JSON.stringify(claimed.body));
    assert.equal(claimed.body.username, username);

    const session = await logIn(username, PASSWORD);
    assert.equal(session.status, 200, session.message);
    assert.ok(session.token && session.refresh_token);
    assert.equal(claims(session.token).uid, before.userId, 'login opens the claimed guest');
    assert.equal(claims(session.token).vrs?.scope, 'hub');

    const again = await authenticate(deviceId);
    assert.notEqual(again.userId, before.userId, 'the device id no longer opens the account');

    const second = await call('account.claim', { username: `${username}x`, email: `x${email}`, password: PASSWORD }, before.token);
    assert.equal(second.body.error, 'account_claimed');
  });

  await test('accounts', 'claim validates and reports clashes', async () => {
    const owner = await guest();
    const { username, email } = names();
    assert.equal((await call('account.claim', { username, email, password: PASSWORD }, owner.token)).body.claimed, true);

    const other = await guest();
    const cases: [object, string][] = [
      [{ username: 'ab', email: `z${email}`, password: PASSWORD }, 'bad_username'],
      [{ username: 'has space', email: `z${email}`, password: PASSWORD }, 'bad_username'],
      [{ username: `n${username}`, email: 'not-an-email', password: PASSWORD }, 'bad_email'],
      [{ username: `n${username}`, email: `z${email}`, password: 'short' }, 'bad_password'],
      [{ username, email: `z${email}`, password: PASSWORD }, 'username_taken'],
      [{ username: `n${username}`, email, password: PASSWORD }, 'email_taken'],
    ];
    for (const [body, code] of cases) {
      const result = await call('account.claim', body, other.token);
      assert.equal(result.body.error, code, `${JSON.stringify(body)} -> ${JSON.stringify(result.body)}`);
    }
    const account = await fetch(`${BASE}/v2/account`, { headers: { Authorization: `Bearer ${other.token}` } });
    const user = ((await account.json()) as { user: { username: string } }).user;
    assert.notEqual(user.username, `n${username}`, 'username is reverted when the email clashes');
  });

  await test('accounts', 'login rejects a wrong password and unknown user', async () => {
    const owner = await guest();
    const { username, email } = names();
    await call('account.claim', { username, email, password: PASSWORD }, owner.token);
    assert.equal((await logIn(username, 'wrong-password')).status, 401);
    assert.ok((await logIn(`${username}zz`, PASSWORD)).status >= 400);
  });

  await test('accounts', 'email auth and refresh cannot pick a game scope', async () => {
    const owner = await guest();
    const { username, email } = names();
    await call('account.claim', { username, email, password: PASSWORD }, owner.token);
    const forged = { scope: 'game', game: 'sproto', sid: crypto.randomUUID(), ranked: '1' };

    const session = await logIn(username, PASSWORD, forged);
    assert.equal(session.status, 200, session.message);
    assert.deepEqual(claims(session.token ?? '').vrs, { scope: 'hub' });
    const event = await call('session.event', { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60 }, key: crypto.randomUUID() }, session.token);
    assert.ok(event.body.error, 'a login token cannot report game events');

    const refreshed = await post('/v2/account/session/refresh', { token: session.refresh_token, vars: forged });
    assert.equal(refreshed.status, 200, refreshed.message);
    assert.deepEqual(claims(refreshed.token ?? '').vrs, { scope: 'hub' });

    const portal = await call('portal.enter', { game: 'sproto', ranked: false }, refreshed.token);
    assert.ok(portal.body.ticket, `account opens a portal: ${JSON.stringify(portal.body)}`);
  });

  await test('accounts', 'device guest refresh works and stays hub', async () => {
    const response = await fetch(`${BASE}/v2/account/authenticate/device?create=true`, {
      method: 'POST',
      headers: { Authorization: BASIC, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: crypto.randomUUID() }),
    });
    const device = (await response.json()) as Session;
    const refreshed = await post('/v2/account/session/refresh', { token: device.refresh_token });
    assert.equal(refreshed.status, 200, refreshed.message);
    assert.equal(claims(refreshed.token ?? '').vrs?.scope, 'hub');
  });

  await test('accounts', 'fresh username account is hub scoped', async () => {
    const { username, email } = names();
    const query = new URLSearchParams({ create: 'true', username });
    const created = await post(`/v2/account/authenticate/email?${query}`, { email, password: PASSWORD, vars: { scope: 'game' } });
    assert.equal(created.status, 200, created.message);
    assert.deepEqual(claims(created.token ?? '').vrs, { scope: 'hub' });
    assert.equal((await logIn(username, PASSWORD)).status, 200);
  });

  // A portal hands a game page a game-scope token. Device and email log-ins mint hub scope, so a
  // game token that could link either one would turn itself into lasting hub access.
  await test('accounts', 'a game session cannot link its own device', async () => {
    const owner = await guest();
    const game = await openGame(owner.token, 'nobu');
    const planted = crypto.randomUUID();
    assertHubOnly(await account(game.gameToken, 'POST', '/v2/account/link/device', { id: planted }), 'link device');
    assert.equal(devices(owner.userId), 1);
    assert.notEqual((await authenticate(planted)).userId, owner.userId, 'the planted device opens the victim with hub scope');
  });

  await test('accounts', 'a game session cannot unlink a device', async () => {
    const deviceId = crypto.randomUUID();
    const owner = await authenticate(deviceId);
    // A second device: Nakama itself refuses to unlink an account's last one.
    assert.equal((await account(owner.token, 'POST', '/v2/account/link/device', { id: crypto.randomUUID() })).status, 200);
    const game = await openGame(owner.token, 'nobu');
    assertHubOnly(await account(game.gameToken, 'POST', '/v2/account/unlink/device', { id: deviceId }), 'unlink device');
    assert.equal(devices(owner.userId), 2);
    assert.equal((await authenticate(deviceId)).userId, owner.userId);
  });

  await test('accounts', 'a game session cannot link or unlink an email', async () => {
    const owner = await guest();
    const game = await openGame(owner.token, 'nobu');
    const { email } = names();
    assertHubOnly(await account(game.gameToken, 'POST', '/v2/account/link/email', { email, password: PASSWORD }), 'link email');
    assert.equal(hasEmail(owner.userId), false);
    const attacker = await post('/v2/account/authenticate/email?create=false', { email, password: PASSWORD });
    assert.equal(attacker.token, undefined, 'the planted email opens the victim with hub scope');

    const linked = await account(owner.token, 'POST', '/v2/account/link/email', { email, password: PASSWORD });
    assert.equal(linked.status, 200, linked.message);
    assertHubOnly(await account(game.gameToken, 'POST', '/v2/account/unlink/email', { email, password: PASSWORD }), 'unlink email');
    assert.equal(hasEmail(owner.userId), true);
  });

  await test('accounts', 'a game session cannot delete the account', async () => {
    const owner = await guest();
    const game = await openGame(owner.token, 'nobu');
    assertHubOnly(await account(game.gameToken, 'DELETE', '/v2/account'), 'delete account');
    assert.equal(exists(owner.userId), true);
  });

  await test('accounts', 'a hub session still links and unlinks devices and email, and deletes itself', async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const owner = await authenticate(first);
    assert.equal((await account(owner.token, 'POST', '/v2/account/link/device', { id: second })).status, 200);
    assert.equal((await authenticate(second)).userId, owner.userId);
    assert.equal((await account(owner.token, 'POST', '/v2/account/unlink/device', { id: second })).status, 200);
    assert.equal(devices(owner.userId), 1);
    const { email } = names();
    assert.equal((await account(owner.token, 'POST', '/v2/account/link/email', { email, password: PASSWORD })).status, 200);
    assert.equal((await account(owner.token, 'POST', '/v2/account/unlink/email', { email, password: PASSWORD })).status, 200);
    assert.equal(hasEmail(owner.userId), false);
    assert.equal((await account(owner.token, 'DELETE', '/v2/account')).status, 200);
    assert.equal(exists(owner.userId), false);
  });

  await test('accounts', 'recovery moves a device onto the old account', async () => {
    const lost = await guest();
    const code = String((await call('recovery.create', {}, lost.token)).body.code ?? '');
    const deviceId = crypto.randomUUID();
    const fresh = await authenticate(deviceId);
    const restored = await call('recovery.redeem', { code, deviceId }, fresh.token);
    assert.equal(restored.body.restored, true, JSON.stringify(restored.body));
    assert.equal(restored.body.userId, lost.userId);
    assert.equal((await authenticate(deviceId)).userId, lost.userId, 'the device now opens the recovered account');
  });
}
