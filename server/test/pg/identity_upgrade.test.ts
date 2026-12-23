// Migration 0091 on a database that already has players, and applied twice
// (docs/contracts/sign-in-import.md §8). Nobody who is logged in or in a game may notice the release.
import assert from 'node:assert/strict';
import { addAccount, left, logIn, nakama, one, request, sentLink, signedInGame, stateOf, view } from './identity_kit';
import { addUser, count, freshPg, openGameSession, seedTickets, type Transform } from './rig';

const ALL = 'MIGRATIONS.concat(REGISTERED)';
/** Boot steps that need a later migration. */
const LATER_STEPS = ['SocialPresence.booted(nk);'];
/** The release with these migrations and no later one: what is compared below is what 0091 did. */
const upTo = (last: number): Transform => (source) => {
  for (const text of [ALL, ...LATER_STEPS]) assert.equal(source.split(text).length, 2, `the built module has one: ${text}`);
  return LATER_STEPS.reduce((text, step) => text.replace(step, ''), source)
    .replace(ALL, () => `${ALL}.filter(function (m) { return migrationNumber(m.id) <= ${last}; })`);
};
const pg = freshPg('identity_upgrade', undefined, upTo(90));
const has = (relation: string) => one(pg, 'SELECT to_regclass($1) IS NOT NULL AS v', [relation]) === 't';
assert.equal(has('game.account_identity'), false);

// ---------------------------------------------------------------- players from before

const member = addAccount(pg, 'member');
const guest = addUser(pg, 'guest');
const { sid } = signedInGame(pg, member);
const old = openGameSession(pg, guest, 'nobu');
seedTickets(pg, member, 'nobu', 30);
pg.run("UPDATE game.server_flags SET state = 'off' WHERE key = 'hub_exchange'");
const NEW = ['account_identity', 'progress_import', 'account_mail', 'account_erase'];
/** Everything in the tables of the release before: one line for each. */
const world = () => pg.run(pg.run(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'game' AND tablename NOT IN ('schema_migrations', 'server_flags', 'maint_sweep', '${NEW.join("', '")}') ORDER BY 1`)
  .map(({ t }) => `SELECT '${t}' AS t, count(*)::text AS n, md5(COALESCE(string_agg(r::text, '|' ORDER BY r::text), '')) AS h FROM game.${t} r`).join(' UNION ALL ') + ' ORDER BY 1');
const before = world();

function boot() {
  const mod = pg.reload(upTo(91));
  assert.deepEqual(mod.logger.lines.filter((line) => line.level === 'error').map((line) => line.message), []);
  nakama(pg, mod);
  return mod;
}
let mod = boot();

assert.equal(one(pg, "SELECT breaks_older AS v FROM game.schema_migrations WHERE id = '0091_hub_identity'"), 'f', 'the release before may run on it');
for (const table of NEW) assert.equal(count(pg, `SELECT 1 FROM game.${table}`), 0, `${table} starts empty`);
assert.deepEqual(world(), before, 'nothing of theirs changed');
assert.deepEqual(pg.run("SELECT key, state FROM game.server_flags WHERE key IN ('password_reset_email', 'portal_mature_gate', 'hub_exchange') ORDER BY key").map((row) => `${row.key} ${row.state}`),
  ['hub_exchange off', 'password_reset_email off', 'portal_mature_gate off']);
assert.deepEqual(view(pg, member, sid), { account: { name: 'member', guest: false, matureOk: false }, session: { state: 'open', leaseUntil: view(pg, member, sid)!.session!.leaseUntil } });
assert.equal(view(pg, guest, old)!.session!.state, 'open');
// A login from before has no time of its own, only the token's. It goes on.
const login = { ...logIn(mod, member), vars: { scope: 'hub' } };
assert.ok(mod.call('portal.enter', login, { game: 'nobu' }).ticket);
// The release before still finds the functions it calls.
assert.equal(count(pg, "SELECT 1 FROM pg_proc WHERE pronamespace = 'game'::regnamespace AND proname IN ('recovery_create', 'recovery_consume', 'recovery_release')"), 3);

// ---------------------------------------------------------------- a second time, on a database in use

signedInGame(pg, member);
pg.run("UPDATE game.server_flags SET state = 'on' WHERE key = 'password_reset_email'; UPDATE game.maint_sweep SET ran_at = now() - interval '5 minutes' WHERE name = 'account_erase'");
pg.run(`INSERT INTO game.account_identity (user_id, mature_ok_at) VALUES ($1::uuid, now());
  INSERT INTO game.progress_import (user_id, game_id, decision) VALUES ($1::uuid, 'nobu', 'imported');
  INSERT INTO game.account_erase (user_id) VALUES ($2::uuid)`, [member, guest]);
const waiting = request(pg, 'member');
/** The tables, columns, checks, indexes and functions of schema game, and what 0091 put in rows. */
const catalog = () => pg.run(`
  SELECT 'column' AS kind, table_name || '.' || column_name || ' ' || udt_name || ' ' || is_nullable || ' ' || COALESCE(column_default, '') AS what FROM information_schema.columns WHERE table_schema = 'game'
  UNION ALL SELECT 'constraint', conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'game'::regnamespace
  UNION ALL SELECT 'index', indexdef FROM pg_indexes WHERE schemaname = 'game'
  UNION ALL SELECT 'function', md5(pg_get_functiondef(oid)) || ' ' || oid::regprocedure FROM pg_proc WHERE pronamespace = 'game'::regnamespace AND prokind = 'f'
  UNION ALL SELECT 'flag', f::text FROM game.server_flags f
  UNION ALL SELECT 'sweep', s::text FROM game.maint_sweep s
  ${NEW.map((table) => `UNION ALL SELECT '${table}', r::text FROM game.${table} r`).join(' ')} ORDER BY 1, 2`);
const once = catalog();
const rows = world();
const logins = left(pg, member);
pg.run("DELETE FROM game.schema_migrations WHERE id = '0091_hub_identity'");
mod = boot();
assert.equal(count(pg, "SELECT 1 FROM game.schema_migrations WHERE id = '0091_hub_identity'"), 1);
assert.deepEqual(catalog(), once, 'the second run changes nothing, and leaves the flag as the owner set it');
assert.deepEqual(world(), rows);
assert.equal(stateOf(pg, waiting), 'queued');
assert.equal(left(pg, member), logins);

// And it works afterwards.
pg.run('DELETE FROM game.account_mail');
const { hash } = sentLink(pg, 'member');
assert.ok(one(pg, 'SELECT game.account_reset_consume($1)::text AS v', [hash])!.includes(member));
assert.equal(mod.call('portal.enter', login, { game: 'nobu' }).error, 'unauthorized', 'the login from before the release is cut off like any other');
pg.audit();
console.log('pg identity upgrade ok');
