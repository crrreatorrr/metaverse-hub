// The SQL of migration 0091 on a real Postgres: who gets a reset mail and how often, what a link does and
// when it stops, which logins a reset refuses, and the session states of profile.get.
// docs/contracts/sign-in-import.md §3.2, §4.1 to §4.7, §8. Two connections at once: identity_locks.test.ts.
// Deleting an account: identity_erase.test.ts.
import assert from 'node:assert/strict';
import { addAccount, claim, consume, hex, isTrue, left, mailRow, minutesPass, one, request, sentLink, sha, signedInGame, stateOf, view, type View } from './identity_kit';
import { addUser, count, freshPg, openGameSession, uuid } from './rig';

const pg = freshPg('identity');
const noMail = () => pg.run('DELETE FROM game.account_mail');
const INVALID = { error: 'reset_invalid' };

// ---------------------------------------------------------------- who gets the mail

{
  const kenji = addAccount(pg, 'kenji');
  const guest = addUser(pg, 'no_email');
  pg.run("UPDATE users SET email = '' WHERE id = $1::uuid", [guest]);
  addAccount(pg, 'banned');
  pg.run("UPDATE users SET disable_time = now() WHERE username = 'banned'");

  for (const identifier of ['kenji', 'kenji@example.test']) {
    const row = mailRow(pg, request(pg, identifier));
    assert.deepEqual([row.user_id, row.email, row.state, row.kind, row.token_hash], [kenji, 'kenji@example.test', 'queued', 'password_reset', ''], identifier);
  }
  // Every other request writes one row too, so an answer takes the same work, but it names nobody.
  for (const identifier of ['nobody', 'nobody@example.test', 'no_email', 'banned', 'banned@example.test']) {
    const row = mailRow(pg, request(pg, identifier));
    assert.deepEqual([row.user_id, row.email, row.state], ['', '', 'void'], identifier);
  }
  assert.equal(count(pg, 'SELECT 1 FROM game.account_mail'), 7, 'one row for each request');
  noMail();
  pg.run('UPDATE users SET email = NULL WHERE id = $1::uuid', [guest]); // an email is unique, the empty one too
}

// Somebody takes the owner's email as a username. Then an identifier with "@" is still only an email,
// whichever of the two rows Postgres finds first.
{
  const pairs = ['first', 'last'].map((when) => {
    const email = `owner.${when}@example.test`;
    const thief = () => addAccount(pg, email, `thief.${when}@example.test`);
    const owner = () => addAccount(pg, `owner_${when}`, email);
    const [a, b] = when === 'first' ? [thief(), owner()] : [owner(), thief()];
    return { email, owner: when === 'first' ? b : a, thief: when === 'first' ? a : b };
  });
  const both = (what: string) => {
    for (const { email, owner } of pairs) {
      const row = mailRow(pg, request(pg, email));
      assert.deepEqual([row.user_id, row.email], [owner, email], `${what}: the mail for ${email} goes to its owner`);
    }
    noMail();
  };
  both('as added');
  // An update writes a new version of the row behind the others, so this turns both orders round.
  pg.run('UPDATE users SET metadata = \'{"seen":1}\' WHERE id = ANY($1::uuid[])', [`{${pairs[0]!.thief},${pairs[1]!.owner}}`]);
  both('after an update');
}

// ---------------------------------------------------------------- how many mails

{
  const user = addAccount(pg, 'quick');
  assert.deepEqual([1, 2, 3, 4].map(() => stateOf(pg, request(pg, 'quick'))), ['queued', 'queued', 'queued', 'void'], 'the fourth of four quick requests is dropped');
  addAccount(pg, 'neighbour');
  assert.equal(stateOf(pg, request(pg, 'neighbour')), 'queued', 'the limit is per account');

  // Mails that are out count for 30 minutes, which is how long their links work.
  pg.run("UPDATE game.account_mail SET state = 'sent' WHERE user_id = $1::uuid", [user]);
  minutesPass(pg, 29);
  assert.equal(stateOf(pg, request(pg, 'quick')), 'void');
  minutesPass(pg, 2);
  assert.equal(stateOf(pg, request(pg, 'quick')), 'queued');
  noMail();
}

// A link that was used does not count: three resets in a row, and the owner can still ask for a fourth.
{
  const user = addAccount(pg, 'forgetful');
  for (let i = 0; i < 3; i += 1) {
    const id = request(pg, 'forgetful');
    const { mail, hash } = claim(pg);
    assert.equal(mail?.id, id);
    pg.run("UPDATE game.account_mail SET state = 'sent' WHERE id = $1::uuid", [id]);
    assert.equal(consume(pg, hash).userId, user);
  }
  assert.equal(stateOf(pg, request(pg, 'forgetful')), 'queued', 'no link that works is left, so the fourth is sent');
  noMail();
}

// An outage of the mail service: three rows that used up their tries do not count.
{
  addAccount(pg, 'outage');
  const rows = [1, 2, 3].map(() => request(pg, 'outage'));
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.deepEqual(rows.map(() => claim(pg).mail?.id).sort(), [...rows].sort(), `try ${attempt} of each row`);
    assert.equal(claim(pg).mail, null, 'claimed rows wait two minutes');
    assert.equal(stateOf(pg, request(pg, 'outage')), 'void', `try ${attempt} may still succeed, so the rows count`);
    minutesPass(pg, 2.1);
  }
  assert.equal(claim(pg).mail, null, 'three tries, then never again');
  assert.deepEqual(rows.map((id) => stateOf(pg, id)), ['claimed', 'claimed', 'claimed']);
  assert.equal(stateOf(pg, request(pg, 'outage')), 'queued', 'the owner can ask again');
  noMail();

  // The worker was away: rows that got too old to be sent do not count either. Nor do refused ones.
  for (let i = 0; i < 3; i += 1) request(pg, 'outage');
  minutesPass(pg, 16);
  assert.equal(claim(pg).mail, null, 'older than 15 minutes: not sent any more');
  assert.equal(stateOf(pg, request(pg, 'outage')), 'queued');
  pg.run("UPDATE game.account_mail SET state = 'failed'");
  assert.deepEqual([1, 2, 3, 4].map(() => stateOf(pg, request(pg, 'outage'))), ['queued', 'queued', 'queued', 'void'], 'failed mails do not count');
  noMail();
}

// Somebody asks for the owner's account every minute, for two hours, and every mail is sent at once. In each
// minute the owner asks too. The owner is dropped only while three links that work are in the mailbox.
{
  addAccount(pg, 'flooded');
  const [seen] = pg.run(`
    CREATE FUNCTION pg_temp.flood(OUT asked int, OUT dropped int, OUT locked_out int, OUT mails int) LANGUAGE plpgsql AS $f$
    DECLARE
      v_state text; v_working int; v_id uuid;
    BEGIN
      asked := 0; dropped := 0; locked_out := 0;
      FOR minute IN 1..120 LOOP
        UPDATE game.account_mail SET created_at = created_at - interval '1 minute', claimed_until = claimed_until - interval '1 minute',
          token_expires_at = token_expires_at - interval '1 minute';
        -- The owner's request, taken back afterwards: each minute is asked with only the attacker's rows there.
        BEGIN
          v_id := gen_random_uuid();
          PERFORM game.account_reset_request(v_id, 'flooded');
          SELECT state INTO v_state FROM game.account_mail WHERE id = v_id;
          SELECT count(*) INTO v_working FROM game.account_mail WHERE state = 'sent' AND token_expires_at > now();
          RAISE EXCEPTION 'take back';
        EXCEPTION WHEN raise_exception THEN NULL;
        END;
        asked := asked + 1;
        IF v_state = 'void' THEN
          dropped := dropped + 1;
          IF v_working < 3 THEN locked_out := locked_out + 1; END IF;
        END IF;
        PERFORM game.account_reset_request(gen_random_uuid(), 'flooded');
        PERFORM game.account_mail_claim(encode(sha256(minute::text::bytea), 'hex'));
        UPDATE game.account_mail SET state = 'sent' WHERE state = 'claimed';
      END LOOP;
      SELECT count(*) INTO mails FROM game.account_mail WHERE state = 'sent';
    END $f$;
    SELECT * FROM pg_temp.flood();`);
  assert.equal(seen!.asked, '120');
  assert.ok(Number(seen!.dropped) > 60, `the attacker does use the limit up: ${seen!.dropped}`);
  assert.equal(seen!.locked_out, '0', 'never dropped without three working links in the mailbox');
  assert.equal(seen!.mails, '12', '3 mails in 30 minutes, for two hours');
  noMail();
}

// ---------------------------------------------------------------- the worker's claim

{
  pg.run("DELETE FROM game.maint_sweep WHERE name = 'account_mail'");
  assert.equal(claim(pg).mail, null);
  assert.ok(isTrue(pg, "SELECT ran_at > now() - interval '10 seconds' AS v FROM game.maint_sweep WHERE name = 'account_mail'"), 'a claim without mail is a heartbeat');

  const user = addAccount(pg, 'claimer');
  const older = request(pg, 'claimer');
  pg.run("UPDATE game.account_mail SET created_at = created_at - interval '1 minute'");
  const newer = request(pg, 'claimer');
  request(pg, 'nobody');
  const first = claim(pg);
  assert.deepEqual({ ...first.mail, expiresAt: 0 }, { id: older, kind: 'password_reset', to: 'claimer@example.test', username: 'claimer', expiresAt: 0 }, 'the oldest first');
  assert.ok(Math.abs(first.mail!.expiresAt - (Date.now() + 30 * 60_000)) < 60_000, 'the link works for 30 minutes');
  assert.equal(mailRow(pg, older).hash, first.hash);
  assert.equal(claim(pg).mail?.id, newer);
  assert.equal(claim(pg).mail, null, 'a request for nobody is never given out');

  // No word from the worker: the next try is two minutes later, with a new link. The old one stops.
  minutesPass(pg, 1.9);
  assert.equal(claim(pg).mail, null);
  minutesPass(pg, 0.2);
  const second = claim(pg);
  assert.equal(second.mail?.id, older);
  assert.deepEqual(consume(pg, first.hash), INVALID, 'the link of the earlier try');
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=f');
  assert.equal(consume(pg, second.hash).userId, user);

  // That link was used and mail_done never came: the row is still "claimed", and is not given out again.
  assert.equal(stateOf(pg, older), 'claimed');
  assert.equal(stateOf(pg, newer), 'void', 'a reset ends the other links');
  minutesPass(pg, 2.1);
  assert.equal(claim(pg).mail, null, 'a used link gets no second mail');

  minutesPass(pg, 24 * 60);
  claim(pg);
  assert.equal(count(pg, 'SELECT 1 FROM game.account_mail'), 0, 'rows are gone after a day');
}

// ---------------------------------------------------------------- the link

{
  const user = addAccount(pg, 'resetter');
  const other = addAccount(pg, 'bystander');
  const { hash } = sentLink(pg, 'resetter');
  const second = sentLink(pg, 'resetter');
  const theirs = sentLink(pg, 'bystander');
  const mine = signedInGame(pg, user);
  signedInGame(pg, other);
  pg.run('INSERT INTO game.account_identity (user_id, mature_ok_at) VALUES ($1::uuid, now())', [user]);

  assert.deepEqual(consume(pg, hex()), INVALID, 'a made-up link');
  // Each of these stops a link, and none of them uses it up or ends a login.
  const refused = (what: string, change: string, back: string): void => {
    pg.run(change);
    assert.deepEqual(consume(pg, hash), INVALID, what);
    assert.equal(left(pg, user), 'open=1 tickets=1 code=1 cutoff=f', what);
    pg.run(back);
  };
  refused('changed email', "UPDATE users SET email = 'moved@example.test' WHERE username = 'resetter'", "UPDATE users SET email = 'resetter@example.test' WHERE username = 'resetter'");
  refused('removed email', "UPDATE users SET email = NULL WHERE username = 'resetter'", "UPDATE users SET email = 'resetter@example.test' WHERE username = 'resetter'");
  refused('banned', "UPDATE users SET disable_time = now() WHERE username = 'resetter'", "UPDATE users SET disable_time = '1970-01-01 00:00:00+00' WHERE username = 'resetter'");
  minutesPass(pg, 30.1);
  refused('30 minutes are over', 'SELECT 1', 'SELECT 1');
  minutesPass(pg, -1.1);

  assert.deepEqual(consume(pg, hash), { userId: user, email: 'resetter@example.test', username: 'resetter' }, 'works in its last minute');
  assert.equal(left(pg, user), 'open=0 tickets=0 code=0 cutoff=t', 'every way back in is gone');
  assert.equal(left(pg, other), 'open=1 tickets=1 code=1 cutoff=f', "another player's are not");
  assert.deepEqual(consume(pg, hash), INVALID, 'a link works once');
  assert.deepEqual(consume(pg, second.hash), INVALID, 'the other link of the account');
  assert.equal(stateOf(pg, theirs.id), 'sent');
  assert.equal(consume(pg, theirs.hash).userId, other);

  const [row] = pg.run(`SELECT verified_email, email_verified_at IS NOT NULL AS verified, mature_ok_at IS NOT NULL AS mature,
      sessions_valid_after = date_trunc('second', games_signed_out_at) + interval '1 second' AS next_second,
      games_signed_out_at BETWEEN now() - interval '1 minute' AND now() AS recent
    FROM game.account_identity WHERE user_id = $1::uuid`, [user]);
  assert.deepEqual(row, { verified_email: 'resetter@example.test', verified: 't', mature: 't', next_second: 't', recent: 't' });
  assert.equal(view(pg, user, mine.sid)?.session?.state, 'signed_out');
}

// ---------------------------------------------------------------- login_ok

{
  const user = addAccount(pg, 'cutoff');
  const plain = addAccount(pg, 'no_cutoff');
  const signedOut = addAccount(pg, 'only_signed_out');
  pg.run('SELECT game.account_revoke($1::uuid); SELECT game.account_sign_out($2::uuid);', [user, signedOut]);
  const [row] = pg.run(`SELECT game.login_ok($1::uuid, NULL) AS none, game.login_ok($1::uuid, c - 1) AS before, game.login_ok($1::uuid, c) AS equal, game.login_ok($1::uuid, c + 1) AS after,
      game.login_ok($1::uuid, floor(extract(epoch FROM games_signed_out_at))::bigint) AS same_second,
      game.login_ok($2::uuid, NULL) AND game.login_ok($2::uuid, 0) AS no_cutoff,
      game.login_ok($3::uuid, NULL) AND game.login_ok($3::uuid, 0) AS only_signed_out,
      game.login_ok($4::uuid, c + 1) OR game.login_ok($4::uuid, NULL) AS gone
    FROM (SELECT games_signed_out_at, extract(epoch FROM sessions_valid_after)::bigint AS c FROM game.account_identity WHERE user_id = $1::uuid) i`, [user, plain, signedOut, uuid(9)]);
  assert.deepEqual(row, { none: 'f', before: 'f', equal: 't', after: 't', same_second: 'f', no_cutoff: 't', only_signed_out: 't', gone: 'f' });

  // The three functions that store what a login made ask the same question.
  const old = Number(one(pg, 'SELECT extract(epoch FROM sessions_valid_after)::bigint - 1 AS v FROM game.account_identity WHERE user_id = $1::uuid', [user]));
  for (const [at, ok] of [[null, 'f'], [old, 'f'], [old + 1, 't']] as const) {
    const sid = openGameSession(pg, user, 'nobu');
    const guest = addUser(pg, `device_${String(at)}`);
    pg.run('INSERT INTO user_device (id, user_id) VALUES ($1, $2::uuid)', [`device-${String(at)}`, guest]);
    const [did] = pg.run(`SELECT game.portal_ticket_store($1, $2::uuid, 'nobu', $3::uuid, false, 0, $4::bigint) AS ticket,
      game.recovery_create_checked($2::uuid, $1, $4::bigint)::text AS code, game.recovery_move_device($2::uuid, $5::uuid, $6, $4::bigint) AS device`, [hex(), user, sid, at, guest, sha(`device-${String(at)}`)]);
    assert.deepEqual(did, { ticket: ok, code: ok === 't' ? '{"ok": true}' : '{"error": "unauthorized"}', device: ok }, `login at ${String(at)}`);
    assert.equal(one(pg, 'SELECT state AS v FROM game.game_session WHERE session_id = $1::uuid', [sid]), ok === 't' ? 'open' : 'closed', 'a refused login leaves no session open');
    assert.equal(one(pg, 'SELECT user_id AS v FROM user_device WHERE id = $1', [`device-${String(at)}`]), ok === 't' ? user : guest);
  }
  assert.equal(left(pg, user), 'open=1 tickets=1 code=1 cutoff=t');
  // The device is not the guest's any more: nothing moves, whoever has it now.
  assert.ok(!isTrue(pg, "SELECT game.recovery_move_device($1::uuid, $2::uuid, $3, $4::bigint) AS v", [plain, addUser(pg, 'lost_it'), sha(`device-${old + 1}`), old + 1]));
  assert.equal(one(pg, 'SELECT user_id AS v FROM user_device WHERE id = $1', [`device-${old + 1}`]), user);
}

// ---------------------------------------------------------------- the session states of §3.2, first row that fits

{
  interface Case { what: string; state?: string; opened: number; lease: number; stamp?: number; other?: 'open' | 'closed' | 'someone else'; is: string }
  // Minutes from now. A session lasts 360.
  const cases: Case[] = [
    { what: 'open', state: 'open', opened: -10, lease: 350, is: 'open' },
    { what: 'open, and its transaction began before the sign-out it waited for', state: 'open', opened: -10, lease: 350, stamp: -9, is: 'open' },
    { what: 'open, after an earlier sign-out', state: 'open', opened: -10, lease: 350, stamp: -20, is: 'open' },
    { what: 'left open past the 6 hours', state: 'open', opened: -361, lease: -1, is: 'expired' },
    { what: 'left open past the 6 hours, signed out before it', state: 'open', opened: -361, lease: -1, stamp: -400, is: 'expired' },
    { what: 'signed out', opened: -10, lease: 350, stamp: -5, is: 'signed_out' },
    { what: 'signed out in the moment it opened', opened: -10, lease: 350, stamp: -10, is: 'signed_out' },
    { what: 'signed out, and now past the 6 hours', opened: -400, lease: -40, stamp: -300, is: 'signed_out' },
    { what: 'signed out, and another game is open now', opened: -10, lease: 350, stamp: -5, other: 'open', is: 'signed_out' },
    { what: 'past the 6 hours', opened: -400, lease: -40, is: 'expired' },
    { what: 'past the 6 hours, and another game is open', opened: -400, lease: -40, other: 'open', is: 'expired' },
    { what: 'another game is open', opened: -10, lease: 350, other: 'open', is: 'superseded' },
    { what: 'another game is open, after an earlier sign-out', opened: -10, lease: 350, stamp: -20, other: 'open', is: 'superseded' },
    { what: 'closed by its game', opened: -10, lease: 350, is: 'closed' },
    { what: 'closed by its game, after an earlier sign-out', opened: -10, lease: 350, stamp: -20, is: 'closed' },
    { what: 'closed, and so is the other one', opened: -10, lease: 350, other: 'closed', is: 'closed' },
    { what: 'closed, and somebody else plays', opened: -10, lease: 350, other: 'someone else', is: 'closed' },
  ];
  const stranger = addAccount(pg, 'stranger');
  const at = (minutes: number) => `now() + interval '${minutes} minutes'`;
  const session = (sid: string, user: string, state: string, opened: number, lease: number) => `INSERT INTO game.game_session
    (session_id, user_id, game_id, ranked, effects, ticket_jti, state, opened_at, lease_until, ticket_exp)
    VALUES ('${sid}', '${user}', 'nobu', false, '{}', gen_random_uuid(), '${state}', ${at(opened)}, ${at(lease)}, now());`;
  const rows = cases.map((c, i) => ({ ...c, user: uuid(1), sid: uuid(3), name: `state_${i}` }));
  // One transaction, so that now() is one time.
  pg.run(`BEGIN; ${rows.map((c) => `
    INSERT INTO users (id, username, email) VALUES ('${c.user}', '${c.name}', '${c.name}@example.test');
    ${session(c.sid, c.user, c.state ?? 'closed', c.opened, c.lease)}
    ${c.stamp === undefined ? '' : `INSERT INTO game.account_identity (user_id, games_signed_out_at) VALUES ('${c.user}', ${at(c.stamp)});`}
    ${c.other ? session(uuid(3), c.other === 'someone else' ? stranger : c.user, c.other === 'closed' ? 'closed' : 'open', -1, 359) : ''}`).join('')} COMMIT;`);
  const got = pg.run(`SELECT u.username, game.account_view(u.id, s.sid::uuid)->'session'->>'state' AS state
    FROM users u JOIN (VALUES ${rows.map((c) => `('${c.user}', '${c.sid}')`).join(', ')}) s (id, sid) ON s.id::uuid = u.id`);
  const states = new Map(got.map((row) => [row.username, row.state]));
  assert.deepEqual(rows.map((c) => [c.what, states.get(c.name)]), rows.map((c) => [c.what, c.is]));

  // The rest of the answer.
  const lease = rows[0]!;
  assert.ok(Math.abs(view(pg, lease.user, lease.sid)!.session!.leaseUntil - (Date.now() + 350 * 60_000)) < 60_000, 'epoch milliseconds');
  const none: View = { account: { name: 'state_0', guest: false, matureOk: false }, session: null };
  assert.deepEqual(view(pg, lease.user, null), none, 'a hub login');
  assert.deepEqual(view(pg, lease.user, uuid(3)), none, 'a Duel session without a row');
  assert.deepEqual(view(pg, lease.user, rows[1]!.sid), none, "somebody else's session");
  for (const email of ['NULL', "''"]) {
    const guest = addUser(pg, `guest_${email.length}`);
    pg.run(`UPDATE users SET email = ${email} WHERE id = $1::uuid; INSERT INTO game.account_identity (user_id, mature_ok_at) VALUES ($1::uuid, now())`, [guest]);
    assert.deepEqual(view(pg, guest, null), { account: { name: null, guest: true, matureOk: true }, session: null });
    pg.run('UPDATE users SET email = NULL WHERE id = $1::uuid', [guest]);
  }
  assert.equal(view(pg, uuid(9), null), null, 'no such account');
}

// ---------------------------------------------------------------- hub sign-out

{
  const user = addAccount(pg, 'leaver');
  const { sid } = signedInGame(pg, user);
  pg.run('SELECT game.account_sign_out($1::uuid)', [user]);
  assert.equal(left(pg, user), 'open=0 tickets=0 code=1 cutoff=f', 'signing out ends the game and its ticket, not the login or the recovery code');
  assert.equal(view(pg, user, sid)!.session!.state, 'signed_out');
  const next = openGameSession(pg, user, 'nobu');
  assert.equal(view(pg, user, next)!.session!.state, 'open');
  const first = one(pg, 'SELECT games_signed_out_at AS v FROM game.account_identity WHERE user_id = $1::uuid', [user]);
  pg.run('SELECT game.account_sign_out($1::uuid)', [user]);
  assert.ok(isTrue(pg, 'SELECT games_signed_out_at > $2::timestamptz AS v FROM game.account_identity WHERE user_id = $1::uuid', [user, first]));
  assert.equal(view(pg, user, next)!.session!.state, 'signed_out', 'the second sign-out counts too');
}

// ---------------------------------------------------------------- the lookup's time says nothing

{
  // From the sixth call on one connection Postgres may keep one plan for every value. With a CASE over both
  // columns that plan reads the whole table: a known name ends early, an unknown one reads to the end.
  pg.run(`INSERT INTO users (id, username, email) SELECT gen_random_uuid(), 'crowd_' || i, 'crowd_' || i || '@example.test' FROM generate_series(1, 20000) i;
    ANALYZE users;`);
  const read = (identifier: string) => one(pg, `BEGIN;
    DO $$ BEGIN FOR i IN 1..12 LOOP PERFORM game.account_reset_request(gen_random_uuid(), '${identifier}'); END LOOP; END $$;
    SELECT format('%s rows in %s scans', seq_tup_read, seq_scan) AS v FROM pg_stat_xact_user_tables WHERE relid = 'users'::regclass;
    ROLLBACK;`);
  for (const identifier of ['crowd_3', 'crowd_19999', 'not_there', 'crowd_3@example.test', 'crowd_19999@example.test', 'not_there@example.test']) {
    assert.equal(read(identifier), '0 rows in 0 scans', `twelve requests for ${identifier} on one connection read users as a whole`);
  }
}

pg.audit();
console.log('pg identity ok');
