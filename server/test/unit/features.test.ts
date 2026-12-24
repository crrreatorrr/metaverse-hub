// The feature list in profile.get (docs/contracts/registry-sdk-touch.md §3.1). An area names its
// feature once, at the top level of its own file; a feature with a flag is listed only for a
// player whose flag is on. The list hides menus. Each RPC still checks its own flag.
import assert from 'node:assert/strict';
import { loadModule, plain, type LoadedModule } from './harness';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';

interface FeaturesNs {
  add(name: string, ...flags: string[]): void;
  list(nk: unknown, userId: string, logger: unknown): string[];
}
interface Row { state: string; allowlist?: string[] }

function load(rows: Record<string, Row> = {}): { mod: LoadedModule; features: FeaturesNs } {
  const mod = loadModule();
  mod.nk.onSql('FROM game.server_flags', (args) => {
    const row = rows[String(args[0])];
    return row ? [{ result: JSON.stringify({ state: row.state, allowlist: row.allowlist ?? [], percent: 0 }) }] : [];
  });
  mod.nk.onSql(/game\.verse_wallet/, [{ result: JSON.stringify({ balance: 0, earned: [] }) }]);
  mod.nk.onSql(/epoch FROM now\(\)/, [{ ms: '1700000000000' }]);
  return { mod, features: mod.global.HubFeatures as FeaturesNs };
}
const list = (mod: LoadedModule, features: FeaturesNs, user = U1) => plain(features.list(mod.nk, user, mod.logger));

// Without a flag a feature is always there, and the order is the order in which they were added.
{
  const { mod, features } = load();
  const before = list(mod, features);
  features.add('zeta.v1');
  features.add('alpha.v1');
  assert.deepEqual(list(mod, features), [...before, 'zeta.v1', 'alpha.v1']);
}

// With a flag it is decided for each player: an allowlisted tester sees it, nobody else does.
{
  const { mod, features } = load({ t_open: { state: 'on' }, t_shut: { state: 'off' }, t_some: { state: 'allowlist', allowlist: [U2] } });
  const before = list(mod, features);
  features.add('open.v1', 't_open');
  features.add('shut.v1', 't_shut');
  features.add('some.v1', 't_some');
  features.add('norow.v1', 't_missing');
  assert.deepEqual(list(mod, features, U1), [...before, 'open.v1']);
  assert.deepEqual(list(mod, features, U2), [...before, 'open.v1', 'some.v1']);
  // With two flags both have to be on, in whichever order they stand.
  features.add('both.v1', 't_open', 't_some');
  features.add('turned.v1', 't_some', 't_open');
  features.add('half.v1', 't_open', 't_shut');
  assert.deepEqual(list(mod, features, U1), [...before, 'open.v1']);
  assert.deepEqual(list(mod, features, U2), [...before, 'open.v1', 'some.v1', 'both.v1', 'turned.v1']);
}

// A flag that cannot be read counts as off, and the rest of the list still works.
{
  const { mod, features } = load();
  const before = list(mod, features);
  mod.nk.onSql('FROM game.server_flags', () => { throw new Error('connection refused'); });
  features.add('dark.v1', 't_broken');
  features.add('plain.v1');
  assert.deepEqual(list(mod, features), [...before, 'plain.v1']);
}

// One name belongs to one area, and a name the SDK cannot match is a mistake in the code.
{
  const { features } = load();
  features.add('once.v1');
  assert.throws(() => features.add('once.v1'), /once\.v1/);
  assert.throws(() => features.add('once.v1', 't_flag'), /once\.v1/);
  assert.throws(() => features.add('No Version'), /No Version/);
  // An area that names its flag before that line has run passes undefined. That must not mean "no flag".
  for (const flag of [undefined, '', 'Not A Key']) {
    assert.throws(() => features.add('unset.v1', flag as string), /flag.*unset\.v1/);
    assert.throws(() => features.add('unset.v1', 't_flag', flag as string), /flag.*unset\.v1/);
  }
}

// profile.get carries the list, for a hub session and a game session, and for its own caller.
{
  const { mod, features } = load({ t_some: { state: 'allowlist', allowlist: [U2] } });
  features.add('some.v1', 't_some');
  features.add('all.v1');
  const hub = { scope: 'hub' };
  const game = { scope: 'game', game: 'nobu', sid: SID, ranked: '0' };
  const read = (userId: string, vars: Record<string, string>) => mod.call<{ features: string[]; playerId: string }>('profile.get', { userId, vars }, {});
  for (const vars of [hub, game]) {
    assert.equal(read(U1, vars).playerId, U1);
    assert.deepEqual(read(U1, vars).features, list(mod, features, U1));
    assert.ok(!read(U1, vars).features.includes('some.v1'));
    assert.ok(read(U2, vars).features.includes('some.v1'), 'the flag is read for the caller');
    assert.ok(read(U2, vars).features.includes('all.v1'));
  }
}

console.log('features: ok');
