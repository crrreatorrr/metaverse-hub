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
const inOrder = (text, steps, what) => {
  const places = steps.map((step) => text.indexOf(step));
  assert.ok(places.every((place, i) => place > (places[i - 1] ?? -1)), `${what}: ${places}`);
};
{
  const old = full.calls.at(-1).match(/TO (nakama_before_\w+);/)[1];
  inOrder(full.stdout, [`\n  sudo scripts/list-deleted-accounts.sh ${old} 0\n`, '\n  docker compose --env-file .env -f compose.yml start nakama\n', 'Repeat those deletions', `exec postgres dropdb -U postgres ${old}\n`], full.stdout);
}
// The two pages. Nobody can paste the restore, the list and the start in one go: the list may say STOP.
for (const page of ['deploy/README.md', 'docs/operations/live-state-and-restore.md']) {
  const text = readFileSync(join(root, page), 'utf8');
  const blocks = text.split('```').filter((_, i) => i % 2 === 1);
  const starts = blocks.filter((block) => block.includes('start nakama') && !block.includes('stop nakama'));
  assert.ok(starts.length > 0 && starts.every((block) => block.trim().split('\n').length === 2), `${page}: start stands alone`);
  assert.ok(blocks.every((block) => !/restore-postgres\.sh \/var/.test(block) || !/list-deleted|start nakama/.test(block)), page);
  inOrder(text, ['restore-postgres.sh /var', '**Leave Nakama stopped', 'start nakama\n'], page);
  assert.match(text, /^sudo scripts\/list-deleted-accounts\.sh <the name that the restore printed> /m, page);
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

/** Answers the script's own queries from one file per database, and fails for any other one. */
const DATABASE = String.raw`cd "$(dirname "$0")/../state"
while [ "$1" != -f ]; do shift; done
shift 2
if [ "$1" = ps ]; then cat running; exit 0; fi
while [ "$1" != -d ]; do shift; done
name="$2"
query="${'$'}{!#}"
fail() { echo "FATAL: $1" >&2; exit 2; }
printf '%s\n' "$query" >> queries
if [ "$name" = "$(cat failing)" ]; then head -n 3 "$name.rows"; fail 'out of shared memory'; fi
case "$name: $query" in
  'postgres: SELECT datname'*) cat names ;;
  *'SELECT id, to_char(create_time '*' FROM users'*'UNION ALL SELECT session_id, to_char(opened_at '*' FROM game.game_session') [ -e "$name.rows" ] || fail "database \"$name\" does not exist"; cat "$name.rows" ;;
  *) fail "unknown query $query" ;;
esac
`;

/** The accounts and game sessions of one database. `copy` is a dump, or what a restore makes of it. */
let clock = Date.parse('2026-12-20T10:00:00Z');
class Db {
  constructor(rows = []) { this.rows = new Map(rows); }
  add(id, kind) { this.rows.set(id, `${new Date((clock += 60_000)).toISOString().replace('T', ' ').replace('Z', '000')}|${kind}`); return this; }
  join(...ids) { for (const id of ids) this.add(id, 'account'); return this; }
  play(count = 1) { for (let i = 0; i < count; i += 1) this.add(`session-${clock}`, 'game'); return this; }
  delete(...ids) { for (const id of ids) assert.ok(this.rows.delete(id), id); return this; }
  copy() { return new Db(this.rows); }
  /** Postgres gives the rows in no order. */
  text() { return [...this.rows].reverse().map(([id, rest]) => `${id}|${rest}\n`).join(''); }
}

/** `databases`: the live one first, then the replaced ones in the order of the restores. `ids` is null when it made no list. */
function deletedSince([live, ...replaced], { old = `nakama_before_${replaced.length}`, expected = 0, running = false, args, failing = '', noTmp = false, root: isRoot = true } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'restore-list-'));
  try {
    const scripts = join(tmp, 'deploy', 'scripts');
    const bin = join(tmp, 'bin');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(bin);
    for (const name of ['list-deleted-accounts.sh', 'lib.sh', 'games.gen.sh']) copyFileSync(join(root, 'deploy/scripts', name), join(scripts, name));
    const state = { running: running ? 'cid\n' : '', failing, queries: '', names: replaced.map((_, i) => `nakama_before_${i + 1}\n`).join('') };
    if (live) state['nakama.rows'] = live.text();
    for (const [i, db] of replaced.entries()) state[`nakama_before_${i + 1}.rows`] = db.text();
    mkdirSync(join(tmp, 'state'));
    for (const [name, text] of Object.entries(state)) writeFileSync(join(tmp, 'state', name), text);
    writeFileSync(join(tmp, 'deleted.txt'), 'from-an-earlier-restore\n');
    exe(join(bin, 'id'), `echo ${isRoot ? 0 : 501}\n`);
    exe(join(bin, 'docker'), DATABASE);
    if (noTmp) exe(join(bin, 'mktemp'), 'echo "mktemp: No space left on device" >&2; exit 1\n');
    const res = spawnSync('bash', [join(scripts, 'list-deleted-accounts.sh'), ...(args ?? [old, String(expected)])], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, BACKUP_FOLDER: tmp },
    });
    const list = join(tmp, 'deleted.txt');
    if (isRoot) assert.match(res.stdout, /^An earlier list is removed\. It had these ids:\nfrom-an-earlier-restore$/m);
    else rmSync(list); // Only root can remove root's list, or read it.
    const ids = existsSync(list) ? readFileSync(list, 'utf8').split('\n').filter(Boolean) : null;
    // One of the two, always: a list, or the sentence that there is none. An old list never survives.
    assert.equal(res.status === 0, ids !== null, res.stderr);
    assert.equal(/^STOP\. No list was made\. Do not delete anybody, and do not start Nakama/m.test(res.stderr), ids === null, res.stderr);
    const queries = readFileSync(join(tmp, 'state', 'queries'), 'utf8');
    assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith('.')), [], 'nothing is left beside the list');
    assert.doesNotMatch(queries, /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|email|username|display_name)\b/i, 'it only reads, and never who somebody is');
    return { ...res, ids };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const people = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `id-${String(from + i).padStart(3, '0')}`);
/** 60 accounts and a game. */
const start = () => new Db().join(...people(1, 60)).play(2);

{
  const live = start();
  const dump = live.copy();
  live.delete('id-007').join('id-900').play().delete('id-030');
  const { status, stdout, stderr, ids } = deletedSince([dump, live], { expected: 2 });
  assert.equal(status, 0, stderr);
  assert.deepEqual(ids, ['id-007', 'id-030']);
  assert.match(stdout, /^nakama_before_1: 2 deleted there\ndeleted since the dump: 2 of 60\nid-007\nid-030\nThe list is .*deleted\.txt\. Start Nakama/m);
  // Nakama ran before the script did. The old players change nothing, and the new guest joined after the live game's last session.
  assert.deepEqual(deletedSince([dump.copy().join('id-902').play(3), live], { expected: 2 }).ids, ['id-007', 'id-030']);
}
// Nobody was deleted, with and without play after the dump.
for (const live of [start(), start()]) {
  const dump = live.copy();
  if (live.rows.size % 2 === 0) live.join('id-900').play();
  const { stdout, ids } = deletedSince([dump, live]);
  assert.deepEqual(ids, []);
  assert.match(stdout, /^No account of the dump was deleted after it\. You can start Nakama\.$/m);
}

// Two restores in a row, with the name that the last one printed. Two were deleted while the game was live.
const twice = ({ between = (db) => db.join('id-061').play(), after = (db) => db.join('id-900').play().delete('id-007', 'id-030') } = {}) => {
  const live = start();
  const older = live.copy();
  between(live);
  const newer = live.copy();
  after(live);
  return { live, older, newer };
};
const gone = ['id-007', 'id-030'];
for (const [what, databases, wanted, says = /^/] of [
  ['the older dump first', ({ live, older, newer }) => [newer, live, older], gone],
  ['the newer dump first', ({ live, older, newer }) => [older, live, newer], gone],
  ['the same dump twice', ({ live, newer }) => [newer, live, newer.copy()], gone],
  ['three in a row', ({ live, older, newer }) => [newer, live, newer.copy(), older], gone],
  // Between the restores the game was open, and one more was deleted.
  ['played in the newer dump', ({ live, older, newer }) => [older, live, newer.copy().play().delete('id-031')], [...gone, 'id-031']],
  ['played in the older dump', ({ live, older, newer }) => [newer, live, older.copy().join('id-901').play().delete('id-031')], [...gone, 'id-031'], /^not deleted, they joined between two dumps: 1\nid-061$/m],
  // The second dump was made after the first restore, and before the deletions were repeated.
  ['a dump of the restored game', ({ live, newer }) => {
    const open = newer.copy().join('id-901').play();
    return [open.copy(), live, open.delete(...gone).play()];
  }, gone],
  ['a dump of the restored game, right away', ({ live, newer }) => {
    const open = newer.copy().join('id-901').play();
    return [open.copy(), live, open];
  }, gone],
  // The database of a restore long ago. Most people joined after it.
  ['an old one still there', ({ live, newer }) => [newer, new Db().join('id-000').play(), live], gone],
]) {
  const { ids, stdout, stderr } = deletedSince(databases(twice()), { expected: wanted.length });
  assert.deepEqual(ids, wanted, `${what}: ${stdout}${stderr}`);
  assert.match(stdout, says, what);
}
// Nobody played between the join and the dump, but somebody else joined. That is enough to know.
{
  const live = start().join('id-061', 'id-062');
  const dump = live.copy();
  assert.deepEqual(deletedSince([dump, live.play().delete('id-061')], { expected: 1 }).ids, ['id-061']);
}
// The old database was opened again, for example to look something up. Its first session after the dump counts, not the last.
{
  const live = start();
  const dump = live.copy();
  live.play();
  dump.join('id-061');
  assert.deepEqual(deletedSince([dump, live.play()]).ids, []);
}
// Two joined between the dumps and never opened a game. They were never deleted, whatever number is given.
for (const expected of [0, 2]) {
  const { live, older, newer } = twice({ between: (db) => db.join('id-061', 'id-062'), after: (db) => db.join('id-900').play() });
  const { ids, stdout, stderr } = deletedSince([newer, live, older.copy().play()], { expected });
  assert.deepEqual(ids, expected ? null : []);
  assert.match(stdout, /^deleted since the dump: 0 of 62\nnot deleted, they joined between two dumps: 2\nid-061\nid-062$/m);
  if (expected) assert.match(stderr, /^You expected 2, so at least one account that you know of is not here\./m);
}

// It cannot know. The last one to join before the dump is missing: deleted, or not there yet?
const unclear = /^No replaced database can say whether the \d+ accounts/m;
{
  const live = start().join('id-061');
  const dump = live.copy();
  live.delete('id-061');
  for (const databases of [[dump, live], [dump, live, dump.copy()]]) {
    for (const expected of [0, 1]) {
      const { ids, stdout, stderr } = deletedSince(databases, { expected });
      assert.equal(ids, null);
      assert.match(stdout, /^not clear: 1\nid-061$/m);
      assert.match(stderr, unclear);
    }
  }
  // A copy that lacks somebody else is still only a copy.
  const copy = dump.copy().join('id-062');
  assert.match(deletedSince([dump, live, copy]).stderr, unclear);
}

const live = start();
const dump = live.copy();
live.join('id-900').play().delete('id-007', 'id-030');
const few = dump.copy().play().delete(...people(4, 60));
for (const [what, databases, options, says] of [
  ['fewer than expected', [dump, live], { expected: 3 }, /^You expected 3, so at least one account that you know of is not here\. Look for its name/m],
  ['more than expected', [dump, live], { expected: 1 }, /run this again with\n2\./],
  ['far more than expected', [dump, few], {}, /run this again with\n--many and 57\./],
  ['more than the limit', [dump, few], { expected: 57 }, /^More than 20 .* put --many first$/m],
  ['many, and the wrong number', [dump, few], { args: ['--many', 'nakama_before_1', '56'] }, /^You expected 56\./m],
  ['no replaced database', [dump], { old: 'nakama_before_1' }, /^The last restore replaced no database, not nakama_before_1\./m],
  ['another name', [dump, live], { old: 'nakama_before_3', expected: 2 }, /^The last restore replaced nakama_before_1, not nakama_before_3\./m],
  ['the name before the last', [dump, live, dump], { old: 'nakama_before_1', expected: 2 }, /^The last restore replaced nakama_before_2, not nakama_before_1\./m],
  ['no restored database', [null, live], { expected: 2 }, /database "nakama" does not exist/],
  ['the databases cannot be listed', [dump, live], { expected: 2, failing: 'postgres' }, /out of shared memory/],
  ['the dump breaks off', [dump, live], { failing: 'nakama' }, /out of shared memory/],
  ['the replaced one breaks off', [dump, live], { args: ['--many', 'nakama_before_1', '57'], failing: 'nakama_before_1' }, /out of shared memory/],
  ['one of two breaks off', [dump, live, dump], { expected: 2, failing: 'nakama_before_2' }, /out of shared memory/],
  ['Nakama is running', [dump, live], { expected: 2, running: true }, /^Nakama is running/m],
  ['a guest came since, and nobody had played after the dump', [dump.copy().join('id-902'), dump], {}, unclear],
  ['a new server', [dump, new Db()], { args: ['--many', 'nakama_before_1', '60'] }, unclear],
  ['the disk is full', [dump, live], { expected: 2, noTmp: true }, /No space left/],
  ['not root', [dump, live], { expected: 2, root: false }, /^run as root$/m],
]) {
  const { stderr, ids } = deletedSince(databases, options);
  assert.equal(ids, null, what);
  assert.match(stderr, says, what);
}
{
  const { ids, stdout } = deletedSince([dump, few], { args: ['--many', 'nakama_before_1', '57'] });
  assert.equal(ids.length, 57);
  assert.ok(stdout.includes(`${people(4, 60).join('\n')}\nThe list is`), 'with --many it shows everybody');
}
assert.match(deletedSince([dump, few]).stdout, /^id-053\n\.\.\. and 7 more$/m);
for (const args of [[], ['nakama_before_1'], ['nakama', '0'], ['nakama_undone', '0'], ['nakama_before_1', 'two'], ['nakama_before_1', '1', '2'], ["nakama_before_1'", '1'], ['--many'], ['nakama_before_1', '2', '--many']]) {
  assert.equal(deletedSince([dump, live], { args }).status, 2, args.join(' '));
}

console.log('restore-postgres test ok');
