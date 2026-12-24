// The note that a game's device progress was imported (docs/contracts/sign-in-import.md §5): once per game
// and account, for the game in the token, and nothing else. That the first answer stays is Postgres's
// business: server/test/pg/identity.test.ts. That nothing is granted: server/test/dup/accounts.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, type CtxInput } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const GUEST = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';
type Answer = { error?: string } & Record<string, unknown>;
const inGame = (game: string, userId = USER): CtxInput => ({ userId, vars: { scope: 'game', game, sid: SID, ranked: '0' } });

const mod = loadModule();
const stored = new Map<string, string>();
mod.nk.onSql(/^SELECT u\.username AS name, \(SELECT p\.decision FROM game\.progress_import/, (args) => {
  assert.match(mod.nk.sqlCalls.at(-1)!.sql, /COALESCE\(u\.email, ''\) <> ''/, 'a guest has no email');
  return args[0] === USER ? [{ name: 'pat', decision: stored.get(`${args[0]}/${args[1]}`) ?? null }] : [];
});
mod.nk.onSql(/^INSERT INTO game\.progress_import/, (args) => {
  const key = `${args[0]}/${args[1]}`;
  if (stored.has(key)) return [];
  stored.set(key, 'imported');
  return [{ result: 1 }];
});
const get = (who: CtxInput, body: unknown = {}) => plain(mod.call<Answer>('account.import_get', who, body));
const decide = (who: CtxInput, body: unknown = { decision: 'imported' }) => plain(mod.call<Answer>('account.import_decide', who, body));

assert.deepEqual(get(inGame('nobu')), { decision: null, name: 'pat' });
const started = mod.nk.sqlCalls.length;
assert.deepEqual(decide(inGame('nobu'), { decision: 'imported', game: 'sproto', userId: GUEST, tickets: 500 }), { decision: 'imported', first: true });
assert.deepEqual([...stored.keys()], [`${USER}/nobu`], 'the game and the account come from the token');
assert.deepEqual(decide(inGame('nobu')), { decision: 'imported', first: false });
assert.deepEqual(get(inGame('nobu')), { decision: 'imported', name: 'pat' });
assert.deepEqual(get(inGame('sproto')), { decision: null, name: 'pat' }, 'each game on its own');
// It writes its one row, and touches no other table and no storage.
const written = mod.nk.sqlCalls.slice(started).filter((c) => !/^SELECT/.test(c.sql));
assert.ok(written.length === 2 && written.every((c) => /^INSERT INTO game\.progress_import .* ON CONFLICT \(user_id, game_id\) DO NOTHING/.test(c.sql)), JSON.stringify(written));
assert.equal([...mod.nk.storage.keys()].some((key) => key.includes(USER)), false);

// "Not mine" and "later" are the page's business and are never stored.
for (const decision of ['declined', 'later', '', null, undefined, true]) assert.equal(decide(inGame('sproto'), { decision }).error, 'bad_decision', String(decision));
assert.equal(decide(inGame('sproto'), '[]').error, 'bad_json');
// A guest signs in first. A hub login names no game.
for (const run of [get, decide]) {
  assert.equal(run(inGame('nobu', GUEST)).error, 'sign_in_required');
  assert.equal(run({ userId: USER, vars: { scope: 'hub' } }).error, 'not_game_session');
  assert.equal(run(inGame('no-such-game')).error, 'not_game_session');
  assert.equal(run({}).error, 'unauthorized');
}
assert.equal(stored.size, 1);

console.log('identity import: ok');
