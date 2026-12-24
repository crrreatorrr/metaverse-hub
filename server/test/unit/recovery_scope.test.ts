// SRV-005: the one-time recovery code is hub-only. Game tokens reach third-party game pages
// through portals, so a game session must not mint (or redeem) the code.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const SID = '33333333-3333-4333-8333-333333333333';
const mod = loadModule();
const hub = { userId: USER, vars: { scope: 'hub' } };
const game = { userId: USER, vars: { scope: 'game', game: 'nobu', sid: SID, ranked: '0' } };

let created = 0;
mod.nk.onSql('game.recovery_create_checked(', () => {
  created += 1;
  return [{ result: '{}' }];
});
let consumed = 0;
mod.nk.onSql('game.recovery_consume', () => {
  consumed += 1;
  return [{ result: JSON.stringify({ error: 'recovery_invalid' }) }];
});

for (const rpc of ['recovery.create', 'recovery.redeem']) assert.ok(mod.registered.rpcs.has(rpc), `${rpc} registered`);

// A game session is refused before any code is made or read.
assert.equal(mod.call<{ error?: string }>('recovery.create', game, {}).error, 'not_hub_session');
assert.equal(created, 0, 'a game session never reaches recovery_create_checked');
assert.equal(
  mod.call<{ error?: string }>('recovery.redeem', game, { code: '0000-0000-0000-0000', deviceId: 'device-123' }).error,
  'not_hub_session',
);
assert.equal(consumed, 0, 'a game session never reaches recovery_consume');

// The hub session still mints a code.
const minted = mod.call<{ code?: string; error?: string }>('recovery.create', hub, {});
assert.equal(minted.error, undefined, JSON.stringify(minted));
assert.match(String(minted.code ?? ''), /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
assert.equal(created, 1);

console.log('recovery scope ok');
