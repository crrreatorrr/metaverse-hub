// The load test's Coop Battle bots (scripts/load/coop-brain.ts) must beat a boss, or the test says
// nothing about coop rewards. Four of them play the vendored sim here, from the pictures it sends.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { coopBoss, coopFallen, coopKeys, CoopView, KEY, type CoopEnvelope, type CoopPicture } from '../../../scripts/load/coop-brain';

interface State { mode: string; players: { in: unknown }[] }
interface Session { state: State; loops: number }
interface Vendored {
  Sim: { step(state: State): void };
  CoopProtocol: {
    createMatch(options: object): { session: Session };
    assignSeat(session: Session, request: object): { ok: boolean };
    unpackMask(mask: number): unknown;
    snapshotEnvelope(session: Session): CoopEnvelope;
    snapshotDelta(base: CoopEnvelope, next: CoopEnvelope): { delta: CoopEnvelope };
    terminalFacts(session: Session): { canonicalBossId: string };
  };
}
const vendored = {} as Vendored;
runInNewContext(readFileSync(new URL('../../modules/vendor/coop-sim.js', import.meta.url), 'utf8'), vendored);
const { Sim, CoopProtocol } = vendored;
/** As it arrives: through JSON. */
const wired = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const LOOPS_PER_S = 20;
const MOST_S = 15 * 60;
/** Seconds until the first boss falls, or null. */
function play(seed: number): number | null {
  const { session } = CoopProtocol.createMatch({ mode: 'banked', seed, matchId: 'test' });
  const slots = [0, 1, 2, 3];
  for (const slot of slots) assert.ok(CoopProtocol.assignSeat(session, { slot, accountId: `account-${slot}`, device: 'k1', generation: 1 }).ok);
  const view = new CoopView();
  let sent = wired(CoopProtocol.snapshotEnvelope(session));
  let picture = view.see(sent);
  for (let loop = 1; loop <= MOST_S * LOOPS_PER_S; loop += 1) {
    const masks = slots.map((slot) => coopKeys(picture!, slot, loop));
    for (let i = 0; i < 3; i += 1) {
      slots.forEach((slot, n) => { session.state.players[slot]!.in = CoopProtocol.unpackMask(masks[n]!); });
      Sim.step(session.state);
    }
    session.loops += 1;
    if (session.state.mode === 'clear') {
      // The bot sees the boss fall, and names it as the server's receipt does: that is how it notices an unpaid one.
      assert.equal(coopFallen(picture!), null);
      const stage = coopFallen(wired(CoopProtocol.snapshotEnvelope(session)).state);
      assert.equal(stage, 0);
      assert.equal(coopBoss(stage!), CoopProtocol.terminalFacts(session).canonicalBossId);
      return loop / LOOPS_PER_S;
    }
    if (session.state.mode === 'gameover') return null;
    if (loop % 2 === 0) {
      // Pictures come as differences, and are 100 ms old when the bot answers.
      const next = wired(CoopProtocol.snapshotEnvelope(session));
      picture = view.see(wired(CoopProtocol.snapshotDelta(sent, next).delta));
      if (loop % 200 === 0) assert.deepEqual(wired(picture), next.state);
      sent = next;
    }
  }
  return null;
}
const won = [1, 2, 3].map(play);
assert.ok(won.some((s) => s !== null), 'no team of bots beat the first boss');

// A difference that does not fit is not guessed at: no picture until the next full one.
const { session } = CoopProtocol.createMatch({ mode: 'banked', seed: 7, matchId: 'test' });
const first = wired(CoopProtocol.snapshotEnvelope(session));
Sim.step(session.state);
session.loops += 1;
const second = wired(CoopProtocol.snapshotEnvelope(session));
const delta = wired(CoopProtocol.snapshotDelta(first, second).delta);
const view = new CoopView();
assert.equal(view.see(delta), null);
assert.deepEqual(wired(view.see(first)), first.state);
assert.deepEqual(wired(view.see(delta)), second.state);
assert.equal(view.see(delta), null);

// Buttons: right when nobody is there, an attack next to an enemy, nothing while down.
const me = { s: 0, x: 100, y: 12, fc: 1, hp: 100, st: 'idle', c: 'local' };
const scene = (more: Partial<CoopPicture>): CoopPicture => ({ mode: 'play', si: 0, camX: 0, players: [me], enemies: [], boss: null, items: [], ...more });
assert.equal(coopKeys(scene({}), 0, 0) & KEY.RIGHT, KEY.RIGHT);
assert.equal(coopKeys(scene({ enemies: [{ x: 120, y: 12, d: 0, st: 'walk' }] }), 0, 0), KEY.ATTACK);
assert.equal(coopKeys(scene({ enemies: [{ x: 120, y: 12, d: 1, st: 'dead' }] }), 0, 0) & KEY.ATTACK, 0);
assert.equal(coopKeys(scene({ players: [{ ...me, st: 'down' }] }), 0, 0), 0);

console.log(`load coop brain ok (first boss after ${won.map((s) => (s === null ? 'never' : `${Math.round(s)} s`)).join(', ')})`);
