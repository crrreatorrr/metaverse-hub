// Sproto Fighter `sproto_duel` hardening (QA 2026-12-07):
// - SRV-007 / FIGHT-007: a match that passes the old 10-minute log cap is still decided, by health at
//   the duel's own frame limit, which falls before the 15-minute wall-clock timeout.
// - FIGHT-ON-005: re-sending an old batch no longer keeps a frozen seat alive; a seat that has sent
//   every frame the server will take is not "stalled".
// - FIGHT-ON-003: a seat that floods the match forfeits (and is kicked); normal traffic does not.
// - FIGHT-ON-004: each seat is told how many of its frames the server holds (ACK), periodically, at
//   once on a gap, and when it rejoins, so the client can resend.
// - FIGHT-ON-006: clients report a hash of the input log they confirmed; a report that differs from
//   the server's log cancels (refunds) the match instead of settling it, and a KO waits briefly for
//   both reports.
// - FIGHT-004: a client that detects a desync reports it and the match is cancelled.
// - FIGHT-ON-009: every result and cancel is logged.
import assert from 'node:assert/strict';
import { loadModule, plain, presence } from './harness';

const U0 = '00000000-0000-4000-8000-0000000000b0';
const U1 = '00000000-0000-4000-8000-0000000000b1';
const OP = { HELLO: 1, START: 2, SIGNAL: 3, RELAY: 4, OUTCOME: 6, CANCEL: 7, INPUTS: 8, ACK: 9, DESYNC: 10 };

const mod = loadModule();
const sim = mod.global.SPROTO_SIM_VERSION as string;
const Duel = mod.global.SprotoDuel as { MAX_PLAY_S: number; FRAME_LIMIT: number; INPUT_CAP: number; CHECK_EVERY: number; MAX_MSGS_PER_S: number; MAX_MSGS_PER_TICK: number };
const Sim = mod.global.SprotoSim as {
  PLAYABLE_FIGHTERS: string[];
  createState(fighter: string, mode: string, opponent: string): { winner: number | null; [key: string]: unknown };
  step(state: Record<string, unknown>, inputs: [number, number]): void;
};
type DuelState = { phase: string; simFrame: number; inputBase: number; inputs: number[][]; game: string | null; wager: boolean; outcome: Record<string, unknown> | null };
const create = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;

function playing(opts: { wager?: boolean; fighters?: [string, string] } = {}) {
  const fighters = opts.fighters ?? ['rivet', 'vela'];
  const id = create('sproto_duel', { players: JSON.stringify([U0, U1]), names: '{}', wager: '0', sim });
  const m = mod.driver(id);
  const a = presence(U0, 'a', `a-${id}`);
  const b = presence(U1, 'b', `b-${id}`);
  m.join([a, b], { vars: { scope: 'hub' } });
  m.loop([
    { sender: a, opCode: OP.HELLO, data: { fighter: fighters[0], stage: 'ranch', sim } },
    { sender: b, opCode: OP.HELLO, data: { fighter: fighters[1], stage: 'ranch', sim } },
  ]);
  const state = () => m.state as DuelState;
  assert.equal(state().phase, 'playing');
  if (opts.wager) state().wager = true;
  mod.nk.sqlCalls.length = 0;
  m.dispatcher.clear();
  return { m, a, b, id, state };
}

/** The input-log hash both sides compute: FNV-1a over [seat 0 mask, seat 1 mask] per frame (Fighter src/net/rollback.ts). */
const FNV_START = 0x811c9dc5;
function hashPair(h: number, m0: number, m1: number): number {
  h = Math.imul(h ^ m0, 16777619) >>> 0;
  return Math.imul(h ^ m1, 16777619) >>> 0;
}
/** Checks a client would report for a log: [frame, hash through frame] at every CHECK_EVERY boundary and at `ko`. */
function checksFor(pairs: [number, number][], ko?: number): [number, number][] {
  const out: [number, number][] = [];
  let h = FNV_START;
  pairs.forEach(([m0, m1], f) => {
    h = hashPair(h, m0, m1);
    if ((f + 1) % Duel.CHECK_EVERY === 0 || f === ko) out.push([f, h]);
  });
  return out;
}

/** A scripted duel that ends in a KO for seat 0, and the frame of the KO. */
function koScript(): { script: [number, number][]; winner: number; fighters: [string, string] } {
  const fighters: [string, string] = [Sim.PLAYABLE_FIGHTERS[0]!, Sim.PLAYABLE_FIGHTERS[1]!];
  let seed = 11;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const local = Sim.createState(fighters[0], 'versus', fighters[1]);
  const script: [number, number][] = [];
  for (let f = 0; f < 36000 && local.winner === null; f++) {
    const m0 = 2 /* right */ | (rand() < 0.5 ? 64 /* heavy */ : 16 /* light */);
    const m1 = rand() < 0.2 ? 1 /* left */ : 0;
    script.push([m0, m1]);
    Sim.step(local, [m0, m1]);
  }
  assert.ok(local.winner === 0 || local.winner === 1, `scripted KO (winner ${local.winner})`);
  return { script, winner: local.winner, fighters };
}

const outcome = (s: DuelState) => s.outcome as { status: string; reason: string; winnerSeat?: number | null; seat?: number | null };

// ---- SRV-007 / FIGHT-007: the frame limit decides before the wall-clock timeout ----
{
  assert.equal(typeof Duel.FRAME_LIMIT, 'number', 'FRAME_LIMIT is exported');
  assert.ok(Duel.FRAME_LIMIT / 60 + 60 <= Duel.MAX_PLAY_S, 'a real-time match reaches the frame limit at least a minute before MAX_PLAY_S');
  assert.ok(Duel.FRAME_LIMIT > 36000, 'the limit is past the old 10-minute log cap');
  assert.equal(Duel.FRAME_LIMIT % Duel.CHECK_EVERY, 0, 'the last frame is a checkpoint');
  assert.ok(Duel.INPUT_CAP > Duel.FRAME_LIMIT, 'inputs are taken up to the limit');
}
// More health at the limit wins (time_up); fast-forward the server's state to just before the limit.
for (const [hp, expect] of [[[700, 400], 0], [[300, 900], 1], [[500, 500], null]] as const) {
  const { m, a, b, state } = playing({ wager: true });
  const game = JSON.parse(state().game!) as { fighters: { hp: number }[] };
  game.fighters[0]!.hp = hp[0];
  game.fighters[1]!.hp = hp[1];
  state().game = JSON.stringify(game);
  const base = Duel.FRAME_LIMIT - 120;
  state().inputBase = base;
  state().simFrame = base;
  mod.logger.lines.length = 0;
  for (let f = base; f < Duel.FRAME_LIMIT + 120 && state().phase === 'playing'; f += 3) {
    m.loop([
      { sender: a, opCode: OP.INPUTS, data: { start: f, masks: [0, 0, 0] } },
      { sender: b, opCode: OP.INPUTS, data: { start: f, masks: [0, 0, 0] } },
    ]);
  }
  const o = outcome(state());
  assert.equal(o.reason, 'time_up', JSON.stringify(o));
  assert.equal(state().simFrame, Duel.FRAME_LIMIT, 'the server stops at the limit');
  if (expect === null) {
    assert.equal(o.status, 'refunded');
    assert.ok(mod.nk.sqlCalls.some((c) => /sproto_wager_refund/.test(c.sql)), 'an even time-up refunds');
  } else {
    assert.equal(o.status, 'settled');
    assert.equal(o.winnerSeat, expect);
    assert.ok(mod.nk.sqlCalls.some((c) => /sproto_wager_settle/.test(c.sql) && c.args[1] === [U0, U1][expect]), 'the healthier seat is paid');
  }
  assert.ok(mod.logger.lines.some((l) => l.level === 'info' && /sproto duel .* reason=time_up/.test(l.message)), 'the result is logged');
}

// ---- FIGHT-ON-005: an old batch re-sent does not count as a live stream ----
{
  const { m, a, b, state } = playing();
  // A sends 120 frames, then freezes and re-sends its first batch every 10 ticks; B streams in real time.
  let fb = 0;
  for (let t = 0; t < 100; t++) {
    const msgs: { sender: typeof a; opCode: number; data: object }[] = [{ sender: b, opCode: OP.INPUTS, data: { start: fb, masks: [0, 0, 0] } }];
    if (t === 0) msgs.push({ sender: a, opCode: OP.INPUTS, data: { start: 0, masks: new Array(120).fill(0) } });
    m.loop(msgs);
    fb += 3;
  }
  for (let t = 0; t < 400 && state().phase === 'playing'; t++) {
    const msgs: { sender: typeof a; opCode: number; data: object }[] = [{ sender: b, opCode: OP.INPUTS, data: { start: fb, masks: [0, 0, 0] } }];
    if (t % 10 === 0) msgs.push({ sender: a, opCode: OP.INPUTS, data: { start: 0, masks: [0] } });
    m.loop(msgs);
    fb += 3;
  }
  const o = outcome(state());
  assert.equal(o?.reason, 'forfeit', `the frozen seat forfeits: ${JSON.stringify(o)}`);
  assert.equal(o.winnerSeat, 1);
}
// A seat that has sent everything the server will take is not stalled while the other catches up.
{
  const { m, a, b, state } = playing();
  let fb = 0;
  for (let f = 0; f < Duel.INPUT_CAP; f += 120) {
    m.loop([
      { sender: a, opCode: OP.INPUTS, data: { start: f, masks: new Array(Math.min(120, Duel.INPUT_CAP - f)).fill(0) } },
      { sender: b, opCode: OP.INPUTS, data: { start: fb++, masks: [0] } },
    ]);
  }
  assert.equal(state().inputBase + state().inputs[0]!.length, Duel.INPUT_CAP, 'seat 0 is at the cap');
  for (let t = 0; t < 400 && state().phase === 'playing'; t++) {
    m.loop([
      { sender: a, opCode: OP.INPUTS, data: { start: Duel.INPUT_CAP, masks: [0] } },
      { sender: b, opCode: OP.INPUTS, data: { start: fb, masks: [0, 0, 0] } },
    ]);
    fb += 3;
  }
  assert.equal(state().phase, 'playing', `the capped seat does not forfeit: ${JSON.stringify(state().outcome)}`);
}

// ---- FIGHT-ON-003: a flood forfeits the flooder; real traffic does not ----
{
  const { m, a, b, state } = playing();
  const junk = Array.from({ length: 300 }, () => ({ sender: a, opCode: 99, data: { x: 1 } }));
  m.loop([...junk, { sender: b, opCode: OP.INPUTS, data: { start: 0, masks: [0, 0, 0] } }]);
  const o = outcome(state());
  assert.equal(o?.reason, 'forfeit', `the flooder forfeits: ${JSON.stringify(o)}`);
  assert.equal(o.winnerSeat, 1);
  assert.deepEqual(plain(m.dispatcher.kicks.flat().map((p) => p.userId)), [U0], 'the flooder is kicked');
}
{
  // A single burst that fills Nakama's match queue (about 128 messages between two ticks) is a flood
  // too, though the second's total stays under MAX_MSGS_PER_S: the queue drops the rest before the
  // loop can count them, and the opponent's inputs with them.
  const { m, a, b, state } = playing();
  assert.ok(Duel.MAX_MSGS_PER_TICK >= 30 && Duel.MAX_MSGS_PER_TICK < 128, 'the per-tick limit is under the queue size');
  const burst = Array.from({ length: 100 }, () => ({ sender: a, opCode: 99, data: { x: 1 } }));
  m.loop([...burst, { sender: b, opCode: OP.INPUTS, data: { start: 0, masks: [0, 0, 0] } }]);
  const o = outcome(state());
  assert.equal(o?.reason, 'forfeit', `a queue-filling burst forfeits: ${JSON.stringify(o)}`);
  assert.equal(o.winnerSeat, 1);
}
{
  // Heavy honest traffic over two seconds: INPUTS every 6 frames, a RELAY packet every frame, an ICE burst.
  const { m, a, b, state } = playing();
  let f = 0;
  for (let t = 0; t < 40; t++) {
    const msgs: { sender: typeof a; opCode: number; data: object | string }[] = [];
    for (const s of [a, b]) {
      if (t % 2 === 0) msgs.push({ sender: s, opCode: OP.INPUTS, data: { start: f, masks: new Array(6).fill(0) } });
      for (let r = 0; r < 3; r++) msgs.push({ sender: s, opCode: OP.RELAY, data: 'AQAAAAA=' });
      if (t < 2) for (let i = 0; i < 15; i++) msgs.push({ sender: s, opCode: OP.SIGNAL, data: { kind: 'ice' } });
    }
    m.loop(msgs);
    if (t % 2 === 0) f += 6;
  }
  assert.equal(state().phase, 'playing', `honest traffic is not a flood: ${JSON.stringify(state().outcome)}`);
  assert.ok(Duel.MAX_MSGS_PER_S >= 120);
}
// A flood before START cancels the match.
{
  const id = create('sproto_duel', { players: JSON.stringify([U0, U1]), names: '{}', wager: '0', sim });
  const m = mod.driver(id);
  const a = presence(U0, 'a', `a-${id}`);
  m.join([a], { vars: { scope: 'hub' } });
  m.loop(Array.from({ length: 300 }, () => ({ sender: a, opCode: OP.SIGNAL, data: { kind: 'ice' } })));
  assert.deepEqual(plain((m.state as DuelState).outcome), { status: 'cancelled', reason: 'flood', seat: 0 });
}

// ---- FIGHT-ON-004: ACK tells each seat how many of its frames the server holds ----
{
  const { m, a, b } = playing();
  m.loop([{ sender: a, opCode: OP.INPUTS, data: { start: 0, masks: [0, 0, 0, 0, 0] } }]);
  m.ticks(10);
  const acks = m.dispatcher.sent<{ have: number }>(OP.ACK);
  const toA = acks.filter((x) => x.to?.[0]?.userId === U0).map((x) => x.body.have);
  const toB = acks.filter((x) => x.to?.[0]?.userId === U1).map((x) => x.body.have);
  assert.ok(toA.includes(5), `seat 0 is told it has 5 frames held: ${JSON.stringify(toA)}`);
  assert.ok(toB.includes(0), 'seat 1 is told 0');
  // A gap is answered at once with the frame to resend from.
  m.dispatcher.clear();
  m.loop([{ sender: b, opCode: OP.INPUTS, data: { start: 40, masks: [0] } }]);
  assert.deepEqual(plain(m.dispatcher.sent<{ have: number }>(OP.ACK).filter((x) => x.to?.[0]?.userId === U1).map((x) => x.body)), [{ have: 0 }]);
  // A rejoin (new socket) is told where to resume.
  m.dispatcher.clear();
  const a2 = presence(U0, 'a', 'a-rejoin');
  m.join([a2], { vars: { scope: 'hub' } });
  assert.deepEqual(plain(m.dispatcher.sent<{ have: number }>(OP.ACK).filter((x) => x.to?.[0]?.sessionId === 'a-rejoin').map((x) => x.body)), [{ have: 5 }]);
}

// ---- FIGHT-ON-006: the verdict is checked against what each player confirmed ----
const ko = koScript();
const koFrame = ko.script.length - 1;
function playScript(opts: { wager?: boolean; seen?: [[number, number][] | null, [number, number][] | null] }) {
  const run = playing({ wager: opts.wager, fighters: ko.fighters });
  const { m, a, b, state } = run;
  mod.logger.lines.length = 0;
  const seen = opts.seen ?? [ko.script, ko.script];
  const reports = seen.map((log) => (log ? checksFor(log, koFrame) : null));
  const extended = ko.script.concat(new Array(240).fill([0, 0]) as [number, number][]); // clients linger after the KO
  for (let f = 0; f < extended.length && state().phase === 'playing'; f += 6) {
    const chunk = extended.slice(f, f + 6);
    const body = (seat: 0 | 1) => {
      const r = reports[seat];
      const data: Record<string, unknown> = { start: f, masks: chunk.map((p) => p[seat]) };
      // Like the client: the two latest confirmed checks (a client confirms about as fast as the server simulates).
      if (r) data.checks = r.filter(([cf]) => cf < f + 6).slice(-2);
      return data;
    };
    m.loop([
      { sender: a, opCode: OP.INPUTS, data: body(0) },
      { sender: b, opCode: OP.INPUTS, data: body(1) },
    ]);
  }
  return run;
}
{
  // Both report the log the server simulated: verified, paid right after the KO checks arrive.
  const { state } = playScript({ wager: true });
  const o = outcome(state());
  assert.equal(o.reason, 'verified', JSON.stringify(o));
  assert.equal(o.winnerSeat, ko.winner);
  assert.ok(mod.nk.sqlCalls.some((c) => /sproto_wager_settle/.test(c.sql)));
  assert.ok(mod.logger.lines.some((l) => /sproto duel .* settled reason=verified winner=0/.test(l.message)), 'the result is logged');
}
{
  // Split view (S08b): seat 0 streams the winning attack to the server, but seat 1 saw (and confirmed) neutral inputs.
  const sawNeutral = ko.script.map(([, m1]) => [0, m1] as [number, number]);
  const { state } = playScript({ wager: true, seen: [ko.script, sawNeutral] });
  const o = outcome(state());
  assert.equal(o.status, 'cancelled', JSON.stringify(o));
  assert.equal(o.reason, 'input_mismatch');
  assert.equal(o.seat, 1, 'names the seat whose view differs');
  assert.ok(!mod.nk.sqlCalls.some((c) => /sproto_wager_settle/.test(c.sql)), 'nothing is paid');
  assert.ok(mod.nk.sqlCalls.some((c) => /sproto_wager_refund/.test(c.sql) && c.args[1] === 'input_mismatch'), 'the stakes are refunded');
  assert.ok(mod.logger.lines.some((l) => /sproto duel .* cancelled reason=input_mismatch seat=1/.test(l.message)), 'the cancel is logged');
}
{
  // Split view only in the last frames before the KO: caught by the KO check, which the verdict waits for.
  const late = ko.script.map(([m0, m1], f) => [f > koFrame - 30 ? 0 : m0, m1] as [number, number]);
  const { state } = playScript({ seen: [ko.script, late] });
  assert.equal(outcome(state()).reason, 'input_mismatch', JSON.stringify(state().outcome));
}
{
  // A client that sends no checks (an older build) is settled as before, at once.
  const { state } = playScript({ seen: [null, null] });
  assert.equal(outcome(state()).reason, 'verified');
}
{
  // A seat that reported checks and then goes quiet does not hold the verdict for ever.
  const { m, state } = playScript({ seen: [ko.script, ko.script.slice(0, 120)] });
  if (state().phase === 'playing') m.ticks(80);
  assert.equal(outcome(state()).reason, 'verified', JSON.stringify(state().outcome));
}

// ---- FIGHT-004: a reported desync cancels the match ----
{
  const { m, a, state } = playing({ wager: true });
  m.loop([{ sender: a, opCode: OP.DESYNC, data: { frame: 59, local: 1, remote: 2 } }]);
  assert.deepEqual(plain(state().outcome), { status: 'cancelled', reason: 'desync', seat: 0 });
  assert.ok(mod.nk.sqlCalls.some((c) => /sproto_wager_refund/.test(c.sql) && c.args[1] === 'desync'));
}

console.log('sproto_duel hardening tests ok');
