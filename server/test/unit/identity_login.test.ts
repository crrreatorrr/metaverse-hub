// Where a login gets its time, and every place that refuses one from before a password reset
// (docs/contracts/sign-in-import.md §4.3 to §4.5). server/test/dup/identity.ts makes the same attacks
// against a real Nakama, also after a restart.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadModule, plain, type CtxInput, type LoadedModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const GUEST = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';
const T0 = 1_800_000_000; // epoch second at which each hook starts
const TICKET = '0123456789abcdef0123456789abcdef';
const DEVICE = 'device-123';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const LOGIN_OK = 'SELECT game.login_ok(';
const hub: CtxInput = { userId: USER, vars: { scope: 'hub', auth_at: '1799999000' }, userSessionExp: T0 + 7200 };
const game: CtxInput = { userId: USER, vars: { scope: 'game', game: 'nobu', sid: SID, ranked: '0', auth_at: '1799999000' }, userSessionExp: T0 + 7200 };
const LOGIN = 1_799_999_000;
type Answer = { error?: string } & Record<string, unknown>;
type Data = Record<string, unknown>;
const varsOf = (data: Data) => plain((data.account as { vars: Record<string, string> }).vars);

/** Every SQL statement and every log-in takes ten seconds of the server's clock, so a late reading of it shows. */
function load(): LoadedModule {
  const mod = loadModule({ clock: T0 * 1000 });
  const slow = mod.nk.sqlQuery as (sql: string, args: unknown[]) => unknown;
  mod.nk.sqlQuery = (sql: string, args: unknown[]) => { mod.clock!.now += 10_000; return slow(sql, args); };
  return mod;
}
const revoked = (mod: LoadedModule) => mod.nk.onSql(LOGIN_OK, () => [{ result: 'false' }]);
const broken = (mod: LoadedModule) => mod.nk.onSql(LOGIN_OK, () => { throw new Error('connection refused'); });
const asked = (mod: LoadedModule, text: string) => mod.nk.sqlCalls.filter((c) => c.sql.includes(text) && c.args.length).map((c) => plain(c.args));
const refresh = (claims: unknown): Data => ({ token: ['{}', JSON.stringify(claims), 'x'].map((p) => Buffer.from(p).toString('base64url')).join('.') });

// ---- every log-in carries the second at which it started, whatever the client sends
{
  const mod = load();
  const forged = { scope: 'game', auth_at: '9999999999', admin: '1' };
  const device = mod.before('registerBeforeAuthenticateDevice', {}, { account: { id: DEVICE, vars: forged } });
  assert.deepEqual(varsOf(device), { scope: 'hub', auth_at: String(T0) });
  const login = mod.before('registerBeforeAuthenticateEmail', {}, { account: { email: '', password: 'x', vars: forged }, username: 'pat', create: false });
  assert.deepEqual(varsOf(login), { scope: 'hub', auth_at: String(T0) });
}
{
  // The ticket: first the clock, then the burn. The burn takes ten seconds here. Read after it, a reset in
  // between would find the ticket used and the login would still get a time after the cutoff.
  const mod = load();
  mod.nk.onSql('UPDATE game.auth_ticket SET used_at', () => [{ user_id: USER, game: 'nobu', session_id: SID, ranked: false }]);
  const entered = mod.before('registerBeforeAuthenticateCustom', {}, { account: { id: `t:${TICKET}`, vars: { game: 'nobu', auth_at: '9999999999' } } });
  assert.ok(mod.clock!.now >= (T0 + 10) * 1000, 'the burn took its time');
  assert.deepEqual(varsOf(entered), { scope: 'game', game: 'nobu', sid: SID, ranked: '0', auth_at: String(T0) });
}
{
  // A sign-up: the password rule of account.claim. A log-in is not checked, or an old password could not log in.
  const mod = load();
  const signUp = (password: string, create = true) => mod.before('registerBeforeAuthenticateEmail', {}, { account: { email: 'pat@example.com', password }, username: 'pat_01', create });
  signUp('p'.repeat(72));
  assert.throws(() => signUp('p'.repeat(73)), { message: 'bad_password', code: 3 });
  assert.throws(() => signUp('é'.repeat(37)), { message: 'bad_password', code: 3 });
  signUp('p'.repeat(128), false);
}

// ---- refresh
{
  const mod = load();
  const token = refresh({ uid: USER, iat: LOGIN + 50, vrs: { scope: 'hub', auth_at: String(LOGIN) } });
  const kept = mod.before('registerBeforeSessionRefresh', {}, { ...token, vars: { scope: 'hub', auth_at: '9999999999' } });
  assert.deepEqual(plain(kept), token, 'the variables a client sends are dropped');
  assert.deepEqual(asked(mod, LOGIN_OK), [[USER, LOGIN]]);
  // A login from before auth_at existed: the new token gets the time of the login, or it would count from this refresh.
  const old = refresh({ uid: USER, iat: LOGIN, vrs: { scope: 'game', game: 'nobu' } });
  assert.deepEqual(plain(mod.before('registerBeforeSessionRefresh', {}, { ...old, vars: { scope: 'hub' } })), { ...old, vars: { scope: 'game', game: 'nobu', auth_at: String(LOGIN) } });
  const bare = refresh({ uid: USER, iat: LOGIN });
  assert.deepEqual(plain(mod.before('registerBeforeSessionRefresh', {}, { ...bare })), { ...bare, vars: { auth_at: String(LOGIN) } });
  for (const junk of [{ token: 'junk' }, {}, refresh({ iat: 1 })]) assert.throws(() => mod.before('registerBeforeSessionRefresh', {}, junk), { message: 'unauthenticated', code: 16 });
  revoked(mod);
  assert.throws(() => mod.before('registerBeforeSessionRefresh', {}, { ...token }), { message: 'unauthenticated', code: 16 });
  // The database being away must not sign anybody out: no code 16.
  broken(mod);
  assert.throws(() => mod.before('registerBeforeSessionRefresh', {}, { ...token }), (e: { code?: number; message: string }) => e.code === undefined && e.message === 'connection refused');
}

// ---- link, unlink and delete
const HOOKS = ['BeforeLinkDevice', 'BeforeUnlinkDevice', 'BeforeLinkEmail', 'BeforeUnlinkEmail', 'BeforeDeleteAccount'];
const GUESTS_ONLY = ['BeforeLinkDevice', 'BeforeLinkEmail', 'BeforeUnlinkEmail'];
const body = { id: DEVICE, email: 'pat@example.com', password: 'correct horse' };
for (const name of HOOKS) {
  const mod = load();
  const run = (who: CtxInput) => plain(mod.before(`register${name}`, who, { ...body }));
  const through = name === 'BeforeDeleteAccount' ? undefined : body; // Nakama ignores that one's answer.
  mod.nk.accounts.set(USER, { user: { userId: USER, username: 'guest_1' }, devices: [{ id: DEVICE }] });
  assert.deepEqual(run(hub), through, `${name}: a guest may`);
  assert.deepEqual(asked(mod, LOGIN_OK)[0], [USER, LOGIN], name);
  mod.nk.accounts.set(USER, { user: { userId: USER, username: 'pat' }, email: 'pat@example.com', devices: [] });
  if (GUESTS_ONLY.includes(name)) assert.throws(() => run(hub), { message: 'account_claimed', code: 3 }, name);
  else assert.deepEqual(run(hub), through, `${name}: so may an account with an email`);
  revoked(mod);
  assert.throws(() => run(hub), { message: 'unauthenticated', code: 16 }, `${name} with a login from before a reset`);
  assert.throws(() => run(game), { message: 'not_hub_session', code: 3 }, `${name}: the scope comes first`);
  broken(mod);
  assert.throws(() => run(hub), /connection refused/, name);
}
{
  const mod = load();
  mod.nk.accounts.set(USER, { user: { userId: USER, username: 'guest_1' }, devices: [] });
  for (const password of ['short', 'p'.repeat(73), undefined]) assert.throws(() => mod.before('registerBeforeLinkEmail', hub, { email: 'pat@example.com', password }), { message: 'bad_password', code: 3 }, String(password));
}

// ---- portal.enter
{
  const mod = load();
  mod.nk.onSql(/hub_gate/, [{ result: '[]' }]);
  mod.nk.onSql(/epoch FROM now\(\)/, [{ ms: '1800000000000' }]);
  mod.nk.onSql('game.claim_portal_rate(', [{ result: '{"ok":true}' }]);
  mod.nk.onSql('game.open_portal(', [{ result: JSON.stringify({ ok: true, exp: T0 + 60 }) }]);
  const enter = () => mod.call<Answer>('portal.enter', hub, { game: 'nobu', ranked: false });
  assert.match(String(enter().ticket), /^[0-9a-f]{32}$/);
  const [stored] = asked(mod, 'game.portal_ticket_store(');
  assert.deepEqual([stored![1], stored![2], stored![4], stored![5], stored![6]], [USER, 'nobu', false, T0 + 60, LOGIN]);
  // The reset came after the first check: the ticket is not stored, and its text does not leave the server.
  mod.nk.onSql('game.portal_ticket_store(', [{ result: 'false' }]);
  assert.deepEqual(plain(enter()), { error: 'unauthorized', message: 'unauthorized' });
  // It came before: nothing is opened, so nothing the owner has open is closed.
  const opened = asked(mod, 'game.open_portal(').length;
  revoked(mod);
  assert.equal(enter().error, 'unauthorized');
  assert.equal(asked(mod, 'game.open_portal(').length, opened);
  broken(mod);
  assert.equal(enter().error, 'rpc_failed', 'the database being away is not a refusal');
}

// ---- recovery.create
{
  const mod = load();
  let answer: unknown = { ok: true };
  mod.nk.onSql('game.recovery_create_checked(', () => [{ result: JSON.stringify(answer) }]);
  assert.match(String(mod.call<Answer>('recovery.create', hub, {}).code), /^[0-9A-F-]{19}$/);
  assert.equal(asked(mod, 'game.recovery_create_checked(')[0]![2], LOGIN);
  answer = { error: 'recovery_exists' };
  assert.equal(mod.call<Answer>('recovery.create', hub, {}).error, 'recovery_exists');
  answer = { error: 'unauthorized' };
  assert.deepEqual(plain(mod.call('recovery.create', hub, {})), { error: 'unauthorized', message: 'unauthorized' }, 'no code in the answer');
  revoked(mod);
  const before = asked(mod, 'game.recovery_create_checked(').length;
  assert.equal(mod.call<Answer>('recovery.create', hub, {}).error, 'unauthorized');
  assert.equal(asked(mod, 'game.recovery_create_checked(').length, before);
}

// ---- recovery.redeem: a guest's device moves to the account of the code
function redeemScene(moves: () => Record<string, unknown>[]) {
  const mod = load();
  const calls: string[] = [];
  const minted: Record<string, string>[] = [];
  mod.nk.accounts.set(GUEST, { user: { userId: GUEST, username: 'guest_2' }, devices: [{ id: DEVICE }] });
  mod.nk.accounts.set(USER, { user: { userId: USER, username: 'pat' }, devices: [] });
  mod.nk.onSql('game.recovery_consume(', () => { calls.push('consume'); return [{ result: JSON.stringify({ ok: true, userId: USER }) }]; });
  mod.nk.onSql('game.recovery_move_device(', (args) => {
    if (!args.length) return [];
    calls.push('move');
    assert.deepEqual([...args], [USER, GUEST, sha256(DEVICE), T0], 'checked against the second the call started, and the device id not in clear');
    return moves();
  });
  mod.nk.onSql(/^SELECT game\.recovery_release\(/, () => { calls.push('release'); return [{ result: '{"ok":true}' }]; });
  Object.assign(mod.nk, {
    linkCustom() { calls.push('hold'); },
    linkDevice() { calls.push('linkDevice'); },
    unlinkDevice() { calls.push('unlinkDevice'); },
    authenticateTokenGenerate(_user: string, _name: string, _exp: unknown, vars: Record<string, string>) { calls.push('mint'); minted.push({ ...vars }); return { token: 'tok', exp: 0 }; },
  });
  const redeem = () => plain(mod.call<Answer>('recovery.redeem', { userId: GUEST, vars: { scope: 'hub', auth_at: String(T0 - 5) } }, { code: '0123-4567-89AB-CDEF', deviceId: DEVICE }));
  return { mod, calls, minted, redeem };
}
{
  const run = redeemScene(() => [{ result: 'true' }]);
  assert.deepEqual(run.redeem(), { restored: true, userId: USER, token: 'tok' });
  assert.deepEqual(run.calls, ['consume', 'hold', 'move', 'mint'], 'no moment in which the device is on neither account');
  assert.deepEqual(run.minted, [{ scope: 'hub', auth_at: String(T0) }], 'the start of the call, not its end');
}
{
  // The device had left the guest meanwhile: the code works again.
  const run = redeemScene(() => [{ result: 'false' }]);
  assert.equal(run.redeem().error, 'restore_failed');
  assert.deepEqual(run.calls, ['consume', 'hold', 'move', 'release']);
}
for (const moves of [() => [{ result: 'false' }], () => { throw new Error('deadlock'); }]) {
  // A reset is why: the code was deleted, and nothing may bring it back.
  const run = redeemScene(moves);
  revoked(run.mod);
  assert.equal(run.redeem().error, 'restore_failed');
  assert.deepEqual(run.calls, ['consume', 'hold', 'move']);
}

// ---- account.sign_out
{
  const mod = load();
  assert.deepEqual(plain(mod.call('account.sign_out', hub, {})), { ok: true });
  assert.deepEqual(asked(mod, 'game.account_sign_out('), [[USER]]);
  assert.equal(mod.call<Answer>('account.sign_out', game, {}).error, 'not_hub_session');
  assert.equal(mod.call<Answer>('account.sign_out', {}, {}).error, 'unauthorized');
  revoked(mod);
  assert.equal(mod.call<Answer>('account.sign_out', hub, {}).error, 'unauthorized', 'an old login cannot throw the owner out of a game');
  assert.equal(asked(mod, 'game.account_sign_out(').length, 1);
}

// ---- profile.get: who the player is, and how their game session stands
{
  const mod = load();
  mod.nk.onSql(/game\.verse_wallet/, [{ result: JSON.stringify({ balance: 0, earned: [] }) }]);
  mod.nk.onSql(/epoch FROM now\(\)/, [{ ms: String(T0 * 1000) }]);
  const account = { name: 'pat', guest: false, matureOk: true };
  const session = { state: 'open', leaseUntil: T0 * 1000 + 5 };
  mod.nk.onSql(/^SELECT game\.account_view\(/, (args) => [{ result: JSON.stringify({ account, session: args[1] ? session : null }) }]);
  const inGame = plain(mod.call<Answer>('profile.get', game, {}));
  assert.deepEqual([inGame.account, inGame.session], [account, session]);
  const inHub = plain(mod.call<Answer>('profile.get', hub, {}));
  assert.deepEqual([inHub.account, 'session' in inHub], [account, false]);
  assert.deepEqual(asked(mod, 'SELECT game.account_view('), [[USER, SID], [USER, null]]);
  for (const who of [hub, game]) for (const name of ['identity.v1', 'import.v1']) assert.ok((mod.call<{ features: string[] }>('profile.get', who, {})).features.includes(name));
  // The read fails: the rest of the profile still works, and nothing is guessed.
  for (const answer of [() => { throw new Error('away'); }, () => []]) {
    mod.nk.onSql(/^SELECT game\.account_view\(/, answer);
    const rest = plain(mod.call<Answer>('profile.get', game, {}));
    assert.deepEqual([rest.playerId, 'account' in rest, 'session' in rest], [USER, false, false]);
    assert.ok(mod.logger.lines.some((l) => l.level === 'warn' && l.message.startsWith('account view failed')));
  }
}

console.log('identity login: ok');
