// Password reset, sign-out, portal entry and recovery against each other, on real connections that wait for
// each other's lock (`portal:<user>`), in both orders. docs/contracts/sign-in-import.md §4.2 to §4.5, §8, §12.
import assert from 'node:assert/strict';
import { addAccount, claim, consume, hex, isTrue, left, one, request, sentLink, sha, signedInGame, stateOf, view, type Consumed } from './identity_kit';
import { addUser, count, freshPg, openGameSession, uuid, type PgSession } from './rig';

const pg = freshPg('identity_locks');
const [a, b, c]: PgSession[] = [pg.session(), pg.session(), pg.session()];
const INVALID = { error: 'reset_invalid' };
const consuming = (hash: string) => `SELECT game.account_reset_consume('${hash}')::text`;
const revoking = (user: string) => `SELECT game.account_revoke('${user}')`;
const locking = (user: string, name = 'portal') => `SELECT pg_advisory_xact_lock(hashtextextended('${name}:${user}', 0))`;
const parsed = (lines: string[]) => lines.map((line) => JSON.parse(line) as Consumed);
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** `first` runs in an open transaction; `second` starts and must wait for it. Returns what each printed. */
async function inOrder(first: string, second: string, between: () => void = () => undefined): Promise<[string[], string[]]> {
  await a!.run('BEGIN');
  const one = await a!.run(first);
  between();
  await b!.waits(second);
  await a!.run('COMMIT');
  return [one, await b!.done()];
}

/** An account whose login started now, before any reset of this test. */
function player(name: string): { user: string; login: number } {
  const user = addAccount(pg, name);
  return { user, login: Number(one(pg, 'SELECT floor(extract(epoch FROM clock_timestamp()))::bigint AS v')) };
}

// ---------------------------------------------------------------- two confirms at once

{
  // One link: the second waits for the first, then finds the link used.
  const { user } = player('one_link');
  const { hash } = sentLink(pg, 'one_link');
  signedInGame(pg, user);
  const [first, second] = await inOrder(consuming(hash), consuming(hash));
  assert.equal(parsed(first)[0]!.userId, user);
  assert.deepEqual(parsed(second), [INVALID]);
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t');
}
{
  // Two links of one account, both waiting for a third transaction before either has touched a row. If the
  // row came before the lock, each would hold its own link and want the other's.
  const { user } = player('two_links');
  const links = [sentLink(pg, 'two_links'), sentLink(pg, 'two_links')];
  await c!.run(`BEGIN; ${locking(user)}`);
  await a!.waits(consuming(links[0]!.hash));
  await b!.waits(consuming(links[1]!.hash));
  await c!.run('COMMIT');
  const answers = [...parsed(await a!.done()), ...parsed(await b!.done())];
  assert.deepEqual(answers.map((answer) => answer.userId ?? answer.error).sort(), [user, 'reset_invalid'].sort(), 'exactly one works, and no deadlock');
  assert.equal(count(pg, "SELECT 1 FROM game.account_mail WHERE user_id = $1::uuid AND token_used_at IS NOT NULL", [user]), 1);
}
// The same without a fixed order: eight confirms at once, four with each link.
for (const round of [1, 2, 3]) {
  const { user } = player(`crowd_${round}`);
  const links = [sentLink(pg, `crowd_${round}`), sentLink(pg, `crowd_${round}`)];
  const rows = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((i) => pg.runAsync(`${consuming(links[i % 2]!.hash)} AS v`)));
  const answers = rows.map((row) => JSON.parse(row[0]!.v!) as Consumed);
  assert.equal(answers.filter((answer) => answer.userId === user).length, 1, 'exactly one of eight');
  assert.equal(answers.filter((answer) => answer.error === 'reset_invalid').length, 7);
}

// ---------------------------------------------------------------- the cutoff is read with the lock held

{
  const { user, login } = player('late_lock');
  await a!.run(`BEGIN; ${locking(user)}`);
  await b!.waits(revoking(user));
  // Logins go on while the reset waits. The cutoff must be after them, not after the moment it began to wait.
  await pause(1500);
  const during = await a!.run('SELECT floor(extract(epoch FROM clock_timestamp()))::bigint');
  await a!.run('COMMIT');
  await b!.done();
  assert.ok(Number(during[0]) > login);
  assert.ok(!isTrue(pg, 'SELECT game.login_ok($1::uuid, $2::bigint) AS v', [user, Number(during[0])]), 'a login made while the reset waited is refused');
}

// ---------------------------------------------------------------- a portal ticket and a reset

const storing = (user: string, sid: string, hash: string, login: number) => `SELECT game.portal_ticket_store('${hash}', '${user}', 'nobu', '${sid}', false, extract(epoch FROM now()) + 60, ${login})`;
{
  // The reset first. The session was opened after the reset had closed the open ones, so the ticket's
  // refusal must close it.
  const { user, login } = player('ticket_late');
  const hash = hex();
  const sid = uuid(3);
  const opening = () => void pg.run(`INSERT INTO game.game_session (session_id, user_id, game_id, ranked, effects, ticket_jti, lease_until, ticket_exp)
    VALUES ($1::uuid, $2::uuid, 'nobu', false, '{}', gen_random_uuid(), now() + interval '6 hours', now() + interval '1 minute')`, [sid, user]);
  const [, stored] = await inOrder(revoking(user), storing(user, sid, hash, login), opening);
  assert.deepEqual(stored, ['f']);
  assert.equal(count(pg, 'SELECT 1 FROM game.auth_ticket WHERE user_id = $1::uuid', [user]), 0, 'no ticket after a reset');
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t');
}
{
  // The ticket first: it is there when the reset burns the tickets.
  const { user, login } = player('ticket_early');
  const sid = openGameSession(pg, user, 'nobu');
  const [stored] = await inOrder(storing(user, sid, hex(), login), revoking(user));
  assert.deepEqual(stored, ['t']);
  assert.equal(count(pg, 'SELECT 1 FROM game.auth_ticket WHERE user_id = $1::uuid AND used_at IS NOT NULL', [user]), 1);
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t');
}

// ---------------------------------------------------------------- a recovery code and a reset

const coding = (user: string, login: number) => `SELECT game.recovery_create_checked('${user}', '${hex()}', ${login})::text`;
{
  const { user, login } = player('code_late');
  const [, made] = await inOrder(revoking(user), coding(user, login));
  assert.deepEqual(parsed(made), [{ error: 'unauthorized' }]);
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t');
}
{
  const { user, login } = player('code_early');
  const [made] = await inOrder(coding(user, login), revoking(user));
  assert.deepEqual(parsed(made), [{ ok: true }]);
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t', 'the reset deletes the code');
}

// ---------------------------------------------------------------- a device on its way to the account, and a reset

const moving = (original: string, guest: string, device: string, start: number) => `SELECT game.recovery_move_device('${original}', '${guest}', '${sha(device)}', ${start})`;
const holder = (device: string) => one(pg, 'SELECT user_id AS v FROM user_device WHERE id = $1', [device]);
{
  const { user, login } = player('device_late');
  const guest = addUser(pg, 'device_late_guest');
  pg.run("INSERT INTO user_device (id, user_id) VALUES ('phone-late', $1::uuid)", [guest]);
  const [, moved] = await inOrder(revoking(user), moving(user, guest, 'phone-late', login));
  assert.deepEqual(moved, ['f']);
  assert.equal(holder('phone-late'), guest, 'the device never left the guest');
}
{
  const { user, login } = player('device_early');
  const guest = addUser(pg, 'device_early_guest');
  pg.run("INSERT INTO user_device (id, user_id) VALUES ('phone-early', $1::uuid)", [guest]);
  await a!.run('BEGIN');
  assert.deepEqual(await a!.run(moving(user, guest, 'phone-early', login)), ['t']);
  await b!.waits(revoking(user));
  // Nobody can log in with the device yet: for everybody else it is still the guest's.
  assert.equal(holder('phone-early'), guest);
  await a!.run('COMMIT');
  await b!.done();
  // Step 2 of the reset sees the moved device and unlinks it. The login that came with it is refused.
  assert.equal(holder('phone-early'), user);
  assert.ok(!isTrue(pg, 'SELECT game.login_ok($1::uuid, $2::bigint) AS v', [user, login]));
}

// ---------------------------------------------------------------- sign-out and portal entry behind one lock

const entering = (user: string, sid: string) => `SELECT game.open_portal('${user}', '${sid}', 'nobu', false, '{}', gen_random_uuid()) ? 'ok'`;
{
  const { user } = player('out_then_in');
  const before = openGameSession(pg, user, 'nobu');
  const sid = uuid(3);
  await c!.run(`BEGIN; ${locking(user)}`);
  await a!.waits(`SELECT game.account_sign_out('${user}')`);
  await b!.waits(entering(user, sid));
  await c!.run('COMMIT');
  await a!.done();
  assert.deepEqual(await b!.done(), ['t']);
  assert.ok(isTrue(pg, `SELECT s.opened_at < i.games_signed_out_at AS v FROM game.game_session s JOIN game.account_identity i USING (user_id)
    WHERE s.session_id = $1::uuid`, [sid]), 'the case is real: the new session began to wait before the sign-out was through');
  assert.equal(view(pg, user, sid)!.session!.state, 'open', 'the new session is open');
  assert.equal(view(pg, user, before)!.session!.state, 'signed_out');
}
{
  const { user } = player('in_then_out');
  const sid = uuid(3);
  await inOrder(entering(user, sid), `SELECT game.account_sign_out('${user}')`);
  assert.equal(view(pg, user, sid)!.session!.state, 'signed_out');
}

// ---------------------------------------------------------------- the clean-up after a deleted account

// A call of the player that is still running holds one of these. The clean-up waits, and takes its row too.
for (const name of ['portal', 'event', 'economy']) {
  const { user } = player(`erased_${name}`);
  pg.run('DELETE FROM users WHERE id = $1::uuid', [user]);
  await a!.run(`BEGIN; ${locking(user, name)}; INSERT INTO game.progress_import (user_id, game_id, decision) VALUES ('${user}', 'nobu', 'imported')`);
  await b!.waits(`SELECT game.account_erase_run('${user}')`);
  await a!.run('COMMIT');
  await b!.done();
  assert.equal(count(pg, 'SELECT 1 FROM game.progress_import WHERE user_id = $1::uuid', [user]), 0, name);
}

// ---------------------------------------------------------------- the mail limit and the worker

{
  // Four requests in one moment, none of which sees the others' rows yet.
  const { user } = player('at_once');
  const asking = () => `SELECT game.account_reset_request('${uuid(5)}', 'at_once')`;
  await c!.run(`BEGIN; ${locking(user, 'account-mail')}`);
  await a!.waits(asking());
  await b!.waits(asking());
  const more = [pg.runAsync(asking()), pg.runAsync(asking())];
  await c!.run('COMMIT');
  await Promise.all([a!.done(), b!.done(), ...more]);
  assert.equal(count(pg, "SELECT 1 FROM game.account_mail WHERE user_id = $1::uuid AND state = 'queued'", [user]), 3, 'three of four requests at once');
  assert.equal(count(pg, 'SELECT 1 FROM game.account_mail WHERE user_id IS NULL'), 1);

  // The second request really waits for the first one's row, and counts it.
  pg.run('DELETE FROM game.account_mail');
  request(pg, 'at_once');
  request(pg, 'at_once');
  await inOrder(asking(), asking());
  assert.deepEqual(pg.run('SELECT state FROM game.account_mail ORDER BY state').map((row) => row.state), ['queued', 'queued', 'queued', 'void']);

  // For a name nobody has, requests wait for each other in the same way: the time of quick ones tells nothing.
  const forNobody = () => `SELECT game.account_reset_request('${uuid(5)}', 'nobody_at_all')`;
  await inOrder(forNobody(), forNobody());

  // Two workers: each mail goes out once.
  const taken = await Promise.all([1, 2].map(() => pg.runAsync(`SELECT game.account_mail_claim('${hex()}')->'mail'->>'id' AS id`)));
  assert.equal(new Set(taken.map((rows) => rows[0]!.id)).size, 2);
}
{
  // The link of an earlier try is confirmed while the next try replaces it.
  const { user } = player('retry_race');
  const id = request(pg, 'retry_race');
  pg.run('DELETE FROM game.account_mail WHERE id <> $1::uuid', [id]);
  const first = claim(pg);
  pg.run("UPDATE game.account_mail SET claimed_until = now() - interval '1 second' WHERE id = $1::uuid", [id]);
  await a!.run('BEGIN');
  assert.equal(parsed(await a!.run(consuming(first.hash)))[0]!.userId, user);
  // Skips the row: waiting for it would hold up every other mail. The time limit is for this test, which holds the row.
  assert.equal(one(pg, "SET lock_timeout = '3s'; SELECT COALESCE(game.account_mail_claim($1)->>'mail', 'none') AS v", [hex()]), 'none', 'a link that is being used gets no second mail');
  await a!.run('COMMIT');
  assert.equal(claim(pg).mail, null);
  assert.equal(stateOf(pg, id), 'claimed');
  assert.deepEqual(consume(pg, first.hash), INVALID);
}

await Promise.all([a!.close(), b!.close(), c!.close()]);
pg.audit();
console.log('pg identity locks ok');
