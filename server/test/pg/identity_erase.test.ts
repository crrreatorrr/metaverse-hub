// Deleting an account (docs/contracts/sign-in-import.md §4.10): an account with a row in every table that can
// name a player is erased twice. The test reads the columns from the database, so a later migration that adds
// one has to say here, and in the contract, whether its rows go or stay.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addAccount, left, one, request, signedInGame } from './identity_kit';
import { count, freshPg, gameCtx, hubCtx, openGameSession, seedTickets, uuid } from './rig';
import { ok, plaza, socialOn } from './social_kit';

const pg = freshPg('identity_erase');
const { mod } = pg;

// ---------------------------------------------------------------- §4.10's list

/** gone: no row names the player. kept: the rows stay as they are. changed: the row stays without the player. */
type Fate = 'gone' | 'kept' | 'changed';
/** What happens, the columns that hold a player's id, and the other uuid columns. */
type Entry = [Fate, players: string, others?: string];
const LIST: Record<string, Entry> = {
  // who the person is
  account_identity: ['gone', 'user_id'],
  progress_import: ['gone', 'user_id'],
  account_mail: ['gone', 'user_id', 'id'],
  recovery_code: ['gone', 'user_id'],
  account_erase: ['gone', 'user_id'], // with the second clean-up, a day after the first
  // logins and limits
  auth_ticket: ['gone', 'user_id', 'session_id'],
  portal_attempt: ['gone', 'user_id'],
  play_lease: ['gone', 'user_id', 'lease_id'],
  godmode_user: ['gone', 'user_id'],
  fault_arm: ['gone', 'user_id'],
  chat_mute: ['changed', 'user_id by'],
  // items and look
  item_owned: ['gone', 'user_id', 'ref_id'],
  item_owned_pending: ['gone', 'user_id', 'session_id'],
  loadout: ['gone', 'user_id'],
  relic_claim_pending: ['gone', 'user_id', 'session_id'],
  // boards and reports
  score_best: ['gone', 'user_id'],
  ranked_score: ['gone', 'user_id', 'session_id'],
  fighter_rating: ['gone', 'user_id'],
  chat_report: ['gone', 'reporter target'],
  feedback: ['changed', 'user_id'],
  // friends and parties
  social_prefs: ['gone', 'user_id'],
  social_signed_out: ['gone', 'user_id'],
  friend_ask: ['gone', 'from_user to_user'],
  party: ['changed', 'leader_id kicked', 'party_id'],
  party_member: ['gone', 'user_id', 'party_id'],
  party_invite: ['gone', 'from_user to_user', 'invite_id party_id'],
  party_ask: ['gone', 'from_user to_user'],
  party_travel: ['changed', 'leader_id', 'travel_id party_id'],
  party_seat: ['gone', 'user_id', 'travel_id sid'],
  // checked results
  result_check: ['changed', 'player_a player_b', 'id'],
  // money
  tickets_balance: ['kept', 'user_id'],
  tickets_ledger: ['kept', 'user_id', 'event_id ref_id'],
  verse_wallet: ['kept', 'user_id'],
  verse_ledger: ['kept', 'user_id', 'event_id ref_id'],
  verse_earned: ['kept', 'user_id'],
  exchange_tx: ['kept', 'user_id', 'receipt_id'],
  earn_window: ['kept', 'user_id'],
  idempotency: ['kept', 'user_id'],
  sproto_wager: ['kept', 'player_a player_b winner', 'wager_id'],
  shooter_wager: ['kept', 'player_a player_b winner', 'wager_id'],
  shooter_wager_active: ['kept', 'user_id', 'wager_id'],
  // history
  server_flags: ['kept', 'allowlist'], // the server never writes this table
  game_session: ['changed', 'user_id', 'session_id ticket_jti'],
  item_ledger: ['kept', 'user_id', 'event_id ref_id'],
  relic_claim: ['kept', 'user_id', 'session_id event_id'],
  game_beaten: ['kept', 'user_id'],
  win_record: ['kept', 'user_id'],
  fighter_duel: ['kept', 'player_a player_b winner'],
  sproto_pvp_result: ['kept', 'winner loser'],
  coop_eligibility: ['kept', 'user_id', 'session_id'],
  coop_receipt: ['kept', 'user_id', 'session_id'],
  shooter_digest: ['kept', 'user_id'],
  shooter_receipt: ['kept', 'user_id', 'session_id'],
  shooter_run: ['kept', 'user_id', 'session_id'],
  shooter_verification_admission_account: ['kept', 'user_id'],
  shooter_verification_attempt: ['kept', '', 'job_id'],
  shooter_verification_attempt_result: ['kept', '', 'job_id'],
  shooter_verification_cohort: ['kept', 'user_id'],
  shooter_verification_gateway_rate: ['kept', 'account_id'],
  shooter_verification_gateway_receipt: ['kept', 'account_id'],
  shooter_verification_job: ['kept', '', 'job_id'],
  shooter_verification_operator: ['kept', 'account_id'],
  shooter_verification_operator_audit: ['kept', 'account_id', 'audit_id'],
  shooter_verification_operator_key: ['kept', 'account_id'],
  shooter_verification_payload_retirement: ['kept', '', 'proof_id audit_id'],
  shooter_verification_principal: ['kept', 'account_id'],
  shooter_verification_recovery_grant: ['kept', '', 'job_id audit_id'],
  shooter_verification_restore_proof: ['kept', '', 'proof_id audit_id'],
  shooter_verification_run: ['kept', 'user_id', 'session_id'],
  shooter_verification_scheduler_account: ['kept', 'user_id'],
  shooter_verification_worker: ['kept', 'account_id'],
};
/** Rows of §4.10 whose tables a later migration makes. That migration's area moves its line up, with the columns. */
const LATER: string[] = [];

const words = (text: string | undefined): string[] => (text ?? '').split(' ').filter(Boolean);
const lines = (rows: readonly string[]): string => rows.map((row) => `\n  ${row}`).join('');

{
  const found = pg.run(`SELECT table_name AS t, string_agg(column_name, ' ' ORDER BY ordinal_position) AS c FROM information_schema.columns
    WHERE table_schema = 'game' AND udt_name IN ('uuid', '_uuid') GROUP BY table_name ORDER BY table_name`);
  const unknown = found.flatMap(({ t, c }) => {
    const entry = LIST[t!];
    if (!entry && LATER.includes(t!)) return [`game.${t} (${c}) exists now: move it from LATER to LIST and let its area's erase clear it`];
    if (!entry) return [`game.${t} (${c}) is in no row of the list`];
    const named = [...words(entry[1]), ...words(entry[2])];
    return words(c!).filter((column) => !named.includes(column)).map((column) => `game.${t}.${column} is a new uuid column of a listed table`);
  });
  assert.equal(unknown.length, 0, `what happens to these when an account is deleted? Decide in §4.10 of sign-in-import.md, then here:${lines(unknown)}`);
  const tables = new Set(found.map((row) => row.t));
  assert.deepEqual(Object.keys(LIST).filter((table) => !tables.has(table)), [], 'listed tables that do not exist');
}

// ---------------------------------------------------------------- a player with a row everywhere

const NAME = { gone: 'zugvogel_7', other: 'bleibende_4', third: 'dritter_9' };
const MAIL = { gone: 'post.von.zv@example.test', other: 'post.von.bl@example.test', third: 'post.von.dr@example.test' };
const player = (who: keyof typeof NAME) => addAccount(pg, NAME[who], MAIL[who]);
const [gone, other, third] = [player('gone'), player('other'), player('third')];

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const columns = new Map<string, { name: string; type: string }[]>();
for (const row of pg.run(`SELECT table_name, column_name, udt_name FROM information_schema.columns
    WHERE table_schema = 'game' AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO' AND is_generated = 'NEVER'`)) {
  columns.set(row.table_name!, [...(columns.get(row.table_name!) ?? []), { name: row.column_name!, type: row.udt_name! }]);
}
let filled = 0;
/** An INSERT with the given values; every other column that must have one gets a plain value of its type. */
function filler(table: string, given: Record<string, string>): string {
  filled += 1;
  const plain: Record<string, string> = {
    uuid: 'gen_random_uuid()', text: `'x${filled}'`, int2: '1', int4: '1', int8: '1', bool: 'false', date: 'current_date',
    timestamptz: 'now()', jsonb: `'{}'`, bytea: `'\\x${String(filled).padStart(6, '0')}'`, _text: `'{x}'`, float8: '1',
  };
  const all: Record<string, string> = { ...given };
  for (const { name, type } of columns.get(table) ?? []) all[name] ??= plain[type] ?? `'?${type}'`;
  return `INSERT INTO game.${table} (${Object.keys(all).join(', ')}) VALUES (${Object.values(all).join(', ')});`;
}
/** What a real player leaves behind, made by the real functions where the audit compares rows with each other. */
function live(user: string, name: string, mail: string, versus: string): void {
  request(pg, name);
  pg.run(`INSERT INTO game.account_identity (user_id, verified_email, email_verified_at) VALUES ($1::uuid, $2, now());
    INSERT INTO game.account_erase (user_id) VALUES ($1::uuid);
    INSERT INTO user_device (id, user_id) VALUES ('device-of-' || $1, $1::uuid);
    INSERT INTO storage (collection, key, user_id, value) VALUES ('saves', 'nobu', $1::uuid, jsonb_build_object('name', $3))`, [user, mail, name]);
  // Tickets, an exchange, a relic and a pet.
  const sid = openGameSession(pg, user, 'nobu');
  seedTickets(pg, user, 'nobu', 50);
  const swapped = mod.call<{ verse?: number }>('tickets.exchange', gameCtx(user, 'nobu', sid), { tickets: 20, key: 'swap' });
  assert.equal(swapped.verse, 2, JSON.stringify(swapped));
  const { grantEvent } = mod.global.HubRpc as { grantEvent(...args: unknown[]): string };
  const pb = openGameSession(pg, user, 'peoples-bitcoin');
  for (const questId of ['quest_moonward', 'quest_hatchery']) grantEvent(mod.nk, mod.logger, { userId: user, sid: pb, game: 'peoples-bitcoin' }, 'pb.quest_complete', { questId }, questId);
  pg.run(`WITH c AS (INSERT INTO game.relic_claim (user_id, relic_id, session_id, event_id) VALUES ($1::uuid, 'dragon_scale', $2::uuid, gen_random_uuid()) RETURNING *)
    INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source) SELECT event_id, user_id, 'grant_relic', relic_id, 'relic' FROM c`, [user, sid]);
  // Two wagers of each game: one won, one still held, once on each side.
  seedTickets(pg, user, 'sproto-shooter', 60);
  seedTickets(pg, user, 'sproto-fighter', 60);
  seedTickets(pg, versus, 'sproto-shooter', 60);
  seedTickets(pg, versus, 'sproto-fighter', 60);
  const key = user.slice(-4);
  // A player can hold one Shooter wager at a time: the one with the earlier player ends.
  pg.run("SELECT game.shooter_wager_refund(match_id, 'draw')::text AS v FROM (SELECT DISTINCT match_id FROM game.shooter_wager_active) a");
  for (const [sql, args] of [
    ["SELECT game.shooter_wager_hold($1, $2::uuid, $3::uuid, repeat('a', 64))::text AS v", [`s1-${key}`, user, versus]],
    ["SELECT game.shooter_wager_settle($1, 0, 'ko')::text AS v", [`s1-${key}`]],
    ["SELECT game.shooter_wager_hold($1, $3::uuid, $2::uuid, repeat('a', 64))::text AS v", [`s2-${key}`, user, versus]],
    ['SELECT game.sproto_wager_hold($1, $2::uuid, $3::uuid, 10, 5, 200)::text AS v', [`f1-${key}`, user, versus]],
    ["SELECT game.sproto_wager_settle($1, $2::uuid, 'win')::text AS v", [`f1-${key}`, user]],
    ['SELECT game.sproto_wager_hold($1, $3::uuid, $2::uuid, 10, 5, 200)::text AS v', [`f2-${key}`, user, versus]],
  ] as const) {
    const answer = one(pg, sql, args);
    assert.ok(answer && !answer.includes('"error"'), `${sql}: ${answer}`);
  }
  // A Coop boss, with its receipt and its 20 Tickets.
  const { FINGERPRINT, BOSSES } = mod.global.CoopRewards as { FINGERPRINT: string; BOSSES: string[] };
  const coop = one(pg, `SELECT game.settle_coop_clear($1::uuid, $2::uuid, $3, 'enc', $4, (now() AT TIME ZONE 'utc')::date, 1200::bigint, 20000::bigint,
    1::smallint, 'clear', 1, 1, $5, 'cpu_assisted', repeat('ab', 32))::text AS v`, [user, openGameSession(pg, user, 'sproto-coop-battle'), `c-${key}`, BOSSES[0], FINGERPRINT]);
  assert.ok(coop?.includes('"paid": true'), String(coop));
  // A bug report with a picture, sent and answered. A chat report each way, and a mute each way.
  const sent = mod.call<{ ok?: boolean }>('feedback.submit', hubCtx(user), {
    categories: ['broke'], note: 'The door is stuck', image: 'data:image/png;base64,iVBORw0KGgo=', meta: { player: name, mail, id: user, version: 'v1' },
  });
  assert.ok(sent.ok, JSON.stringify(sent));
  const channel = `4.${[user, versus].sort().join('.')}.`;
  assert.ok((mod.call('chat.report', hubCtx(user), { channelId: channel, messageId: 'm1', userId: versus, text: 'bad words', reason: 'abuse' }) as { ok?: boolean }).ok);
  pg.run(`INSERT INTO game.chat_report (reporter, target, channel_id, message_id, text, reason) VALUES ($2::uuid, $1::uuid, '2.plaza-1', 'm2', 'I am ' || $3, 'abuse');
    -- What the server reports by itself: a word of the other player in their direct chat.
    INSERT INTO game.chat_report (reporter, target, channel_id, message_id, text, reason) VALUES (NULL, $2::uuid, $4, '', 'a hard word', 'auto');
    INSERT INTO game.chat_mute (user_id, until, by) VALUES ($1::uuid, now() + interval '1 day', $2::uuid)`, [user, versus, name, channel]);
  // A report from the plaza: its channel names nobody.
  pg.run("INSERT INTO game.chat_report (reporter, target, channel_id, message_id, text, reason) VALUES ($1::uuid, $2::uuid, '2.plaza-1', 'm3', 'spam', 'abuse')", [user, versus]);
  // Rows of the server itself.
  pg.run(`INSERT INTO storage (collection, key, user_id, value) VALUES
      ('coop_verified_progress', $1, $2::uuid, '{"bosses":["b1"]}'),
      ('sproto_coop', 'ckpt:' || $1, $2::uuid, jsonb_build_object('names', jsonb_build_object($1, $3), 'roster', jsonb_build_array($1))),
      ('sproto_sa_rl', 'sproto:sa:u:' || $1, $2::uuid, '{"hits":[1]}');
    UPDATE game.server_flags SET allowlist = array_append(allowlist, $1::uuid) WHERE key = 'hub_exchange'`, [user, SYSTEM, name]);
}
live(other, NAME.other, MAIL.other, third);
live(gone, NAME.gone, MAIL.gone, other);
pg.run('DELETE FROM game.chat_mute WHERE user_id = $1::uuid; INSERT INTO game.chat_mute (user_id, until, by) VALUES ($1::uuid, now(), $2::uuid)', [other, gone]);
signedInGame(pg, gone);
signedInGame(pg, other);
// Friends and parties. Each leads a party with one more member, has removed the other from it, and is on a trip:
// one waits for its room, one has it. The invites and requests go both ways.
const [guest, fourth] = [addAccount(pg, 'mitreisend_1'), addAccount(pg, 'mitreisend_2')];
const PARTY = { gone: uuid(6), other: uuid(6) };
const TRIP = { gone: uuid(7), other: uuid(7), old: uuid(7) };
socialOn(pg);
for (const [leader, member, party, trip, versus] of [[gone, guest, PARTY.gone, TRIP.gone, other], [other, fourth, PARTY.other, TRIP.other, gone]] as const) {
  pg.run(`INSERT INTO game.party (party_id, leader_id, kicked) VALUES ($3::uuid, $1::uuid, ARRAY[$5::uuid]);
    INSERT INTO game.party_member (user_id, party_id, joined_at) VALUES ($1::uuid, $3::uuid, now() - interval '1 minute'), ($2::uuid, $3::uuid, now());
    INSERT INTO game.party_travel (travel_id, party_id, leader_id, game_id, room, match_id, enter_by)
      VALUES ($4::uuid, $3::uuid, $1::uuid, 'sproto-coop-battle', 'private', 'm.' || $4, now() + interval '3 minutes');
    INSERT INTO game.party_seat (travel_id, user_id, state) VALUES ($4::uuid, $1::uuid, 'held'), ($4::uuid, $2::uuid, 'held');
    INSERT INTO game.party_invite (invite_id, party_id, from_user, to_user, expires_at) VALUES (gen_random_uuid(), $3::uuid, $1::uuid, $5::uuid, now() + interval '2 minutes');
    INSERT INTO game.party_ask (from_user, to_user) VALUES ($1::uuid, $5::uuid);
    INSERT INTO game.friend_ask (from_user, to_user) VALUES ($1::uuid, $5::uuid);
    INSERT INTO game.social_prefs (user_id, presence) VALUES ($1::uuid, 'nobody')`, [leader, member, party, trip, versus]);
}
// A trip of the other party that is over, on which the player still had a seat.
pg.run(`INSERT INTO game.party_travel (travel_id, party_id, leader_id, game_id, room, enter_by, closed_at, closed_code)
    VALUES ($1::uuid, $2::uuid, $3::uuid, 'nobu', 'none', now() - interval '1 hour', now() - interval '1 hour', 'travel_expired');
  INSERT INTO game.party_seat (travel_id, user_id, state) VALUES ($1::uuid, $4::uuid, 'joined')`, [TRIP.old, PARTY.other, other, gone]);
// Online matches that wait for their check, or had it: two between them, one in each seat, and one without the player.
for (const [match, seat0, seat1, state] of [['c1', gone, other, 'waiting'], ['c2', other, gone, 'passed'], ['c3', other, third, 'waiting']] as const) {
  pg.run(`INSERT INTO game.result_check (game_id, match_id, sim, player_a, player_b, title_a, title_b, said, record, state)
    VALUES ('sproto-arcade', $1, '1', $2::uuid, $3::uuid, true, true, '{}', '{}', $4)`, [match, seat0, seat1, state]);
}

/** Which players' ids stand in which listed column. */
const holders = (): Set<string> => new Set(pg.run(Object.entries(LIST).flatMap(([table, [, players]]) => words(players).map((column) => `
    SELECT DISTINCT '${table}.${column}' AS c, u.id FROM game.${table} t, (VALUES ('${gone}'), ('${other}')) u (id)
    WHERE ${['allowlist', 'kicked'].includes(column) ? `u.id::uuid = ANY (t.${column})` : `t.${column} = u.id::uuid`}`)).join(' UNION ALL ')).map((row) => `${row.c} ${row.id}`));
{
  // The tables that are still empty are unused here or belong to a closed game, so one plain row will do. Their
  // checks (hashes, budgets), triggers and foreign keys say nothing about whose row it is.
  const has = holders();
  const rows = Object.entries(LIST).flatMap(([table, [, players]]) => [gone, other].flatMap((user) => words(players)
    .filter((column) => !has.has(`${table}.${column} ${user}`))
    .map((column) => ({ table, insert: filler(table, { [column]: `'${user}'::uuid` }) }))));
  pg.run(`DO $$ DECLARE r record; BEGIN
      FOR r IN SELECT conrelid::regclass AS t, conname FROM pg_constraint
        WHERE contype = 'c' AND conrelid = ANY ('{${[...new Set(rows.map((row) => `game.${row.table}`))].join(',')}}'::regclass[]) LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.t, r.conname);
      END LOOP;
    END $$;
    SET session_replication_role = replica; ${rows.map((row) => row.insert).join('\n')}`);
  const now = holders();
  const empty = Object.entries(LIST).flatMap(([table, [, players]]) => [gone, other].flatMap((user) => words(players).map((column) => `${table}.${column} ${user}`))).filter((key) => !now.has(key));
  assert.deepEqual(empty, [], 'every column that can name a player does name both');
}
pg.audit();

// ---------------------------------------------------------------- what the database says about them

const TABLES = [...pg.run("SELECT 'game.' || tablename AS t FROM pg_tables WHERE schemaname = 'game' ORDER BY 1").map((row) => row.t!), 'storage'];
/** Every row of every table as text: whole rows, so uuid, text and JSON columns are all in it. */
const everyRow = (pick: string): string => TABLES.map((table) => `SELECT '${table}' AS t, ${pick} FROM ${table} r`).join(' UNION ALL ');
/** Tables with a row that has this text anywhere. */
const mentions = (text: string): string[] => pg.run(`SELECT DISTINCT t FROM (${everyRow('r::text AS row')}) x WHERE strpos(lower(row), lower($1)) > 0 ORDER BY t`, [text]).map((row) => row.t!);
const byFate = (...fates: Fate[]): string[] => Object.entries(LIST).filter(([, [fate]]) => fates.includes(fate)).map(([table]) => `game.${table}`);

for (const text of [NAME.gone, MAIL.gone]) assert.ok(mentions(text).length > 2, 'the name and the email are in the database before');
// All rows that must be as they are now: the kept tables' own, and in the others every row that is not about the player.
// A picture and a step of a bug report say whose they are only through the report.
const ofTheirs = (table: string) => (/feedback_(image|event)$/.test(table) ? `r.feedback_id IN (SELECT id FROM game.feedback WHERE user_id = '${gone}')` : 'false');
const mine = (table: string) => `(${[gone, NAME.gone, MAIL.gone].map((text) => `strpos(lower(r::text), '${text}') > 0`).join(' OR ')} OR ${ofTheirs(table)})`;
const isKept = (table: string) => byFate('kept').includes(table);
pg.run(`CREATE TABLE public.before AS ${TABLES.map((table) => `SELECT '${table}'::text AS t, md5(r::text) AS h, left(r::text, 200) AS row, count(*) AS n FROM ${table} r
  WHERE ${isKept(table) ? 'true' : `NOT ${mine(table)}`} GROUP BY 2, 3`).join(' UNION ALL ')}`);
const disturbed = (): string[] => pg.run(`SELECT b.t || ': ' || b.row AS v FROM public.before b
  LEFT JOIN (${TABLES.map((table) => `SELECT '${table}'::text AS t, md5(r::text) AS h, count(*) AS n FROM ${table} r GROUP BY 2`).join(' UNION ALL ')}) a USING (t, h)
  WHERE a.n IS DISTINCT FROM b.n ORDER BY 1`).map((row) => row.v!);
assert.deepEqual(disturbed(), []);

// ---------------------------------------------------------------- the deletion

const { HubIdentity } = mod.global as unknown as { HubIdentity: { erase(nk: unknown, logger: unknown, userId: string): boolean } };
const erase = () => HubIdentity.erase(mod.nk, mod.logger, gone);

// The account still exists: nothing is erased, neither by the hook nor by the SQL alone.
const sizes = () => pg.run(`SELECT t, count(*) AS n FROM (${everyRow('1')}) x GROUP BY t ORDER BY t`);
const full = sizes();
assert.equal(erase(), false);
assert.equal(one(pg, 'SELECT game.account_erase_run($1::uuid) AS v', [gone]), 'f');
assert.deepEqual(sizes(), full);
assert.equal(left(pg, gone), 'open=1 tickets=1 code=1 cutoff=f');

// What Nakama deletes itself.
pg.run('DELETE FROM users WHERE id = $1::uuid; DELETE FROM user_device WHERE user_id = $1::uuid; DELETE FROM storage WHERE user_id = $1::uuid', [gone]);

// Deleted in Nakama's console: no hook, so no note. The statement in deploy/README.md writes the missing ones.
const missing = /This writes the missing notes:[^"]*"(INSERT INTO game\.account_erase [^"]*)"/.exec(readFileSync(new URL('../../../deploy/README.md', import.meta.url), 'utf8'))?.[1];
assert.ok(missing, 'deploy/README.md, Backups, has the statement that writes missing notes');
/** Whom it finds when nobody has a note, after `change`. */
const unnoted = (change = '') => pg.run(`BEGIN; DELETE FROM game.account_erase; ${change}; ${missing} RETURNING user_id; ROLLBACK;`).map((row) => row.user_id);
assert.deepEqual(unnoted(), [gone], 'the account that is gone, and nobody who still has one');
// A password reset deletes the recovery code and leaves the verified email, which may be all there is of a player.
const quiet = uuid(1);
assert.ok(unnoted(`INSERT INTO game.account_identity (user_id, verified_email) VALUES ('${quiet}', 'quiet@example.test')`).includes(quiet), 'also one with nothing but a verified email');
// Any one of these may be all there is of a player as well.
{
  const own = Object.entries(LIST).filter(([table, [fate]]) => fate === 'gone' && table !== 'account_erase');
  const other = `UPDATE game.feedback SET username = 'Deleted player' WHERE user_id = '${gone}'`;
  const without = (kept: string) => [other, ...own.filter(([table]) => table !== kept)
    .map(([table, [, players]]) => `DELETE FROM game.${table} WHERE ${words(players).map((column) => `${column} = '${gone}'`).join(' OR ')}`)].join('; ');
  assert.deepEqual(unnoted(without('')), [], 'nobody, when no row is left');
  for (const table of ['progress_import', 'item_owned', 'loadout', 'score_best', 'ranked_score', 'fighter_rating', 'chat_report', 'social_prefs', 'friend_ask'])
    assert.deepEqual(unnoted(without(table)), [gone], `also one with nothing but rows in ${table}`);
}
pg.run('DELETE FROM game.account_erase WHERE user_id = $1::uuid', [gone]);
pg.run(missing);
const note = () => pg.run('SELECT user_id, erased_at FROM game.account_erase WHERE user_id = $1::uuid', [gone]).map((row) => row.erased_at);
assert.deepEqual(note(), [''], 'a note, and not erased yet');

// A server that was rolled back to an older release has only the function in the database. By itself it has to reach
// the tables of every area, those that came later too.
{
  const theirs = Object.entries(LIST).filter(([table, [fate]]) => fate === 'gone' && table !== 'account_erase')
    .flatMap(([table, [, players]]) => words(players).map((column) => `SELECT '${table}.${column}' AS v FROM game.${table} WHERE ${column} = '${gone}'`));
  const found = pg.run(`BEGIN; DO $$ BEGIN PERFORM game.account_erase_run('${gone}'); END $$; ${[...theirs, `SELECT 'leader_id' FROM game.party WHERE leader_id = '${gone}'`].join(' UNION ')}; ROLLBACK;`).map((row) => row.v);
  assert.deepEqual(found, [], 'left of a deleted account after a rollback');
}

let since: ReturnType<typeof note> = [];
for (const run of ['first', 'second', "next day's"] as const) {
  if (run === "next day's") pg.run("UPDATE game.account_erase SET erased_at = erased_at - interval '25 hours' WHERE user_id = $1::uuid", [gone]);
  assert.equal(erase(), true, `the ${run} run`);
  const problems: string[] = [];
  // The note stays for the second clean-up, and a repeat in between does not put that off.
  if (run === 'first') since = note();
  if (run === "next day's") assert.deepEqual(note(), [], 'the second clean-up removes the note');
  else assert.ok(note()[0] && note()[0] === since[0], `after the ${run} run the note has the time of the first`);
  for (const table of mentions(NAME.gone)) problems.push(`${table} still has the username`);
  for (const table of mentions(MAIL.gone)) problems.push(`${table} still has the email`);
  const stays = [...byFate('kept', 'changed'), ...(run === "next day's" ? [] : ['game.account_erase'])];
  for (const table of mentions(gone)) if (!stays.includes(table)) problems.push(`${table} still has the account id`);
  for (const row of disturbed()) problems.push(`a row that had to stay is changed or gone: ${row}`);
  assert.equal(problems.length, 0, `after the ${run} run:${lines(problems)}`);
}
assert.deepEqual(unnoted(), [], 'nothing is left that would bring a note back');
assert.equal(left(pg, gone), 'open=0 tickets=0 code=0 cutoff=f');
assert.equal(left(pg, other), 'open=1 tickets=1 code=1 cutoff=f');
// What stays without the person.
assert.deepEqual(pg.run('SELECT username, note, meta::text AS meta, has_image FROM game.feedback WHERE user_id = $1::uuid', [gone]), [{ username: 'Deleted player', note: 'The door is stuck', meta: '{}', has_image: 'f' }]);
assert.equal(count(pg, 'SELECT 1 FROM game.feedback_image'), 1, "only the other player's picture");
assert.equal(count(pg, "SELECT 1 FROM game.feedback_event e JOIN game.feedback f ON f.id = e.feedback_id WHERE f.user_id = $1::uuid AND e.by_name = 'Deleted player'", [gone]), 1);
assert.deepEqual(
  pg.run("SELECT text, reporter FROM game.chat_report WHERE channel_id = '' ORDER BY text"),
  [{ text: 'a hard word', reporter: '' }, { text: 'bad words', reporter: '' }],
  'a report they wrote, and one about somebody else in their direct chat, stay without them',
);
assert.equal(count(pg, "SELECT 1 FROM game.chat_report WHERE channel_id LIKE '4.%'"), 2, "the other player's own stay as they were");
assert.deepEqual(pg.run("SELECT channel_id, reporter FROM game.chat_report WHERE text = 'spam' ORDER BY reporter NULLS FIRST"), [{ channel_id: '2.plaza-1', reporter: '' }, { channel_id: '2.plaza-1', reporter: other }], 'a report from the plaza still says where');
assert.equal(count(pg, 'SELECT 1 FROM game.chat_mute WHERE by = $1::uuid', [gone]), 1, 'whom they muted stays muted');
assert.equal(count(pg, 'SELECT 1 FROM game.chat_mute WHERE user_id = $1::uuid', [gone]), 0);
// Friends and parties: no row names them any more. The party goes on with the next member, and so does its trip.
assert.deepEqual(mentions(gone).filter((table) => /^game\.(social|friend|party)/.test(table)), []);
const { party } = ok<{ party: { partyId: string; leaderId: string; members: { userId: string }[]; travel?: { travelId: string } } }>(plaza(pg, guest, 'party.get'));
assert.deepEqual([party.partyId, party.leaderId, party.members.map((member) => member.userId), party.travel?.travelId], [PARTY.gone, guest, [guest], TRIP.gone]);
assert.equal(count(pg, 'SELECT 1 FROM game.party_seat WHERE travel_id = $1::uuid', [TRIP.other]), 2, 'the other party and its trip stay as they were');
// Checked results: the match stays for the other player.
assert.deepEqual(mentions(gone).filter((table) => table === 'game.result_check'), []);
assert.deepEqual(pg.run('SELECT match_id, player_a, player_b, state FROM game.result_check ORDER BY match_id'), [
  { match_id: 'c1', player_a: '', player_b: other, state: 'waiting' },
  { match_id: 'c2', player_a: other, player_b: '', state: 'passed' },
  { match_id: 'c3', player_a: other, player_b: third, state: 'waiting' },
]);
pg.audit();
console.log(`pg identity erase ok (${Object.keys(LIST).length} tables with a uuid column, ${TABLES.length} tables searched)`);
