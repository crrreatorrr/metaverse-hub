// Migration 0090 (game.game_ref, game.board_ref) and GameRef.sync on a real Postgres: a database from
// before 0090 is upgraded, and every id the old CHECKs and functions knew must answer as it did. Then
// the cases around a release: a table lock held during the upgrade, a crash before the sync, a newer
// registry, a rollback, two servers at once, and migrations replayed on a database that has them.
import assert from 'node:assert/strict';
import { addUser, count, freshPg, gameCtx, hubCtx, openGameSession, seedTickets, tickets, type Pg, type Row, type Transform } from './rig';

const GAMES = ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'vcoin', 'sproto-shooter', 'sproto-coop-battle', 'sproto-open-world', 'sproto-racer'];
const WALLETS = ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto', 'sproto-fighter', 'sproto-arcade', 'sproto-shooter', 'sproto-coop-battle'];
const BOARDS = ['hpos10i_act_time', 'nobu_trial_time', 'pb_total_xp', 'sproto_wins', 'shooter_story_clear_ms_v1', 'coop_stage_clear_ms_v1', 'meta'];
const UNKNOWN = 'no-such-game';

/** The five columns 0090 moved from a CHECK to a foreign key, with the ids each CHECK allowed. */
const COLUMNS = [
  { table: 'game_session', column: 'game_id', name: 'game_session_game', ref: 'game_ref', before: GAMES },
  { table: 'auth_ticket', column: 'game_id', name: 'auth_ticket_game', ref: 'game_ref', before: GAMES },
  { table: 'game_beaten', column: 'game_id', name: 'game_beaten_game', ref: 'game_ref', before: WALLETS },
  { table: 'item_rule', column: 'game_id', name: 'item_rule_game', ref: 'game_ref', before: ['hpos10i', 'nobu', 'peoples-bitcoin', 'sproto'] },
  { table: 'ranked_score', column: 'board_id', name: 'ranked_score_board', ref: 'board_ref', before: BOARDS },
];

// ---------------------------------------------------------------- releases

function swap(source: string, from: string, to: string): string {
  assert.equal(source.split(from).length, 2, `the built module has one: ${from}`);
  return source.replace(from, () => to);
}
const chain = (...steps: Transform[]): Transform => (source) => steps.reduce((text, step) => step(text), source);

const SYNC_CALL = 'GameRef.sync(nk, logger);';
/** Boot steps that need a later migration. */
const LATER_STEPS: string[] = ['HubInventory.sync(nk, logger);', 'SocialPresence.booted(nk);'];
/** Boards that a later migration brought. The registry of an earlier release does not have them. */
const LATER_BOARDS = ['fighter_rating'];
const withLater = (ids: { games: string[]; boards: string[] }) => ({ ...ids, boards: [...ids.boards, ...LATER_BOARDS].sort() });
const upTo = (last: number): Transform => chain(
  (source) => swap(source, 'MIGRATIONS.concat(REGISTERED)', `MIGRATIONS.concat(REGISTERED).filter(function (m) { return migrationNumber(m.id) <= ${last}; })`),
  ...LATER_STEPS.map((step): Transform => (source) => swap(source, step, '')),
  ...LATER_BOARDS.map((id): Transform => (source) => swap(source, new RegExp(`\\{ id: "${id}",[^}]*\\},`).exec(source)?.[0] ?? id, '')),
);
/** The release before 0090: no later migration, no sync. */
const release0089: Transform = chain(upTo(89), (source) => swap(source, SYNC_CALL, ''));
/** The release with 0090. What is compared below is what that migration did, not a later one. */
const release0090 = upTo(90);
/** A later release, with one more game and one more board in its registry. */
const release0091 = (wallet: boolean): Transform => chain(
  release0090,
  (source) => swap(source, 'GameRegistry.GAMES = [', `GameRegistry.GAMES = [{ id: "new-game", live: true, wallet: ${wallet}, mature: false, seats: 1, trust: "reported", relic: "", prefix: "NEW" },`),
  (source) => swap(source, 'GameRegistry.BOARDS = [', 'GameRegistry.BOARDS = [{ id: "new_board", game: "new-game", live: true, mode: "asc", server: false, feedsMeta: false },'),
);

const errorsOf = (mod: Pg['mod']) => mod.logger.lines.filter((line) => line.level === 'error').map((line) => line.message);
const synced = (mod: Pg['mod']) => mod.logger.lines.map((line) => line.message).filter((message) => message.startsWith('game ref: '));

// ---------------------------------------------------------------- reading the database

/**
 * Runs `setup`, then answers `queries` (each one value) in order, and rolls everything back. An error
 * is an answer too: its SQLSTATE. Ids and times made by the functions are masked.
 */
function dryRun(pg: Pg, setup: string, queries: Record<string, string>): Record<string, string> {
  const steps = Object.entries(queries).map(([label, sql]) => `INSERT INTO dry VALUES ($q$${label}$q$, pg_temp.answer($q$${sql}$q$));`);
  const rows = pg.run(`BEGIN;
    CREATE FUNCTION pg_temp.answer(sql text) RETURNS text LANGUAGE plpgsql AS $f$
      DECLARE r text; BEGIN EXECUTE sql INTO r; RETURN r; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $f$;
    CREATE TEMP TABLE dry (label text, answer text) ON COMMIT DROP;
    ${setup}
    ${steps.join('\n')}
    SELECT label, answer FROM dry;
    ROLLBACK;`);
  assert.equal(rows.length, steps.length);
  return Object.fromEntries(rows.map((row) => [row.label!, row.answer!
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
    .replace(/\d{4}-\d{2}-\d{2}T[0-9:.+-]+/g, '<time>')]));
}

const userSql = (n: number) => `'00000000-0000-4000-8900-${String(n).padStart(12, '0')}'::uuid`;
const idSql = (id: string | null) => (id === null ? 'NULL::text' : `'${id}'`);

/** Each function that had a list, for every id, 'hub', an unknown id and NULL; and what each call wrote. */
function answers(pg: Pg): Record<string, string> {
  const asked = [...GAMES, 'hub', UNKNOWN, null];
  const queries: Record<string, string> = {};
  const wallets: string[] = [];
  asked.forEach((id, i) => {
    const [lease, exchange, buy] = [userSql(1000 + i), userSql(2000 + i), userSql(3000 + i)];
    if (id !== null) wallets.push(`(${exchange}, '${id}', 100)`, `(${buy}, '${id}', 25)`);
    queries[`claim ${id}`] = `SELECT game.claim_play_lease(${lease}, ${idSql(id)})::text`;
    queries[`leased ${id}`] = `SELECT COALESCE((SELECT surface FROM game.play_lease WHERE user_id = ${lease}), 'none')`;
    queries[`exchange ${id}`] = `SELECT game.exchange_tickets_hub(${exchange}, ${idSql(id)}, 100, 'k', repeat('ab', 32))::text`;
    queries[`buy ${id}`] = `SELECT game.buy_pet_tickets(${buy}, 'pet_pepe_bull', 10, 'k', repeat('ab', 32))::text`;
    for (const [what, user] of [['exchanged', exchange], ['bought', buy]] as const) {
      queries[`${what} ${id}`] = `SELECT COALESCE(string_agg(game_id || ' ' || delta || ' ' || balance_after || ' ' || kind, ','), 'nothing') FROM game.tickets_ledger WHERE user_id = ${user}`;
    }
  });
  // One account with Tickets everywhere: the order the wallets are drained in, and which are skipped.
  const rich = userSql(4000);
  GAMES.forEach((id, i) => wallets.push(`(${rich}, '${id}', ${10 + i})`));
  queries['buy from all'] = `SELECT game.buy_pet_tickets(${rich}, 'pet_pepe_bull', 60, 'k', repeat('ab', 32))::text`;
  queries['drained'] = `SELECT string_agg(game_id || ' ' || delta, ',' ORDER BY seq) FROM game.tickets_ledger WHERE user_id = ${rich}`;
  return dryRun(pg, `INSERT INTO game.tickets_balance (user_id, game_id, balance) VALUES ${wallets.join(', ')};`, queries);
}

const VALUES: Record<string, (user: string, id: string) => string> = {
  game_session: (user, id) => `(session_id, user_id, game_id, ranked, effects, ticket_jti, state, lease_until, ticket_exp) VALUES (gen_random_uuid(), ${user}, ${id}, false, '{}', gen_random_uuid(), 'closed', now(), now())`,
  auth_ticket: (user, id) => `(ticket_hash, user_id, game_id, session_id, ranked, expires_at) VALUES (sha256(${user}::text::bytea), ${user}, ${id}, gen_random_uuid(), false, now())`,
  game_beaten: (user, id) => `(user_id, game_id, relic_id) VALUES (${user}, ${id}, 'cones_tip')`,
  item_rule: (_user, id) => `(game_id, event_type, item_id, match) VALUES (${id}, 'test.event', 'pet_test', '{"never":true}')`,
  ranked_score: (user, id) => `(user_id, board_id, value) VALUES (${user}, ${id}, 1)`,
};
const insertInto = (table: string, n: number, id: string | null) => `INSERT INTO game.${table} ${VALUES[table]!(userSql(n), idSql(id))}`;

/** For each moved column, the SQLSTATE of writing each id ('ok' when it is taken). */
function writes(pg: Pg): Record<string, string> {
  const queries: Record<string, string> = {};
  let n = 5000;
  for (const { table } of COLUMNS) {
    for (const id of [...(table === 'ranked_score' ? BOARDS : GAMES), 'hub', UNKNOWN, 'constructor', '', null]) {
      queries[`${table} ${id}`] = `WITH w AS (${insertInto(table, (n += 1), id)} RETURNING 1) SELECT 'ok' FROM w`;
    }
  }
  return dryRun(pg, "DELETE FROM game.item_rule WHERE event_type = 'test.event';", queries);
}

/** Every constraint, function, index and trigger in schema game, as text. */
const catalog = (pg: Pg): string[] => pg.run(`
  SELECT conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS line FROM pg_constraint WHERE connamespace = 'game'::regnamespace
  UNION ALL SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace = 'game'::regnamespace AND prokind = 'f'
  UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'game'
  UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1`).map((row) => row.line!);

/** Row count and digest of every table in schema game but the ledger and the two new ones. */
function rowsOf(pg: Pg): Row {
  const tables = pg.run("SELECT tablename FROM pg_tables WHERE schemaname = 'game' AND tablename NOT IN ('schema_migrations', 'game_ref', 'board_ref') ORDER BY 1").map((row) => row.tablename!);
  assert.ok(tables.length > 30);
  return pg.run(`SELECT ${tables.map((table) => `(SELECT count(*) || ' ' || COALESCE(md5(string_agg(to_jsonb(t)::text, '|' ORDER BY to_jsonb(t)::text)), '') FROM game.${table} t) AS ${table}`).join(', ')}`)[0]!;
}

const refs = (pg: Pg) => ({
  games: pg.run('SELECT id, wallet FROM game.game_ref ORDER BY id').map((row) => `${row.id}${row.wallet === 't' ? ' wallet' : ''}`),
  boards: pg.run('SELECT id FROM game.board_ref ORDER BY id').map((row) => row.id!),
});
const SHIPPED = { games: GAMES.map((id) => (WALLETS.includes(id) ? `${id} wallet` : id)).sort(), boards: [...BOARDS].sort() };
const ledger = (pg: Pg) => pg.run('SELECT id, checksum FROM game.schema_migrations ORDER BY id').map((row) => ({ ...row }));

// ---------------------------------------------------------------- a database at 0089, with a row for every id

const pg = freshPg('game_ref', undefined, release0089);
assert.equal(ledger(pg).at(-1)!.id, '0089_coop_same_day_best_time');
{
  const defs = Object.fromEntries(pg.run("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'game'::regnamespace").map((row) => [row.conname!, row.def!]));
  const listed = (name: string) => [...defs[name]!.matchAll(/'([^']+)'::text/g)].map((m) => m[1]!).sort();
  for (const { name, before } of COLUMNS) assert.deepEqual(listed(name), [...before].sort(), `${name} at 0089`);
  assert.deepEqual(listed('play_lease_surface'), ['hub', ...GAMES].sort());

  let n = 0;
  const rows = COLUMNS.flatMap(({ table, before }) => before.map((id) => insertInto(table, (n += 1), id)));
  rows.push(...['hub', ...GAMES].map((surface) => `INSERT INTO game.play_lease (user_id, lease_id, surface) VALUES (${userSql((n += 1))}, gen_random_uuid(), '${surface}')`));
  pg.run(`${rows.join(';\n')};`);
}
const old = { rows: rowsOf(pg), catalog: catalog(pg), ledger: ledger(pg), answers: answers(pg), writes: writes(pg) };

// The functions' answers at 0089, spelled out once: the upgrade is compared with these below.
for (const id of [...GAMES, 'hub', UNKNOWN, null]) {
  const has = (list: string[]) => id !== null && list.includes(id);
  // A NULL surface passes the test and hits the column's NOT NULL: an error, not bad_surface.
  assert.match(old.answers[`claim ${id}`]!, id === null ? /^23502$/ : has(['hub', ...GAMES]) ? /"ok": true/ : /^{"error": "bad_surface"}$/, `claim ${id}`);
  assert.match(old.answers[`exchange ${id}`]!, has(WALLETS) ? /"gained": 10/ : /^{"error": "bad_game"}$/, `exchange ${id}`);
  assert.match(old.answers[`buy ${id}`]!, has(WALLETS) ? /"price": 10/ : /^{"error": "insufficient_tickets", "tickets": 0}$/, `buy ${id}`);
}
assert.equal(old.answers['drained'], 'sproto-coop-battle -18,sproto-shooter -17,sproto-arcade -15,sproto-fighter -10');

// ---------------------------------------------------------------- the upgrade cannot get its lock

{
  const holding = pg.runAsync("BEGIN; LOCK TABLE game.game_session IN ROW EXCLUSIVE MODE; SELECT pg_sleep(600) /* lock holder */; COMMIT;").catch(() => undefined);
  // pg_locks lists the whole server, and other test files use other databases on it.
  const here = 'database = (SELECT oid FROM pg_database WHERE datname = current_database())';
  const holder = `SELECT pid FROM pg_locks WHERE ${here} AND relation = 'game.game_session'::regclass AND mode = 'RowExclusiveLock' AND granted`;
  while (count(pg, holder) === 0) await new Promise((resolve) => { setTimeout(resolve, 100); });

  const started = Date.now();
  // One second instead of ten, for the test's sake. The unit test pins the shipped value.
  assert.throws(() => pg.reload(chain(release0090, (source) => source.split("\"SET LOCAL lock_timeout = '10s'\"").join("\"SET LOCAL lock_timeout = '1s'\""))), /canceling statement due to lock timeout/);
  assert.ok(Date.now() - started < 60_000, 'the boot gives up instead of waiting for the lock');
  assert.deepEqual(ledger(pg), old.ledger, 'still at 0089');
  assert.deepEqual(catalog(pg), old.catalog, 'no table, constraint or function changed');
  assert.equal(count(pg, `SELECT 1 FROM pg_locks WHERE ${here} AND locktype = 'advisory'`), 0, 'the migration lock is free for the next boot');

  pg.run(`SELECT pg_terminate_backend(pid) FROM (${holder}) held`);
  await holding;
}

// ---------------------------------------------------------------- the upgrade, with a crash before the sync

{
  assert.throws(() => pg.reload(chain(release0090, (source) => swap(source, SYNC_CALL, 'throw new Error("killed before the sync");'))), /killed before the sync/);
  assert.equal(ledger(pg)[old.ledger.length]!.id, '0090_game_ref');
  assert.deepEqual(refs(pg), SHIPPED, 'the migration alone holds every game that shipped with it');

  const upgraded = pg.reload(release0090);
  assert.deepEqual(errorsOf(upgraded), []);
  assert.deepEqual(synced(upgraded), [], 'nothing to add');
  assert.deepEqual(refs(pg), SHIPPED);
  assert.deepEqual(ledger(pg).slice(0, old.ledger.length), old.ledger);
}

assert.deepEqual(rowsOf(pg), old.rows, 'no stored row changed');
assert.deepEqual(answers(pg), old.answers, 'the three functions answer and write as before');
pg.run(`BEGIN; ${COLUMNS.map(({ table, name }) => `ALTER TABLE game.${table} VALIDATE CONSTRAINT ${name};`).join(' ')} ROLLBACK;`);

// Every id a CHECK took is still taken; unknown ones are still refused, now by the foreign key.
{
  const now = writes(pg);
  for (const { table, before } of COLUMNS) {
    const all = table === 'ranked_score' ? BOARDS : GAMES;
    for (const id of [...all, 'hub', UNKNOWN, 'constructor', '', null]) {
      const was = id === null ? '23502' : before.includes(id) ? 'ok' : '23514';
      assert.equal(old.writes[`${table} ${id}`], was, `${table} ${id} at 0089`);
      // game_beaten and item_rule knew fewer games. No code writes the extra ones; see hub_game_ref.ts.
      assert.equal(now[`${table} ${id}`], id !== null && all.includes(id) ? 'ok' : id === null ? '23502' : '23503', `${table} ${id} at 0090`);
    }
  }
}

// The catalog: five foreign keys under the old names, one CHECK gone, three functions rewritten.
{
  const now = catalog(pg);
  const changed = (from: string[], to: string[]) => from.filter((line) => !to.includes(line)).map((line) => /^CREATE OR REPLACE FUNCTION game\.(\w+)/.exec(line)?.[1] ?? line.split(' ').slice(0, 2).join(' ')).sort();
  const functions = ['buy_pet_tickets', 'claim_play_lease', 'exchange_tickets_hub'];
  const constraints = COLUMNS.map(({ table, name }) => `game.${table} ${name}`);
  assert.deepEqual(changed(old.catalog, now), [...constraints, 'game.play_lease play_lease_surface', ...functions].sort());
  const own = now.filter((line) => /^(game\.|CREATE UNIQUE INDEX )(game|board)_ref/.test(line));
  assert.equal(own.length, 5, 'the new tables bring two keys, their two indexes and the id CHECK');
  assert.deepEqual(changed(now.filter((line) => !own.includes(line)), old.catalog), [...constraints, ...functions].sort());
  for (const { table, column, name, ref } of COLUMNS) {
    assert.ok(now.includes(`game.${table} ${name} FOREIGN KEY (${column}) REFERENCES game.${ref}(id) NOT VALID`), name);
  }
}

// server/test/dup/migrations.ts drops the constraints by the old names and then writes the game id
// People's Bitcoin had before 0003. A foreign key under another name would refuse those rows.
pg.run(`BEGIN;
  ALTER TABLE game.game_session DROP CONSTRAINT IF EXISTS game_session_game;
  ALTER TABLE game.game_beaten DROP CONSTRAINT IF EXISTS game_beaten_game;
  ${insertInto('game_session', 6001, 'pb')};
  ${insertInto('game_beaten', 6002, 'pb')};
  ROLLBACK;`);

// ---------------------------------------------------------------- rollback: the 0089 release on this database

{
  const before = { ledger: ledger(pg), catalog: catalog(pg) };
  const rolled = pg.reload(release0089);
  assert.deepEqual(errorsOf(rolled), []);
  assert.deepEqual({ ledger: ledger(pg), catalog: catalog(pg) }, before, 'the older release changes nothing');
  const user = addUser(pg, 'rolled_back');
  seedTickets(pg, user, 'nobu', 100);
  type Answer = { error?: string; gained?: number; item?: string; leaseId?: string };
  assert.equal(rolled.call<Answer>('verse.exchange', hubCtx(user), { game: 'nobu', tickets: 50, key: 'x' }).gained, 5);
  assert.equal(rolled.call<Answer>('pets.buy', hubCtx(user), { pet: 'pet_pepe_bull', price: 10, key: 'b' }).item, 'pet_pepe_bull');
  assert.equal(tickets(pg, user, 'nobu'), 40);
  for (const game of GAMES) {
    const sid = openGameSession(pg, user, game);
    const claimed = rolled.call<Answer>('session.claim', gameCtx(user, game, sid), {});
    if (game === 'sproto-shooter') assert.equal(claimed.error, 'not_game_session', 'retired');
    else assert.ok(claimed.leaseId, `${game}: ${String(claimed.error)}`);
  }
}

// ---------------------------------------------------------------- GameRef.sync

const added = { games: [...SHIPPED.games, 'new-game'].sort(), boards: [...SHIPPED.boards, 'new_board'].sort() };
const opened = { ...added, games: added.games.map((line) => (line === 'new-game' ? 'new-game wallet' : line)) };
/** The sync statement a boot sent, with its arguments in place. */
const syncOf = (mod: Pg['mod']) => mod.nk.sqlCalls.find((call) => call.sql.includes('INSERT INTO game.game_ref AS g'))!;

let openSync: ReturnType<typeof syncOf>;
{
  // A newer registry adds its game and board, and the constraints take them.
  const newer = pg.reload(release0091(false));
  assert.deepEqual(errorsOf(newer), []);
  assert.deepEqual(synced(newer), ['game ref: added or opened new-game, new_board']);
  assert.deepEqual(refs(pg), added);
  assert.match(dryRun(pg, '', { claim: "SELECT game.claim_play_lease(gen_random_uuid(), 'new-game')::text" }).claim!, /"ok": true/);
  pg.run(`BEGIN; ${COLUMNS.map(({ table, ref }, i) => `${insertInto(table, 7000 + i, ref === 'game_ref' ? 'new-game' : 'new_board')};`).join(' ')} ROLLBACK;`);

  // The same boot again writes nothing: the statement does not even take a transaction id.
  const { sql, args } = syncOf(newer);
  const idle = pg.run(swap(sql, ' SELECT COALESCE(string_agg(', ' SELECT pg_current_xact_id_if_assigned()::text AS xid, COALESCE(string_agg('), args);
  assert.deepEqual(idle, [{ xid: '', changed: '' }]);
  assert.deepEqual(synced(pg.reload(release0091(false))), []);

  // The game gets a wallet later: turned on, and only that.
  const wallet = pg.reload(release0091(true));
  assert.deepEqual(synced(wallet), ['game ref: added or opened new-game']);
  openSync = syncOf(wallet);
  assert.deepEqual(refs(pg), opened);

  // An older registry afterwards (a rollback) takes nothing away: not the game, not its wallet, not
  // the wallet of a game it lists without one.
  for (const older of [release0090, release0089, release0091(false)]) {
    const mod = pg.reload(older);
    assert.deepEqual([errorsOf(mod), synced(mod)], [[], []]);
    assert.deepEqual(refs(pg), opened);
  }
  const user = addUser(pg, 'new_wallet');
  seedTickets(pg, user, 'new-game', 10);
  assert.match(pg.run("SELECT game.exchange_tickets_hub($1::uuid, 'new-game', 10, 'k', repeat('ab', 32))::text AS r", [user])[0]!.r!, /"gained": 1/);
}

// Four servers at once, each syncing while the others' transactions are open: a game and a board that
// are missing, then a wallet to turn on.
for (const undo of [
  "DELETE FROM game.game_ref WHERE id = 'new-game'; DELETE FROM game.board_ref WHERE id = 'new_board'",
  "UPDATE game.game_ref SET wallet = false WHERE id = 'new-game'",
]) {
  pg.run(undo);
  assert.notDeepEqual(refs(pg), opened);
  await Promise.all([0, 1, 2, 3].map(() => pg.runAsync(`BEGIN; ${openSync.sql}; SELECT pg_sleep(0.5); COMMIT;`, openSync.args)));
  assert.deepEqual(refs(pg), opened);
}

// A sync that fails stops the boot, and the next one goes through.
{
  pg.run('ALTER TABLE game.board_ref RENAME TO board_ref_away');
  assert.throws(() => pg.reload(release0090), /board_ref/);
  pg.run('ALTER TABLE game.board_ref_away RENAME TO board_ref');
  assert.deepEqual(errorsOf(pg.reload(release0090)), []);
}
pg.audit();

// The release as it is now, with every later migration, starts on this database too.
assert.deepEqual(errorsOf(pg.reload()), []);
assert.deepEqual(refs(pg), withLater(opened));
pg.audit();

// ---------------------------------------------------------------- replay

// The duplication suite deletes ledger rows and boots again, so 0090 runs on a database that has it,
// after older migrations have put their CHECKs back. Like that suite, this starts after the Shooter
// verification family (0046 to 0058), whose triggers can only be created once.
{
  const again = freshPg('game_ref_replay');
  // Without server_flags: 0062 stamps its flag's updated_at each time it runs.
  const all = () => {
    // Every boot writes this row: when the hub started.
    again.run("DELETE FROM game.maint_sweep WHERE name = 'social_boot'");
    return { ledger: ledger(again), catalog: catalog(again), rows: { ...rowsOf(again), server_flags: null }, refs: refs(again) };
  };
  const before = all();
  assert.deepEqual(before.refs, withLater(SHIPPED));
  again.run("DELETE FROM game.schema_migrations WHERE split_part(id, '_', 1)::int >= 59");
  // The probe runs last: 0090's lock_timeout must not reach the migrations after it.
  const probe: Transform = (source) => `${source}\nHubSchema.register({ id: "9999_probe", statements: ["CREATE TABLE game.probe AS SELECT current_setting('lock_timeout') AS lock_timeout"] });`;
  assert.deepEqual(errorsOf(again.reload(probe)), []);
  assert.deepEqual(again.run('SELECT lock_timeout FROM game.probe'), again.run("SELECT current_setting('lock_timeout') AS lock_timeout"));
  again.run("DROP TABLE game.probe; DELETE FROM game.schema_migrations WHERE id = '9999_probe'");
  assert.deepEqual(all(), before);
}

console.log('pg game ref ok');
