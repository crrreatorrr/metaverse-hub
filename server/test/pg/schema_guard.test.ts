// The migration runner against a database a newer release has already migrated (a rollback), and
// against databases it must still refuse. HubSchema.apply, real Postgres.
import assert from 'node:assert/strict';
import { count, freshPg } from './rig';

const pg = freshPg('schema_guard');
/** Boots a second module instance; '' when it starts, else everything it said. */
const boot = (): string => {
  try {
    return pg.reload().logger.lines.filter((line) => line.level === 'error').map((line) => line.message).join('\n');
  } catch (e) {
    return `${String(e)} ${String((e as { stderr?: unknown }).stderr ?? '')}`;
  }
};
const ledger = () => pg.run('SELECT id, checksum, applied_at FROM game.schema_migrations ORDER BY id').map((row) => ({ ...row }));
const add = (id: string, breaks = false) =>
  pg.run("INSERT INTO game.schema_migrations (id, checksum, breaks_older) VALUES ($1, 'x', $2)", [id, breaks]);
const drop = (id: string) => pg.run('DELETE FROM game.schema_migrations WHERE id = $1', [id]);

assert.equal(boot(), '', 'control: a second boot is clean');
const before = ledger();

// Rollback: the newer release added migrations this code has never seen. They are additive.
add('9998_newer_table');
add('9999_newer_index');
assert.equal(boot(), '', 'an older release boots on a newer additive schema');
assert.equal(count(pg, "SELECT 1 FROM game.schema_migrations WHERE id >= '9998'"), 2, 'and leaves the newer rows alone');

// The newer release said the older one cannot run on it.
add('99990_newer_breaking', true);
assert.match(boot(), /99990_newer_breaking is from a newer release that this one cannot run on/);
drop('99990_newer_breaking');

// Unknown history inside this code's own range is another branch, not a newer release.
for (const id of ['0050_someone_else', '0088_other_branch', 'manual']) {
  add(id);
  assert.match(boot(), new RegExp(`recorded but missing from code: ${id}`));
  drop(id);
}

// Code that still has work to do below the newer rows is refused too, as before.
const kept = before.at(-1)!;
const last = String(kept.id);
drop(last);
assert.match(boot(), new RegExp(`unapplied schema migration ${last} is older than the highest recorded migration 9999_newer_index`));
pg.run('INSERT INTO game.schema_migrations (id, checksum, applied_at) VALUES ($1, $2, $3::timestamptz)', [last, kept.checksum, kept.applied_at]);

// A changed checksum is still refused.
pg.run("UPDATE game.schema_migrations SET checksum = 'tampered' WHERE id = $1", [last]);
assert.match(boot(), /checksum mismatch/);
pg.run('UPDATE game.schema_migrations SET checksum = $2 WHERE id = $1', [last, kept.checksum]);

drop('9998_newer_table');
drop('9999_newer_index');
assert.equal(boot(), '');
assert.deepEqual(ledger(), before);

// A database from before the breaks_older column gets it on the next boot.
pg.run('ALTER TABLE game.schema_migrations DROP COLUMN breaks_older');
assert.equal(boot(), '');
assert.equal(count(pg, 'SELECT 1 FROM game.schema_migrations WHERE breaks_older'), 0);
console.log('pg schema guard ok');
