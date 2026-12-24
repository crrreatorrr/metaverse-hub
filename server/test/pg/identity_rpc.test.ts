// Password reset, import, the 18+ answer and account deletion through the module's own RPCs and hooks, on a
// real Postgres (docs/contracts/sign-in-import.md §4, §5.4, §7). The races put a password reset between two
// statements of a call, where the lock tests in identity_locks.test.ts do not reach. Nakama's own part, its
// logout and its token check, is in server/test/dup/identity.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addAccount, consume, isTrue, left, logIn, minutesPass, nakama, one, redeem, refreshToken, sha, signedInGame, stateOf, view, type Login } from './identity_kit';
import { addUser, count, freshPg, gameCtx, keepOpen, openGameSession, seedTickets, setFlag } from './rig';

const fresh = freshPg('identity_rpc');
const kept = keepOpen(fresh);
const pg = { ...fresh, run: kept.run };
const { mod } = pg;
const fake = nakama(pg);
type Answer = { error?: string } & Record<string, unknown>;
interface Mail { id: string; token: string; to: string; username: string; kind: string; expiresAt: number }
const WORKER = {};
const PASSWORD = 'a brand new password';
const plainly = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const RPCS: Record<string, [id: string, body: unknown]> = {
  'open a game': ['portal.enter', { game: 'nobu', ranked: false }],
  'make a recovery code': ['recovery.create', {}],
  'open a Duel session': ['sproto.standalone_session', { app: 'sproto-duel' }],
  'answer the 18+ question': ['account.mature_set', { ok: true }],
  'sign out': ['account.sign_out', {}],
};
const HOOKS: Record<string, [id: string, body: (login: Login) => Record<string, unknown>]> = {
  'renew the login': ['registerBeforeSessionRefresh', (login) => ({ token: refreshToken(login) })],
  'unlink a device': ['registerBeforeUnlinkDevice', () => ({ id: 'some-device-1' })],
  'delete the account': ['registerBeforeDeleteAccount', () => ({})],
};
/** What each thing a hub login can do comes to: 'ok', the RPC's error, or 'refused' by a hook. */
function outcomes(login: Login, on = mod): Record<string, string> {
  const got: Record<string, string> = {};
  for (const [what, [id, body]] of Object.entries(RPCS)) got[what] = on.call<Answer>(id, login, body).error ?? 'ok';
  for (const [what, [id, body]] of Object.entries(HOOKS)) {
    try {
      on.before(id, login, body(login));
      got[what] = 'ok';
    } catch {
      got[what] = 'refused';
    }
  }
  pg.run('DELETE FROM game.account_erase WHERE user_id = $1::uuid', [login.userId]);
  return got;
}
const all = (rpcs: string, hooks: string) => Object.fromEntries([...Object.keys(RPCS).map((what) => [what, rpcs]), ...Object.keys(HOOKS).map((what) => [what, hooks])]) as Record<string, string>;
const GOOD = all('ok', 'ok');
const REFUSED = all('unauthorized', 'refused');

/** Runs `then` once, right after the module's next statement that matches. */
function rightAfter(pattern: RegExp, then: () => void): void {
  let armed = true;
  mod.nk.onSql((sql) => armed && pattern.test(sql), (args, sql) => {
    armed = false;
    const rows = kept.run(sql, args);
    then();
    return rows;
  });
}
/** A whole password reset, until its cutoff has passed. A login time read later than this is good again. */
const resetPassword = (user: string) => pg.run('SELECT game.account_revoke($1::uuid)::text AS a, pg_sleep(1.1)::text AS b', [user]);

const visitor = addAccount(pg, 'visitor');
const claimMail = () => mod.call<{ mail: Mail | null }>('account.mail_claim', WORKER, {}).mail;
const mailDone = (body: Record<string, unknown>) => plainly(mod.call<Answer>('account.mail_done', WORKER, body));
const ask = (identifier: string) => plainly(mod.call<Answer>('account.reset_request', logIn(mod, visitor), { identifier }));
const confirm = (token: string, password = PASSWORD) => plainly(mod.call<Answer>('account.reset_confirm', logIn(mod, visitor), { token, password }));
/** Asks for a mail and gets its link as the worker does. */
function linkFor(identifier: string): string {
  mod.nk.localcache.clear(); // the limit on requests per caller, which is not what these cases are about
  assert.deepEqual(ask(identifier), { accepted: true });
  const mail = claimMail();
  assert.ok(mail, `a mail for ${identifier}`);
  assert.deepEqual(mailDone({ id: mail.id, ok: true }), { ok: true });
  return mail.token;
}

// ---------------------------------------------------------------- off until somebody turns it on

{
  const available = () => mod.call('account.reset_status', logIn(mod, visitor), {}).available;
  assert.equal(available(), false, 'the flag is off after the migration');
  setFlag(pg, 'password_reset_email', 'on');
  assert.equal(available(), false, 'no worker has asked for mail yet');
  assert.equal(ask('visitor').error, 'reset_unavailable');
  assert.equal(claimMail(), null);
  assert.equal(available(), true);
  pg.run("UPDATE game.maint_sweep SET ran_at = now() - interval '6 minutes' WHERE name = 'account_mail'");
  assert.equal(available(), false, 'the worker went away');
  claimMail();
  assert.equal(count(pg, 'SELECT 1 FROM game.account_mail'), 0);
  assert.equal(available(), true);
  setFlag(pg, 'password_reset_email', 'off');
  assert.equal(available(), false, 'a worker alone does not turn it on');
  assert.equal(ask('visitor').error, 'reset_unavailable');
  setFlag(pg, 'password_reset_email', 'on');
}

// ---------------------------------------------------------------- the worker's two calls

{
  const user = addAccount(pg, 'reader', 'reader@example.test');
  const isLink = (token: string) => consume(pg, sha(`test-pepper:reset:${token}`)).userId === user;
  assert.deepEqual(ask('READER@example.test '), { accepted: true });
  assert.deepEqual(ask('nobody_at_all'), { accepted: true }, 'the same answer for nobody');
  const first = claimMail()!;
  assert.deepEqual([first.kind, first.to, first.username], ['password_reset', 'reader@example.test', 'reader']);
  assert.match(first.token, /^[0-9a-f]{64}$/);
  assert.equal(count(pg, "SELECT 1 FROM game.account_mail m WHERE strpos(m::text, $1) > 0", [first.token]), 0, 'the table never holds the link');
  assert.deepEqual(consume(pg, sha(first.token)), { error: 'reset_invalid' }, 'its hash alone is no link either');

  // Not sent, to be tried again: the row stays claimed, and is given out after two minutes with a new link.
  assert.deepEqual(mailDone({ id: first.id, ok: false, retry: true, error: 'mailbox busy' }), { ok: true });
  assert.equal(stateOf(pg, first.id), 'claimed');
  assert.equal(claimMail(), null, 'not at once');
  minutesPass(pg, 2.1);
  const second = claimMail()!;
  assert.equal(second.id, first.id);
  assert.notEqual(second.token, first.token);
  assert.deepEqual(mailDone({ id: first.id, ok: false, retry: true }), { ok: true });
  minutesPass(pg, 2.1);
  const third = claimMail()!;
  assert.equal(third.id, first.id);
  assert.ok(!isLink(first.token) && !isLink(second.token), 'the links of the earlier tries');
  assert.deepEqual(mailDone({ id: first.id, ok: true }), { ok: true });
  assert.equal(stateOf(pg, first.id), 'sent');
  assert.equal(mailDone({ id: first.id, ok: false }).error, 'not_found', 'said once');
  minutesPass(pg, 2.1);
  assert.equal(claimMail(), null, 'a sent mail is not sent again');
  assert.ok(isLink(third.token));

  // An address with everything that could break on its way into SQL.
  const odd = "o'hara\\x41ü@example.test";
  addAccount(pg, 'odd_address', odd);
  ask("O'Hara\\X41Ü@example.test");
  const oddMail = claimMail()!;
  assert.deepEqual([oddMail.to, oddMail.username], [odd, 'odd_address']);
  mailDone({ id: oddMail.id, ok: true });

  // Never to be tried again.
  ask('reader');
  const refused = claimMail()!;
  assert.deepEqual(mailDone({ id: refused.id, ok: false, error: 'no such address <reader@example.test>' }), { ok: true });
  assert.equal(stateOf(pg, refused.id), 'failed');
  minutesPass(pg, 2.1);
  assert.equal(claimMail(), null);
  assert.ok(!mod.logger.lines.some((line) => line.message.includes('reader@example.test') || line.message.includes(third.token)), 'no address and no link in the log');

  // Only the worker, which has no login.
  for (const rpc of ['account.mail_claim', 'account.mail_done']) assert.equal(mod.call<Answer>(rpc, logIn(mod, user), { id: refused.id, ok: true }).error, 'unauthorized', rpc);
  pg.run('DELETE FROM game.account_mail');
}

// ---------------------------------------------------------------- after a reset no older login is worth anything

{
  const owner = addAccount(pg, 'owner', 'owner@example.test');
  pg.run("INSERT INTO user_device (id, user_id) VALUES ('stolen-phone', $1::uuid)", [owner]);
  const old = logIn(mod, owner);
  assert.deepEqual(outcomes(old), GOOD, 'the login works before');
  pg.run('DELETE FROM game.recovery_code WHERE user_id = $1::uuid', [owner]);
  const { code } = mod.call<{ code: string }>('recovery.create', old, {});
  // A game page that is open, and a ticket on its way to one.
  const page = redeem(mod, mod.call<{ ticket: string }>('portal.enter', old, { game: 'nobu' }).ticket, 'nobu');
  const { ticket } = mod.call<{ ticket: string }>('portal.enter', old, { game: 'sproto-arcade' });

  const token = linkFor('owner@example.test');
  assert.equal(confirm(token, 'short').error, 'bad_password');
  assert.deepEqual(confirm(token), { reset: true, username: 'owner' }, 'a refused password did not use the link up');
  assert.equal(fake.passwords.get(owner), PASSWORD);
  assert.deepEqual(fake.logouts, [{ user: owner, cutoffPassed: true }], "Nakama's logout spares tokens of its own second, so the cutoff is behind it");
  assert.equal(count(pg, 'SELECT 1 FROM user_device WHERE user_id = $1::uuid', [owner]), 0, 'no device opens the account without the password');
  assert.equal(left(pg, owner), 'open=0 tickets=0 code=0 cutoff=t');

  const stillOut = (on: typeof mod, when: string) => {
    assert.deepEqual(outcomes(old, on), REFUSED, `the old login ${when}`);
    // A login from before this release has no auth_at. Its time is the token's own.
    assert.deepEqual(outcomes({ ...old, vars: { scope: 'hub' } }, on), REFUSED, `an old token without a time of its own ${when}`);
    assert.equal(outcomes(page, on)['renew the login'], 'refused', `the login of the open game page ${when}`);
    assert.throws(() => redeem(on, ticket, 'sproto-arcade'), `the ticket on its way ${when}`);
    const device = `thief-phone-${when.length}`;
    const guest = addUser(pg, `thief_${when.length}`);
    pg.run('INSERT INTO user_device (id, user_id) VALUES ($1, $2::uuid)', [device, guest]);
    assert.ok(on.call<Answer>('recovery.redeem', logIn(on, guest), { code, deviceId: device }).error, `the recovery code ${when}`);
    assert.equal(left(pg, owner), 'open=0 tickets=0 code=0 cutoff=t', when);
  };
  stillOut(mod, 'after the reset');
  const restarted = fresh.reload();
  const keptToo = keepOpen(fresh, restarted);
  nakama(pg, restarted);
  stillOut(restarted, 'after a server restart');

  assert.deepEqual(outcomes(logIn(mod, owner)), GOOD, 'a login right after the answer works');
  assert.equal(outcomes(logIn(restarted, owner), restarted)['open a game'], 'ok');
  assert.equal(confirm(token).error, 'reset_invalid', 'the link works once');
  await keptToo.close();
}

// The cutoff of step 1 is a second away at most. Whoever logs in after it, while the reset is between its steps,
// is cut off by a later one. Two cases, because each needs a cutoff of its own.
{
  // With the old password, before the new one is in place.
  const owner = addAccount(pg, 'busy_owner', 'busy@example.test');
  const token = linkFor('busy_owner');
  const link = mod.nk.linkEmail as (...args: unknown[]) => void;
  let between: Login | null = null;
  mod.nk.linkEmail = (...args: unknown[]) => {
    pg.run('SELECT pg_sleep(1.1)::text AS v');
    between = logIn(mod, owner);
    link(...args);
  };
  assert.equal(confirm(token).reset, true);
  mod.nk.linkEmail = link;
  assert.deepEqual(outcomes(between!), REFUSED, 'a login with the old password during the reset');
}
{
  // With a device that was linked after the first unlinking. It logs in after the second cutoff, and is unlinked then.
  const owner = addAccount(pg, 'busy_device', 'busy.device@example.test');
  const token = linkFor('busy_device');
  let between: Login | null = null;
  rightAfter(/SELECT game\.account_revoke\(/, () => {
    pg.run("INSERT INTO user_device (id, user_id) VALUES ('late-phone', $1::uuid); SELECT pg_sleep(1.1)::text AS v", [owner]);
    between = logIn(mod, owner);
  });
  assert.equal(confirm(token).reset, true);
  assert.equal(count(pg, "SELECT 1 FROM user_device WHERE id = 'late-phone'"), 0);
  assert.deepEqual(outcomes(between!), REFUSED, 'a login with a device linked during the reset');
}

// A reset that stops halfway leaves nobody in, and the next link finishes it.
{
  const owner = addAccount(pg, 'unlucky', 'unlucky@example.test');
  const old = logIn(mod, owner);
  signedInGame(pg, owner);
  const token = linkFor('unlucky');
  const link = mod.nk.linkEmail;
  mod.nk.linkEmail = () => { throw new Error('database is away'); };
  assert.equal(confirm(token).error, 'reset_failed');
  mod.nk.linkEmail = link;
  assert.equal(left(pg, owner), 'open=0 tickets=0 code=0 cutoff=t');
  assert.deepEqual(outcomes(old), REFUSED);
  assert.equal(confirm(token).error, 'reset_invalid');
  assert.equal(confirm(linkFor('unlucky')).reset, true);
}

// ---------------------------------------------------------------- a reset between two statements of a call

{
  const user = addAccount(pg, 'race_portal');
  rightAfter(/game\.open_portal\(/, () => resetPassword(user));
  assert.equal(mod.call<Answer>('portal.enter', logIn(mod, user), { game: 'nobu' }).error, 'unauthorized');
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t', 'portal.enter');
}
{
  const user = addAccount(pg, 'race_code');
  rightAfter(/game\.login_ok\(/, () => resetPassword(user));
  assert.equal(mod.call<Answer>('recovery.create', logIn(mod, user), {}).error, 'unauthorized');
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t', 'recovery.create');
}
{
  const user = addAccount(pg, 'race_duel');
  rightAfter(/game\.login_ok\(/, () => resetPassword(user));
  const answer = mod.call<Answer>('sproto.standalone_session', logIn(mod, user), { app: 'sproto-duel' });
  assert.deepEqual([answer.error, answer.token], ['unauthorized', undefined], 'no Duel token');
}
{
  // The ticket is used up, then the reset runs to its end, then the log-in goes on. Its time has to be from
  // before the ticket: with a later one it could be renewed for ever.
  const user = addAccount(pg, 'race_ticket');
  const { ticket } = mod.call<{ ticket: string }>('portal.enter', logIn(mod, user), { game: 'nobu' });
  rightAfter(/UPDATE game\.auth_ticket SET used_at/, () => resetPassword(user));
  const page = redeem(mod, ticket, 'nobu');
  assert.ok(!isTrue(pg, 'SELECT game.login_ok($1::uuid, $2::bigint) AS v', [user, Number(page.vars.auth_at)]), 'the time is read before the ticket is used');
  assert.equal(outcomes(page)['renew the login'], 'refused');
}
{
  // A login from before auth_at existed is renewed: checked, then the reset, then Nakama writes the new token,
  // whose own time is after the cutoff. So the renewal hands Nakama the time of the old one.
  const user = addAccount(pg, 'race_renew');
  const now = Math.floor(Date.now() / 1000);
  const old: Login = { userId: user, vars: { scope: 'hub', extra: 'kept' }, userSessionExp: now + 6000 };
  const renew = (login: Login) => mod.before('registerBeforeSessionRefresh', {}, { token: refreshToken(login), vars: { auth_at: '9999999999', scope: 'mine' } }) as { vars?: Record<string, string> };
  rightAfter(/game\.login_ok\(/, () => resetPassword(user));
  const { vars } = renew(old);
  assert.deepEqual(plainly(vars), { auth_at: String(now - 1200), scope: 'hub', extra: 'kept' }, "the time of the old token, and that token's own variables");
  assert.deepEqual(outcomes({ userId: user, vars: vars!, userSessionExp: Math.floor(Date.now() / 1000) + 7200 }), REFUSED, 'the renewed login');
  assert.equal(renew(logIn(mod, user)).vars, undefined, 'a login that has its time keeps its variables, whatever the caller sends');
}
{
  // The same for a recovery code: used up, then the reset, then the device would move.
  const user = addAccount(pg, 'race_recovery');
  const { code } = mod.call<{ code: string }>('recovery.create', logIn(mod, user), {});
  const guest = addUser(pg, 'race_recovery_guest');
  pg.run("INSERT INTO user_device (id, user_id) VALUES ('race-phone', $1::uuid)", [guest]);
  rightAfter(/game\.recovery_consume\(/, () => resetPassword(user));
  const answer = mod.call<Answer>('recovery.redeem', logIn(mod, guest), { code, deviceId: 'race-phone' });
  assert.deepEqual([answer.error, answer.token], ['restore_failed', undefined]);
  assert.equal(one(pg, "SELECT user_id AS v FROM user_device WHERE id = 'race-phone'"), guest, "the device is still the guest's");
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t', 'the code does not come back');
}
{
  // Without a reset it moves the device, and the login it makes is a good one.
  const user = addAccount(pg, 'recovers');
  const { code } = mod.call<{ code: string }>('recovery.create', logIn(mod, user), {});
  const guest = addUser(pg, 'recovers_guest');
  pg.run("INSERT INTO user_device (id, user_id) VALUES ('new-phone', $1::uuid)", [guest]);
  const answer = mod.call<{ restored?: boolean; userId?: string; token: string }>('recovery.redeem', logIn(mod, guest), { code, deviceId: 'new-phone' });
  assert.deepEqual([answer.restored, answer.userId], [true, user], JSON.stringify(answer));
  assert.equal(one(pg, "SELECT user_id AS v FROM user_device WHERE id = 'new-phone'"), user);
  const { vrs } = JSON.parse(Buffer.from(answer.token.split('.')[1]!, 'base64url').toString('utf8')) as { vrs: Record<string, string> };
  pg.run('DELETE FROM game.recovery_code WHERE user_id = $1::uuid', [user]);
  assert.deepEqual(outcomes({ ...logIn(mod, user), vars: vrs }), GOOD);
}

// ---------------------------------------------------------------- import: once, and only a note

/** Every table of schema game but the named one: its rows, as one text. */
function world(except: string): string {
  const tables = pg.run("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'game' ORDER BY 1").map((row) => row.t!).filter((table) => table !== except);
  return pg.run(tables.map((table) => `SELECT '${table}' AS t, count(*)::text AS n, md5(COALESCE(string_agg(r::text, '|' ORDER BY r::text), '')) AS h FROM game.${table} r`).join(' UNION ALL ') + ' ORDER BY 1').map((row) => `${row.t} ${row.n} ${row.h}`).join('\n');
}
{
  const user = addAccount(pg, 'importer');
  seedTickets(pg, user, 'nobu', 40);
  const ctx = gameCtx(user, 'nobu', openGameSession(pg, user, 'nobu'));
  const decide = () => plainly(mod.call<Answer>('account.import_decide', ctx, { decision: 'imported', tickets: 1000, game: 'sproto' }));
  const before = world('progress_import');
  assert.deepEqual(plainly(mod.call('account.import_get', ctx, {})), { decision: null, name: 'importer' });
  assert.deepEqual([decide(), decide()], [{ decision: 'imported', first: true }, { decision: 'imported', first: false }]);
  assert.deepEqual(plainly(mod.call('account.import_get', ctx, {})), { decision: 'imported', name: 'importer' });
  assert.deepEqual(pg.run('SELECT game_id, decision FROM game.progress_import WHERE user_id = $1::uuid', [user]), [{ game_id: 'nobu', decision: 'imported' }], 'the game of the session, not of the body');
  assert.equal(world('progress_import'), before, 'an import changes nothing else: no Tickets, Relics, items or boards');

  // Once per game and account, so the same account has its first time in the next game.
  const next = gameCtx(user, 'sproto', openGameSession(pg, user, 'sproto'));
  assert.deepEqual(plainly(mod.call('account.import_get', next, {})), { decision: null, name: 'importer' });
  assert.equal(plainly(mod.call<Answer>('account.import_decide', next, { decision: 'imported' })).first, true);
  assert.deepEqual(plainly(mod.call('account.import_get', ctx, {})), { decision: 'imported', name: 'importer' }, 'the answer for the other game stays');
  assert.equal(count(pg, 'SELECT 1 FROM game.progress_import WHERE user_id = $1::uuid', [user]), 2);
}

// A game page from before a password reset notes nothing for the account.
{
  const user = addAccount(pg, 'imports_late');
  const page = () => {
    const ctx = gameCtx(user, 'nobu', openGameSession(pg, user, 'nobu'));
    return { ...ctx, vars: { ...ctx.vars, auth_at: String(Math.floor(Date.now() / 1000)) } };
  };
  const decide = (ctx: ReturnType<typeof page>) => plainly(mod.call<Answer>('account.import_decide', ctx, { decision: 'imported' }));
  const old = page();
  resetPassword(user);
  assert.equal(decide(old).error, 'unauthorized');
  assert.equal(count(pg, 'SELECT 1 FROM game.progress_import WHERE user_id = $1::uuid', [user]), 0);
  assert.deepEqual(decide(page()), { decision: 'imported', first: true });
  assert.equal(decide(old).error, 'unauthorized', 'also when it is noted already');
}

// ---------------------------------------------------------------- the 18+ gate

{
  const user = addAccount(pg, 'adult');
  const enter = (game: string) => mod.call<Answer>('portal.enter', logIn(mod, user), { game }).error ?? 'ok';
  const answer = (ok: boolean) => mod.call('account.mature_set', logIn(mod, user), { ok });
  const since = () => one(pg, 'SELECT mature_ok_at AS v FROM game.account_identity WHERE user_id = $1::uuid', [user]);
  assert.equal(enter('peoples-bitcoin'), 'ok', 'the gate is off after the migration');
  setFlag(pg, 'portal_mature_gate', 'on');
  assert.equal(enter('nobu'), 'ok');
  const { sid } = signedInGame(pg, user);
  assert.equal(enter('peoples-bitcoin'), 'mature_required');
  assert.equal(view(pg, user, sid)!.session!.state, 'open', 'a refused entry closes nothing');
  answer(true);
  const said = since();
  assert.equal(enter('peoples-bitcoin'), 'ok');
  answer(true);
  assert.equal(since(), said, 'a second yes keeps the first time');
  resetPassword(user);
  assert.equal(enter('peoples-bitcoin'), 'ok', 'a password reset keeps the answer');
  answer(false);
  assert.equal(enter('peoples-bitcoin'), 'mature_required');
  setFlag(pg, 'portal_mature_gate', 'off');
}

// ---------------------------------------------------------------- deleting an account, and the hourly run

const asked = (user: string) => count(pg, 'SELECT 1 FROM game.account_erase WHERE user_id = $1::uuid', [user]);
/** Is the row that says who the person is gone? */
const erased = (user: string) => count(pg, 'SELECT 1 FROM game.account_identity WHERE user_id = $1::uuid', [user]) === 0;
/** An hour after the last run, with every note this many minutes old. */
const hourLater = (minutes: number) => pg.run(`UPDATE game.maint_sweep SET ran_at = now() - interval '61 minutes' WHERE name = 'account_erase';
  UPDATE game.account_erase SET asked_at = now() - $1 * interval '1 minute'`, [minutes]);
/** Somebody opens a game, which sets off the hourly run. Not held up by the limit on entries per minute. */
const anotherPlayer = () => {
  pg.run('DELETE FROM game.portal_attempt WHERE user_id = $1::uuid', [visitor]);
  assert.equal(mod.call<Answer>('portal.enter', logIn(mod, visitor), { game: 'nobu' }).error, undefined);
};
const nakamaDeletes = (user: string) => pg.run('DELETE FROM users WHERE id = $1::uuid', [user]);
const deleting = (login: Login) => mod.before('registerBeforeDeleteAccount', login, {});
const afterDelete = (login: Login) => (mod.registered.other.get('registerAfterDeleteAccount') as (ctx: unknown, logger: unknown, nk: unknown) => void)(mod.ctx(login), mod.logger, mod.nk);
/** An account with something to erase. */
function member(name: string): { user: string; login: Login } {
  const user = addAccount(pg, name);
  const login = logIn(mod, user);
  mod.call('account.mature_set', login, { ok: true });
  signedInGame(pg, user);
  return { user, login };
}

{
  // The usual way: the hook does it at once.
  const { user, login } = member('goes_at_once');
  const page = redeem(mod, mod.call<{ ticket: string }>('portal.enter', login, { game: 'nobu' }).ticket, 'nobu');
  assert.throws(() => deleting(page), 'a game page cannot delete the account');
  assert.equal(asked(user), 0);
  deleting(login);
  assert.deepEqual([asked(user), erased(user)], [1, false], 'before Nakama has deleted it: only a note');
  nakamaDeletes(user);
  afterDelete(login);
  assert.deepEqual([asked(user), erased(user)], [1, true], 'the note stays for the second clean-up');
  assert.deepEqual(outcomes(login), REFUSED, 'the login of an account that is gone');
}
{
  // Our part fails once: the hourly run does it, and until then nobody who sets it off notices.
  const { user, login } = member('hook_fails');
  deleting(login);
  nakamaDeletes(user);
  let fail = true;
  mod.nk.onSql((sql) => fail && sql.includes('game.account_erase_run('), () => { throw new Error('database is away'); });
  afterDelete(login);
  assert.deepEqual([asked(user), erased(user)], [1, false], 'the note stays');
  assert.ok(mod.logger.lines.some((line) => line.level === 'error' && line.message.includes('the hourly run repeats it')));
  hourLater(2);
  anotherPlayer();
  assert.deepEqual([asked(user), erased(user)], [1, false], 'a run that fails is not in the way of the player');
  fail = false;
  anotherPlayer();
  assert.equal(erased(user), false, 'once an hour');
  hourLater(0.5);
  anotherPlayer();
  assert.equal(erased(user), false, 'the hook itself has a minute');
  hourLater(2);
  anotherPlayer();
  assert.deepEqual([asked(user), erased(user)], [1, true]);
}
{
  // After a database dump is restored, the deletions made since then are repeated by hand: a note, and the
  // account deleted in SQL, without any hook.
  const { user } = member('back_from_a_dump');
  const written = /"(INSERT INTO game\.account_erase \(user_id\) VALUES \('<id>'\)[^"]*)"/.exec(readFileSync(new URL('../../../deploy/README.md', import.meta.url), 'utf8'))?.[1];
  assert.ok(written, 'deploy/README.md, Backups, has the note');
  // The dump may hold a finished note of the same id. It counts as new.
  pg.run("INSERT INTO game.account_erase (user_id, asked_at, erased_at) VALUES ($1::uuid, now() - interval '3 hours', now() - interval '3 hours')", [user]);
  pg.run(written.replace('<id>', user));
  nakamaDeletes(user);
  // Another note is for an account that is still there: Nakama failed, or nobody deleted it.
  const still = member('still_there').user;
  pg.run('INSERT INTO game.account_erase (user_id) VALUES ($1::uuid)', [still]);
  hourLater(2);
  anotherPlayer();
  assert.deepEqual([asked(user), erased(user), left(pg, user)], [1, true, 'open=0 tickets=0 code=0 cutoff=f']);
  assert.deepEqual([asked(still), erased(still)], [1, false], 'the account still exists: nothing is erased');
  hourLater(23 * 60);
  anotherPlayer();
  assert.equal(asked(still), 1);
  hourLater(25 * 60);
  anotherPlayer();
  assert.deepEqual([asked(still), erased(still), left(pg, still)], [0, false, 'open=1 tickets=1 code=1 cutoff=f'], 'after a day the note is dropped, and the account keeps everything');
}
{
  // A Coop battle that is still running writes the deleted player's name again. The clean-up of the next day gets it.
  const { user, login } = member('still_fighting');
  deleting(login);
  nakamaDeletes(user);
  afterDelete(login);
  pg.run(`INSERT INTO storage (collection, key, user_id, value) VALUES
      ('sproto_coop', 'ckpt:late-battle', $2::uuid, jsonb_build_object('names', jsonb_build_object($1::text, 'still_fighting'))),
      ('sproto_coop', 'ckpt:another-battle', $2::uuid, jsonb_build_object('names', jsonb_build_object($3::text, 'visitor'))),
      ('coop_verified_progress', $1, $2::uuid, '{"bosses":["b1"]}'), ('coop_verified_progress', $3, $2::uuid, '{"bosses":["b1"]}')`,
  [user, '00000000-0000-0000-0000-000000000000', visitor]);
  const written = () => pg.run("SELECT key FROM storage WHERE collection IN ('sproto_coop', 'coop_verified_progress') ORDER BY key").map((row) => row.key);
  const [theirs, both] = [['ckpt:another-battle', visitor].sort(), ['ckpt:another-battle', 'ckpt:late-battle', user, visitor].sort()];
  const erasedAgo = (hours: number) => pg.run("UPDATE game.account_erase SET erased_at = now() - $2 * interval '1 hour' WHERE user_id = $1::uuid", [user, hours]);
  const noted = () => one(pg, 'SELECT erased_at AS v FROM game.account_erase WHERE user_id = $1::uuid', [user]);
  const first = noted();
  assert.ok(first);
  hourLater(2);
  anotherPlayer();
  assert.deepEqual([written().sort(), noted()], [both, first], 'an early run does nothing, and does not put the second clean-up off');
  erasedAgo(23);
  hourLater(23 * 60);
  anotherPlayer();
  assert.deepEqual([written().sort(), asked(user)], [both, 1]);
  erasedAgo(25);
  hourLater(25 * 60);
  anotherPlayer();
  assert.deepEqual([written().sort(), asked(user)], [theirs, 0], "after a day: both rows and the note are gone, the other player's rows are not");
  pg.run("DELETE FROM storage WHERE collection IN ('sproto_coop', 'coop_verified_progress')");
}
{
  // The same run removes reset mails after a day, also when no worker ever asks for mail again.
  pg.run('DELETE FROM game.account_mail');
  const mails = [linkFor('visitor'), linkFor('visitor')].length;
  pg.run("UPDATE game.account_mail SET created_at = now() - interval '25 hours' WHERE id = (SELECT id FROM game.account_mail LIMIT 1)");
  anotherPlayer();
  assert.equal(count(pg, 'SELECT 1 FROM game.account_mail'), mails, 'once an hour');
  hourLater(2);
  anotherPlayer();
  assert.equal(count(pg, 'SELECT 1 FROM game.account_mail'), mails - 1, 'only the old one');
}
{
  // Two public lists read rows that stay. Neither names an account that is gone.
  const star = (name: string): string => {
    const user = addAccount(pg, name);
    for (const relic of ['hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown']) {
      pg.run(`WITH c AS (INSERT INTO game.relic_claim (user_id, relic_id, session_id, event_id) VALUES ($1::uuid, $2, gen_random_uuid(), gen_random_uuid()) RETURNING *)
        INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source) SELECT event_id, user_id, 'grant_relic', relic_id, 'relic' FROM c`, [user, relic]);
    }
    seedTickets(pg, user, 'nobu', 50);
    assert.ok(mod.call('tickets.exchange', gameCtx(user, 'nobu', openGameSession(pg, user, 'nobu')), { tickets: 50, key: 'swap' }).verse);
    return user;
  };
  const [goes, stays] = [star('star_goes'), star('star_stays')];
  const listed = (rpc: string, key: string): string[] => {
    mod.nk.localcache.clear();
    return (mod.call<Record<string, { userId: string }[]>>(rpc, logIn(mod, stays), {})[key] ?? []).map((row) => row.userId).sort();
  };
  const both = [goes, stays].sort();
  assert.deepEqual([listed('hub.champions', 'champions'), listed('verse.board', 'rows')], [both, both]);
  const login = logIn(mod, goes);
  deleting(login);
  nakamaDeletes(goes);
  afterDelete(login);
  assert.equal(count(pg, 'SELECT 1 FROM game.relic_claim WHERE user_id = $1::uuid', [goes]), 4, 'the history is still there');
  assert.deepEqual(listed('hub.champions', 'champions'), [stays], 'hub.champions without the deleted account');
  assert.deepEqual(listed('verse.board', 'rows'), [stays], 'verse.board without the deleted account');
}

await kept.close();
fresh.audit();
console.log('pg identity rpc ok');
