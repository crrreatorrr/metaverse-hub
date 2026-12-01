// Sproto Fighter `sproto_duel`: a second socket of the same player (a reconnect, or another tab)
// takes over the seat. The old socket is kicked, its later leave does not count as the player
// leaving, and its messages are ignored. Before, the old socket's leave set present[user] = null
// and the live player forfeited (10 Tickets with a wager) RECONNECT ticks later.
import assert from 'node:assert/strict';
import { loadModule, plain, presence } from './harness';

const U0 = '00000000-0000-4000-8000-000000000000';
const U1 = '00000000-0000-4000-8000-000000000001';
const OP = { HELLO: 1, INPUTS: 8, OUTCOME: 6, CANCEL: 7 };

const mod = loadModule();
const sim = mod.global.SPROTO_SIM_VERSION as string;
const create = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;

function playing() {
  const id = create('sproto_duel', { players: JSON.stringify([U0, U1]), names: '{}', wager: '0', sim });
  const m = mod.driver(id);
  const a = presence(U0, 'a', 'a1');
  const b = presence(U1, 'b', 'b1');
  m.join([a, b], { vars: { scope: 'hub' } });
  m.loop([
    { sender: a, opCode: OP.HELLO, data: { fighter: 'rivet', stage: 'ranch', sim } },
    { sender: b, opCode: OP.HELLO, data: { fighter: 'vela', stage: 'ranch', sim } },
  ]);
  assert.equal((m.state as { phase: string }).phase, 'playing');
  return { m, a, b };
}

// The old socket drops after the new one joined: the duel goes on.
{
  const { m, a, b } = playing();
  const a2 = presence(U0, 'a', 'a2');
  m.join([a2], { vars: { scope: 'hub' } });
  assert.deepEqual(plain(m.dispatcher.kicks.flat().map((p) => p.sessionId)), ['a1'], 'the old socket is kicked');
  m.leave([a]);
  let frame = 0;
  for (let t = 0; t < 20 * 12 && (m.state as { phase: string }).phase === 'playing'; t++) {
    m.loop([
      { sender: a2, opCode: OP.INPUTS, data: { start: frame, masks: [0] } },
      { sender: b, opCode: OP.INPUTS, data: { start: frame, masks: [0] } },
    ]);
    frame++;
  }
  const state = m.state as { phase: string; outcome: { reason?: string } | null; present: Record<string, { sessionId: string } | null> };
  assert.notEqual(state.outcome?.reason, 'forfeit', `no forfeit while the player is connected: ${JSON.stringify(state.outcome)}`);
  assert.equal(state.present[U0]?.sessionId, 'a2');
}

// The kicked socket's inputs are not accepted for the seat.
{
  const { m, a, b } = playing();
  const a2 = presence(U0, 'a', 'a2');
  m.join([a2], { vars: { scope: 'hub' } });
  m.loop([{ sender: a, opCode: OP.INPUTS, data: { start: 0, masks: [5, 5, 5] } }]);
  const state = m.state as { inputs: number[][]; inputBase: number };
  assert.equal(state.inputBase + state.inputs[0].length, 0, 'stale socket inputs are ignored');
  m.loop([{ sender: a2, opCode: OP.INPUTS, data: { start: 0, masks: [1] } }, { sender: b, opCode: OP.INPUTS, data: { start: 0, masks: [0] } }]);
  assert.equal(state.inputBase + state.inputs[0].length, 1, 'the live socket streams');
}

// A real leave of the only socket still forfeits after the reconnect window.
{
  const { m, a, b } = playing();
  m.leave([a]);
  let frame = 0;
  for (let t = 0; t < 20 * 30 && (m.state as { phase: string }).phase === 'playing'; t++) {
    m.loop([{ sender: b, opCode: OP.INPUTS, data: { start: frame, masks: [0] } }]);
    frame++;
  }
  assert.equal((m.state as { outcome: { reason?: string; winnerSeat?: number } }).outcome.reason, 'forfeit');
  assert.equal((m.state as { outcome: { winnerSeat?: number } }).outcome.winnerSeat, 1);
}

console.log('sproto_duel session tests ok');
