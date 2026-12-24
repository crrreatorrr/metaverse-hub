// A game page's token must not change how the account is opened. Device and email log-ins mint hub
// scope, so linking one from a game session would turn that session into lasting hub access.
// server/test/dup/accounts.ts runs the same attacks against a real Nakama.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const USER = '11111111-1111-4111-8111-111111111111';
const SID = '33333333-3333-4333-8333-333333333333';
const mod = loadModule();
const hooks = ['BeforeLinkDevice', 'BeforeUnlinkDevice', 'BeforeLinkEmail', 'BeforeUnlinkEmail', 'BeforeDeleteAccount'];
const refused = { message: 'not_hub_session', code: 3 };
const hook = (name: string, vars: Record<string, string> | null, body: Record<string, unknown>) =>
  mod.before(`register${name}`, { userId: USER, vars }, body);

for (const name of hooks) {
  assert.throws(() => hook(name, { scope: 'game', game: 'nobu', sid: SID, ranked: '0' }, { id: 'device-123' }), refused, name);
  assert.throws(() => hook(name, {}, { id: 'device-123' }), refused, `${name} without a scope`);
  const own = { id: 'device-123', email: 'pat@example.com', password: 'correct horse' };
  // Nakama ignores what the hook of delete account gives back.
  assert.deepEqual(hook(name, { scope: 'hub' }, { ...own }), name === 'BeforeDeleteAccount' ? undefined : own, `${name} from the hub`);
}
// Outside accounts are not set up here, so nobody links or unlinks one, from the hub or from a game.
for (const provider of ['Apple', 'Facebook', 'FacebookInstantGame', 'GameCenter', 'Google', 'Steam']) {
  for (const name of [`BeforeLink${provider}`, `BeforeUnlink${provider}`]) {
    for (const vars of [{ scope: 'hub' }, { scope: 'game', game: 'nobu', sid: SID, ranked: '0' }] as Record<string, string>[]) {
      assert.throws(() => hook(name, vars, { token: 'any' }), { message: 'unauthenticated', code: 16 }, `${name} from ${vars.scope}`);
    }
  }
}
// Reserved ids stay refused for the hub too.
assert.throws(() => hook('BeforeLinkDevice', { scope: 'hub' }, { id: 'hub:someone' }));

console.log('login link scope ok');
