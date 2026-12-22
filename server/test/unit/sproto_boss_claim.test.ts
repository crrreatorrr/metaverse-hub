// DUEL-ON-004 (minimum): a Sproto Duel story-boss claim (`sproto.boss_defeated`) is paid only when
// the claimed fight is at least the shortest possible boss fight and the game session is at least
// that old. A forged `elapsed: 1` from a fresh session paid 20 Tickets plus a relic or pet. The
// server still does not replay the fight (DUEL-004), so this only stops the naive claim.
// The fight time is always checked; the session age only with the server flag trust_sproto_boss_claim.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const U = '00000000-0000-4000-8000-0000000000d4';
const SID = '00000000-0000-4000-9000-0000000000d4';
const ctx = (game: string) => ({ userId: U, vars: { scope: 'game', game, sid: SID } });

function load(ageS: number, flagOn = true) {
  const mod = loadModule();
  mod.nk.onSql(/FROM game\.server_flags/, (args) => (flagOn && String((args as unknown[])[0]) === 'trust_sproto_boss_claim' ? [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }] : []));
  const applied: unknown[][] = [];
  mod.nk.onSql(/game\.apply_event/, (args) => {
    applied.push(args as unknown[]);
    return [{ result: JSON.stringify({ tickets: 20 }) }];
  });
  mod.nk.onSql(/opened_at\)\)::float8/, () => [{ age: String(ageS) }]);
  mod.nk.onSql(/extract\(epoch FROM now\(\)\) \* 1000/, () => [{ ms: '1000000' }]);
  return { mod, applied };
}

type Answer = { error?: string; retryAt?: number; tickets?: number };
const claim = (mod: ReturnType<typeof load>['mod'], data: Record<string, unknown>, key: string, game = 'sproto', eventId = 'sproto.boss_defeated') =>
  mod.call<Answer>('session.event', ctx(game), { eventId, data, key });

{
  // Flag off (no row, as in production): the fight time is still checked, the session age is not.
  const { mod, applied } = load(1, false);
  for (const [i, elapsed] of [1, 14.9, 0, -5, NaN, '90', undefined].entries()) {
    assert.equal(claim(mod, { boss: 'tinubu', elapsed }, `off-${i}`).error, 'implausible', String(elapsed));
  }
  assert.equal(applied.length, 0);
  // The shortest fight possible in the sim is 30 s; the limit itself passes too.
  for (const elapsed of [15, 30]) assert.equal(claim(mod, { boss: 'sahil', elapsed }, `off-ok-${elapsed}`).error, undefined);
  assert.equal(applied.length, 2);
}
{
  // A claimed fight of 1 s (or 0.1 s) is refused and nothing is applied.
  const { mod, applied } = load(600);
  assert.equal(claim(mod, { boss: 'tinubu', elapsed: 1 }, 'k1').error, 'implausible');
  assert.equal(claim(mod, { boss: 'obama', elapsed: 0.1 }, 'k2').error, 'implausible');
  // No elapsed at all, or not a number.
  assert.equal(claim(mod, { boss: 'sahil' }, 'k3').error, 'implausible');
  assert.equal(claim(mod, { boss: 'agent', elapsed: '90' }, 'k4').error, 'implausible');
  assert.equal(applied.length, 0, 'no refused claim reaches game.apply_event');
}
{
  // A plausible fight from a session younger than the shortest fight: too_soon, with retryAt, so the
  // SDK keeps it queued and sends it again (an award carried over from an earlier session still lands).
  const { mod, applied } = load(3);
  const r = claim(mod, { boss: 'broccoli', elapsed: 95 }, 'k5');
  assert.equal(r.error, 'too_soon');
  assert.equal(typeof r.retryAt, 'number');
  assert.ok(r.retryAt! > 1000000, 'retryAt is after now');
  assert.equal(applied.length, 0);
}
{
  // A plausible fight from a session old enough is applied as before.
  const { mod, applied } = load(200);
  assert.equal(claim(mod, { boss: 'tinubu', elapsed: 140 }, 'k6').error, undefined);
  assert.equal(applied.length, 1);
}
{
  // Other events and other games are untouched.
  const { mod, applied } = load(1);
  assert.equal(claim(mod, { boss: 'deathbot', elapsed: 1 }, 'k7', 'nobu', 'nobu.boss_defeated').error, undefined);
  assert.equal(claim(mod, { elapsed: 1 }, 'k8', 'sproto', 'sproto.something_else').error, undefined);
  assert.equal(applied.length, 2);
}
console.log('sproto boss claim ok');
