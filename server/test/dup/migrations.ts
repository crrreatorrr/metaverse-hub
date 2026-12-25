/**
 * Migration ledger cases for the 0003 pb → peoples-bitcoin merge.
 *
 * Fixture rows are inserted with SQL. The migration itself always runs
 * inside Nakama's boot (`HubSchema.apply` in InitModule), never by
 * replaying statement text from here.
 *
 * The edited-applied-migration boot failure is deferred and not covered.
 * (e) finishes `nakama migrate up` once, then races two hub boots.
 * The cold-start race drops `game` first, so the advisory lock has to
 * cover creating the schema. An unapplied migration numbered below the
 * highest recorded id must refuse to boot, name both ids, and write nothing.
 *
 * Tables seeded with both `pb` and `peoples-bitcoin` for one user:
 * - game.game_session.game_id
 * - game.game_beaten.game_id (unique on user_id, game_id)
 * - game.tickets_balance.game_id (unique on user_id, game_id)
 * - game.tickets_ledger.game_id
 * - game.exchange_tx.game_id (distinct idem_key; unique key has no game_id)
 * - game.verse_earned.game_id (unique on user_id, game_id)
 * - game.event_rule.game_id (no user_id; unique on game_id, event_type, rule_key since 0031)
 * - game.earn_window.bucket (`tickets:pb` / `tickets:peoples-bitcoin` and
 *   `verse:pb` / `verse:peoples-bitcoin`)
 *
 * game.relic_claim and game.idempotency have neither game_id nor bucket.
 * The collision user still gets a relic_claim row and one tickets.earn
 * idempotency row per original game. The catalog check fails if either
 * table grows a game_id or bucket column.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadModule } from '../unit/harness.ts';
import {
  audit,
  compose,
  num,
  psql,
  sleep,
  sqlId,
  waitReady,
} from './harness.ts';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPOSE_FILE = path.join(ROOT, 'server/docker-compose.yml');
const SCHEMA_FILE = path.join(ROOT, 'server/modules/src/schema.ts');
const BOOTS = ['hub-boot-a', 'hub-boot-b'] as const;
const PB_PRICE = '0050_pb_campaign_pistol_price';
const VERIFICATION_ID = /^[0-9]+_shooter_(verification|verified|v2)_/;
const VERIFICATION_TABLE = /^shooter_verification_[a-z0-9_]+$/;
const VERIFICATION_FUNCTION = /^(shooter_verification_|issue_shooter_verification_|settle_shooter_verified_)[a-z0-9_]+$/;

/** Historical CI construction only: never rollback/reapplication tooling. */
function assertPristineVerificationDomain(): string[] {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'historical verification reconstruction requires disposable Actions');
  assert.equal(process.env.HUB_MIGRATION_FIXTURE, 'verification-history');
  assert.equal(psql('SELECT current_database()'), 'nakama');
  assert.ok(!process.env.NAKAMA_URL || process.env.NAKAMA_URL === 'http://127.0.0.1:7350', 'literal disposable loopback target');
  const configFlags: Record<string, string> = {
    shooter_verification_admission: 'new_runs_enabled', shooter_verification_scheduler: 'claims_enabled',
    shooter_verification_gateway: 'enabled', shooter_verification_payment_config: 'payments_enabled',
    shooter_verification_retention_config: 'enabled',
  };
  const tables = lines("SELECT tablename FROM pg_tables WHERE schemaname='game' AND tablename LIKE 'shooter\\_verification\\_%' ESCAPE '\\' ORDER BY tablename");
  for (const table of tables) {
    assert.match(table, VERIFICATION_TABLE);
    const flag = configFlags[table];
    if (!flag) { assert.equal(num(`SELECT count(*) FROM game.${ident(table)}`), 0, `${table} contains retained verification identity/evidence; historical reconstruction refused`); continue; }
    const rows = JSON.parse(psql(`SELECT COALESCE(jsonb_agg(to_jsonb(c)),'[]'::jsonb)::text FROM game.${ident(table)} c`)) as Record<string, unknown>[];
    assert.equal(rows.length, 1, `${table} singleton`); assert.equal(rows[0].singleton, true); assert.equal(rows[0][flag], false, `${table} must remain default off`);
    for (const [key, value] of Object.entries(rows[0])) {
      if (/^(retained_|reserved_|retired_)/.test(key) || ['rate_count', 'rate_attempts'].includes(key)) assert.equal(value, 0, `${table}.${key} has activity`);
      if (/^(max_|global_|account_)/.test(key) || ['lease_seconds', 'attempt_seconds', 'attempt_limit', 'retry_base_seconds', 'retry_max_seconds', 'slice_ticks', 'operations_per_minute', 'operator_operations_per_minute', 'minimum_retention_seconds'].includes(key)) assert.equal(value, null, `${table}.${key} is configured`);
    }
  }
  return tables;
}

function dropPristineVerificationSchema(): void {
  const tables = assertPristineVerificationDomain();
  // No CASCADE: any dependency from an unrelated/financial object is a failure.
  // One complete DROP handles internal FKs, including0058's derived payment_work.
  const functions = lines(`SELECT p.proname||'|'||pg_get_function_identity_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='game' AND p.prokind='f' AND (p.proname LIKE 'shooter\\_verification\\_%' ESCAPE '\\' OR p.proname LIKE 'issue\\_shooter\\_verification\\_%' ESCAPE '\\' OR p.proname LIKE 'settle\\_shooter\\_verified\\_%' ESCAPE '\\') ORDER BY p.proname,p.oid`);
  const signatures = functions.map(row => { const split = row.indexOf('|'), name = row.slice(0, split), args = row.slice(split + 1); assert.match(name, VERIFICATION_FUNCTION); assert.ok(!/[;\n]/.test(args)); return `game.${ident(name)}(${args})`; });
  // Any unexpected function dependency also rolls back the preceding table
  // removal: the pristine fixture is never left half reconstructed.
  psql(`BEGIN;${tables.length ? `DROP TABLE ${tables.map(t => `game.${ident(t)}`).join(',')};` : ''}${signatures.length ? `DROP FUNCTION ${signatures.join(',')};` : ''}COMMIT;`);
}

/** Reconstruct genuine pre-latest DDL from immutable registered statement bytes. */
function reconstructVerificationPrefix(latest: string, history: Map<string, LedgerRow>): void {
  assert.ok(VERIFICATION_ID.test(latest));
  dropPristineVerificationSchema();
  const module = loadModule({ noInit: true });
  const registered = (module.global.HubSchema as { all(): { id: string; statements: string[] }[] }).all().filter(m => VERIFICATION_ID.test(m.id));
  assert.equal(registered.at(-1)?.id, latest, 'latest verification migration must be the genuine last registered family entry');
  const q = (v: string) => "'" + v.replace(/'/g, "''") + "'";
  let sql = `BEGIN;DELETE FROM game.schema_migrations WHERE id IN(${registered.map(m => q(m.id)).join(',')});\n`;
  for (const migration of registered.filter(m => m.id !== latest)) {
    const prior = history.get(migration.id); assert.ok(prior, `${migration.id} history missing`);
    const checksum = createHash('sha256').update(migration.statements.join('\n')).digest('hex');
    assert.equal(checksum, prior.checksum, `${migration.id} unchanged historical statement bytes`);
    sql += migration.statements.join(';\n') + `;\nINSERT INTO game.schema_migrations(id,checksum,applied_at) VALUES(${q(migration.id)},${q(checksum)},${q(prior.appliedAt + '+00')}::timestamptz);\n`;
  }
  execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'nakama', '-v', 'ON_ERROR_STOP=1', '-q', '-f', '-'], { cwd: ROOT, input: sql + 'COMMIT;', encoding: 'utf8', timeout: 30000 });
}

function financialRows(): string {
  const tables = ['game_session', 'auth_ticket', 'tickets_balance', 'tickets_ledger', 'verse_wallet', 'verse_ledger', 'earn_window', 'exchange_tx', 'idempotency', 'shooter_run', 'shooter_digest', 'shooter_receipt', 'coop_receipt', 'coop_eligibility', 'item_ledger', 'item_owned', 'relic_claim'];
  return tables.map(table => `${table}:${psql(`SELECT md5(COALESCE(string_agg(to_jsonb(t)::text,'' ORDER BY to_jsonb(t)::text),'')) FROM game.${ident(table)} t`)}`).join('\n');
}

function restoreParkedPbHistory(prior: LedgerRow): void {
  const current = ledgerById().get(PB_PRICE); assert.ok(current);
  assert.equal(current.checksum, prior.checksum, 'replayed PB checksum unchanged');
  assert.equal(current.checksum, fileChecksum(PB_PRICE), 'PB replay uses unchanged code');
  // The exact independent row was parked while constructing a true pre0003
  // history. Restore its original timestamp only after real guarded replay.
  assert.match(prior.appliedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/);
  psql(`UPDATE game.schema_migrations SET applied_at=timestamptz '${prior.appliedAt}+00' WHERE id='${PB_PRICE}' AND checksum='${prior.checksum}'`);
  assert.deepEqual(ledgerById().get(PB_PRICE), prior, 'parked PB full ledger row restored exactly');
}

const GAME_ID_TABLES = [
  'game_session',
  'game_beaten',
  'tickets_balance',
  'tickets_ledger',
  'exchange_tx',
  'verse_earned',
  'event_rule',
] as const;

/**
 * Tables with a game_id that 0003 does not merge. They are created after 0003,
 * so they never hold a pb row for that migration to rewrite.
 * auth_ticket: 0006_hashed_portal_tickets. item_rule: 0030_m6_item_grants.
 * relic_claim_pending and item_owned_pending: 0033_hold_client_relic_grants.
 * shooter_receipt: 0040_shooter_boss_receipt. Its game_id is only sproto-shooter.
 * coop_eligibility and coop_receipt: 0041_coop_boss_receipt. Their game_id is only sproto-coop-battle.
 * progress_import: 0091_hub_identity. Its foreign key to game_ref stays through a replay: nothing there drops
 * either table, and game_ref never had pb.
 * party_travel: 0093_hub_social. Its game_id has the same foreign key, for the same reason.
 * result_check: 0094_result_check. The same.
 *
 * One name per line: every area adds its own.
 */
const POST_PB_TABLES = [
  'auth_ticket',
  'item_rule',
  'relic_claim_pending',
  'item_owned_pending',
  'shooter_receipt',
  'coop_eligibility',
  'coop_receipt',
  'progress_import',
  'party_travel',
  'result_check',
] as const;

export type DupTest = (category: string, name: string, fn: () => Promise<void>) => Promise<void>;

interface Fixture {
  collision: string;
  pbOnly: string;
  canonOnly: string;
  collisionEvents: string[];
  receipts: [string, string];
  sessions: [string, string];
  collisionLedger: number;
}

let prepared: Promise<Fixture> | null = null;

function lines(sql: string, database?: string): string[] {
  const raw = database ? psql(sql, database) : psql(sql);
  if (!raw) return [];
  return raw.split('\n');
}

function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`bad sql name ${name}`);
  return name;
}

/** All declared migration ids in runner order, including root and game-module registrations. */
export function migrationIds(): string[] {
  const source = ts.createSourceFile(
    SCHEMA_FILE,
    readFileSync(SCHEMA_FILE, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const ids: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === 'MIGRATIONS'
      && node.initializer
      && ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const element of node.initializer.elements) {
        if (!ts.isObjectLiteralExpression(element)) continue;
        for (const prop of element.properties) {
          if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
          if (prop.name.text === 'id' && ts.isStringLiteral(prop.initializer)) ids.push(prop.initializer.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (ids.length === 0) throw new Error('no migrations found in schema.ts');
  // Root modules and game files can both register migrations; use the same sources as checksums.
  for (const file of migrationSourceFiles().filter((file) => file !== SCHEMA_FILE)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/HubSchema\.register\(\s*\{\s*id:\s*["'`]([0-9]+_[a-z0-9_]+)["'`]/g)) ids.push(m[1] as string);
  }
  return ids
    .map((id, index) => ({ id, index, n: Number(id.split('_')[0]) }))
    .sort((a, b) => a.n - b.n || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((row) => row.id);
}

/**
 * Historical fixtures rebuild a database from before some migration by deleting ledger rows and
 * rebooting. The runner refuses to apply a migration below a recorded newer one, and a database
 * from before `id` has no later migrations either. So later rows outside the Shooter verification
 * family (independent of it: 0059_feedback and after) are removed for the replay; the boot applies
 * them again in order, and `restore` checks they came back unchanged and puts back applied_at.
 * A later migration inside the family is never removed here: that still fails the caller's guard.
 */
export function parkLaterMigrations(id: string): { ids: string[]; remove(): void; restore(): void } {
  const floor = Number(id.split('_')[0]);
  const ids = migrationIds().filter((other) => Number(other.split('_')[0]) > floor && !VERIFICATION_ID.test(other));
  const rows = ids.map((other) => ({ id: other, row: psql(`SELECT checksum||'|'||applied_at::text FROM game.schema_migrations WHERE id='${other}'`) }));
  for (const { id: other, row } of rows) assert.match(row, /^[0-9a-f]{64}\|\d{4}-\d{2}-\d{2} [0-9:.+-]+$/, `${other} is recorded before the replay`);
  return {
    ids,
    remove(): void {
      for (const other of ids) deleteLedgerRow(other);
    },
    restore(): void {
      for (const { id: other, row } of rows) {
        const [checksum, appliedAt] = row.split('|') as [string, string];
        assert.equal(psql(`SELECT checksum FROM game.schema_migrations WHERE id='${other}'`), checksum, `${other} replays with the same checksum`);
        assert.equal(checksum, fileChecksum(other), `${other} replay uses unchanged code`);
        psql(`UPDATE game.schema_migrations SET applied_at=timestamptz '${appliedAt}' WHERE id='${other}' AND checksum='${checksum}'`);
      }
    },
  };
}

function latestMigration(): string {
  const ids = migrationIds();
  return ids[ids.length - 1] as string;
}

/** Sources for schema.ts MIGRATIONS and HubSchema.register calls in root or game modules. */
function migrationSourceFiles(): string[] {
  const srcDir = path.dirname(SCHEMA_FILE);
  const files = [SCHEMA_FILE];
  for (const name of readdirSync(srcDir).filter((n) => n.endsWith('.ts') && n !== path.basename(SCHEMA_FILE)).sort()) {
    files.push(path.join(srcDir, name));
  }
  const gamesDir = path.join(srcDir, 'games');
  if (existsSync(gamesDir)) {
    for (const name of readdirSync(gamesDir).filter((n) => n.endsWith('.ts')).sort()) files.push(path.join(gamesDir, name));
  }
  return files;
}

export function fileChecksum(migrationId: string): string {
  let statements: string[] | null = null;
  const readMigration = (element: ts.ObjectLiteralExpression): void => {
    let id = '';
    let statementNode: ts.ArrayLiteralExpression | null = null;
    for (const prop of element.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
      if (prop.name.text === 'id' && ts.isStringLiteral(prop.initializer)) id = prop.initializer.text;
      if (prop.name.text === 'statements' && ts.isArrayLiteralExpression(prop.initializer)) {
        statementNode = prop.initializer;
      }
    }
    if (id !== migrationId || !statementNode) return;
    statements = (statementNode as ts.ArrayLiteralExpression).elements.map((entry) => {
      if (ts.isStringLiteral(entry) || ts.isNoSubstitutionTemplateLiteral(entry)) return entry.text;
      throw new Error(`${migrationId} statement is not a plain string (${ts.SyntaxKind[entry.kind]})`);
    });
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === 'MIGRATIONS'
      && node.initializer
      && ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const element of node.initializer.elements) {
        if (ts.isObjectLiteralExpression(element)) readMigration(element);
      }
    }
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.expression.text === 'HubSchema'
      && node.expression.name.text === 'register'
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isObjectLiteralExpression(arg)) readMigration(arg);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of migrationSourceFiles()) {
    visit(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
    if (statements) break;
  }
  if (!statements) throw new Error(`migration ${migrationId} not found in module migration sources`);
  return createHash('sha256').update((statements as string[]).join('\n'), 'utf8').digest('hex');
}

function migrationSnapshot(): string {
  return psql(
    `SELECT id || '|' || checksum || '|' || to_char(applied_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')
     FROM game.schema_migrations ORDER BY id`,
  );
}

function economySnapshot(): string {
  return psql(
    `SELECT (SELECT count(*) FROM game.tickets_ledger)::text
          || '|' || (SELECT count(*) FROM game.tickets_balance)::text
          || '|' || (SELECT COALESCE(sum(balance), 0) FROM game.tickets_balance)::text
          || '|' || (SELECT COALESCE(sum(delta), 0) FROM game.tickets_ledger)::text
          || '|' || (SELECT count(*) FROM game.verse_ledger)::text
          || '|' || (SELECT COALESCE(sum(balance), 0) FROM game.verse_wallet)::text`,
  );
}

function bootNakama(): void {
  try {
    compose(
      ['up', '-d', '--no-build', '--force-recreate', '--wait', '--wait-timeout', '150', 'nakama'],
      360_000,
    );
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    const logs = spawnSync('docker', ['compose', '-f', COMPOSE_FILE, 'logs', '--no-color', '--tail', '120', 'nakama'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    throw new Error(
      `nakama boot failed\n${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}\n${logs.stdout ?? ''}\n${logs.stderr ?? ''}`,
    );
  }
}

async function bootAndReady(): Promise<void> {
  bootNakama();
  await waitReady();
}

function assertCatalogCoversSeed(): void {
  const found = lines(
    `SELECT c.relname || '.' || a.attname
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = 'game' AND c.relkind = 'r'
       AND a.attname IN ('game_id', 'bucket') AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY 1`,
  );
  const expected = [
    ...GAME_ID_TABLES.map((table) => `${table}.game_id`),
    ...POST_PB_TABLES.map((table) => `${table}.game_id`),
    'earn_window.bucket',
  ].sort();
  assert.deepEqual([...found].sort(), expected, `game_id/bucket columns changed:\n${found.join('\n')}`);
  for (const table of ['relic_claim', 'idempotency']) {
    const cols = lines(
      `SELECT a.attname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
       WHERE n.nspname = 'game' AND c.relname = '${ident(table)}'
         AND a.attnum > 0 AND NOT a.attisdropped AND a.attname IN ('game_id', 'bucket')`,
    );
    assert.deepEqual(cols, [], `${table} now has ${cols.join(', ')}; seed both game ids there`);
  }
}

function uuid(): string {
  return sqlId(crypto.randomUUID());
}

function seed(fix: Fixture): void {
  const [pbSession, canonSession] = fix.sessions;
  const [pbReceipt, canonReceipt] = fix.receipts;
  const [pbEarn, pbSpend, canonEarn, canonSpend] = fix.collisionEvents;
  const grant = uuid();
  const pbOnlyEvent = uuid();
  const canonOnlyEvent = uuid();
  const pbJti = uuid();
  const canonJti = uuid();
  const pbOnlySession = uuid();
  const pbOnlyJti = uuid();
  const canonOnlySession = uuid();
  const canonOnlyJti = uuid();
  const hash = "decode('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex')";
  psql(`
    ALTER TABLE game.game_session DROP CONSTRAINT IF EXISTS game_session_game;
    ALTER TABLE game.game_beaten DROP CONSTRAINT IF EXISTS game_beaten_game;

    INSERT INTO game.game_session (
      session_id, user_id, game_id, ranked, effects, ticket_jti, state, lease_until, ticket_exp, ticket_redeemed_at
    ) VALUES
      ('${pbSession}', '${fix.collision}', 'pb', false, '{}', '${pbJti}', 'closed', now(), now(), now()),
      ('${canonSession}', '${fix.collision}', 'peoples-bitcoin', false, '{}', '${canonJti}', 'closed', now(), now(), now()),
      ('${pbOnlySession}', '${fix.pbOnly}', 'pb', false, '{}', '${pbOnlyJti}', 'closed', now(), now(), now()),
      ('${canonOnlySession}', '${fix.canonOnly}', 'peoples-bitcoin', false, '{}', '${canonOnlyJti}', 'closed', now(), now(), now());

    INSERT INTO game.game_beaten (user_id, game_id, relic_id, beaten_at) VALUES
      ('${fix.collision}', 'peoples-bitcoin', 'genesis_shard', timestamptz '2020-06-01 00:00:00+00'),
      ('${fix.collision}', 'pb', 'from-pb', timestamptz '2020-01-01 00:00:00+00');

    INSERT INTO game.tickets_balance (user_id, game_id, balance) VALUES
      ('${fix.collision}', 'pb', 30),
      ('${fix.collision}', 'peoples-bitcoin', 50),
      ('${fix.pbOnly}', 'pb', 15),
      ('${fix.canonOnly}', 'peoples-bitcoin', 7);

    INSERT INTO game.tickets_ledger (event_id, user_id, game_id, delta, balance_after, reason, ref_id) VALUES
      ('${pbEarn}', '${fix.collision}', 'pb', 40, 40, 'seed', NULL),
      ('${pbSpend}', '${fix.collision}', 'pb', -10, 30, 'exchange', '${pbReceipt}'),
      ('${canonEarn}', '${fix.collision}', 'peoples-bitcoin', 60, 60, 'seed', NULL),
      ('${canonSpend}', '${fix.collision}', 'peoples-bitcoin', -10, 50, 'exchange', '${canonReceipt}'),
      ('${pbOnlyEvent}', '${fix.pbOnly}', 'pb', 15, 15, 'seed', NULL),
      ('${canonOnlyEvent}', '${fix.canonOnly}', 'peoples-bitcoin', 7, 7, 'seed', NULL);

    INSERT INTO game.exchange_tx (receipt_id, user_id, game_id, tickets, verse, rate, idem_key) VALUES
      ('${pbReceipt}', '${fix.collision}', 'pb', 10, 1, '10:1', 'ex-pb'),
      ('${canonReceipt}', '${fix.collision}', 'peoples-bitcoin', 10, 1, '10:1', 'ex-peoples-bitcoin');

    INSERT INTO game.verse_wallet (user_id, balance) VALUES ('${fix.collision}', 2);
    INSERT INTO game.verse_ledger (event_id, user_id, delta, balance_after, source, ref_id) VALUES
      ('${uuid()}', '${fix.collision}', 1, 1, 'pb', '${pbReceipt}'),
      ('${uuid()}', '${fix.collision}', 1, 2, 'peoples-bitcoin', '${canonReceipt}');

    INSERT INTO game.verse_earned (user_id, game_id, lifetime) VALUES
      ('${fix.collision}', 'pb', 1),
      ('${fix.collision}', 'peoples-bitcoin', 1);

    INSERT INTO game.earn_window (user_id, bucket, day, amount) VALUES
      ('${fix.collision}', 'tickets:pb', DATE '2020-01-15', 40),
      ('${fix.collision}', 'tickets:peoples-bitcoin', DATE '2020-01-15', 60),
      ('${fix.collision}', 'verse:pb', DATE '2020-01-15', 1),
      ('${fix.collision}', 'verse:peoples-bitcoin', DATE '2020-01-15', 1),
      ('${fix.pbOnly}', 'tickets:pb', DATE '2020-01-15', 15),
      ('${fix.canonOnly}', 'tickets:peoples-bitcoin', DATE '2020-01-15', 7);

    INSERT INTO game.event_rule (game_id, event_type, relic_id, tickets, session_limit, day_limit, match) VALUES
      ('pb', 'game_beaten', 'from-pb', 999, NULL, NULL, '{}'),
      ('pb', 'pb.quest_complete', 'from-pb', 999, NULL, NULL, '{}'),
      ('pb', 'pb.legacy_only', 'from-pb', 7, NULL, NULL, '{}');

    INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response) VALUES
      ('${fix.collision}', 'earn:pb', 'tickets.earn', ${hash}, '{}'),
      ('${fix.collision}', 'earn:peoples-bitcoin', 'tickets.earn', ${hash}, '{}'),
      ('${fix.pbOnly}', 'earn:pb-only', 'tickets.earn', ${hash}, '{}'),
      ('${fix.canonOnly}', 'earn:peoples-bitcoin-only', 'tickets.earn', ${hash}, '{}');

    INSERT INTO game.relic_claim (user_id, relic_id, session_id, event_id) VALUES
      ('${fix.collision}', 'genesis_shard', '${canonSession}', '${grant}');
    INSERT INTO game.item_ledger (event_id, user_id, op, item_id, source, ref_id) VALUES
      ('${grant}', '${fix.collision}', 'grant_relic', 'genesis_shard', 'peoples-bitcoin', '${canonSession}');
  `);
}

function assertBothGameIds(fix: Fixture): void {
  for (const table of GAME_ID_TABLES) {
    if (table === 'event_rule') {
      assert.ok(num(`SELECT count(*) FROM game.event_rule WHERE game_id = 'pb'`) >= 1, 'event_rule missing pb');
      assert.ok(num(`SELECT count(*) FROM game.event_rule WHERE game_id = 'peoples-bitcoin'`) >= 1, 'event_rule missing peoples-bitcoin');
      continue;
    }
    const pb = num(`SELECT count(*) FROM game.${ident(table)} WHERE user_id = '${fix.collision}' AND game_id = 'pb'`);
    const canon = num(`SELECT count(*) FROM game.${ident(table)} WHERE user_id = '${fix.collision}' AND game_id = 'peoples-bitcoin'`);
    assert.ok(pb >= 1 && canon >= 1, `${table} collision rows pb=${pb} peoples-bitcoin=${canon}`);
  }
  for (const bucket of ['tickets:pb', 'tickets:peoples-bitcoin', 'verse:pb', 'verse:peoples-bitcoin']) {
    const n = num(
      `SELECT count(*) FROM game.earn_window WHERE user_id = '${fix.collision}' AND bucket = '${bucket}'`,
    );
    assert.equal(n, 1, `earn_window ${bucket}`);
  }
  assert.equal(num(`SELECT count(*) FROM game.idempotency WHERE user_id = '${fix.collision}' AND key IN ('earn:pb', 'earn:peoples-bitcoin')`), 2);
  assert.equal(num(`SELECT count(*) FROM game.relic_claim WHERE user_id = '${fix.collision}'`), 1);
}

async function prepare(): Promise<Fixture> {
  if (!prepared) prepared = doPrepare();
  return prepared;
}

/**
 * 0039 adds sproto-coop-battle; its dup Relic flow (0045) leaves sessions and game_beaten rows.
 * 0077 adds sproto-open-world (sessions and tickets only).
 * 0081 adds sproto-racer (sessions and tickets only).
 */
const LATER_GAMES = "('sproto-fighter', 'sproto-arcade', 'sproto-coop-battle', 'sproto-open-world', 'sproto-racer')";
const PARKED_TABLES = ['game_session', 'game_beaten', 'auth_ticket'] as const;
/**
 * Relics added after 0009's relic check (0025: breakwater_coin; 0045: marina_anchor).
 * 0009 and 0025 re-add narrower checks during the replay; 0045 widens them again.
 */
const LATER_RELICS = "('breakwater_coin', 'marina_anchor')";

function parkLaterGames(): void {
  psql('CREATE SCHEMA IF NOT EXISTS dup_park');
  for (const table of PARKED_TABLES) {
    psql(`DROP TABLE IF EXISTS dup_park.${table}`);
    psql(`CREATE TABLE dup_park.${table} AS SELECT * FROM game.${table} WHERE game_id IN ${LATER_GAMES}`);
    psql(`DELETE FROM game.${table} WHERE game_id IN ${LATER_GAMES}`);
  }
  psql('DROP TABLE IF EXISTS dup_park.relic_claim');
  psql(`CREATE TABLE dup_park.relic_claim AS SELECT * FROM game.relic_claim WHERE relic_id IN ${LATER_RELICS}`);
  psql(`DELETE FROM game.relic_claim WHERE relic_id IN ${LATER_RELICS}`);
  // Their grant rows go too, or the boot audit sees a mint without a claim. item_ledger is append-only,
  // so its user triggers are off only while the test moves those rows out and back.
  psql('DROP TABLE IF EXISTS dup_park.item_ledger');
  psql(`CREATE TABLE dup_park.item_ledger AS SELECT * FROM game.item_ledger WHERE op = 'grant_relic' AND item_id IN ${LATER_RELICS}`);
  psql('ALTER TABLE game.item_ledger DISABLE TRIGGER USER');
  psql(`DELETE FROM game.item_ledger WHERE op = 'grant_relic' AND item_id IN ${LATER_RELICS}`);
  psql('ALTER TABLE game.item_ledger ENABLE TRIGGER USER');
}

function restoreLaterGames(): void {
  for (const table of PARKED_TABLES) {
    psql(`INSERT INTO game.${table} SELECT * FROM dup_park.${table}`);
  }
  psql('INSERT INTO game.relic_claim SELECT * FROM dup_park.relic_claim');
  psql('ALTER TABLE game.item_ledger DISABLE TRIGGER USER');
  psql('INSERT INTO game.item_ledger SELECT * FROM dup_park.item_ledger');
  psql('ALTER TABLE game.item_ledger ENABLE TRIGGER USER');
  psql('DROP SCHEMA dup_park CASCADE');
}

async function doPrepare(): Promise<Fixture> {
  const fix: Fixture = {
    collision: uuid(),
    pbOnly: uuid(),
    canonOnly: uuid(),
    collisionEvents: [uuid(), uuid(), uuid(), uuid()],
    receipts: [uuid(), uuid()],
    sessions: [uuid(), uuid()],
    collisionLedger: 0,
  };
  compose(['stop', 'nakama'], 180_000);
  const parkedPb = ledgerById().get(PB_PRICE); assert.ok(parkedPb, 'independent PB history must exist before historical fixture');
  const beforeDrop = financialRows();
  dropPristineVerificationSchema();
  assert.equal(financialRows(), beforeDrop, 'removing only pristine v2 DDL preserves every old financial row');
  // The fixture is a database from before 0003. 0002 inserts these open game_beaten
  // rules; a later migration (0008) removes them, so put them back the way 0002 left them.
  psql(
    `INSERT INTO game.event_rule (game_id, event_type, relic_id, tickets, session_limit, day_limit, match)
     VALUES
       ('hpos10i', 'game_beaten', 'hpos10i_core', NULL, NULL, NULL, '{}'::jsonb),
       ('peoples-bitcoin', 'game_beaten', 'genesis_shard', NULL, NULL, NULL, '{}'::jsonb),
       ('nobu', 'game_beaten', 'cones_tip', NULL, NULL, NULL, '{}'::jsonb),
       ('sproto', 'game_beaten', 'tinubu_crown', NULL, NULL, NULL, '{}'::jsonb)
     ON CONFLICT (game_id, event_type, rule_key) DO NOTHING`,
  );
  assertCatalogCoversSeed();
  seed(fix);
  assertBothGameIds(fix);
  fix.collisionLedger = num(`SELECT count(*) FROM game.tickets_ledger WHERE user_id = '${fix.collision}'`);
  assert.equal(fix.collisionLedger, 4);
  const removed = num(
    `WITH deleted AS (
       DELETE FROM game.schema_migrations WHERE id = '0003_merge_pb_into_peoples_bitcoin' RETURNING 1
     ) SELECT count(*) FROM deleted`,
  );
  assert.equal(removed, 1, '0003 was not recorded, so this boot would not be a replay of that migration');
  // Every later migration replays too. Left recorded, any of them would make 0003 an
  // out-of-order migration and the ledger would refuse the boot.
  for (const id of migrationIds().slice(migrationIds().indexOf('0003_merge_pb_into_peoples_bitcoin') + 1)) {
    psql(`DELETE FROM game.schema_migrations WHERE id = '${id}'`);
  }
  // Earlier suite cases made rows for games added after 0003 (0009: sproto-fighter, 0025:
  // sproto-arcade and its Relic). A database
  // from before 0003 has none, and the 0003 replay re-adds its four-game checks, so those rows
  // wait outside the game schema during the boot. 0009 widens the checks again; then they return.
  // 0031's key is (game_id, event_type, rule_key) and its win ceilings are 0.
  // Replaying 0007/0009 still uses ON CONFLICT (game_id, event_type) and
  // CHECK (max_amount > 0). Put that shape back; 0031 restores it on boot.
  psql(
    `DELETE FROM game.event_rule a
     USING game.event_rule b
     WHERE a.ctid <> b.ctid
       AND a.game_id = b.game_id
       AND a.event_type = b.event_type
       AND a.rule_key > b.rule_key`,
  );
  psql(`UPDATE game.event_rule SET max_amount = NULL WHERE max_amount = 0`);
  psql('ALTER TABLE game.event_rule DROP CONSTRAINT IF EXISTS event_rule_rule_key');
  psql('ALTER TABLE game.event_rule DROP CONSTRAINT IF EXISTS event_rule_pkey');
  psql('ALTER TABLE game.event_rule ADD PRIMARY KEY (game_id, event_type)');
  parkLaterGames();
  await bootAndReady();
  restoreParkedPbHistory(parkedPb);
  restoreLaterGames();
  return fix;
}

function mismatches(): string[] {
  return lines(
    `SELECT user_id::text || ' ' || game_id || ' balance=' || balance::text || ' ledger=' || ledger_sum::text
     FROM (
       SELECT b.user_id, b.game_id, b.balance,
              COALESCE((SELECT sum(l.delta) FROM game.tickets_ledger l
                         WHERE l.user_id = b.user_id AND l.game_id = b.game_id), 0) AS ledger_sum
       FROM game.tickets_balance b
       UNION
       SELECT l.user_id, l.game_id,
              COALESCE((SELECT b.balance FROM game.tickets_balance b
                         WHERE b.user_id = l.user_id AND b.game_id = l.game_id), -1),
              COALESCE(sum(l.delta), 0)
       FROM game.tickets_ledger l
       GROUP BY l.user_id, l.game_id
     ) s
     WHERE balance <> ledger_sum`,
  );
}

function pbLeftovers(): string[] {
  const cols = lines(
    `SELECT c.relname || '.' || a.attname
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = 'game' AND c.relkind = 'r'
       AND a.attname IN ('game_id', 'bucket') AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY 1`,
  );
  const hits: string[] = [];
  for (const col of cols) {
    const [table, column] = col.split('.');
    if (!table || !column) throw new Error(`bad catalog row ${col}`);
    ident(table);
    ident(column);
    const where = column === 'game_id'
      ? `game_id = 'pb'`
      : `bucket = 'pb' OR bucket IN ('tickets:pb', 'verse:pb')`;
    const n = num(`SELECT count(*) FROM game.${table} WHERE ${where}`);
    if (n > 0) hits.push(`${table}.${column} ${n}`);
  }
  return hits;
}

/** All of it: the container is new, and Nakama writes a line for every RPC and hook after the one that is looked for. */
function dockerLogs(name: string): string {
  const result = spawnSync('docker', ['logs', name], { encoding: 'utf8' });
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
}

function runNakamaMigrate(): void {
  try {
    execFileSync('docker', [
      'compose', '-f', COMPOSE_FILE, 'run', '-T', '--rm', '--no-deps', '--pull', 'never',
      // The password comes from the service's own env (server/.env), as in the compose entrypoint.
      '--entrypoint', '/bin/sh',
      'nakama', '-ec', 'exec /nakama/nakama migrate up --database.address "postgres:${POSTGRES_PASSWORD}@postgres:5432/nakama"',
    ], { cwd: ROOT, encoding: 'utf8', timeout: 180_000 });
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    throw new Error(`nakama migrate up failed\n${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}`);
  }
}

/** Full hub boot from the compose service: `nakama migrate up`, then the runtime. */
async function composeRun(name: string): Promise<void> {
  await execFileAsync('docker', [
    'compose', '-f', COMPOSE_FILE, 'run', '-d', '-T', '--no-deps', '--pull', 'never',
    '--name', name, 'nakama',
  ], { cwd: ROOT, timeout: 120_000 });
}

function rmBoots(): void {
  execFileSync('docker', ['rm', '-f', ...BOOTS], { encoding: 'utf8' });
}

async function waitBoot(name: string): Promise<string> {
  const deadline = Date.now() + 150_000;
  let last = 'not started';
  while (Date.now() < deadline) {
    const inspected = spawnSync('docker', ['inspect', '-f', '{{.State.Status}} {{.State.ExitCode}}', name], { encoding: 'utf8' });
    if (inspected.status !== 0) {
      last = `${inspected.stdout ?? ''} ${inspected.stderr ?? ''}`.trim();
      await sleep(500);
      continue;
    }
    last = inspected.stdout.trim();
    if (last.startsWith('exited') || last.startsWith('dead')) break;
    const health = spawnSync('docker', ['exec', name, '/nakama/nakama', 'healthcheck'], { encoding: 'utf8', timeout: 10_000 });
    if (health.status === 0) return 'ok';
    last = `${last} ${health.stderr ?? health.stdout ?? ''}`.trim();
    await sleep(1000);
  }
  return `${last}\n${dockerLogs(name)}`;
}

function freshDatabase(): void {
  compose(['stop', 'nakama'], 180_000);
  psql('DROP DATABASE IF EXISTS nakama WITH (FORCE)', 'postgres');
  psql('CREATE DATABASE nakama', 'postgres');
}

function assertNakamaMigratedWithoutGameSchema(): void {
  assert.equal(
    psql(`SELECT COALESCE(to_regnamespace('game')::text, '')`),
    '',
    'game schema exists before the hub boots',
  );
  assert.equal(
    psql(`SELECT COALESCE(to_regclass('game.schema_migrations')::text, '')`),
    '',
    'schema_migrations exists before the hub boots',
  );
  assert.equal(
    psql(`SELECT COALESCE(to_regclass('public.users')::text, '')`),
    'users',
    'nakama migrate did not create public.users',
  );
}

function assertSchemaCreatedOnce(): void {
  assert.equal(num(`SELECT count(*) FROM pg_namespace WHERE nspname = 'game'`), 1, 'game schema created once');
  assert.equal(
    num(
      `SELECT count(*) FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'game' AND c.relname = 'schema_migrations' AND c.relkind = 'r'`,
    ),
    1,
    'schema_migrations created once',
  );
}

function dropGameSchema(): void {
  compose(['stop', 'nakama'], 180_000);
  psql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'nakama' AND pid <> pg_backend_pid()`);
  psql('DROP SCHEMA IF EXISTS game CASCADE');
}

interface LedgerRow {
  checksum: string;
  appliedAt: string;
}

function ledgerById(): Map<string, LedgerRow> {
  const map = new Map<string, LedgerRow>();
  const raw = migrationSnapshot();
  if (!raw) return map;
  for (const line of raw.split('\n')) {
    const [id, checksum, appliedAt] = line.split('|');
    if (!id || !checksum || !appliedAt) throw new Error(`bad schema_migrations row ${line}`);
    map.set(id, { checksum, appliedAt });
  }
  return map;
}

function deleteLedgerRow(id: string): void {
  if (!/^[0-9]{4}_[a-z0-9_]+$/.test(id)) throw new Error(`bad migration id ${id}`);
  const removed = num(
    `WITH deleted AS (DELETE FROM game.schema_migrations WHERE id = '${id}' RETURNING 1) SELECT count(*) FROM deleted`,
  );
  assert.equal(removed, 1, `${id} was not recorded`);
}

function insertLedgerRow(id: string, row: LedgerRow): void {
  if (!/^[0-9]{4}_[a-z0-9_]+$/.test(id)) throw new Error(`bad migration id ${id}`);
  if (!/^[0-9a-f]{64}$/.test(row.checksum)) throw new Error(`bad checksum for ${id}`);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/.test(row.appliedAt)) {
    throw new Error(`bad applied_at for ${id}: ${row.appliedAt}`);
  }
  psql(
    `INSERT INTO game.schema_migrations (id, checksum, applied_at) VALUES ('${id}', '${row.checksum}', timestamptz '${row.appliedAt}+00')`,
  );
}

function serviceLogs(service: string): string {
  const result = spawnSync(
    'docker',
    ['compose', '-f', COMPOSE_FILE, 'logs', '--no-color', '--tail', '250', service],
    { cwd: ROOT, encoding: 'utf8' },
  );
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
}

function bootExpectingRefusal(): { ok: boolean; logs: string } {
  let ok = true;
  let errorText = '';
  try {
    bootNakama();
  } catch (error) {
    ok = false;
    errorText = error instanceof Error ? error.message : String(error);
  }
  return { ok, logs: `${errorText}\n${serviceLogs('nakama')}`.trim() };
}

async function restoreMainNakama(failure: unknown): Promise<unknown> {
  try {
    rmBoots();
    await bootAndReady();
    return failure;
  } catch (error) {
    const extra = error instanceof Error ? error.message : String(error);
    const prior = failure instanceof Error ? failure.message : failure ? String(failure) : '';
    return new Error(`${prior}\ncleanup: ${extra}`.trim());
  }
}

async function raceHubBoots(): Promise<void> {
  rmBoots();
  await Promise.all(BOOTS.map((name) => composeRun(name)));
  const results = await Promise.all(BOOTS.map(async (name) => `${name}: ${await waitBoot(name)}`));
  const unhealthy = results.filter((line) => !line.endsWith(': ok'));
  if (unhealthy.length) {
    let table = '';
    try {
      table = psql(`SELECT id || '=' || count(*)::text FROM game.schema_migrations GROUP BY id ORDER BY id`);
    } catch (error) {
      table = error instanceof Error ? error.message : String(error);
    }
    const logs = BOOTS.map((name) => `--- ${name} ---\n${dockerLogs(name)}`).join('\n');
    throw new Error(
      `concurrent boot did not become healthy\n${results.join('\n\n')}\nschema_migrations:\n${table}\n${logs}`,
    );
  }
  for (const name of BOOTS) {
    const logs = dockerLogs(name);
    if (!logs.includes('game schema ready')) {
      throw new Error(`${name} did not finish the migration runner\n${logs}`);
    }
  }
  const counts = psql(`SELECT id || '=' || count(*)::text FROM game.schema_migrations GROUP BY id ORDER BY id`);
  const expected = migrationIds().map((id) => `${id}=1`).join('\n');
  if (counts !== expected) {
    throw new Error(
      `applied migrations:\n${counts}\nexpected:\n${expected}\n--- hub-boot-a ---\n${dockerLogs('hub-boot-a')}\n--- hub-boot-b ---\n${dockerLogs('hub-boot-b')}`,
    );
  }
  assert.equal(num('SELECT count(*) FROM game.schema_migrations'), migrationIds().length);
  assert.equal(num('SELECT count(*) FROM game.tickets_ledger'), 0);
  assert.equal(num('SELECT count(*) FROM game.tickets_balance'), 0);
  assert.equal(num('SELECT COALESCE(sum(balance), 0) FROM game.verse_wallet'), 0);
  assert.equal(num('SELECT count(*) FROM game.verse_ledger'), 0);
  // One Relic trigger per relic game: the four from 0002, the Tidebreaker Belt (0009), the Breakwater Coin
  // (0025), and the Marina Anchor and Dragon Scale (0045). Ticket rules are not counted.
  // Sproto Open World and Sproto Racer grant none.
  assert.equal(num(`SELECT count(*) FROM game.event_rule WHERE relic_id IS NOT NULL AND event_type <> 'game_beaten'`), 8);
  // 0002's open game_beaten rules, until 0008 drops them.
  assert.equal(
    num(`SELECT count(*) FROM game.event_rule WHERE event_type = 'game_beaten'`),
    migrationIds().includes('0008_drop_open_game_beaten_rules') ? 0 : 4,
  );
  assert.equal(
    psql(`SELECT checksum FROM game.schema_migrations WHERE id = '0002_baseline'`),
    fileChecksum('0002_baseline'),
  );
}

export async function runMigrations(test: DupTest): Promise<void> {
  await test('migration', 'historical reconstruction refuses populated or configured verification domain before any drop', async () => {
    const ledger = migrationSnapshot(), financial = financialRows();
    // This ephemeral probe is not a run/input/receipt. A future nonempty family
    // table must fail closed rather than silently losing unrecognized evidence.
    psql("CREATE TABLE game.shooter_verification_fixture_probe(marker text NOT NULL);INSERT INTO game.shooter_verification_fixture_probe VALUES('retained-test-probe')");
    try {
      assert.throws(() => dropPristineVerificationSchema(), /contains retained verification identity\/evidence/);
      assert.equal(num('SELECT count(*) FROM game.shooter_verification_fixture_probe'), 1);
      assert.equal(psql("SELECT to_regclass('game.shooter_verification_cohort')::text"), 'game.shooter_verification_cohort');
      assert.equal(migrationSnapshot(), ledger); assert.equal(financialRows(), financial);
    } finally { psql('DROP TABLE game.shooter_verification_fixture_probe'); }
    psql('UPDATE game.shooter_verification_gateway SET max_requests=1');
    try { assert.throws(() => dropPristineVerificationSchema(), /is configured/); }
    finally { psql('UPDATE game.shooter_verification_gateway SET max_requests=NULL'); }
    assert.equal(migrationSnapshot(), ledger); assert.equal(financialRows(), financial);
    // An unrelated trigger depends on a family function, not its tables. This
    // reaches the second DROP and proves its refusal rolls back the first DROP.
    psql(`CREATE TABLE game.historical_fixture_external_dependency(id integer);
      CREATE TRIGGER historical_fixture_external_dependency BEFORE UPDATE ON game.historical_fixture_external_dependency
      FOR EACH ROW EXECUTE FUNCTION game.shooter_verification_retention_immutable()`);
    try {
      assert.throws(() => dropPristineVerificationSchema(), /depend/);
      assert.equal(psql("SELECT to_regclass('game.shooter_verification_cohort')::text"), 'game.shooter_verification_cohort');
      assert.equal(num("SELECT count(*) FROM pg_trigger WHERE tgrelid='game.shooter_verification_cohort'::regclass AND tgname='shooter_verification_cohort_guard'"), 1);
      assert.equal(migrationSnapshot(), ledger); assert.equal(financialRows(), financial);
    } finally { psql('DROP TABLE game.historical_fixture_external_dependency'); }
  });
  await test('migration', '0002 checksum matches schema.ts', async () => {
    const stored = psql(`SELECT checksum FROM game.schema_migrations WHERE id = '0002_baseline'`);
    const file = fileChecksum('0002_baseline');
    console.log(`migration 0002 stored sha256=${stored}`);
    console.log(`migration 0002 file sha256=${file}`);
    writeFileSync('/tmp/migration-0002-checksum.txt', `stored=${stored}\nfile=${file}\n`);
    assert.equal(stored, file, 'schema_migrations.checksum for 0002_baseline differs from schema.ts');
    assert.match(stored, /^[0-9a-f]{64}$/);
  });

  await test('migration', '0042/0049/0091/0093/0094/0096 server_flags seeds every launch flag off, 0062 opens hub_exchange, 0084 opens pet_buying, and the checks hold', async () => {
    const duelFlag = '0049_sproto_duel_wager_flag';
    assert.equal(migrationIds().filter((id) => id === duelFlag).length, 1, 'root Duel migration is discovered once');
    assert.equal(psql(`SELECT checksum FROM game.schema_migrations WHERE id = '${duelFlag}'`), fileChecksum(duelFlag), 'root Duel migration checksum');
    const rows = psql(`SELECT key || '=' || state || ':' || percent || ':' || cardinality(allowlist) FROM game.server_flags ORDER BY key`);
    assert.deepEqual(rows.split('\n'), [
      'check_arcade=off:0:0',
      'check_duel=off:0:0',
      'check_pays=off:0:0',
      'diagnostics_prompt=off:0:0',
      'fighter_ranked=off:0:0',
      'hub_exchange=on:0:0',
      'maint=off:0:0',
      'party_coop_battle=off:0:0',
      'password_reset_email=off:0:0',
      'pet_buying=on:0:0',
      'portal_mature_gate=off:0:0',
      'relic_unhold=off:0:0',
      'shooter_pvp=off:0:0',
      'shooter_pvp_ranked=off:0:0',
      'shooter_pvp_wager=off:0:0',
      'social_friends=off:0:0',
      'social_party=off:0:0',
      'sproto_duel_wager=off:0:0',
      'verse_store=off:0:0',
    ]);
    const refused = (sql: string, label: string) => {
      assert.throws(() => psql(sql), /violates check constraint|invalid input syntax/, label);
    };
    refused(`INSERT INTO game.server_flags (key, state) VALUES ('dup_flag_bad_state', 'maybe')`, 'unknown state');
    refused(`INSERT INTO game.server_flags (key, state, percent) VALUES ('dup_flag_pct', 'percent', 101)`, 'percent above 100');
    refused(`INSERT INTO game.server_flags (key, state, percent) VALUES ('dup_flag_pct', 'percent', -1)`, 'negative percent');
    refused(`INSERT INTO game.server_flags (key, state) VALUES ('Bad Key', 'on')`, 'malformed key');
    refused(`INSERT INTO game.server_flags (key, state, allowlist) VALUES ('dup_flag_list', 'allowlist', '{not-a-uuid}')`, 'allowlist is uuid[]');
    assert.equal(num(`SELECT count(*) FROM game.server_flags WHERE key LIKE 'dup_flag_%'`), 0);
  });

  await test('migration', '(a) ledger sums equal balances after 0003', async () => {
    const fix = await prepare();
    const bad = mismatches();
    assert.deepEqual(bad, [], `SUM(tickets_ledger.delta) <> tickets_balance.balance\n${bad.join('\n')}`);
    const balance = num(
      `SELECT balance FROM game.tickets_balance WHERE user_id = '${fix.collision}' AND game_id = 'peoples-bitcoin'`,
    );
    const ledger = num(
      `SELECT COALESCE(sum(delta), 0) FROM game.tickets_ledger WHERE user_id = '${fix.collision}' AND game_id = 'peoples-bitcoin'`,
    );
    assert.equal(ledger, balance, 'SUM(tickets_ledger.delta) <> tickets_balance.balance for peoples-bitcoin');
    assert.equal(balance, 80);
    assert.equal(num(
      `SELECT balance FROM game.tickets_balance WHERE user_id = '${fix.pbOnly}' AND game_id = 'peoples-bitcoin'`,
    ), 15);
    assert.equal(num(
      `SELECT COALESCE(sum(delta), 0) FROM game.verse_ledger WHERE user_id = '${fix.collision}'`,
    ), num(`SELECT balance FROM game.verse_wallet WHERE user_id = '${fix.collision}'`));
    audit();
  });

  await test('migration', '(b) collision keeps peoples-bitcoin and drops pb', async () => {
    const fix = await prepare();
    console.log(
      'migration tables covered: game_session, game_beaten, tickets_balance, tickets_ledger, exchange_tx, verse_earned, event_rule, earn_window; relic_claim has no game_id (one claim for the collision user); idempotency has no game_id (earn:pb and earn:peoples-bitcoin)',
    );
    const leftovers = pbLeftovers();
    assert.deepEqual(leftovers, [], `pb rows remain\n${leftovers.join('\n')}`);
    assert.equal(num(`SELECT count(*) FROM game.tickets_balance WHERE user_id = '${fix.collision}'`), 1);
    assert.equal(num(
      `SELECT balance FROM game.tickets_balance WHERE user_id = '${fix.collision}' AND game_id = 'peoples-bitcoin'`,
    ), 80);
    const ledger = psql(
      `SELECT count(*)::text || ' ' || count(DISTINCT event_id)::text || ' ' || count(*) FILTER (WHERE game_id = 'peoples-bitcoin')::text || ' ' || COALESCE(sum(delta), 0)::text
       FROM game.tickets_ledger WHERE user_id = '${fix.collision}'`,
    );
    assert.equal(ledger, `4 4 4 80`);
    assert.equal(num(`SELECT count(*) FROM game.tickets_ledger WHERE user_id = '${fix.collision}'`), fix.collisionLedger);
    const present = num(
      `SELECT count(*) FROM game.tickets_ledger WHERE event_id IN (${fix.collisionEvents.map((id) => `'${id}'`).join(', ')})`,
    );
    assert.equal(present, fix.collisionEvents.length);
    assert.equal(psql(
      `SELECT amount::text FROM game.earn_window WHERE user_id = '${fix.collision}' AND bucket = 'tickets:peoples-bitcoin' AND day = DATE '2020-01-15'`,
    ), '100');
    assert.equal(psql(
      `SELECT amount::text FROM game.earn_window WHERE user_id = '${fix.collision}' AND bucket = 'verse:peoples-bitcoin' AND day = DATE '2020-01-15'`,
    ), '2');
    assert.equal(num(`SELECT count(*) FROM game.earn_window WHERE user_id = '${fix.collision}'`), 2);
    assert.equal(psql(
      `SELECT relic_id || ' ' || to_char(beaten_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
       FROM game.game_beaten WHERE user_id = '${fix.collision}' AND game_id = 'peoples-bitcoin'`,
    ), 'genesis_shard 2020-01-01');
    assert.equal(num(`SELECT count(*) FROM game.game_beaten WHERE user_id = '${fix.collision}'`), 1);
    assert.equal(num(
      `SELECT lifetime FROM game.verse_earned WHERE user_id = '${fix.collision}' AND game_id = 'peoples-bitcoin'`,
    ), 2);
    assert.equal(num(`SELECT count(*) FROM game.verse_earned WHERE user_id = '${fix.collision}'`), 1);
    // 0003 keeps the canonical row over pb's; 0008, when present, then drops the open rule.
    assert.equal(psql(
      `SELECT COALESCE(tickets::text, 'null') || ' ' || relic_id
       FROM game.event_rule WHERE game_id = 'peoples-bitcoin' AND event_type = 'game_beaten'`,
    ), migrationIds().includes('0008_drop_open_game_beaten_rules') ? '' : 'null genesis_shard');
    assert.equal(num(
      `SELECT count(*) FROM game.event_rule WHERE event_type = 'game_beaten' AND relic_id = 'from-pb'`,
    ), 0, 'pb game_beaten rule was merged instead of dropped');
    assert.equal(psql(
      `SELECT tickets::text || ' ' || relic_id
       FROM game.event_rule WHERE game_id = 'peoples-bitcoin' AND event_type = 'pb.legacy_only'`,
    ), '7 from-pb');
    assert.equal(psql(
      `SELECT count(*) FILTER (WHERE game_id = 'peoples-bitcoin')::text || ' ' || count(*)::text
       FROM game.exchange_tx WHERE user_id = '${fix.collision}'`,
    ), '2 2');
    assert.equal(num(
      `SELECT count(*) FROM game.exchange_tx WHERE receipt_id IN ('${fix.receipts[0]}', '${fix.receipts[1]}') AND game_id = 'peoples-bitcoin'`,
    ), 2);
    assert.equal(psql(
      `SELECT count(*) FILTER (WHERE game_id = 'peoples-bitcoin')::text || ' ' || count(*)::text
       FROM game.game_session WHERE user_id = '${fix.collision}'`,
    ), '2 2');
    assert.equal(num(
      `SELECT count(*) FROM game.game_session WHERE session_id IN ('${fix.sessions[0]}', '${fix.sessions[1]}')`,
    ), 2);
    assert.equal(num(`SELECT count(*) FROM game.idempotency WHERE user_id = '${fix.collision}'`), 2);
    assert.equal(num(`SELECT count(*) FROM game.relic_claim WHERE user_id = '${fix.collision}'`), 1);
    assert.equal(num(`SELECT count(*) FROM game.item_ledger WHERE user_id = '${fix.collision}' AND op = 'grant_relic'`), 1);
    console.log(
      `verse_ledger.source pb remaining=${num(`SELECT count(*) FROM game.verse_ledger WHERE source = 'pb'`)}`,
    );
  });

  await test('migration', '(c) second boot applies nothing', async () => {
    await prepare();
    const beforeMigrations = migrationSnapshot();
    const beforeEconomy = economySnapshot();
    await bootAndReady();
    assert.equal(migrationSnapshot(), beforeMigrations, 'schema_migrations changed on the second boot');
    assert.equal(economySnapshot(), beforeEconomy, 'balances or ledger counts changed on the second boot');
  });

  await test('migration', '(e) concurrent boots apply each migration once', async () => {
    let failure: unknown = null;
    try {
      rmBoots();
      freshDatabase();
      prepared = null;
      runNakamaMigrate();
      assertNakamaMigratedWithoutGameSchema();
      await raceHubBoots();
    } catch (error) {
      failure = error;
    } finally {
      failure = await restoreMainNakama(failure);
    }
    if (failure) throw failure;
  });

  await test('migration', 'cold start locks before the game schema exists', async () => {
    let failure: unknown = null;
    try {
      prepared = null;
      dropGameSchema();
      assertNakamaMigratedWithoutGameSchema();
      await raceHubBoots();
      assertSchemaCreatedOnce();
    } catch (error) {
      failure = error;
    } finally {
      failure = await restoreMainNakama(failure);
    }
    if (failure) throw failure;
  });

  await test('migration', 'unapplied migration below the highest recorded one refuses to boot', async () => {
    const lower = '0002_baseline';
    const higher = latestMigration();
    let failure: unknown = null;
    let saved: LedgerRow | null = null;
    try {
      compose(['stop', 'nakama'], 180_000);
      const before = ledgerById();
      const row = before.get(lower);
      if (!row) throw new Error(`${lower} is not recorded`);
      if (!before.has(higher)) throw new Error(`${higher} is not recorded`);
      saved = row;
      deleteLedgerRow(lower);
      const sabotaged = migrationSnapshot();
      const economy = economySnapshot();
      const boot = bootExpectingRefusal();
      assert.equal(boot.ok, false, `out-of-order migration booted\n${boot.logs}`);
      assert.match(boot.logs, /unapplied schema migration/);
      assert.match(boot.logs, /older than the highest recorded migration/);
      assert.match(boot.logs, new RegExp(lower));
      assert.match(boot.logs, new RegExp(higher));
      assert.equal(migrationSnapshot(), sabotaged, 'schema_migrations changed on a refused boot');
      assert.equal(economySnapshot(), economy, 'balances or ledger counts changed on a refused boot');
      assert.equal(num(`SELECT count(*) FROM game.schema_migrations WHERE id = '${lower}'`), 0);
      assert.equal(num(`SELECT count(*) FROM game.schema_migrations WHERE id = '${higher}'`), 1);
    } catch (error) {
      failure = error;
    } finally {
      try {
        compose(['stop', 'nakama'], 180_000);
        if (saved && num(`SELECT count(*) FROM game.schema_migrations WHERE id = '${lower}'`) === 0) {
          insertLedgerRow(lower, saved);
        }
      } catch (error) {
        const extra = error instanceof Error ? error.message : String(error);
        const prior = failure instanceof Error ? failure.message : failure ? String(failure) : '';
        failure = new Error(`${prior}\nrestore ledger: ${extra}`.trim());
      }
      failure = await restoreMainNakama(failure);
    }
    if (failure) throw failure;
  });

  await test('migration', 'in-order unapplied migration still applies', async () => {
    const next = latestMigration();
    let failure: unknown = null;
    try {
      compose(['stop', 'nakama'], 180_000);
      // Keep a populated, internally consistent canonical wallet/idempotency
      // history across this upgrade, including its exact IDs and timestamps.
      const owner = uuid(), event = uuid();
      psql(`INSERT INTO game.tickets_balance(user_id,game_id,balance) VALUES('${owner}','peoples-bitcoin',7);
        INSERT INTO game.tickets_ledger(event_id,user_id,game_id,delta,balance_after,reason,ref_id) VALUES('${event}','${owner}','peoples-bitcoin',7,7,'seed',NULL);
        INSERT INTO game.idempotency(user_id,key,rpc,req_hash,response) VALUES('${owner}','historical-wallet','tickets.earn',decode(repeat('a',64),'hex'),'{"balance":7}')`);
      const before = ledgerById();
      if (before.size !== migrationIds().length || !before.has(next)) throw new Error(`ledger not ready\n${migrationSnapshot()}`);
      const economy = economySnapshot();
      const financial = financialRows();
      if (VERIFICATION_ID.test(next)) reconstructVerificationPrefix(next, before);
      else deleteLedgerRow(next);
      await bootAndReady();
      const after = ledgerById();
      for (const [id, row] of before) {
        if (id !== next) assert.deepEqual(after.get(id), row, `${id} changed while ${next} applied`);
      }
      assert.equal(after.get(next)?.checksum, fileChecksum(next), `${next} checksum`);
      assert.equal(after.size, migrationIds().length);
      assert.equal(economySnapshot(), economy, `balances or ledger counts changed when ${next} applied in order`);
      assert.equal(financialRows(), financial, 'in-order upgrade preserves exact legacy financial rows, IDs and timestamps');
    } catch (error) {
      failure = error;
    } finally {
      failure = await restoreMainNakama(failure);
    }
    if (failure) throw failure;
  });
}
