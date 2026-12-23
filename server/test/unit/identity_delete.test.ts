// Deleting an account (docs/contracts/sign-in-import.md §4.10): the note before, the clean-up after, and
// the hourly run that finishes what failed. What goes and what stays: server/test/pg/identity_erase.test.ts.
import assert from 'node:assert/strict';
import { loadModule, type CtxInput, type LoadedModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const OLD = '22222222-2222-4222-8222-222222222222';
const OLDER = '33333333-3333-4333-8333-333333333333';
const hub: CtxInput = { userId: USER, vars: { scope: 'hub' } };

interface World { mod: LoadedModule; users: Set<string>; notes: Set<string>; erased: string[]; fail: Set<string>; due: boolean }
function world(): World {
  const mod = loadModule();
  const w: World = { mod, users: new Set([USER]), notes: new Set(), erased: [], fail: new Set(), due: false };
  mod.nk.onSql('INSERT INTO game.account_erase', (args) => { w.notes.add(String(args[0])); return []; });
  mod.nk.onSql('SELECT EXISTS (SELECT 1 FROM users WHERE id', (args) => [{ result: String(w.users.has(String(args[0]))) }]);
  mod.nk.onSql(/^SELECT game\.account_erase_run\(/, (args) => {
    const id = String(args[0]);
    if (w.fail.has(id)) throw new Error('lock timeout');
    w.erased.push(id);
    w.notes.delete(id);
    return [{ result: 'true' }];
  });
  mod.nk.onSql(/^UPDATE game\.maint_sweep .* name = 'account_erase'/, () => {
    const claimed = w.due;
    w.due = false;
    return claimed ? [{ name: 'account_erase' }] : [];
  });
  mod.nk.onSql(/^SELECT e\.user_id::text AS user_id FROM game\.account_erase/, () => [...w.notes].filter((id) => !w.users.has(id)).map((user_id) => ({ user_id })));
  mod.nk.onSql('SELECT game.social_erase(', [{ result: '{}' }]);
  mod.nk.onSql(/hub_gate/, [{ result: '[]' }]);
  mod.nk.onSql(/epoch FROM now\(\)/, [{ ms: '1800000000000' }]);
  mod.nk.onSql('game.claim_portal_rate(', [{ result: '{"ok":true}' }]);
  mod.nk.onSql('game.open_portal(', [{ result: '{"ok":true,"exp":1800000060}' }]);
  return w;
}
const after = (w: World, ctx = hub) => (w.mod.registered.other.get('registerAfterDeleteAccount') as (...args: unknown[]) => void)(w.mod.ctx(ctx), w.mod.logger, w.mod.nk);
const enter = (w: World) => w.mod.call<{ ticket?: string; error?: string }>('portal.enter', hub, { game: 'nobu' });

// Before Nakama deletes: only a note. After: the clean-up, which removes the note.
{
  const w = world();
  w.mod.before('registerBeforeDeleteAccount', hub, {});
  assert.deepEqual([[...w.notes], w.erased], [[USER], []]);
  // Nakama failed, and the hook ran anyway (it does not, but the function must not depend on it).
  after(w);
  assert.deepEqual(w.erased, [], 'never for an account that still exists');
  w.users.delete(USER);
  after(w);
  assert.deepEqual([[...w.notes], w.erased], [[], [USER]]);
}

// The clean-up fails: the error is logged, the note stays, and the hourly run finishes the job.
{
  const w = world();
  w.mod.before('registerBeforeDeleteAccount', hub, {});
  w.users.delete(USER);
  w.fail.add(USER);
  after(w);
  assert.ok(w.mod.logger.lines.some((l) => l.level === 'error' && l.message.includes(USER)));
  assert.deepEqual([[...w.notes], w.erased], [[USER], []]);
  w.fail.clear();
  w.users.add(USER); // somebody else enters a game; the same id only keeps this test short
  w.notes = new Set([OLD, OLDER]);
  assert.ok(enter(w).ticket);
  assert.deepEqual(w.erased, [], 'not yet: once an hour');
  w.due = true;
  w.fail.add(OLD);
  assert.ok(enter(w).ticket, 'a failing clean-up is not in the way of the player who starts it');
  assert.deepEqual([w.erased, [...w.notes]], [[OLDER], [OLD]], 'one that fails does not stop the next');
  w.fail.clear();
  const purged = () => w.mod.nk.sqlCalls.filter((c) => /^DELETE FROM game\.account_mail WHERE created_at < now\(\) - interval '1 day'$/.test(c.sql)).length;
  assert.equal(purged(), 1, 'old mail rows go even when no mail worker runs');
  w.due = true;
  assert.ok(enter(w).ticket);
  assert.deepEqual([w.erased, purged()], [[OLDER, OLD], 2]);
}

// Even the list being unreadable does not stop the player.
{
  const w = world();
  w.mod.nk.onSql(/^UPDATE game\.maint_sweep .* name = 'account_erase'/, () => { throw new Error('away'); });
  assert.ok(enter(w).ticket);
  assert.ok(w.mod.logger.lines.some((l) => l.level === 'error' && l.message.startsWith('account erase sweep failed')));
}

console.log('identity delete: ok');
