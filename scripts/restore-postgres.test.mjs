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

// list-deleted-accounts.sh, after a restore: the accounts to delete once more. A wrong name or a failed command
// must leave no list, because everybody on it loses their account.
const day = (id) => `${id}|name-${id}|2026-12-01`;

/**
 * `databases`: the account ids in each one. An unknown name fails, as psql does. `used`: when each one was last
 * used. The script stops on its own, whatever was wrong, when `ids` is null.
 */
function deletedSince(databases, { old = 'nakama_before_1', expected = 0, running = false, args, used = {}, noTmp = false } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'restore-list-'));
  try {
    const scripts = join(tmp, 'deploy', 'scripts');
    const bin = join(tmp, 'bin');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(bin);
    for (const name of ['list-deleted-accounts.sh', 'lib.sh', 'games.gen.sh']) copyFileSync(join(root, 'deploy/scripts', name), join(scripts, name));
    for (const [name, ids] of Object.entries(databases)) writeFileSync(join(tmp, `${name}.db`), ids.map((id) => `${day(id)}\n`).join(''));
    for (const name of Object.keys(databases)) writeFileSync(join(tmp, `${name}.used`), `${used[name] ?? '2026-12-22 10:00:00.000000'}\n`);
    writeFileSync(join(tmp, 'postgres.db'), Object.keys(databases).filter((name) => name !== 'nakama').map((name) => `${name}\n`).join(''));
    writeFileSync(join(tmp, 'deleted.txt'), 'from an earlier restore\n');
    exe(join(bin, 'id'), 'echo 0\n');
    exe(join(bin, 'docker'), `case "$*" in *"ps --status running"*) ${running ? 'echo cid' : ':'}; exit 0 ;; esac
while [ "$1" != -d ]; do shift; done
case "$*" in *opened_at*) cat "${tmp}/$2.used" ;; *) cat "${tmp}/$2.db" ;; esac
`);
    if (noTmp) exe(join(bin, 'mktemp'), 'echo "mktemp: No space left on device" >&2; exit 1\n');
    const res = spawnSync('bash', [join(scripts, 'list-deleted-accounts.sh'), ...(args ?? [old, String(expected)])], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, BACKUP_FOLDER: tmp },
    });
    const list = join(tmp, 'deleted.txt');
    const ids = existsSync(list) ? readFileSync(list, 'utf8').split('\n').filter(Boolean) : null;
    // One of the two, always: a list, or the sentence that there is none. An old list never survives.
    assert.equal(res.status === 0, ids !== null);
    assert.equal(/^STOP\. There is no list: delete nobody\.$/m.test(res.stderr), ids === null, res.stderr);
    return { ...res, ids };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const accounts = Array.from({ length: 60 }, (_, i) => `id-${String(i).padStart(3, '0')}`);
// Two were deleted after the dump, and id-900 joined after it. Postgres gives the rows in no order.
const live = accounts.filter((id) => id !== 'id-007' && id !== 'id-030').concat('id-900').reverse();
{
  const { status, stdout, stderr, ids } = deletedSince({ nakama: accounts, nakama_before_1: live }, { expected: 2 });
  assert.equal(status, 0, stderr);
  assert.deepEqual(ids, ['id-007', 'id-030']);
  assert.match(stdout, /^2 of 60 accounts are not in nakama_before_1$/m);
  assert.ok(stdout.includes(`\n${day('id-007')}\n${day('id-030')}\n`), 'the names are there to check');
  assert.ok(!stdout.includes('more than one'));
}
assert.deepEqual(deletedSince({ nakama: accounts, nakama_before_1: accounts }).ids, [], 'nobody was deleted');

// The wrong dump first, then the right one: the second restore replaced the first dump, not the live database.
{
  const databases = { nakama: accounts, nakama_before_1: accounts.filter((id) => id !== 'id-007'), nakama_before_2: accounts.slice(0, 59) };
  const used = { nakama_before_1: '2026-12-23 09:00:00.000000', nakama_before_2: '2026-12-21 23:59:59.999999' };
  // One was deleted, and one joined between the two dumps: the number is right by chance.
  const wrong = deletedSince(databases, { old: 'nakama_before_2', expected: 1, used });
  assert.equal(wrong.ids, null);
  assert.match(wrong.stderr, /^nakama_before_2 was last used on 2026-12-21 .*, before the end of the dump \(2026-12-22 /m);
  assert.match(wrong.stdout, /the first of them:\nnakama_before_1\nnakama_before_2\n/);
  assert.deepEqual(deletedSince(databases, { old: 'nakama_before_1', expected: 1, used }).ids, ['id-007']);
  // Somebody played in the first dump before the second restore: then the number has to stop it.
  assert.equal(deletedSince({ ...databases, nakama_before_2: accounts.slice(0, 57) }, { old: 'nakama_before_2', expected: 1 }).ids, null);
}
for (const [what, databases, options, says] of [
  ['fewer than expected', { nakama: accounts, nakama_before_1: live }, { expected: 3 }, /^You expected 3\./m],
  ['more than expected', { nakama: accounts, nakama_before_1: live }, { expected: 1 }, /run this again with 2:/],
  ['far more than expected', { nakama: accounts, nakama_before_1: accounts.slice(0, 3) }, {}, /run this again with 57:/],
  ['no such database', { nakama: accounts }, { expected: 60 }, /No such file/],
  ['the live database cannot be read', { nakama_before_1: live }, {}, /No such file/],
  ['Nakama is running', { nakama: accounts, nakama_before_1: live }, { expected: 2, running: true }, /^Nakama is running/m],
  ['the disk is full', { nakama: accounts, nakama_before_1: live }, { expected: 2, noTmp: true }, /No space left/],
]) {
  const { stderr, ids } = deletedSince(databases, options);
  assert.equal(ids, null, what);
  assert.match(stderr, says, what);
}
assert.match(deletedSince({ nakama: accounts, nakama_before_1: accounts.slice(0, 3) }).stdout, /^id-052\|.*\n\.\.\. and 7 more$/m);
for (const args of [[], ['nakama_before_1'], ['nakama', '0'], ['nakama_before_1', 'two'], ['nakama_before_1', '1', '2'], ["nakama_before_1'", '1']]) {
  assert.equal(deletedSince({ nakama: accounts, nakama_before_1: live }, { args }).status, 2, args.join(' '));
}

console.log('restore-postgres test ok');
