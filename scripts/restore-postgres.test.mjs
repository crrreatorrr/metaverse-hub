// deploy/scripts/restore-postgres.sh against a stubbed docker: what it refuses, that it never
// restores into the live database, and the order of the swap. The same script was run against a
// real Postgres and Nakama in docs/operations/live-state-and-restore.md.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
// What it tells the operator to do next. The old database is the only source of the list, and a running Nakama spoils it.
{
  const old = full.calls.at(-1).match(/TO (nakama_before_\w+);/)[1];
  const steps = [`  scripts/list-deleted-accounts.sh ${old} 0\n`, '  docker compose --env-file .env -f compose.yml start nakama\n', 'Repeat those deletions', `exec postgres dropdb -U postgres ${old}\n`].map((step) => full.stdout.indexOf(step));
  assert.ok(steps[0] > 0 && steps.every((place, i) => i === 0 || place > steps[i - 1]), full.stdout);
}
// The two pages with the commands have the same order.
for (const page of ['deploy/README.md', 'docs/operations/live-state-and-restore.md']) {
  const text = readFileSync(join(root, page), 'utf8');
  const block = text.split('```').find((part) => /restore-postgres\.sh \/var/.test(part) && part.includes('start nakama'));
  const places = ['stop nakama', 'restore-postgres.sh /var', 'list-deleted-accounts.sh nakama_before_', 'start nakama'].map((step) => block.indexOf(step));
  assert.ok(places[0] > 0 && places.every((place, i) => i === 0 || place > places[i - 1]), page);
}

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
for (const name of ['list-deleted-accounts.sh', 'restore-postgres.sh']) assert.ok(statSync(join(root, 'deploy/scripts', name)).mode & 0o100, `${name} is executable`);

/** Answers the script's own queries from the files of each database, and fails for any other one. */
const DATABASE = String.raw`cd "$(dirname "$0")/../state"
while [ "$1" != -f ]; do shift; done
shift 2
if [ "$1" = ps ]; then cat running; exit 0; fi
while [ "$1" != -d ]; do shift; done
name="$2"
query="${'$'}{!#}"
fail() { echo "FATAL: $1" >&2; exit 2; }
printf '%s\n' "$query" >> queries
failing="$(cat failing)"
if [ -n "$failing" ] && [[ "$name: $query" == *"$failing"* ]]; then fail 'out of shared memory'; fi
if [[ "$name: $query" == 'postgres: SELECT datname'* ]]; then cat names; exit 0; fi
[ -e "$name.ids" ] || fail "database \"$name\" does not exist"
later=">= '([^']*)'::timestamptz.*session_id::text = '([^']*)'"
if [ "$query" = 'SELECT id FROM users' ]; then cat "$name.ids"
elif [[ "$query" == *'ORDER BY opened_at DESC LIMIT 1)' ]]; then echo "$(cat "$name.used")|$(tail -n 1 "$name.sessions")"
elif [[ "$query" =~ $later ]]; then
  if [[ ! "$(cat "$name.used")" < "${'$'}{BASH_REMATCH[1]}" ]] && grep -qxF -- "${'$'}{BASH_REMATCH[2]}" "$name.sessions"; then echo t; else echo f; fi
else fail "unknown query $query"; fi
`;

/** `databases`: accounts, game sessions [id, time] and the last time somebody joined. `ids` is null when it made no list. */
function deletedSince(databases, { old = 'nakama_before_1', expected = 0, running = false, args, failing, noTmp = false, root: isRoot = true } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'restore-list-'));
  try {
    const scripts = join(tmp, 'deploy', 'scripts');
    const bin = join(tmp, 'bin');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(bin);
    for (const name of ['list-deleted-accounts.sh', 'lib.sh', 'games.gen.sh']) copyFileSync(join(root, 'deploy/scripts', name), join(scripts, name));
    const state = { running: running ? 'cid\n' : '', failing: failing ?? '', queries: '' };
    state.names = Object.keys(databases).filter((name) => name !== 'nakama').sort().map((name) => `${name}\n`).join('');
    for (const [name, { ids, sessions, joined }] of Object.entries(databases)) {
      state[`${name}.ids`] = ids.map((id) => `${id}\n`).join('');
      state[`${name}.sessions`] = sessions.map(([id]) => `${id}\n`).join('');
      state[`${name}.used`] = [joined, ...sessions.map(([, time]) => time)].sort().at(-1);
    }
    mkdirSync(join(tmp, 'state'));
    for (const [name, text] of Object.entries(state)) writeFileSync(join(tmp, 'state', name), text);
    writeFileSync(join(tmp, 'deleted.txt'), 'from an earlier restore\n');
    exe(join(bin, 'id'), `echo ${isRoot ? 0 : 501}\n`);
    exe(join(bin, 'docker'), DATABASE);
    if (noTmp) exe(join(bin, 'mktemp'), 'echo "mktemp: No space left on device" >&2; exit 1\n');
    const res = spawnSync('bash', [join(scripts, 'list-deleted-accounts.sh'), ...(args ?? [old, String(expected)])], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, BACKUP_FOLDER: tmp },
    });
    const list = join(tmp, 'deleted.txt');
    if (!isRoot) rmSync(list); // Only root can remove root's list, or read it.
    const ids = existsSync(list) ? readFileSync(list, 'utf8').split('\n').filter(Boolean) : null;
    // One of the two, always: a list, or the sentence that there is none. An old list never survives.
    assert.equal(res.status === 0, ids !== null, res.stderr);
    assert.equal(/^STOP\. This run made no list: delete nobody\.$/m.test(res.stderr), ids === null, res.stderr);
    const queries = readFileSync(join(tmp, 'state', 'queries'), 'utf8');
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('.')), [], 'nothing is left beside the list');
    assert.doesNotMatch(queries, /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|email|username|display_name)\b/i, 'it only reads, and never who somebody is');
    return { ...res, ids };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const accounts = Array.from({ length: 60 }, (_, i) => `id-${String(i).padStart(3, '0')}`);
const without = (...gone) => accounts.filter((id) => !gone.includes(id));
const [s1, s2, s3, s4] = ['20', '21', '22', '23'].map((day, i) => [`session-${i + 1}`, `2026-12-${day} 10:00:00.000000+00`]);
const joined = '2026-12-19 08:00:00.000000+00';
/** The dump, and the database that was live until the restore. Two were deleted after the dump, and id-900 joined. */
const dump = { ids: accounts, sessions: [s1, s2], joined };
const live = { ids: without('id-007', 'id-030').concat('id-900').reverse(), sessions: [s1, s2, s3], joined: '2026-12-22 09:00:00.000000+00' };
{
  const { status, stdout, stderr, ids } = deletedSince({ nakama: dump, nakama_before_1: live }, { expected: 2 });
  assert.equal(status, 0, stderr);
  assert.deepEqual(ids, ['id-007', 'id-030']);
  assert.match(stdout, /^deleted since the dump: 2 of 60\nid-007\nid-030\nThe list is .*deleted\.txt\./m);
}
// Nobody was deleted. Nobody has played since the dump either.
for (const before of [{ ...live, ids: accounts }, dump]) {
  const { stdout, ids } = deletedSince({ nakama: dump, nakama_before_1: before });
  assert.deepEqual(ids, []);
  assert.match(stdout, /^Nobody has to be deleted again\.$/m);
}

// Two restores in a row. The second one replaced only the first dump, so the live database is the older name.
// The command that the second restore printed finds it, whichever of the two dumps was the older one.
const older = { ids: accounts.slice(0, 58), sessions: [s1], joined };
const newer = { ids: without('id-007'), sessions: [s1, s2, ['session-2b', '2026-12-21 20:00:00.000000+00']], joined };
for (const [what, first, says, ...later] of [
  ['the first dump was older', older, /^nakama_before_2: left out, it was not live after the dump$/m],
  ['the first dump was newer', newer, /^nakama_before_2: 1 accounts of the dump are missing$/m],
  // It was open for a day, and id-031 was deleted then.
  ['played in the first dump', { ...newer, ids: without('id-007', 'id-031'), sessions: [...newer.sessions, s4] }, /^nakama_before_2: 2 accounts/m, 'id-031'],
  // The same with the older dump: two joined between the dumps. They never left.
  ['played in the older dump', { ...older, sessions: [s1, s4] }, /^nakama_before_2: left out/m],
]) {
  const wanted = ['id-007', 'id-030', ...later];
  const databases = { nakama: dump, nakama_before_1: live, nakama_before_2: first };
  const { ids, stdout, stderr } = deletedSince(databases, { old: 'nakama_before_2', expected: wanted.length });
  assert.deepEqual(ids, wanted, `${what}: ${stderr}`);
  assert.match(stdout, says, what);
  const other = deletedSince(databases, { old: 'nakama_before_1', expected: wanted.length });
  assert.equal(other.ids, null, what);
  assert.match(other.stderr, /^The last restore replaced nakama_before_2, not nakama_before_1\./m);
}
// The database of a restore long ago. Nearly everybody in today's dump joined after it.
{
  const { ids, stdout } = deletedSince({ nakama: dump, nakama_before_0: { ids: accounts.slice(0, 3), sessions: [s1], joined }, nakama_before_1: live }, { expected: 2 });
  assert.deepEqual(ids, ['id-007', 'id-030']);
  assert.match(stdout, /^nakama_before_0: left out/m);
}

const few = { ...live, ids: accounts.slice(0, 3) };
for (const [what, databases, options, says] of [
  ['fewer than expected', { nakama: dump, nakama_before_1: live }, { expected: 3 }, /^You expected 3\./m],
  ['more than expected', { nakama: dump, nakama_before_1: live }, { expected: 1 }, /run this\nagain with 2\./],
  ['far more than expected', { nakama: dump, nakama_before_1: few }, {}, /run this\nagain with --many and 57\./],
  ['more than the limit', { nakama: dump, nakama_before_1: few }, { expected: 57 }, /^More than 20 .* put --many first$/m],
  ['many, and the wrong number', { nakama: dump, nakama_before_1: few }, { args: ['--many', 'nakama_before_1', '56'] }, /^You expected 56\./m],
  ['no such database', { nakama: dump }, {}, /^The last restore replaced no database, not nakama_before_1\./m],
  ['another name', { nakama: dump, nakama_before_1: live }, { old: 'nakama_before_3', expected: 2 }, /^The last restore replaced nakama_before_1, not nakama_before_3\./m],
  ['the live database cannot be read', { nakama_before_1: live }, {}, /database "nakama" does not exist/],
  ['the databases cannot be listed', { nakama: dump, nakama_before_1: live }, { expected: 2, failing: 'SELECT datname' }, /out of shared memory/],
  ['the accounts of the dump cannot be read', { nakama: dump, nakama_before_1: live }, { expected: 2, failing: 'nakama: SELECT id' }, /out of shared memory/],
  ['the replaced accounts cannot be read', { nakama: dump, nakama_before_1: live }, { args: ['--many', 'nakama_before_1', '60'], failing: 'nakama_before_1: SELECT id' }, /out of shared memory/],
  ['one of two cannot be asked', { nakama: dump, nakama_before_1: live, nakama_before_2: older }, { old: 'nakama_before_2', expected: 2, failing: 'nakama_before_2: SELECT coalesce' }, /out of shared memory/],
  ['Nakama is running', { nakama: dump, nakama_before_1: live }, { expected: 2, running: true }, /^Nakama is running/m],
  ['Nakama has run since', { nakama: { ...dump, sessions: [s1, s2, s4] }, nakama_before_1: live }, { expected: 2 }, /^No replaced database was live after the dump\./m],
  ['a guest came since, and played nothing', { nakama: { ...dump, joined: s4[1] }, nakama_before_1: live }, { expected: 2 }, /^No replaced database was live after the dump\./m],
  ['a new server', { nakama: dump, nakama_before_1: { ids: accounts.slice(0, 1), sessions: [], joined: '2026-12-23 12:00:00.000000+00' } }, { args: ['--many', 'nakama_before_1', '59'] }, /^No replaced database/m],
  ['the disk is full', { nakama: dump, nakama_before_1: live }, { expected: 2, noTmp: true }, /No space left/],
  ['not root', { nakama: dump, nakama_before_1: live }, { expected: 2, root: false }, /^run as root$/m],
]) {
  const { stderr, ids } = deletedSince(databases, options);
  assert.equal(ids, null, what);
  assert.match(stderr, says, what);
}
assert.equal(deletedSince({ nakama: dump, nakama_before_1: few }, { args: ['--many', 'nakama_before_1', '57'] }).ids.length, 57);
assert.match(deletedSince({ nakama: dump, nakama_before_1: few }).stdout, /^id-052\n\.\.\. and 7 more$/m);
for (const args of [[], ['nakama_before_1'], ['nakama', '0'], ['nakama_undone', '0'], ['nakama_before_1', 'two'], ['nakama_before_1', '1', '2'], ["nakama_before_1'", '1'], ['--many'], ['nakama_before_1', '2', '--many']]) {
  assert.equal(deletedSince({ nakama: dump, nakama_before_1: live }, { args }).status, 2, args.join(' '));
}

console.log('restore-postgres test ok');
