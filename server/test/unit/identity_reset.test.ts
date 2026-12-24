// Password reset by email and the login cutoff behind it (docs/contracts/sign-in-import.md §4). The SQL
// functions run against real Postgres in server/test/pg/identity.test.ts, and the attacks of §4.5 against a
// real Nakama in server/test/dup/identity.ts. Here: what the module asks for, in which order, and what it
// answers when a step fails.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModule, plain, type CtxInput, type LoadedModule } from './harness';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CALLER = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';
const S1 = '44444444-4444-4444-8444-444444444444';
const S2 = '55555555-5555-4555-8555-555555555555';
const MAIL = '66666666-6666-4666-8666-666666666666';
const TOKEN = 'ab'.repeat(32);
const PASSWORD = 'a new password';
const NOW = 1_800_000_000_000;

const hub: CtxInput = { userId: CALLER, vars: { scope: 'hub', auth_at: '1799999000' }, clientIp: '203.0.113.7' };
const game: CtxInput = { userId: CALLER, vars: { scope: 'game', game: 'nobu', sid: SID, ranked: '0' } };
const worker: CtxInput = {};
type Answer = { error?: string; message?: string } & Record<string, unknown>;
const peppered = (token: string) => createHash('sha256').update(`test-pepper:reset:${token}`).digest('hex');

interface Identity {
  TOKEN_EXPIRY_S: number;
  loginAt(ctx: unknown): number | null;
  passwordOk(password: string): boolean;
  readRefreshToken(nk: unknown, token: unknown): { userId: string; startedAt: number | null } | null;
}

/** The module with the flag and the worker's heartbeat as given. */
function load(opts: { flag?: string; worker?: boolean; allowlist?: string[] } = {}): LoadedModule {
  const mod = loadModule({ clock: NOW });
  mod.nk.onSql('FROM game.server_flags', (args) => (args[0] === 'password_reset_email' ? [{ result: JSON.stringify({ state: opts.flag ?? 'on', allowlist: opts.allowlist ?? [], percent: 0 }) }] : []));
  mod.nk.onSql(/name = 'account_mail'/, () => [{ result: String(opts.worker ?? true) }]);
  return mod;
}
const identity = (mod: LoadedModule) => mod.global.HubIdentity as unknown as Identity;
/** Arguments of any query that match. */
const inClear = (mod: LoadedModule, what: RegExp) => mod.nk.sqlCalls.filter((c) => c.args.some((arg) => what.test(String(arg)))).map((c) => c.sql);
const requests = (mod: LoadedModule) => mod.nk.sqlCalls.filter((c) => c.sql.includes('game.account_reset_request(') && c.args.length);

// ---- 7200 is Nakama's own setting, in both places it is set
{
  const seconds = identity(load()).TOKEN_EXPIRY_S;
  const config = readFileSync(join(root, 'deploy/nakama/config.yml'), 'utf8');
  const compose = readFileSync(join(root, 'server/docker-compose.yml'), 'utf8');
  assert.deepEqual([...config.matchAll(/^\s*token_expiry_sec:\s*(\d+)/gm)].map((m) => Number(m[1])), [seconds]);
  assert.deepEqual([...compose.matchAll(/--session\.token_expiry_sec[ =]"?(\d+)/g)].map((m) => Number(m[1])), [seconds]);
}

// ---- when a login started: the earlier of auth_at and the token's own time
{
  const at = identity(load()).loginAt;
  const vars = (auth_at?: string) => ({ scope: 'hub', ...(auth_at === undefined ? {} : { auth_at }) });
  assert.equal(at({ vars: vars('1000'), userSessionExp: 9200 }), 1000, 'a refreshed token has a later expiry');
  assert.equal(at({ vars: vars('3000'), userSessionExp: 9200 }), 2000);
  assert.equal(at({ vars: vars(), userSessionExp: 9200 }), 2000, 'a login from before this release');
  assert.equal(at({ vars: null, userSessionExp: 9200 }), 2000);
  assert.equal(at({ vars: vars('1000') }), 1000);
  assert.equal(at({ vars: vars() }), null, 'neither can be read');
  for (const junk of ['', 'soon', '-5', '1e3', '99999999999999999999']) assert.equal(at({ vars: vars(junk), userSessionExp: 9200 }), 2000, junk);
}

// ---- the refresh token's middle part, for every length modulo 4
{
  const mod = load();
  const read = (token: unknown) => plain(identity(mod).readRefreshToken(mod.nk, token));
  const jwt = (claims: unknown) => ['{"alg":"HS256"}', JSON.stringify(claims), 'x'].map((part) => Buffer.from(part, 'utf8').toString('base64url')).join('.');
  const lengths = new Set<number>();
  for (const pad of ['', 'a', 'ab', 'abc']) {
    const token = jwt({ tid: pad, uid: OWNER, usn: 'zoë', vrs: { scope: 'hub', auth_at: '1000' }, iat: 1500, exp: 9 });
    lengths.add(token.split('.')[1]!.length % 4);
    assert.deepEqual(read(token), { userId: OWNER, startedAt: 1000, vars: null });
  }
  assert.ok(lengths.has(0) && lengths.has(2) && lengths.has(3), 'all three lengths a token part can have');
  assert.deepEqual(read(jwt({ uid: OWNER, iat: 900, vrs: { auth_at: '1000' } })), { userId: OWNER, startedAt: 900, vars: null });
  assert.deepEqual(read(jwt({ uid: OWNER, iat: 1500, vrs: { scope: 'hub' } })), { userId: OWNER, startedAt: 1500, vars: { scope: 'hub', auth_at: '1500' } }, 'from before this release');
  assert.deepEqual(read(jwt({ uid: OWNER, iat: 1500, vrs: { auth_at: 'soon' } })), { userId: OWNER, startedAt: 1500, vars: { auth_at: '1500' } });
  assert.deepEqual(read(jwt({ uid: OWNER, vrs: null })), { userId: OWNER, startedAt: null, vars: null });
  for (const junk of [undefined, '', 'a.b', 'a.b.c', `${jwt({ uid: OWNER })}.d`, jwt({ iat: 1 }), jwt({ uid: 'me' }), jwt(null), jwt([])]) assert.equal(read(junk), null, String(junk));
}

// ---- passwords: 8 characters, 72 bytes
{
  const ok = identity(load()).passwordOk;
  assert.equal(ok('1234567'), false);
  assert.equal(ok('12345678'), true);
  assert.equal(ok('p'.repeat(72)), true);
  assert.equal(ok('p'.repeat(73)), false, 'Nakama would store no password at all');
  assert.equal(ok('🙂'.repeat(18)), true, '72 bytes');
  assert.equal(ok(`${'🙂'.repeat(18)}a`), false, '73 bytes in 37 characters');
  assert.equal(ok('é'.repeat(36)), true);
  assert.equal(ok('é'.repeat(37)), false);
}

// ---- account.reset_status: the flag and the worker's heartbeat, both
{
  for (const [flag, alive, want] of [['on', true, true], ['off', true, false], ['on', false, false], ['off', false, false]] as const) {
    const mod = load({ flag, worker: alive });
    for (const who of [hub, game]) assert.deepEqual(plain(mod.call('account.reset_status', who, {})), { available: want }, `${flag} ${alive}`);
  }
  const some = load({ flag: 'allowlist', allowlist: [OWNER] });
  assert.equal(some.call<Answer>('account.reset_status', hub, {}).available, false);
  assert.equal(some.call<Answer>('account.reset_status', { ...hub, userId: OWNER }, {}).available, true);
  assert.equal(load().call<Answer>('account.reset_status', worker, {}).error, 'unauthorized');
  // Without the migration's seed row the flag counts as off.
  const bare = loadModule();
  assert.deepEqual(plain(bare.call('account.reset_status', hub, {})), { available: false });
}

// ---- account.reset_request: one answer for everybody
{
  const mod = load();
  const ask = (identifier: unknown, who: CtxInput = hub) => plain(mod.call<Answer>('account.reset_request', who, { identifier }));
  mod.nk.onSql('game.account_reset_request(', [{ account_reset_request: '' }]);
  // Known, unknown and over the limit are the database's business. The module asks the same way and cannot tell.
  assert.deepEqual(ask('  Pat@Example.COM '), { accepted: true });
  assert.deepEqual(ask('Nobody_1'), { accepted: true });
  assert.deepEqual(requests(mod).map((c) => Buffer.from(String(c.args[1]), 'hex').toString()), ['pat@example.com', 'nobody_1'], 'trimmed and lowercased');
  assert.ok(requests(mod).every((c) => c.sql.includes("convert_from(decode($2::text, 'hex'), 'UTF8')")));
  assert.deepEqual(inClear(mod, /pat@|nobody_1/i), [], 'Nakama logs the arguments of a query that fails');
  assert.equal(new Set(requests(mod).map((c) => c.args[0])).size, 2, 'each mail has an id of its own');
  assert.deepEqual(mod.logger.lines.filter((l) => /pat@|nobody_1/i.test(l.message)), [], 'no address in the log');
}
{
  const mod = load();
  for (const bad of ['', '  ', 'ab', 'x'.repeat(21), 'two words', 'a@b', '@x.io', `${'a'.repeat(250)}@x.io`, 7, null, undefined]) {
    assert.equal(mod.call<Answer>('account.reset_request', hub, { identifier: bad }).error, 'bad_identifier', String(bad));
  }
  assert.equal(mod.call<Answer>('account.reset_request', game, { identifier: 'pat_01' }).error, 'not_hub_session');
  assert.equal(mod.call<Answer>('account.reset_request', worker, { identifier: 'pat_01' }).error, 'unauthorized');
  assert.equal(requests(mod).length, 0);
  assert.equal(mod.call<Answer>('account.reset_request', hub, { identifier: 'pat_01' }).accepted, true, 'a wrong shape uses up no try');
}
{
  // While it is not available nothing is written, for anyone, and no try is used up.
  for (const opts of [{ flag: 'off' }, { worker: false }]) {
    const mod = load(opts);
    for (let i = 0; i < 7; i += 1) assert.equal(mod.call<Answer>('account.reset_request', hub, { identifier: 'pat_01' }).error, 'reset_unavailable');
    assert.equal(requests(mod).length, 0);
  }
}
{
  // 5 an hour for one player, 20 an hour for one address.
  const mod = load();
  const user = (n: number): CtxInput => ({ ...hub, userId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` });
  const tries = (who: CtxInput, times: number) => Array.from({ length: times }, () => mod.call<Answer>('account.reset_request', who, { identifier: 'pat_01' }).error ?? 'ok');
  assert.deepEqual(tries(user(1), 6), ['ok', 'ok', 'ok', 'ok', 'ok', 'rate_limited']);
  for (const n of [2, 3, 4]) assert.deepEqual(tries(user(n), 5), Array(5).fill('ok'), 'the refused try of player 1 did not count for the address');
  assert.deepEqual(tries(user(5), 1), ['rate_limited'], 'the 21st from one address');
  assert.deepEqual(tries({ ...user(5), clientIp: '203.0.113.8' }, 1), ['ok'], 'another address');
  mod.clock!.now += 60 * 60 * 1000 + 1;
  assert.deepEqual(tries(user(1), 1), ['ok']);
}

// ---- account.reset_confirm: the order of §4.2
interface Run { mod: LoadedModule; steps: string[]; confirm(body?: Record<string, unknown>, who?: CtxInput): Answer }
/** A server where the link TOKEN belongs to OWNER, who has two devices and two open sockets. `fail` breaks one step. */
function scene(fail?: string, linkedMeanwhile = false): Run {
  const mod = load();
  const steps: string[] = [];
  const step = (name: string) => {
    steps.push(name);
    if (name === fail) throw new Error(`${name} broke`);
  };
  const devices = [{ id: 'phone-1' }, { id: 'laptop-1' }];
  // Nakama hands out a new list each time.
  mod.nk.accounts.set(OWNER, { user: { userId: OWNER, username: 'pat' }, email: 'pat@example.com', get devices() { return [...devices]; } });
  mod.nk.onSql('game.account_reset_consume(', (args) => {
    step('consume');
    return [{ result: JSON.stringify(args[0] === peppered(TOKEN) ? { userId: OWNER, email: 'pat@example.com', username: 'pat' } : { error: 'reset_invalid' }) }];
  });
  mod.nk.onSql('game.account_revoke(', (args) => {
    if (args.length) step(`revoke ${args.join()}`);
    return [{ account_revoke: '' }];
  });
  mod.nk.onSql('pg_sleep(', () => { step('wait'); return [{ result: 'false' }]; });
  const nk = mod.nk as unknown as Record<string, (...args: string[]) => unknown>;
  const real = { logout: nk.sessionLogout!, drop: nk.sessionDisconnect! };
  Object.assign(mod.nk, {
    unlinkDevice(user: string, id: string) {
      step(`unlink ${id}`);
      assert.equal(user, OWNER);
      devices.splice(devices.findIndex((d) => d.id === id), 1);
    },
    linkEmail(user: string, email: string, password: string) {
      step('password');
      assert.deepEqual([user, email, password], [OWNER, 'pat@example.com', PASSWORD]);
      if (linkedMeanwhile) devices.push({ id: 'late-1' });
    },
    sessionLogout(user: string) { step('logout'); return real.logout(user); },
    sessionDisconnect(sid: string) { step(`drop ${sid}`); return real.drop(sid); },
  });
  mod.nk.connect(OWNER, S1);
  mod.nk.connect(OWNER, S2);
  mod.nk.connect(CALLER, SID);
  return { mod, steps, confirm: (body = { token: TOKEN, password: PASSWORD }, who = hub) => plain(mod.call<Answer>('account.reset_confirm', who, body)) };
}
const REVOKE = `revoke ${OWNER}`;
{
  const run = scene();
  assert.deepEqual(run.confirm(), { reset: true, username: 'pat' }, 'and never a login');
  assert.deepEqual(run.steps, ['consume', 'unlink phone-1', 'unlink laptop-1', 'password', REVOKE, 'wait', 'logout', `drop ${S1}`, `drop ${S2}`]);
  assert.deepEqual(run.mod.nk.logouts, [{ userId: OWNER, token: '', refreshToken: '' }], 'every login of the owner, none of the caller');
  assert.ok(!run.mod.logger.lines.some((l) => l.message.includes(TOKEN) || l.message.includes(PASSWORD) || l.message.includes('pat@')), 'no secret in the log');
  assert.deepEqual(inClear(run.mod, new RegExp(`pat@|${TOKEN}|${PASSWORD}`)), [], 'nor in what Nakama logs when a query fails');
}
{
  // A device linked while the password was being changed goes too, and one more cut-off follows.
  const run = scene(undefined, true);
  assert.equal(run.confirm().reset, true);
  assert.deepEqual(run.steps.slice(3, 8), ['password', REVOKE, 'unlink late-1', REVOKE, 'wait']);
}
{
  // Whatever fails after the link is used: one answer, and no step behind it runs.
  for (const [i, broken] of ['unlink phone-1', 'password', REVOKE, 'wait', 'logout'].entries()) {
    const run = scene(broken);
    const answer = run.confirm();
    assert.deepEqual([answer.error, answer.message], ['reset_failed', 'Your password may have changed. Ask for a new link to finish.'], broken);
    assert.equal(run.steps.at(-1), broken);
    assert.equal(run.steps.includes('logout'), i === 4);
    assert.ok(run.mod.logger.lines.some((l) => l.level === 'error' && l.message.includes(OWNER)));
  }
  // One socket that cannot be closed does not keep the others open.
  const run = scene(`drop ${S1}`);
  assert.equal(run.confirm().error, 'reset_failed');
  assert.equal(run.steps.at(-1), `drop ${S2}`);
  // The database being away is a server error: the link may still be good.
  const away = scene('consume');
  assert.deepEqual([away.confirm().error, away.steps], ['rpc_failed', ['consume']]);
}
{
  // What is refused before the link is touched.
  const run = scene();
  assert.equal(run.confirm({ token: TOKEN, password: 'short' }).error, 'bad_password');
  assert.match(String(run.confirm({ token: TOKEN, password: 'p'.repeat(73) }).message), /^Passwords are 8 to 72 characters/);
  assert.equal(run.confirm(undefined, game).error, 'not_hub_session');
  assert.equal(run.confirm(undefined, worker).error, 'unauthorized');
  for (const token of ['', 'zz', TOKEN.toUpperCase(), `${TOKEN}0`, 7]) assert.equal(run.confirm({ token, password: PASSWORD }).error, 'reset_invalid', String(token));
  assert.deepEqual(run.steps, []);
  assert.equal(run.confirm({ token: 'cd'.repeat(32), password: PASSWORD }).error, 'reset_invalid');
  assert.deepEqual(run.steps, ['consume'], 'nothing happens to an account for an unknown link');
}
{
  // 10 tries in 10 minutes for one player. The next one does not reach the link.
  const run = scene();
  for (let i = 0; i < 10; i += 1) assert.equal(run.confirm({ token: TOKEN, password: 'short' }).error, 'bad_password');
  assert.equal(run.confirm().error, 'rate_limited');
  assert.deepEqual(run.steps, []);
  run.mod.clock!.now += 10 * 60 * 1000 + 1;
  assert.equal(run.confirm().reset, true);
}
{
  // 30 for one address.
  const run = scene();
  const user = (n: number): CtxInput => ({ ...hub, userId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` });
  for (let i = 0; i < 30; i += 1) assert.equal(run.confirm({ token: TOKEN, password: 'short' }, user(i % 3)).error, 'bad_password');
  assert.equal(run.confirm(undefined, user(9)).error, 'rate_limited');
}

// ---- the mail worker's two calls
{
  const mod = load();
  let given: unknown = null;
  const hashes: unknown[] = [];
  mod.nk.onSql('game.account_mail_claim(', (args) => { hashes.push(args[0]); return [{ result: JSON.stringify({ mail: given }) }]; });
  assert.deepEqual(plain(mod.call('account.mail_claim', worker, {})), { mail: null });
  given = { id: MAIL, kind: 'password_reset', to: 'pat@example.com', username: 'pat', expiresAt: NOW + 1 };
  const { mail } = plain(mod.call<{ mail: Record<string, unknown> }>('account.mail_claim', worker, {}));
  assert.match(String(mail.token), /^[0-9a-f]{64}$/);
  assert.equal(hashes[1], peppered(String(mail.token)), 'the table gets the peppered hash, the worker the token');
  assert.notEqual(hashes[0], hashes[1], 'each try makes a new token');
  assert.deepEqual(mail, { ...(given as object), token: mail.token });
  assert.ok(!mod.logger.lines.some((l) => l.message.includes(String(mail.token))));
  for (const who of [hub, game]) for (const rpc of ['account.mail_claim', 'account.mail_done']) assert.equal(mod.call<Answer>(rpc, who, { id: MAIL, ok: true }).error, 'unauthorized', rpc);
  assert.equal(hashes.length, 2);
}
{
  const mod = load();
  const seen: unknown[][] = [];
  let rows = [{ state: 'sent' }];
  mod.nk.onSql('UPDATE game.account_mail SET state = CASE', (args) => { if (args.length) seen.push([...args]); return rows; });
  const done = (body: unknown) => plain(mod.call<Answer>('account.mail_done', worker, body));
  assert.deepEqual(done({ id: MAIL, ok: true }), { ok: true });
  assert.deepEqual(done({ id: MAIL, ok: false, retry: true, error: 'smtp 451' }), { ok: true });
  assert.deepEqual(done({ id: MAIL, ok: false }), { ok: true });
  assert.deepEqual(seen, [[MAIL, true, false], [MAIL, false, true], [MAIL, false, false]]);
  for (const bad of [{}, { id: MAIL }, { id: 'x', ok: true }, { id: MAIL, ok: 'yes' }, { id: MAIL, ok: false, retry: 1 }]) assert.equal(done(bad).error, 'bad_json', JSON.stringify(bad));
  rows = [];
  assert.equal(done({ id: MAIL, ok: true }).error, 'not_found');
  // A provider's error text may name the address or carry the link.
  rows = [{ state: 'failed' }];
  done({ id: MAIL, ok: false, error: `<pat@example.com> refused https://x.io/#reset=${TOKEN}` });
  const line = mod.logger.lines.at(-1)!.message;
  assert.ok(line.includes(MAIL) && line.includes('refused') && !line.includes('pat@') && !line.includes(TOKEN), line);
}

console.log('identity reset: ok');
