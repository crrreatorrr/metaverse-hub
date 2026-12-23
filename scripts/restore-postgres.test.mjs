// deploy/scripts/restore-postgres.sh against a stubbed docker: what it refuses, that it never
// restores into the live database, and the order of the swap. The same script was run against a
// real Postgres and Nakama in docs/operations/live-state-and-restore.md.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

if (process.platform === 'win32') {
  console.log('restore-postgres test skipped (needs bash)');
  process.exit(0);
}

function exe(path, body) {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}`);
  chmodSync(path, 0o755);
}

function run(args, { env = {}, dump = 'dump-bytes' } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'restore-postgres-'));
  try {
    const scripts = join(tmp, 'deploy', 'scripts');
    const bin = join(tmp, 'bin');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(bin);
    for (const name of ['restore-postgres.sh', 'lib.sh', 'games.gen.sh']) copyFileSync(join(root, 'deploy/scripts', name), join(scripts, name));
    writeFileSync(join(tmp, 'deploy', '.env'), 'DOMAIN=example.test\n');
    writeFileSync(join(tmp, 'good.dump'), dump);
    const log = join(tmp, 'calls.log');
    writeFileSync(log, '');
    exe(join(scripts, 'check-env.sh'), 'exit 0\n');
    exe(join(bin, 'id'), 'echo 0\n');
    // Logs each compose call without its path options. STUB_FAIL is a pattern that exits 1.
    exe(join(bin, 'docker'), `call="$*"
call="\${call#*compose.yml }"
printf '%s\\n' "$call" >> "$STUB_LOG"
case "$call" in
  "ps --status running -q nakama") [ -n "\${STUB_RUNNING:-}" ] && echo cid ;;
  *pg_restore*) cat >/dev/null ;;
esac
if [ -n "\${STUB_FAIL:-}" ]; then case "$call" in *"$STUB_FAIL"*) exit 1 ;; esac; fi
exit 0
`);
    const res = spawnSync('bash', [join(scripts, 'restore-postgres.sh'), ...args.map((a) => (a === 'DUMP' ? join(tmp, 'good.dump') : a))], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log, ...env },
    });
    return { ...res, calls: readFileSync(log, 'utf8').trim().split('\n') };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const has = (res, text) => res.calls.some((line) => line.includes(text));
const at = (res, text) => res.calls.findIndex((line) => line.includes(text));

// A full restore loads a new database, all or nothing, then renames both in one transaction.
const full = run(['DUMP']);
assert.equal(full.status, 0, full.stderr);
const load = full.calls.find((line) => line.includes('--single-transaction'));
assert.match(load, /pg_restore -U postgres -d nakama_restore_\S+ --no-owner --exit-on-error --single-transaction$/);
assert.ok(!has(full, '-d nakama '), 'nothing runs against the live database');
assert.ok(!has(full, '--clean'));
assert.ok(at(full, 'pg_restore -f /dev/null') < at(full, 'CREATE DATABASE'), 'the dump is read before anything is created');
assert.ok(at(full, '--single-transaction') < at(full, 'RENAME TO'));
assert.match(full.calls.at(-1), /BEGIN; ALTER DATABASE nakama RENAME TO nakama_before_\S+; ALTER DATABASE nakama_restore_\S+ RENAME TO nakama; COMMIT$/);
assert.ok(!has(full, 'DROP DATABASE'), 'the old database is kept');
assert.match(full.stdout, /dropdb -U postgres nakama_before_/);

// --check drops its scratch database, never renames, and is allowed while Nakama runs.
const check = run(['--check', 'DUMP'], { env: { STUB_RUNNING: '1' } });
assert.equal(check.status, 0, check.stderr);
assert.ok(!has(check, 'RENAME'));
assert.match(check.calls.at(-1), /DROP DATABASE IF EXISTS nakama_restore_/);

// Nakama running: refused before the dump is read.
const running = run(['DUMP'], { env: { STUB_RUNNING: '1' } });
assert.equal(running.status, 1);
assert.match(running.stderr, /Nakama is running/);
assert.ok(!has(running, 'pg_restore'));

// A damaged dump changes nothing.
const damaged = run(['DUMP'], { env: { STUB_FAIL: 'pg_restore -f /dev/null' } });
assert.equal(damaged.status, 1);
assert.match(damaged.stderr, /damaged or cut short/);
assert.ok(!has(damaged, 'DATABASE'));

// A failed load, or a dump without the game tables, never reaches the swap and cleans up.
for (const step of ['--single-transaction', 'game.relic_claim']) {
  const failed = run(['DUMP'], { env: { STUB_FAIL: step } });
  assert.notEqual(failed.status, 0, step);
  assert.ok(!has(failed, 'RENAME'), step);
  assert.match(failed.calls.at(-1), /DROP DATABASE IF EXISTS nakama_restore_/, step);
}

// Bad arguments and an empty dump never reach docker.
assert.equal(run([]).status, 2);
assert.equal(run(['--chek', 'DUMP']).status, 2);
assert.equal(run(['DUMP'], { dump: '' }).status, 1);

// deploy/README.md, "repeat the account deletions": the list of accounts to delete once more. An owner pastes
// these commands under pressure, so a wrong name or a failed command must leave no list.
const page = readFileSync(join(root, 'deploy/README.md'), 'utf8');
const step = /```bash\n(old=nakama_before_<stamp>[\s\S]*?)```/.exec(page)?.[1];
assert.ok(step?.includes('d=/var/backups/metaverse\n'), 'deploy/README.md, Backups, has the step');

/** Runs the page's step. `databases`: the account ids in each one. An unknown name fails, as psql does. */
function deletedSince(databases, { old = 'nakama_before_now', most } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'restore-list-'));
  try {
    for (const [name, ids] of Object.entries(databases)) writeFileSync(join(tmp, name), ids.map((id) => `${id}\n`).join(''));
    writeFileSync(join(tmp, 'deleted.txt'), 'from an earlier restore\n');
    exe(join(tmp, 'docker'), `while [ "$1" != -d ]; do shift; done; cat "${tmp}/$2"\n`);
    let commands = step.replace('nakama_before_<stamp>', old).replace('d=/var/backups/metaverse', `d=${tmp}`);
    if (most) commands = commands.replace(/^most=\d+/m, `most=${most}`);
    const res = spawnSync('bash', ['-c', commands], { encoding: 'utf8', env: { PATH: `${tmp}:${process.env.PATH}` } });
    const list = join(tmp, 'deleted.txt');
    return { said: res.stdout, ids: existsSync(list) ? readFileSync(list, 'utf8').split('\n').filter(Boolean) : null };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const accounts = Array.from({ length: 60 }, (_, i) => `id-${String(i).padStart(3, '0')}`);
const before = accounts.filter((id) => id !== 'id-007' && id !== 'id-030').concat('id-900'); // id-900 joined after the dump
const listed = deletedSince({ nakama: accounts, nakama_before_now: before });
assert.deepEqual(listed.ids, ['id-007', 'id-030']);
assert.match(listed.said, /^2 of 60 accounts are missing in nakama_before_now$/m);
assert.deepEqual(deletedSince({ nakama: accounts, nakama_before_now: accounts }).ids, [], 'nobody was deleted');
const older = { nakama: accounts, nakama_before_old: accounts.slice(0, 20) };
for (const [what, databases, options] of [
  ['no such database', { nakama: accounts }, {}],
  ['no such database, and so few accounts that the limit does not help', { nakama: accounts.slice(0, 5) }, {}],
  ['the live database cannot be read', { nakama_before_now: before }, {}],
  ['the database from an older restore', older, { old: 'nakama_before_old' }],
]) {
  const { said, ids } = deletedSince(databases, options);
  assert.equal(ids, null, `${what}: no list, not even an old one`);
  assert.match(said, /^STOP\. .*delete nobody/m, what);
}
assert.equal(deletedSince(older, { old: 'nakama_before_old', most: 40 }).ids?.length, 40, 'the owner can allow more');

console.log('restore-postgres test ok');
