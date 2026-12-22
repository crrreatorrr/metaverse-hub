// save.put compare-and-set (SRV-006 / OW-024): `save.get` and `save.put` name the stored
// object's version, and a put that names `ifVersion` is refused with `save_conflict` (and the
// current copy) when the cloud save changed since that version was read. A put without
// `ifVersion` (every SDK up to 0.12.0) still replaces the save, as before.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const GAME = 'nobu';
const game = (userId = A, g = GAME) => ({ userId, vars: { scope: 'game', game: g, sid: SID } });

type Save = { data: Record<string, unknown> | null; updatedAt: number; version?: string };
type Answer = Save & { error?: string; message?: string };

const mod = loadModule();
mod.nk.onSql(/epoch FROM now\(\)/, () => [{ ms: '1700000000000' }]);
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const get = (ctx = game()) => plain(mod.call<Save>('save.get', ctx, {}));
const put = (body: Record<string, unknown>, ctx = game()) => plain(mod.call<Answer>('save.put', ctx, body));

// No save yet: the answer keeps its old shape (no version).
assert.deepEqual(get(), { data: null, updatedAt: 0 });

// ifVersion "" means "there is no save yet": the first device's write passes, a second refuses.
{
  const first = put({ data: { level: 1 }, ifVersion: '' });
  assert.equal(first.error, undefined, JSON.stringify(first));
  assert.equal(typeof first.version, 'string');
  assert.ok(first.version);
  const read = get();
  assert.deepEqual(read.data, { level: 1 });
  assert.equal(read.version, first.version, 'save.get names the version save.put wrote');

  const late = put({ data: { level: 0 }, ifVersion: '' });
  assert.equal(late.error, 'save_conflict');
  assert.deepEqual(late.data, { level: 1 }, 'the refusal carries the current save');
  assert.equal(late.version, first.version);
  assert.deepEqual(get().data, { level: 1 }, 'a refused put changes nothing');
}

// Accept: a put based on the current version replaces the save and names the new version.
// Refuse: a put based on an older version is refused with the current copy.
{
  const base = get();
  const next = put({ data: { level: 2 }, ifVersion: base.version });
  assert.equal(next.error, undefined, JSON.stringify(next));
  assert.notEqual(next.version, base.version);
  assert.deepEqual(next.data, { level: 2 });

  const stale = put({ data: { level: 1, stale: true }, ifVersion: base.version });
  assert.equal(stale.error, 'save_conflict');
  assert.equal(typeof stale.message, 'string');
  assert.deepEqual(stale.data, { level: 2 });
  assert.equal(stale.version, next.version);
  assert.equal(stale.updatedAt, 1700000000000);
  assert.deepEqual(get().data, { level: 2 });
}

// Legacy: a put without ifVersion (SDK 0.12.0 and older) still overwrites whatever is stored.
{
  const legacy = put({ data: { level: 1, legacy: true } });
  assert.equal(legacy.error, undefined, JSON.stringify(legacy));
  assert.deepEqual(get().data, { level: 1, legacy: true });
  assert.equal(typeof legacy.version, 'string', 'the legacy answer gains a version, which old SDKs ignore');
}

// A race between the read and the write (another device wrote in between) is still refused:
// the storage write carries the version, so Nakama's own check catches it.
{
  const base = get();
  type Write = (objects: Record<string, unknown>[]) => unknown;
  const realWrite = (mod.nk.storageWrite as Write).bind(mod.nk);
  let raced = false;
  mod.nk.storageWrite = ((objects: Record<string, unknown>[]) => {
    if (!raced) {
      raced = true;
      realWrite([{ collection: 'game_save', key: GAME, userId: A, value: { data: { level: 9 }, updatedAt: 1 }, permissionRead: 1, permissionWrite: 0 }]);
    }
    return realWrite(objects);
  }) as Write;
  try {
    const lost = put({ data: { level: 3 }, ifVersion: base.version });
    assert.equal(lost.error, 'save_conflict', JSON.stringify(lost));
    assert.deepEqual(lost.data, { level: 9 });
  } finally {
    mod.nk.storageWrite = realWrite;
  }
  assert.deepEqual(get().data, { level: 9 });
}

// Bad ifVersion values are refused before anything is written; saves stay per game.
{
  assert.equal(put({ data: { level: 4 }, ifVersion: 3 }).error, 'bad_save');
  assert.equal(put({ data: { level: 4 }, ifVersion: 'x'.repeat(200) }).error, 'bad_save');
  assert.deepEqual(get().data, { level: 9 });
  assert.deepEqual(get(game(A, 'sproto-arcade')), { data: null, updatedAt: 0 });
  assert.equal(put({ data: { a: 1 }, ifVersion: '' }, game(A, 'sproto-arcade')).error, undefined);
}

// Over the limit is `save_too_large` however far over it is (HUB-51), and nothing is written.
{
  const before = get();
  const sized = (bytes: number) => ({ data: { s: 'x'.repeat(bytes - '{"s":""}'.length) } });
  for (const bytes of [16_385, 17_000, 60_000]) assert.equal(put(sized(bytes)).error, 'save_too_large', String(bytes));
  assert.deepEqual(get(), before);
  assert.equal(put(sized(16_384)).error, undefined, 'exactly the limit is accepted');
}

console.log('save_cas tests ok');
