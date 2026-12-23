// The 18+ answer (docs/contracts/sign-in-import.md §6): who may store it, and the gate on portal.enter in
// both states of its flag. That a repeated yes keeps the first time: server/test/pg/identity.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, type CtxInput, type LoadedModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const SID = '33333333-3333-4333-8333-333333333333';
type Answer = { error?: string; message?: string } & Record<string, unknown>;
const hub: CtxInput = { userId: USER, vars: { scope: 'hub', auth_at: '1799999000' } };
const inGame = (game: string): CtxInput => ({ userId: USER, vars: { scope: 'game', game, sid: SID, ranked: '0' } });

function load(opts: { flag?: string; matureOk?: boolean } = {}): LoadedModule {
  const mod = loadModule();
  mod.nk.onSql('FROM game.server_flags', (args) => (args[0] === 'portal_mature_gate' ? [{ result: JSON.stringify({ state: opts.flag ?? 'off', allowlist: [], percent: 0 }) }] : []));
  mod.nk.onSql(/^SELECT 1 AS result FROM game\.account_identity .* mature_ok_at IS NOT NULL$/, () => (opts.matureOk ? [{ result: 1 }] : []));
  mod.nk.onSql(/hub_gate/, [{ result: '[]' }]);
  mod.nk.onSql(/epoch FROM now\(\)/, [{ ms: '1800000000000' }]);
  mod.nk.onSql('game.claim_portal_rate(', [{ result: '{"ok":true}' }]);
  mod.nk.onSql('game.open_portal(', [{ result: '{"ok":true,"exp":1800000060}' }]);
  return mod;
}
const registry = load().global.GameRegistry as { liveIds(): string[]; get(id: string): { id: string; mature: boolean } };
const games = [...registry.liveIds()].map((id) => registry.get(id));
const adult = games.filter((g) => g.mature).map((g) => g.id);
assert.deepEqual(adult, ['peoples-bitcoin'], 'the registry says which');

// ---- account.mature_set
{
  const mod = load();
  let refused = false;
  const stored: unknown[][] = [];
  mod.nk.onSql('INSERT INTO game.account_identity AS i (user_id, mature_ok_at)', (args) => { stored.push([...args]); return refused ? [] : [{ result: 1 }]; });
  const set = (who: CtxInput, body: unknown) => plain(mod.call<Answer>('account.mature_set', who, body));
  assert.deepEqual(set(hub, { ok: true }), { matureOk: true });
  assert.deepEqual(set(hub, { ok: false }), { matureOk: false });
  assert.deepEqual(set(inGame('peoples-bitcoin'), { ok: true }), { matureOk: true });
  assert.deepEqual(stored, [[USER, true, 1799999000], [USER, false, 1799999000], [USER, true, null]]);
  for (const { id } of games.filter((g) => !g.mature)) assert.equal(set(inGame(id), { ok: true }).error, 'wrong_scope', id);
  for (const ok of ['true', 1, null, undefined]) assert.equal(set(hub, { ok }).error, 'bad_json', String(ok));
  assert.equal(set({}, { ok: true }).error, 'unauthorized');
  assert.equal(stored.length, 3);
  refused = true;
  assert.equal(set(hub, { ok: true }).error, 'unauthorized', 'a login from before a reset');
}

// ---- portal.enter: only with the flag on, only for an 18+ game, only without a yes
for (const flag of ['off', 'on']) {
  for (const matureOk of [false, true]) {
    for (const game of ['peoples-bitcoin', 'nobu']) {
      const mod = load({ flag, matureOk });
      const answer = plain(mod.call<Answer>('portal.enter', hub, { game }));
      const refused = flag === 'on' && game === 'peoples-bitcoin' && !matureOk;
      assert.equal(answer.error, refused ? 'mature_required' : undefined, `${flag} ${matureOk} ${game}: ${JSON.stringify(answer)}`);
      assert.equal(mod.nk.sqlCalls.some((c) => c.sql.startsWith('SELECT game.open_portal(')), !refused, 'a refused call closes no other game');
    }
  }
}

console.log('identity mature: ok');
