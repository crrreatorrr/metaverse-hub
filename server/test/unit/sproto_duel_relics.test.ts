// Sproto Fighter: a fighter that another game's Relic unlocks may only enter an online duel for an
// account that owns the Relic. The browser's own lock is not proof; any client can send any HELLO.
// The rule is Sproto-Fighter's src/hub/roster.ts, mirrored in modules/src/games/fighter_relics.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence } from './harness';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const OP = { HELLO: 1, START: 2, CANCEL: 7 };
const FOUR_LIGHTS = ['hpos10i_core', 'genesis_shard', 'cones_tip', 'tinubu_crown'];

/** Both players say HELLO; each owns the Relics listed for them. */
function duel(fighters: [string, string], relics: [string[], string[]], wager: boolean, readFails = false) {
  const mod = loadModule();
  const sim = String(mod.global.SPROTO_SIM_VERSION);
  for (const id of [A, B]) mod.nk.accounts.set(id, { user: { userId: id, username: id.slice(0, 4) }, email: `${id.slice(0, 4)}@example.com` });
  mod.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }]);
  mod.nk.onSql('sproto_wager_hold', () => [{ r: JSON.stringify({ wagerId: 'w1', status: 'held', stake: 10 }) }]);
  mod.nk.onSql('FROM game.relic_claim', (args) => {
    if (readFails) throw new Error('database is down');
    return [{ result: JSON.stringify(relics[String((args as unknown[])[0]) === A ? 0 : 1]) }];
  });
  const match = mod.startMatch('sproto_duel', { players: JSON.stringify([A, B]), names: '{}', wager: wager ? '1' : '0', sim });
  const a = presence(A, 'ada');
  const b = presence(B, 'bea');
  match.join([a, b]);
  mod.nk.sqlCalls.length = 0; // the migrations at boot name these functions too
  match.loop([
    { sender: a, opCode: OP.HELLO, data: { fighter: fighters[0], stage: 'ranch', sim } },
    { sender: b, opCode: OP.HELLO, data: { fighter: fighters[1], stage: 'ranch', sim } },
  ]);
  return {
    started: match.dispatcher.sent(OP.START).length === 2,
    cancel: plain(match.dispatcher.sent<{ status: string; reason: string; seat: number | null }>(OP.CANCEL)[0]?.body),
    held: mod.nk.sqlCalls.some((call) => call.sql.includes('sproto_wager_hold')),
    relicReads: mod.nk.sqlCalls.filter((call) => call.sql.includes('FROM game.relic_claim')).length,
  };
}

const locked: [fighter: string, relics: string[]][] = [
  ['sproto2616', ['hpos10i_core']],
  ['sproto3215', ['genesis_shard']],
  ['sproto3152', ['cones_tip']],
  ['sproto3152', ['breakwater_coin']], // the Coin gives what Cone's Tip gives
  ['captain', ['tinubu_crown']],
  ['sproto1870', FOUR_LIGHTS],
];

for (const wager of [false, true]) {
  const kind = wager ? 'wagered' : 'free';
  for (const [fighter, relics] of locked) {
    // Attack: seat 0, then seat 1, picks a fighter it owns no Relic for.
    for (const seat of [0, 1] as const) {
      const fighters: [string, string] = seat === 0 ? [fighter, 'rivet'] : ['rivet', fighter];
      const own: [string[], string[]] = seat === 0 ? [[], relics] : [relics, []];
      const refused = duel(fighters, own, wager);
      assert.deepEqual(refused.cancel, { status: 'cancelled', reason: 'fighter_locked', seat }, `${kind} ${fighter} seat ${seat}`);
      assert.equal(refused.started, false);
      assert.equal(refused.held, false, `${kind} ${fighter}: no stake is taken`);
    }
    const owner = duel([fighter, 'rivet'], [relics, []], wager);
    assert.equal(owner.started, true, `${kind} ${fighter} owner plays: ${JSON.stringify(owner.cancel)}`);
    assert.equal(owner.held, wager);
  }
  // Error 333 needs all four; the Coin does not stand in for Cone's Tip there.
  for (const missing of FOUR_LIGHTS) {
    const three = FOUR_LIGHTS.filter((id) => id !== missing);
    assert.equal(duel(['sproto1870', 'rivet'], [[...three, 'breakwater_coin'], []], wager).cancel?.reason, 'fighter_locked', `without ${missing}`);
  }
  // Another Relic is not the right Relic.
  assert.equal(duel(['captain', 'rivet'], [['cones_tip', 'tidebreaker_belt'], []], wager).cancel?.reason, 'fighter_locked');
  // Every other fighter needs no Relic, and none is read for them.
  const open = duel(['rivet', 'vela'], [[], []], wager);
  assert.equal(open.started, true);
  assert.equal(open.relicReads, 0);
  // If the Relics cannot be read the duel does not start, and no stake is taken.
  const down = duel(['captain', 'rivet'], [['tinubu_crown'], []], wager, true);
  assert.deepEqual([down.started, down.held, down.cancel?.reason], [false, false, 'server_error']);
}

// The list names real fighters: a typo here would leave one unlocked.
{
  const mod = loadModule();
  const playable = (mod.global.SprotoSim as { PLAYABLE_FIGHTERS: string[] }).PLAYABLE_FIGHTERS;
  const needs = plain((mod.global.FighterRelics as { NEEDS: Record<string, string[][]> }).NEEDS);
  assert.deepEqual(Object.keys(needs).sort(), [...new Set(locked.map(([fighter]) => fighter))].sort());
  for (const fighter of Object.keys(needs)) assert.ok(playable.includes(fighter), fighter);
}

console.log('sproto duel relic fighters ok');
