// Sproto Fighter `sproto_duel`: input masks, the HELLO fingerprint and the matchLoop guard.
// - Every button of the vendored simulation passes acceptInputs. Before, masks above 4095 were
//   dropped, so a batch holding Block (4096) stalled that seat and it forfeited 10 s later.
// - A HELLO with the pinned fingerprint starts the match; another fingerprint is cancelled
//   sim_mismatch and the cancel names the fingerprint the server expects.
// - A throw inside matchLoop ends the match through cancel (refund) instead of stopping it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadModule, plain, presence } from './harness';

const U0 = '00000000-0000-4000-8000-0000000000a0';
const U1 = '00000000-0000-4000-8000-0000000000a1';
const OP = { HELLO: 1, START: 2, INPUTS: 8, OUTCOME: 6, CANCEL: 7 };

const mod = loadModule();
const sim = mod.global.SPROTO_SIM_VERSION as string;
const Duel = mod.global.SprotoDuel as { MAX_INPUT_MASK: number };
const Sim = mod.global.SprotoSim as {
  ALL_INPUTS: number;
  PLAYABLE_FIGHTERS: string[];
  createState(fighter: string, mode: string, opponent: string): { winner: number | null; [key: string]: unknown };
  step(state: Record<string, unknown>, inputs: [number, number]): void;
};
const vendorUrl = new URL('../../modules/vendor/', import.meta.url);
const pin = JSON.parse(readFileSync(new URL('sproto-sim.pin.json', vendorUrl), 'utf8')) as { simVersion: string };

type DuelState = { phase: string; simFrame: number; inputBase: number; inputs: number[][]; game: string | null; wager: boolean; outcome: Record<string, unknown> | null };

// The input table in the vendored bundle (Fighter's src/sim/constants.ts `A`).
const table = /\bvar A = \{([^}]*)\}/.exec(readFileSync(new URL('sproto-sim.js', vendorUrl), 'utf8'));
assert.ok(table, 'vendor/sproto-sim.js has the input table `var A = {...}`');
const buttons = Object.fromEntries(table[1].split(',').map((pair) => {
  const [name, value] = pair.split(':').map((part) => part.trim());
  return [name, Number(value)];
})) as Record<string, number>;
assert.equal(buttons.block, 4096, 'Block is bit 4096');
assert.equal(Object.keys(buttons).length, 13);
const allInputs = Object.values(buttons).reduce((mask, bit) => mask | bit, 0);
assert.equal(Duel.MAX_INPUT_MASK, allInputs, 'MAX_INPUT_MASK is the simulation\'s ALL_INPUTS');
// The bundle exports ALL_INPUTS (Sproto-Fighter#96), so the hub's limit can't drift from it unseen.
assert.equal(Sim.ALL_INPUTS, Duel.MAX_INPUT_MASK, 'SprotoSim.ALL_INPUTS matches MAX_INPUT_MASK');

function playing(fighters: [string, string] = ['rivet', 'vela']) {
  const id = (mod.nk.matchCreate as (module: string, params: Record<string, string>) => string)(
    'sproto_duel', { players: JSON.stringify([U0, U1]), names: '{}', wager: '0', sim });
  const m = mod.driver(id);
  const a = presence(U0, 'a', `a-${id}`);
  const b = presence(U1, 'b', `b-${id}`);
  m.join([a, b], { vars: { scope: 'hub' } });
  m.loop([
    { sender: a, opCode: OP.HELLO, data: { fighter: fighters[0], stage: 'ranch', sim } },
    { sender: b, opCode: OP.HELLO, data: { fighter: fighters[1], stage: 'ranch', sim } },
  ]);
  return { m, a, b, state: () => m.state as DuelState };
}

// The pinned fingerprint is the bundle's, and a HELLO with it reaches START.
{
  assert.equal(pin.simVersion, sim, 'pin simVersion matches the bundle SPROTO_SIM_VERSION');
  const { m, state } = playing();
  assert.equal(state().phase, 'playing');
  const starts = m.dispatcher.sent<{ seat: number; fighters: string[] }>(OP.START);
  assert.deepEqual(plain(starts.map((s) => s.body.seat)).sort(), [0, 1]);
}

// Another fingerprint (the previous pin) is cancelled sim_mismatch and told the expected one.
{
  const id = (mod.nk.matchCreate as (module: string, params: Record<string, string>) => string)(
    'sproto_duel', { players: JSON.stringify([U0, U1]), names: '{}', wager: '0', sim: '418b43527f8e8935' });
  const m = mod.driver(id);
  const a = presence(U0, 'a', 'old-a');
  m.join([a], { vars: { scope: 'hub' } });
  m.loop([{ sender: a, opCode: OP.HELLO, data: { fighter: 'rivet', stage: 'ranch', sim: '418b43527f8e8935' } }]);
  const cancels = m.dispatcher.sent<Record<string, unknown>>(OP.CANCEL);
  assert.equal(cancels.length, 1);
  assert.deepEqual(plain(cancels[0]!.body), { status: 'cancelled', reason: 'sim_mismatch', seat: 0, expected: sim });
}

// One batch per input bit: each one is accepted and the server's frame count advances.
{
  const { m, a, b, state } = playing();
  const masks = [...Object.values(buttons), allInputs];
  masks.forEach((mask, frame) => {
    m.loop([
      { sender: a, opCode: OP.INPUTS, data: { start: frame, masks: [mask] } },
      { sender: b, opCode: OP.INPUTS, data: { start: frame, masks: [mask] } },
    ]);
    assert.equal(state().simFrame, frame + 1, `mask ${mask} advances the server frame`);
  });
  // Out-of-range masks are still refused: the seat does not advance.
  const before = state().simFrame;
  for (const bad of [allInputs + 1, -1, 1.5, '16', null]) {
    m.loop([
      { sender: a, opCode: OP.INPUTS, data: { start: before, masks: [bad] } },
      { sender: b, opCode: OP.INPUTS, data: { start: before, masks: [0] } },
    ]);
    assert.equal(state().simFrame, before, `mask ${JSON.stringify(bad)} is refused`);
  }
}

// A scripted duel that uses every button, Block included, settles with the winner the
// simulation computes for the same inputs (no forfeit from a stalled stream).
{
  const fighters: [string, string] = [Sim.PLAYABLE_FIGHTERS[0]!, Sim.PLAYABLE_FIGHTERS[1]!];
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const bits = Object.values(buttons);
  const local = Sim.createState(fighters[0], 'versus', fighters[1]);
  const script: [number, number][] = [];
  let usedBlock = false;
  for (let f = 0; f < 36000 && local.winner === null; f++) {
    // Seat 0 presses forward and attacks; seat 1 presses random buttons, Block often.
    const m0 = buttons.right! | (rand() < 0.5 ? buttons.heavy! : buttons.light!);
    let m1 = 0;
    for (const bit of bits) if (rand() < (bit === buttons.block ? 0.3 : 0.1)) m1 |= bit;
    if (m1 & buttons.block!) usedBlock = true;
    script.push([m0, m1]);
    Sim.step(local, [m0, m1]);
  }
  assert.ok(local.winner === 0 || local.winner === 1, `the scripted duel reaches a KO (winner ${local.winner})`);
  assert.ok(usedBlock);
  const { m, a, b, state } = playing(fighters);
  for (let f = 0; f < script.length && state().phase === 'playing'; f += 6) {
    const chunk = script.slice(f, f + 6);
    m.loop([
      { sender: a, opCode: OP.INPUTS, data: { start: f, masks: chunk.map((p) => p[0]) } },
      { sender: b, opCode: OP.INPUTS, data: { start: f, masks: chunk.map((p) => p[1]) } },
    ]);
  }
  const outcome = state().outcome as { status: string; reason: string; winnerSeat: number };
  assert.equal(outcome.reason, 'verified', JSON.stringify(outcome));
  assert.equal(outcome.winnerSeat, local.winner);
  assert.equal(state().simFrame, script.length);
}

// A throw inside matchLoop ends the match through cancel: CANCEL to both, refund asked for.
{
  const { m, a, b, state } = playing();
  state().wager = true; // the refund path runs only for wagers
  state().game = '{not json';
  mod.nk.sqlCalls.length = 0;
  m.dispatcher.clear();
  const alive = m.loop([
    { sender: a, opCode: OP.INPUTS, data: { start: 0, masks: [0] } },
    { sender: b, opCode: OP.INPUTS, data: { start: 0, masks: [0] } },
  ]);
  assert.equal(alive, true, 'the loop answered instead of throwing');
  assert.deepEqual(plain(state().outcome), { status: 'cancelled', reason: 'server_error', seat: null });
  assert.equal(m.dispatcher.sent(OP.CANCEL).length, 1);
  assert.ok(mod.nk.sqlCalls.some((c) => /sproto_wager_refund/.test(c.sql) && c.args[1] === 'server_error'), 'the wager is refunded');
  assert.ok(mod.logger.lines.some((l) => /loop error/.test(l.message)), 'the error is logged');
  assert.equal(m.ticks(60), false, 'the match ends after the linger');
}

console.log('sproto_duel input, fingerprint and guard tests ok');
