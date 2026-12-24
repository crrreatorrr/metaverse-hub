/**
 * Username accounts from the hub login page. Sign-up claims the device guest
 * with `account.claim`; log-in is Nakama email auth by username. Both must
 * mint hub-scoped sessions only, and refresh must keep that scope.
 */
import assert from 'node:assert/strict';
import { SERVER_KEY, authenticate, call, ensureNakama, guest, num, openGame, psql, sqlId } from './harness.ts';

type TestFn = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

const BASE = process.env.NAKAMA_URL ?? 'http://127.0.0.1:7350';
const BASIC = `Basic ${Buffer.from(`${SERVER_KEY}:`).toString('base64')}`;
const PASSWORD = 'correct-horse-1';
/** The outside accounts Nakama knows, as in /v2/account/link/<name>. */
export const OUTSIDE = ['apple', 'facebook', 'facebookinstantgame', 'gamecenter', 'google', 'steam'];

export interface Session {
  status: number;
  token?: string;
  refresh_token?: string;
  message?: string;
}

export interface Claims {
  uid: string;
  exp: number;
  iat: number;
  vrs?: Record<string, string>;
}

export function claims(token: string): Claims {
  const part = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(part, 'base64url').toString()) as Claims;
}

/**
 * The session variables without `auth_at`, the epoch second at which the log-in started. It has to be
 * there and be a time of just now: the hooks set it, whatever the client sent.
 */
export function varsBesideAuthAt(token: string): Record<string, string> {
  const { auth_at: authAt, ...rest } = claims(token).vrs ?? {};
  assert.match(authAt ?? '', /^\d{10}$/, 'auth_at is an epoch second');
  const age = Date.now() / 1000 - Number(authAt);
  assert.ok(age > -5 && age < 60, `auth_at is ${age} s old`);
  return rest;
}

export async function post(path: string, body: object): Promise<Session> {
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
export async function account(token: string, method: 'POST' | 'DELETE', path: string, body?: object): Promise<Session> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  return { status: response.status, ...(text ? (JSON.parse(text) as object) : {}) };
}

export function devices(userId: string): number {
  return num(`SELECT count(*) FROM user_device WHERE user_id = '${sqlId(userId)}'`);
}

export function hasEmail(userId: string): boolean {
  return num(`SELECT count(*) FROM users WHERE id = '${sqlId(userId)}' AND email IS NOT NULL`) === 1;
}

export function exists(userId: string): boolean {
  return num(`SELECT count(*) FROM users WHERE id = '${sqlId(userId)}'`) === 1;
}

function assertHubOnly(result: Session, what: string): void {
  assert.ok(result.status >= 400, `${what} answered ${result.status}`);
  assert.match(result.message ?? '', /not_hub_session/, `${what}: ${JSON.stringify(result)}`);
}

export function logIn(username: string, password: string, vars?: Record<string, string>): Promise<Session> {
  const query = new URLSearchParams({ create: 'false', username });
  return post(`/v2/account/authenticate/email?${query}`, vars ? { email: '', password, vars } : { email: '', password });
}

export function names(): { username: string; email: string } {
  const tag = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  return { username: `u${tag}`, email: `u${tag}@example.test` };
}

const WEALTH = [
  'tickets_balance', 'tickets_ledger', 'earn_window', 'idempotency', 'verse_wallet', 'verse_ledger', 'verse_earned',
  'relic_claim', 'relic_claim_pending', 'game_beaten', 'item_owned', 'item_owned_pending', 'item_ledger', 'win_record',
  'score_best', 'ranked_score',
];
const EMPTY = '0|';

/** Rows and a digest per table of everything the hub pays, grants or ranks for this player. */
function wealth(userId: string): Record<string, string> {
  const each = WEALTH.map((table) => `SELECT '${table}' AS t, count(*) || '|' || COALESCE(md5(string_agg(to_jsonb(r)::text, '' ORDER BY to_jsonb(r)::text)), '') AS v FROM game.${table} r WHERE user_id = '${sqlId(userId)}'`);
  return JSON.parse(psql(`SELECT json_object_agg(t, v) FROM (${each.join(' UNION ALL ')}) rows`)) as Record<string, string>;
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
    const forged = { scope: 'game', game: 'sproto', sid: crypto.randomUUID(), ranked: '1', auth_at: '9999999999' };

    const session = await logIn(username, PASSWORD, forged);
    assert.equal(session.status, 200, session.message);
    assert.deepEqual(varsBesideAuthAt(session.token ?? ''), { scope: 'hub' });
    const event = await call('session.event', { eventId: 'sproto.boss_defeated', data: { boss: 'tinubu', elapsed: 60 }, key: crypto.randomUUID() }, session.token);
    assert.ok(event.body.error, 'a login token cannot report game events');

    const refreshed = await post('/v2/account/session/refresh', { token: session.refresh_token, vars: forged });
    assert.equal(refreshed.status, 200, refreshed.message);
    assert.deepEqual(varsBesideAuthAt(refreshed.token ?? ''), { scope: 'hub' });
    assert.equal(claims(refreshed.token ?? '').vrs?.auth_at, claims(session.token ?? '').vrs?.auth_at, 'a refresh keeps the time of the log-in');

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
    assert.deepEqual(varsBesideAuthAt(created.token ?? ''), { scope: 'hub' });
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

  // The body is empty on purpose: without the hook Nakama answers 400 to it, and asks no other service.
  await test('accounts', 'no session links or unlinks an outside account', async () => {
    const owner = await guest();
    const game = await openGame(owner.token, 'nobu');
    for (const provider of OUTSIDE) {
      for (const way of ['link', 'unlink']) {
        for (const token of [owner.token, game.gameToken]) {
          const answer = await account(token, 'POST', `/v2/account/${way}/${provider}`, {});
          assert.deepEqual([answer.status, answer.message], [401, 'unauthenticated'], `${way} ${provider}`);
        }
      }
    }
  });

  await test('accounts', 'a hub session still links and unlinks devices, links an email once, and deletes itself', async () => {
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const owner = await authenticate(first);
    assert.equal((await account(owner.token, 'POST', '/v2/account/link/device', { id: second })).status, 200);
    assert.equal((await authenticate(second)).userId, owner.userId);
    assert.equal((await account(owner.token, 'POST', '/v2/account/unlink/device', { id: second })).status, 200);
    assert.equal(devices(owner.userId), 1);
    const { email } = names();
    assert.equal((await account(owner.token, 'POST', '/v2/account/link/email', { email, password: PASSWORD })).status, 200);
    // With an email it is an account. No session may take the email away, or it could claim the account as its own.
    const unlinked = await account(owner.token, 'POST', '/v2/account/unlink/email', { email, password: PASSWORD });
    assert.ok(unlinked.status >= 400, `unlink email answered ${unlinked.status}`);
    assert.match(unlinked.message ?? '', /account_claimed/);
    assert.equal(hasEmail(owner.userId), true);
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

  // "Imported" is a note about one game's progress, so that the question is asked once. It pays nothing.
  await test('accounts', 'an import leaves Tickets, Relics, items and boards as they were', async () => {
    const owner = await guest();
    const early = await openGame(owner.token, 'sproto');
    assert.equal((await call('account.import_get', {}, early.gameToken)).body.error, 'sign_in_required');
    assert.equal((await call('account.import_decide', { decision: 'imported' }, early.gameToken)).body.error, 'sign_in_required');

    const { username, email } = names();
    assert.equal((await call('account.claim', { username, email, password: PASSWORD }, owner.token)).body.claimed, true);
    const game = await openGame(owner.token, 'sproto');
    // One of each kind to begin with: a Relic, a pet with Tickets, and a board row.
    for (const boss of ['tinubu', 'obama']) {
      const beaten = await call('session.event', { eventId: 'sproto.boss_defeated', data: { boss, elapsed: 60 }, key: `import-${boss}` }, game.gameToken);
      assert.equal(beaten.body.error, undefined, JSON.stringify(beaten.body));
    }
    psql(`INSERT INTO game.ranked_score (user_id, board_id, variant, value) VALUES ('${sqlId(owner.userId)}', 'hpos10i_act_time', 'z1:1', 40)`);
    const before = wealth(owner.userId);
    for (const [table, count] of Object.entries(before)) {
      if (['relic_claim', 'item_owned', 'tickets_balance', 'ranked_score'].includes(table)) assert.notEqual(count, EMPTY, `${table} is empty before the import`);
    }

    const asked = await call('account.import_get', {}, game.gameToken);
    assert.deepEqual(asked.body, { decision: null, name: username });
    // Two tabs, or a retry whose first answer was lost.
    const answers = await Promise.all(Array.from({ length: 5 }, () => call('account.import_decide', { decision: 'imported', game: 'nobu' }, game.gameToken)));
    const first = answers.filter((answer) => (answer.body as { first?: boolean }).first === true);
    assert.equal(first.length, 1, JSON.stringify(answers.map((answer) => answer.body)));
    for (const answer of answers) assert.equal((answer.body as { decision?: string }).decision, 'imported', JSON.stringify(answer.body));
    assert.deepEqual((await call('account.import_get', {}, game.gameToken)).body, { decision: 'imported', name: username });
    assert.deepEqual(wealth(owner.userId), before);
    // The game comes from the token, so the body above decided nothing for NOBU.
    assert.equal(psql(`SELECT string_agg(game_id, ',') FROM game.progress_import WHERE user_id = '${sqlId(owner.userId)}'`), 'sproto');
    assert.equal((await call('account.import_decide', { decision: 'not_mine' }, game.gameToken)).body.error, 'bad_decision');
    assert.equal((await call('account.import_decide', { decision: 'imported' }, owner.token)).body.error, 'not_game_session');
  });
}
