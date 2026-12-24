// Postgres-only economy suite (`npm run test:pg`).
//
// The duplication suite (`npm run test:dup`) needs the whole Nakama stack. This one needs only a
// Postgres 16 you can reach with `psql`: it loads the built module in the offline harness
// (server/test/unit/harness.ts) and routes every nk.sqlQuery / nk.sqlExec to that database, so the
// real migrations, SQL functions and RPC handlers run together. It covers what the hub's own
// economy functions decide (caps, idempotency, races between two connections); it does not cover
// Nakama's auth, sockets or storage.
//
//   HUB_PG_HOST (127.0.0.1)  HUB_PG_PORT (5432)  HUB_PG_USER (postgres)  PGPASSWORD (if needed)
//
// Each test file gets its own throwaway database (hub_pg_<name>), dropped and recreated per run.
// Never point this at a database you care about.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { loadModule, type LoadedModule } from '../unit/harness';

const HOST = process.env.HUB_PG_HOST ?? '127.0.0.1';
const PORT = process.env.HUB_PG_PORT ?? '5432';
const USER = process.env.HUB_PG_USER ?? 'postgres';
const PSQL = ['-h', HOST, '-p', PORT, '-U', USER, '-v', 'ON_ERROR_STOP=1', '-X', '-q'];

export type Row = Record<string, string | null>;

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') return literal(JSON.stringify(value));
  return `'${String(value as string).replace(/'/g, "''")}'`;
}

/** Inlines `$n` parameters as SQL literals (psql has no bind protocol on stdin). Test input only. */
export function bind(sql: string, args: readonly unknown[]): string {
  let out = sql;
  for (let i = args.length; i >= 1; i -= 1) out = out.split(`$${i}`).join(literal(args[i - 1]));
  return out;
}

function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let any = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += c;
    } else if (c === '"') { quoted = true; any = true; }
    else if (c === ',') { row.push(cell); cell = ''; any = true; }
    else if (c === '\n') {
      if (any || cell) { row.push(cell); rows.push(row); }
      row = []; cell = ''; any = false;
    } else { cell += c; any = true; }
  }
  if (any || cell) { row.push(cell); rows.push(row); }
  const head = rows.shift() ?? [];
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? null])));
}

function psql(db: string, sql: string): string {
  return execFileSync('psql', [...PSQL, '-d', db, '--csv', '-f', '-'], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 64 << 20,
  });
}

/** A connection that stays open: one test step can hold a lock on it while another one waits. */
export interface PgSession {
  /** Runs statements to their end. Resolves with the lines they printed; rejects with the SQL error. */
  run(sql: string, args?: readonly unknown[]): Promise<string[]>;
  /** Sends statements that must wait for a lock, and returns once they do. Throws when they end without waiting. */
  waits(sql: string, args?: readonly unknown[]): Promise<void>;
  /** The lines of the statements sent with `waits`, once they are through. */
  done(): Promise<string[]>;
  close(): Promise<void>;
}

/** Rewrites the built index.js before it runs (loadModule's `transform`). */
export type Transform = (source: string) => string;

export interface Pg {
  readonly db: string;
  readonly mod: LoadedModule;
  /** One statement, rows as text cells. */
  run(sql: string, args?: readonly unknown[]): Row[];
  /** The same on its own connection, without blocking this process: for races. */
  runAsync(sql: string, args?: readonly unknown[]): Promise<Row[]>;
  /** A connection of its own that stays open, for races in a fixed order. */
  session(): PgSession;
  /**
   * A second module instance on the same database (a restarted Nakama). `transform` rewrites the
   * built module first, to boot it as an older or newer release.
   */
  reload(transform?: Transform): LoadedModule;
  /** server/test/dup/audit.sql: throws with the audit's message when an invariant is broken. */
  audit(): void;
}

// Stand-ins for the Nakama tables the hub's SQL reads. Nakama's own migrations create the real ones.
const NAKAMA_STUBS = `
  CREATE TABLE users (id uuid PRIMARY KEY, username varchar(128) UNIQUE, display_name text, email varchar(255) UNIQUE,
    custom_id varchar(128) UNIQUE, create_time timestamptz DEFAULT now(), update_time timestamptz DEFAULT now(),
    disable_time timestamptz DEFAULT '1970-01-01', metadata jsonb DEFAULT '{}');
  CREATE TABLE storage (collection text, key text, user_id uuid, value jsonb, version text, read int, write int,
    create_time timestamptz DEFAULT now(), update_time timestamptz DEFAULT now(), PRIMARY KEY (collection, key, user_id));
  CREATE TABLE user_device (id text PRIMARY KEY, user_id uuid);
  CREATE TABLE notification (id uuid PRIMARY KEY, user_id uuid, subject varchar(255), content jsonb, code smallint, sender_id uuid, create_time timestamptz DEFAULT now());
  CREATE TABLE user_edge (source_id uuid NOT NULL, position bigint NOT NULL, update_time timestamptz NOT NULL DEFAULT now(),
    destination_id uuid NOT NULL, state smallint NOT NULL DEFAULT 0, metadata jsonb NOT NULL DEFAULT '{}',
    PRIMARY KEY (source_id, state, position), UNIQUE (source_id, destination_id));`;

const AUDIT_SQL = readFileSync(fileURLToPath(new URL('../dup/audit.sql', import.meta.url)), 'utf8');

let sessions = 0;

function openSession(db: string): PgSession {
  sessions += 1;
  const name = `hub_pg_session_${process.pid}_${sessions}`;
  const child = spawn('psql', [...PSQL, '-d', db, '-A', '-t', '-f', '-']);
  let out = '';
  let err = '';
  let sent = 0;
  let last: Promise<string[]> = Promise.resolve([]);
  const closed = once(child, 'close');
  child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); child.emit('hub-output'); });
  child.stderr.on('data', (d: Buffer) => { err += d.toString('utf8'); });
  child.stdin.on('error', () => undefined); // psql has left after an SQL error; `send` reports that error

  // psql prints the mark after everything sent before it has run.
  function send(sql: string, args: readonly unknown[]): Promise<string[]> {
    const mark = `-- done ${(sent += 1)}`;
    child.stdin.write(`${bind(sql, args)};\n\\echo '${mark}'\n`);
    return new Promise((resolve, reject) => {
      const look = (): boolean => {
        const at = out.indexOf(`${mark}\n`);
        if (at < 0) return false;
        child.off('hub-output', look);
        resolve(out.slice(0, at).split('\n').filter((line) => line !== ''));
        out = out.slice(at + mark.length + 1);
        return true;
      };
      child.on('hub-output', look);
      void closed.then(() => { if (!look()) reject(new Error(err || 'the session is closed')); });
    });
  }

  const session: PgSession = {
    run: (sql, args = []) => (last = send(sql, args)),
    async waits(sql, args = []) {
      let ended = false;
      last = send(sql, args);
      last.catch(() => undefined).finally(() => { ended = true; });
      const waiting = `SELECT count(*) AS n FROM pg_stat_activity WHERE application_name = '${name}' AND wait_event_type = 'Lock'`;
      for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((resolve) => { setTimeout(resolve, 30); })) {
        if (parseCsv(psql(db, waiting))[0]?.n === '1') return;
        if (ended) {
          await last;
          throw new Error(`ran without waiting for a lock: ${sql.slice(0, 160)}`);
        }
      }
      throw new Error(`neither ended nor waited for a lock: ${sql.slice(0, 160)}`);
    },
    done: () => last,
    async close() {
      child.stdin.end();
      await closed;
    },
  };
  last = send(`SET application_name = '${name}'`, []);
  last.catch(() => undefined);
  return session;
}

type Friends = LoadedModule['nk']['friends'];

/** Makes user_edge hold what the fake friends map holds for these users. Rows that stay keep their position, as Nakama's do when a request is accepted. */
function writeEdges(run: Pg['run'], friends: Friends, users: string[]): void {
  const edges = users.flatMap((from) => (friends.get(from)?.friends ?? []).map((f) => ({ from, to: f.user.userId, state: f.state })));
  run(
    `WITH want AS (
       SELECT (e->>'from')::uuid AS source_id, (e->>'to')::uuid AS destination_id, (e->>'state')::smallint AS state FROM jsonb_array_elements($2::jsonb) e
     ), gone AS (
       DELETE FROM user_edge u WHERE u.source_id = ANY (string_to_array($1, ',')::uuid[])
         AND NOT EXISTS (SELECT 1 FROM want w WHERE w.source_id = u.source_id AND w.destination_id = u.destination_id)
     )
     INSERT INTO user_edge AS u (source_id, destination_id, state, position)
     SELECT source_id, destination_id, state, (extract(epoch FROM clock_timestamp()) * 1000000)::bigint * 1000 + row_number() OVER () FROM want
     ON CONFLICT (source_id, destination_id) DO UPDATE SET state = EXCLUDED.state, update_time = now()
     WHERE u.state <> EXCLUDED.state`,
    [users.join(','), JSON.stringify(edges)],
  );
}

/**
 * The module's own friend calls write user_edge too, as Nakama's do. Every module of a rig shares one map.
 * Who exists is what the table users says: the fake learns it before each call, as an account without an email.
 */
function mirrorFriends(run: Pg['run'], mod: LoadedModule, friends: Friends): void {
  mod.nk.friends = friends;
  const { accounts } = mod.nk;
  const list = (value: unknown) => (Array.isArray(value) ? value as string[] : []);
  const nk = mod.nk as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ['friendsAdd', 'friendsDelete', 'friendsBlock']) {
    const real = nk[name]!;
    nk[name] = (...args) => {
      const [ids, names] = [list(args[2]), list(args[3])];
      const known = run('SELECT id, username FROM users WHERE id::text = ANY ($1::text[]) OR username = ANY ($2::text[])', [`{${ids.join(',')}}`, `{${names.map((n) => JSON.stringify(n)).join(',')}}`]);
      for (const { id, username } of known) if (!accounts.has(id!)) accounts.set(id!, { user: { userId: id, username } });
      real(...args);
      const named = [...accounts].filter(([, account]) => names.includes((account as { user: { username: string } }).user.username)).map(([id]) => id);
      writeEdges(run, friends, [...new Set([args[0] as string, ...ids, ...named])]);
    };
  }
}

// A worker holds the psql process, because this thread stands still while it waits for the answer.
const KEPT_PSQL = `
  const { workerData: { args, port, flag } } = require('node:worker_threads');
  const child = require('node:child_process').spawn('psql', args);
  let out = '', err = '', mark = '';
  const look = () => {
    if (!mark || !out.endsWith(mark + '\\n') || !err.endsWith(mark + '\\n')) return;
    port.postMessage({ out: out.slice(0, -mark.length - 1), err: err.slice(0, -mark.length - 1) });
    out = err = mark = '';
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  };
  child.stdout.on('data', (d) => { out += d; look(); });
  child.stderr.on('data', (d) => { err += d; look(); });
  child.on('close', () => { port.postMessage({ out: '', err: 'ERROR: psql has ended ' + err }); Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); });
  port.on('message', (message) => {
    mark = message.mark;
    child.stdin.write(message.sql + '\\n;\\n\\\\echo ' + mark + '\\n\\\\warn ' + mark + '\\n');
  });`;

/**
 * Sends the module's own SQL over one connection that stays open, in place of a new psql for each call: about
 * 1 ms and not 100. For tests that make thousands of calls. Like nk.sqlQuery it takes one statement at a time.
 */
export function keepOpen(pg: Pg, mod: LoadedModule = pg.mod): { run(sql: string, args?: readonly unknown[]): Row[]; close(): Promise<unknown> } {
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const args = [...PSQL, '-v', 'ON_ERROR_STOP=0', '-v', 'VERBOSITY=terse', '-d', pg.db, '--csv', '-f', '-'];
  const worker = new Worker(KEPT_PSQL, { eval: true, workerData: { args, port: port2, flag }, transferList: [port2] });
  worker.unref();
  port1.unref();
  let sent = 0;
  const run = (sql: string, values: readonly unknown[] = []): Row[] => {
    Atomics.store(flag, 0, 0);
    port1.postMessage({ sql: bind(sql, values), mark: `hub-kept-${(sent += 1)}` });
    if (Atomics.wait(flag, 0, 0, 30_000) === 'timed-out') throw new Error(`no answer from Postgres after 30 s: ${sql.slice(0, 160)}`);
    const { out, err } = receiveMessageOnPort(port1)!.message as { out: string; err: string };
    if (/^(?:psql:[^\n]*?)?\s*(?:ERROR|FATAL):/m.test(err)) throw new Error(err.trim());
    return parseCsv(out);
  };
  mod.nk.onSql(() => true, (values, sql) => run(sql, values));
  return { run, close: () => worker.terminate() };
}

/** True when `psql` can reach the server. The runner skips the suite with a clear line when not. */
export function pgAvailable(): boolean {
  try {
    execFileSync('psql', [...PSQL, '-d', 'postgres', '-c', 'SELECT 1'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Fresh database `hub_pg_<name>` with every migration applied by the real runner. With `transform`,
 * the first boot (and `mod`) is the rewritten module; `reload()` is still the module as built.
 */
export function freshPg(name: string, env?: Record<string, string>, transform?: Transform): Pg {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error('bad database name');
  const db = `hub_pg_${name}`;
  execFileSync('psql', [...PSQL, '-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${db}`], { stdio: 'pipe' });
  execFileSync('psql', [...PSQL, '-d', 'postgres', '-c', `CREATE DATABASE ${db}`], { stdio: 'pipe' });
  psql(db, NAKAMA_STUBS);
  const run = (sql: string, args: readonly unknown[] = []): Row[] => parseCsv(psql(db, bind(sql, args)));
  const friends: Friends = new Map();
  const load = (rewrite?: Transform): LoadedModule => {
    const loaded = loadModule({ env, sql: [[() => true, (args, sql) => run(sql, args)]], transform: rewrite });
    mirrorFriends(run, loaded, friends);
    return loaded;
  };
  const mod = load(transform);
  const errors = mod.logger.lines.filter((line) => line.level === 'error');
  if (errors.length) throw new Error(`module boot logged errors: ${errors.map((e) => e.message).join('; ').slice(0, 800)}`);
  return {
    db,
    mod,
    run,
    runAsync(sql, args = []) {
      return new Promise((resolve, reject) => {
        const child = spawn('psql', [...PSQL, '-d', db, '--csv', '-f', '-']);
        let out = '';
        let err = '';
        child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
        child.stderr.on('data', (d: Buffer) => { err += d.toString('utf8'); });
        child.on('close', (code) => (code === 0 ? resolve(parseCsv(out)) : reject(new Error(err))));
        child.stdin.end(bind(sql, args));
      });
    },
    session: () => openSession(db),
    reload: load,
    audit() {
      psql(db, AUDIT_SQL);
    },
  };
}

// ---------------------------------------------------------------- fixtures

let counter = 0;
/** Deterministic test uuid: `kind` picks the 4th group so ids read apart in failures. */
export function uuid(kind = 0): string {
  counter += 1;
  return `00000000-0000-4000-8${String(kind).padStart(3, '0')}-${String(counter).padStart(12, '0')}`;
}

export function addUser(pg: Pg, username: string): string {
  const id = uuid(1);
  pg.run('INSERT INTO users (id, username) VALUES ($1::uuid, $2)', [id, username]);
  return id;
}

/**
 * Tickets as a finished earn would leave them: balance, one earn ledger row and its tickets.earn
 * idempotency row, so server/test/dup/audit.sql still balances. Skips the session and daily earn caps.
 */
export function seedTickets(pg: Pg, userId: string, game: string, amount: number): void {
  const key = `seed-${uuid(2)}`;
  pg.run(
    `WITH bal AS (
       INSERT INTO game.tickets_balance (user_id, game_id, balance) VALUES ($1::uuid, $2, $3)
       ON CONFLICT (user_id, game_id) DO UPDATE SET balance = game.tickets_balance.balance + EXCLUDED.balance
       RETURNING balance
     ), led AS (
       INSERT INTO game.tickets_ledger (event_id, user_id, game_id, delta, balance_after, reason, ref_id, kind)
       SELECT gen_random_uuid(), $1::uuid, $2, $3, balance, 'seed', NULL, 'earn' FROM bal
     )
     INSERT INTO game.idempotency (user_id, key, rpc, req_hash, response)
     VALUES ($1::uuid, $4, 'tickets.earn', decode('00', 'hex'), '{}'::jsonb)`,
    [userId, game, amount, key],
  );
}

/** An open, redeemed game session row (what portal.enter + ticket redeem leave). Closes any earlier one. */
export function openGameSession(pg: Pg, userId: string, game: string): string {
  const sid = uuid(3);
  pg.run("UPDATE game.game_session SET state = 'closed' WHERE user_id = $1::uuid AND state = 'open'", [userId]);
  pg.run(
    `INSERT INTO game.game_session (session_id, user_id, game_id, ranked, effects, ticket_jti, state, lease_until, ticket_exp, ticket_redeemed_at)
     VALUES ($1::uuid, $2::uuid, $3, false, '{}'::jsonb, gen_random_uuid(), 'open', now() + interval '6 hours', now() + interval '60 seconds', now())`,
    [sid, userId, game],
  );
  return sid;
}

/** One direction of Nakama's friend table, in user_edge and in the fake friends map. null removes it. */
export function setEdge(pg: Pg, from: string, to: string, state: 0 | 1 | 2 | 3 | null): void {
  const rows = (pg.mod.nk.friends.get(from)?.friends ?? []).filter((f) => f.user.userId !== to);
  if (state !== null) rows.push({ user: { userId: to, username: `user_${to.slice(0, 6)}` }, state });
  pg.mod.nk.friends.set(from, { friends: rows });
  writeEdges(pg.run, pg.mod.nk.friends, [from]);
}

export function befriend(pg: Pg, a: string, b: string): void {
  setEdge(pg, a, b, 0);
  setEdge(pg, b, a, 0);
}

/** `from` blocks `to`, as nk.friendsBlock leaves the table: `to`'s own row goes, unless it is a block. */
export function blockEdge(pg: Pg, from: string, to: string): void {
  setEdge(pg, from, to, 3);
  if (pg.mod.nk.friends.get(to)?.friends.some((f) => f.user.userId === from && f.state !== 3)) setEdge(pg, to, from, null);
}

/** Set a launch flag row the way the owner would in SQL, and drop this module's 5 s flag cache. */
export function setFlag(pg: Pg, key: string, state: 'on' | 'off', mod: LoadedModule = pg.mod): void {
  pg.run("UPDATE game.server_flags SET state = $2, updated_at = now() WHERE key = $1", [key, state]);
  for (const cached of [...mod.nk.localcache.keys()]) if (String(cached).startsWith('flag:')) mod.nk.localcache.delete(cached);
}

/** Give the account an email in the harness's fake Nakama accounts: HubChat.isGuest then says "not a guest". */
export function withEmail(pg: Pg, userId: string, mod: LoadedModule = pg.mod): string {
  mod.nk.accounts.set(userId, { user: { userId, username: `acct_${userId.slice(-6)}` }, email: `${userId.slice(-6)}@example.test` });
  return userId;
}

export const hubCtx = (userId: string) => ({ userId, vars: { scope: 'hub' } });
export const gameCtx = (userId: string, game: string, sid: string) => ({ userId, vars: { scope: 'game', game, sid, ranked: '0' } });

export function tickets(pg: Pg, userId: string, game: string): number {
  return Number(pg.run('SELECT COALESCE((SELECT balance FROM game.tickets_balance WHERE user_id = $1::uuid AND game_id = $2), 0) AS n', [userId, game])[0]?.n ?? 0);
}

export function verse(pg: Pg, userId: string): number {
  return Number(pg.run('SELECT COALESCE((SELECT balance FROM game.verse_wallet WHERE user_id = $1::uuid), 0) AS n', [userId])[0]?.n ?? 0);
}

export function count(pg: Pg, sql: string, args: readonly unknown[] = []): number {
  return Number(pg.run(`SELECT count(*) AS n FROM (${sql}) q`, args)[0]?.n ?? 0);
}
