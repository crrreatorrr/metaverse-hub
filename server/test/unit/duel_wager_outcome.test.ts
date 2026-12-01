// Ticket QA (2026-12-01): a Fighter wager close only shows stakes moving when the SQL moved them.
import assert from 'node:assert/strict';
import { loadModule } from './harness';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const mod = loadModule();
type Shown = { status: string; deltas: Record<string, number>; wagerError: boolean };
const raw = mod.global.SprotoDuel as { wagerOutcome(players: string[], winnerSeat: number | null, r: Record<string, unknown> | null): Shown };
// The module runs in its own realm: copy answers out so deepEqual compares plain objects.
const Duel = { wagerOutcome: (p: string[], w: number | null, r: Record<string, unknown> | null): Shown => JSON.parse(JSON.stringify(raw.wagerOutcome(p, w, r))) as Shown };

const paid = Duel.wagerOutcome([A, B], 0, { status: 'settled', winner: A, payout: 20 });
assert.deepEqual(paid, { status: 'settled', deltas: { [A]: 10, [B]: -10 }, wagerError: false });

const noWager = Duel.wagerOutcome([A, B], 1, { error: 'no_wager' });
assert.deepEqual(noWager.deltas, { [A]: 0, [B]: 0 }, 'a refused settle moved nothing');
assert.equal(noWager.wagerError, true);
assert.equal(noWager.status, 'settled', 'the match result itself still stands');

assert.deepEqual(Duel.wagerOutcome([A, B], 0, null).deltas, { [A]: 0, [B]: 0 });
assert.equal(Duel.wagerOutcome([A, B], 0, null).wagerError, true);

const refunded = Duel.wagerOutcome([A, B], null, { status: 'refunded', reason: 'draw' });
assert.deepEqual(refunded, { status: 'refunded', deltas: { [A]: 0, [B]: 0 }, wagerError: false });

// A replayed settle (already closed) reports what the row says.
assert.equal(Duel.wagerOutcome([A, B], 0, { status: 'refunded', repeat: true }).deltas[A], 0);
console.log('duel wager outcome tests ok');
