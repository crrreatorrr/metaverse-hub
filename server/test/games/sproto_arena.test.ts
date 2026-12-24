// Sproto Duel's sproto_arena match (server/modules/src/games/sproto_arena.ts):
// join/start, version and scope gates, the host-only relay, the referee
// (verified / disputed / forfeit / quick quit / stall), pair and daily caps,
// private rooms, matchmaker routing and the registration shape.
import assert from 'node:assert/strict';
import { checkRegistrations, loadModule, plain, presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SID_A = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const SID_B = 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
const OP = { HELLO: 1, START: 2, INPUT: 10, SNAPSHOT: 11, ROUND: 12, RESULT: 13, OUTCOME: 14, CANCEL: 15, PEER: 16, PING: 17, FORFEIT: 18, ACCEPT: 19, ACCEPT_END: 22 };
const TICK = 30;
const V = '2';

const vars = (sid: string) => ({ scope: 'game', game: 'sproto', sid });

interface Arena {
  mod: LoadedModule;
  m: MatchDriver;
  pa: Presence;
  pb: Presence;
  host: Presence;
  guest: Presence;
  hostSeat: number;
  earns: unknown[][];
  wins: unknown[][];
  payRows: unknown[][];
  /** Ticket and idempotency SQL calls already recorded when the match starts. */
  ticketSql: number;
}

/** A quick-match pair through the matchmaker, both joined, HELLO'd and ACCEPTed, START sent. */
function sessionVars(sid: string, ranked?: string): Record<string, string> {
  const v: Record<string, string> = { scope: 'game', game: 'sproto', sid };
  if (ranked !== undefined) v.ranked = ranked;
  return v;
}

function start(opts: { paid?: boolean; ranked?: string } = {}): Arena {
  const mod = loadModule();
  const earns: unknown[][] = [];
  const wins: unknown[][] = [];
  const payRows: unknown[][] = [];
  mod.nk.onSql('game.sproto_pvp_result', (_args, sql) => {
    if (sql.includes('INSERT')) payRows.push([sql]);
    return [{ paid: opts.paid !== false }];
  });
  mod.nk.onSql('game.earn_tickets', (args) => {
    earns.push(args);
    return [{ result: JSON.stringify({ balance: 120, capped: false }) }];
  });
  mod.nk.onSql('game.win_record', (args) => {
    wins.push(args);
    return [{ result: JSON.stringify({ recorded: true }) }];
  });
  // Alice owns the Nobu Staff (Cone's Tip); Bob owns only the starter.
  ownStaffs(mod, { [A]: ['duel_staff_nobu', 'duel_staff_sproto'], [B]: ['duel_staff_sproto'] });
  const pa = presence(A, 'alice'), pb = presence(B, 'bob');
  const id = mod.matchmake([
    { presence: pa, properties: { game: 'sproto', v: V } },
    { presence: pb, properties: { game: 'sproto', v: V } },
  ]);
  assert.ok(id, 'sproto pair creates a match');
  assert.equal(mod.nk.matches.get(id!)?.module, 'sproto_arena');
  const m = mod.driver(id!);
  assert.deepEqual(m.join([pa], { vars: sessionVars(SID_A, opts.ranked) }).map((v) => v.accept), [true]);
  assert.deepEqual(m.join([pb], { vars: sessionVars(SID_B, opts.ranked) }).map((v) => v.accept), [true]);
  m.loop([
    { sender: pa, opCode: OP.HELLO, data: { v: V, staff: 'duel_staff_nobu' } },
    { sender: pb, opCode: OP.HELLO, data: { v: V, staff: 'nope' } },
    { sender: pa, opCode: OP.ACCEPT, data: { v: V } },
    { sender: pb, opCode: OP.ACCEPT, data: { v: V } },
  ]);
  const starts = m.dispatcher.sent<{ seat: number; hostSeat: number; names: string[]; staffs: string[] }>(OP.START);
  assert.equal(starts.length, 2);
  assert.deepEqual(starts.map((s) => s.body.seat).sort(), [0, 1]);
  const hostSeat = starts[0]!.body.hostSeat;
  assert.deepEqual(plain(starts[0]!.body.names), ['alice', 'bob']);
  assert.deepEqual(plain(starts[0]!.body.staffs), ['duel_staff_nobu', 'duel_staff_sproto']);
  for (const s of starts) assert.equal(s.to?.length, 1, 'START is per player');
  const host = hostSeat === 0 ? pa : pb, guest = hostSeat === 0 ? pb : pa;
  m.dispatcher.clear();
  return { mod, m, pa, pb, host, guest, hostSeat, earns, wins, payRows, ticketSql: ticketSqlCount(mod) };
}

/** Scripts game.owned_item_ids (and the Breakwater Coin check) per user for the staff ownership read. */
function ownStaffs(mod: LoadedModule, owned: Record<string, string[]>, coin: Record<string, boolean> = {}): unknown[][] {
  const reads: unknown[][] = [];
  mod.nk.onSql('game.owned_item_ids', (args) => {
    reads.push(args);
    const uid = String(args[0]);
    return [{ result: JSON.stringify({ owned: owned[uid] ?? ['duel_staff_sproto'], coin: coin[uid] === true }) }];
  });
  return reads;
}

function ticketSqlCount(mod: LoadedModule): number {
  return mod.nk.sqlCalls.filter((call) => /earn_tickets|idempotency|tickets_ledger|tickets_balance/.test(call.sql)).length;
}

/** Run `seconds` of play with both sides streaming (no stall). */
function play(a: Arena, seconds: number): void {
  for (let i = 0; i < seconds * TICK; i++) {
    a.m.loop([
      { sender: a.guest, opCode: OP.INPUT, data: '{"t":1,"f":[]}' },
      { sender: a.host, opCode: OP.SNAPSHOT, data: '{"v":1}' },
    ]);
  }
}

const outcome = (a: Arena) => a.m.dispatcher.sent<{
  status: string;
  winnerSeat: number | null;
  reason: string;
  paid: Record<string, number>;
  balances: Record<string, number>;
}>(OP.OUTCOME);

/** Online and qualifying forfeit wins record the board and mint nothing. */
function assertNoOnlineMint(a: Arena, body: { paid: Record<string, number>; balances: Record<string, number> }, label: string): void {
  assert.deepEqual(plain(body.paid), {}, `${label} paid Tickets`);
  assert.deepEqual(plain(body.balances), {}, `${label} changed a balance`);
  assert.equal(a.earns.length, 0, `${label} called game.earn_tickets`);
  assert.equal(ticketSqlCount(a.mod), a.ticketSql, `${label} wrote a ledger row or idempotency key`);
}

// Registration shape, matchmaker routing and the migration.
{
  const mod = loadModule();
  const { issues } = checkRegistrations(mod.source);
  assert.deepEqual(issues, [], JSON.stringify(issues, null, 2));
  assert.ok(mod.registered.matches.has('sproto_arena'));
  assert.ok(mod.registered.rpcs.has('sproto.room_create') && mod.registered.rpcs.has('sproto.room_join'));
  const HubGames = mod.global.HubGames as { list(): string[]; matchmakingAllowed(scope: string, game: string, target: string): boolean };
  assert.ok(HubGames.list().includes('sproto') && HubGames.list().includes('sproto-fighter'));
  assert.equal(HubGames.matchmakingAllowed('game', 'sproto', 'sproto'), true);
  assert.equal(HubGames.matchmakingAllowed('hub', '', 'sproto'), false, 'Sproto Duel matchmakes on its game session only');
  // Fighter still routes to its own match.
  const fighter = mod.matchmake([
    { presence: presence(A), properties: { game: 'sproto-fighter', wager: '0', sim: 'abc' } },
    { presence: presence(B), properties: { game: 'sproto-fighter', wager: '0', sim: 'abc' } },
  ]);
  assert.equal(mod.nk.matches.get(fighter!)?.module, 'sproto_duel');
  // Mismatched versions or the same user never pair.
  assert.equal(mod.matchmake([{ presence: presence(A), properties: { game: 'sproto', v: V } }, { presence: presence(B), properties: { game: 'sproto', v: '1' } }]), undefined);
  assert.equal(mod.matchmake([{ presence: presence(A), properties: { game: 'sproto', v: V } }, { presence: presence(A, 'a2', 's2'), properties: { game: 'sproto', v: V } }]), undefined);
  const HubSchema = mod.global.HubSchema as { all(): { id: string; statements: string[] }[] };
  const mig = HubSchema.all().find((x) => x.id === '0020_sproto_pvp');
  assert.ok(mig, 'migration 0020 registered');
  assert.ok(mig!.statements.some((s) => /sproto_pvp_result/.test(s)) && mig!.statements.some((s) => /srv_pvp_win/.test(s)));
  // Label (Contract C7).
  const id = mod.matchmake([{ presence: presence(A), properties: { game: 'sproto', v: V } }, { presence: presence(B), properties: { game: 'sproto', v: V } }]);
  assert.deepEqual(JSON.parse(mod.nk.matches.get(id!)!.label), { game: 'sproto', kind: 'sproto_arena', v: V, open: false, code: '' }, 'a matchmade pair is never open');
}

// Scope gate and version cancel.
{
  const mod = loadModule();
  const id = mod.matchmake([{ presence: presence(A), properties: { game: 'sproto', v: V } }, { presence: presence(B), properties: { game: 'sproto', v: V } }]);
  const m = mod.driver(id!);
  assert.equal(m.joinAttempt(presence(A), { vars: { scope: 'hub', sid: SID_A } }).rejectMessage, 'wrong_scope');
  assert.equal(m.joinAttempt(presence(A), { vars: null }).rejectMessage, 'wrong_scope');
  assert.equal(m.joinAttempt(presence(C), { vars: vars(SID_A) }).rejectMessage, 'match_full', 'a stranger cannot take a seat');
  m.join([presence(A, 'alice')], { vars: vars(SID_A) });
  m.join([presence(B, 'bob')], { vars: vars(SID_B) });
  m.loop([{ sender: presence(A, 'alice'), opCode: OP.HELLO, data: { v: '0', staff: 'x' } }]);
  const cancels = m.dispatcher.sent<{ reason: string; seat: number }>(OP.CANCEL);
  assert.equal(cancels[0]?.body.reason, 'version_mismatch');
  assert.equal(m.dispatcher.sent(OP.START).length, 0);
  assert.equal(m.ticks(2 * TICK + 1), false, 'match ends after the linger');
}

// Quick match: one player joins and never accepts. The 10s window ends the match.
{
  const mod = loadModule();
  const id = mod.matchmake([{ presence: presence(A), properties: { game: 'sproto', v: V } }, { presence: presence(B), properties: { game: 'sproto', v: V } }]);
  const m = mod.driver(id!);
  m.join([presence(A)], { vars: vars(SID_A) });
  m.ticks(31 * TICK);
  const ended = m.dispatcher.sent<{ status: string; bySeat: number | null; next: string }>(OP.ACCEPT_END);
  assert.equal(ended.length, 1, 'the seat that never joined is not present');
  assert.equal(ended[0]?.body.status, 'accept_timeout');
  assert.equal(ended[0]?.body.bySeat, null);
  assert.equal(ended[0]?.body.next, 'lobby');
  assert.equal(m.dispatcher.sent(OP.CANCEL).length, 0);
  assert.equal(m.dispatcher.sent(OP.START).length, 0);
}

// Relay: guest INPUT only to the host, host SNAPSHOT only to the guest; the other directions are dropped.
{
  const a = start();
  a.m.loop([
    { sender: a.guest, opCode: OP.INPUT, data: '{"t":5,"f":[5,0,0,0,0,0,0,4]}' },
    { sender: a.host, opCode: OP.INPUT, data: '{"t":5,"f":[]}' },
    { sender: a.host, opCode: OP.SNAPSHOT, data: '{"v":1,"t":9}' },
    { sender: a.guest, opCode: OP.SNAPSHOT, data: '{"v":1,"t":9}' },
    { sender: a.guest, opCode: OP.PING, data: { c: 1234 } },
  ]);
  const inputs = a.m.dispatcher.broadcasts.filter((b) => b.opCode === OP.INPUT);
  const snaps = a.m.dispatcher.broadcasts.filter((b) => b.opCode === OP.SNAPSHOT);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0]!.presences?.[0]?.userId, a.host.userId);
  assert.equal(inputs[0]!.data, '{"t":5,"f":[5,0,0,0,0,0,0,4]}', 'relayed unparsed');
  assert.equal(inputs[0]!.sender?.userId, a.guest.userId);
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0]!.presences?.[0]?.userId, a.guest.userId);
  const ping = a.m.dispatcher.sent<{ c: number; s: number }>(OP.PING);
  assert.equal(ping[0]?.body.c, 1234);
  assert.equal(ping[0]?.to?.[0]?.userId, a.guest.userId);
  // Oversized messages and floods are dropped.
  a.m.dispatcher.clear();
  a.m.loop([{ sender: a.guest, opCode: OP.INPUT, data: 'x'.repeat(3000) }]);
  a.m.loop(Array.from({ length: 8 }, () => ({ sender: a.guest, opCode: OP.INPUT, data: '{}' })));
  assert.equal(a.m.dispatcher.broadcasts.filter((b) => b.opCode === OP.INPUT).length, 4, 'MAX_MSGS_PER_TICK');
}

// Agreed results → verified, no Ticket mint, the board updated.
{
  const a = start({ ranked: '1' });
  const winner = a.hostSeat;
  const wins = winner === 0 ? [2, 0] : [0, 2];
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: winner, reason: 'ko', wins: winner === 0 ? [1, 0] : [0, 1] } }]);
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: winner, reason: 'time', wins } }]);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: winner, wins, rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: winner, wins, rounds: 2 } },
  ]);
  const out = outcome(a);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.body.status, 'verified');
  assert.equal(out[0]!.body.winnerSeat, winner);
  assertNoOnlineMint(a, out[0]!.body, 'verified online win');
  assert.equal(a.wins.length, 1, 'sproto_wins recorded');
  assert.equal(a.payRows.length, 1, 'the result row is still recorded');
  // A repeat RESULT after the outcome pays nothing more and does not record a second win.
  a.m.loop([{ sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: winner, wins, rounds: 2 } }]);
  assert.equal(a.earns.length, 0);
  assert.equal(a.wins.length, 1);
  assert.equal(a.payRows.length, 1);
  assert.equal(outcome(a).length, 1);
  assertNoOnlineMint(a, outcome(a)[0]!.body, 'repeat RESULT');
}

// Results differ → disputed, no payout and no board.
{
  const a = start();
  play(a, 16);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 0, reason: 'ko', wins: [1, 0] } }]);
  play(a, 3);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: 0, reason: 'ko', wins: [2, 0] } }]);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 1, wins: [0, 2], rounds: 2 } },
  ]);
  assert.equal(outcome(a)[0]?.body.status, 'disputed');
  assert.equal(a.earns.length + a.wins.length + a.payRows.length, 0);
}

// Agreeing but implausible (rounds that never happened, or too quick) → disputed.
{
  const a = start();
  play(a, 20);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  assert.equal(outcome(a)[0]?.body.reason, 'implausible');
  assert.equal(a.earns.length, 0);
}

// A player leaves for good → forfeit after the grace (a round finished, past MIN_PLAY). No Ticket mint.
{
  const a = start({ ranked: '1' });
  play(a, 16);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 1 - a.hostSeat, reason: 'ko', wins: a.hostSeat === 0 ? [0, 1] : [1, 0] } }]);
  a.m.leave([a.guest]);
  const peer = a.m.dispatcher.sent<{ seat: number; present: boolean; graceS: number }>(OP.PEER);
  assert.equal(peer[0]?.body.present, false);
  assert.equal(peer[0]?.body.graceS, 10);
  assert.equal(peer[0]?.to?.[0]?.userId, a.host.userId);
  a.m.ticks(9 * TICK);
  assert.equal(outcome(a).length, 0, 'still inside the grace');
  a.m.ticks(2 * TICK);
  const out = outcome(a)[0]!.body;
  assert.equal(out.status, 'forfeit');
  assert.equal(out.winnerSeat, a.hostSeat);
  assertNoOnlineMint(a, out, 'qualifying forfeit');
  assert.equal(a.wins.length, 1, 'sproto_wins recorded');
  assert.equal(a.payRows.length, 1, 'the result row is still recorded');
}

// Back within the grace: no forfeit, START re-sent, the opponent told.
{
  const a = start();
  play(a, 3);
  a.m.leave([a.guest]);
  a.m.ticks(5 * TICK);
  a.m.join([a.guest], { vars: vars(a.guest.userId === A ? SID_A : SID_B) });
  assert.equal(a.m.dispatcher.sent<{ present: boolean }>(OP.PEER).at(-1)?.body.present, true);
  assert.ok(a.m.dispatcher.sent<{ seat: number }>(OP.START).some((s) => s.to?.[0]?.userId === a.guest.userId));
  play(a, 8);
  assert.equal(outcome(a).length, 0);
}

// Quick quit (FORFEIT at once, no round played) → forfeit, and nothing is recorded: no result row,
// no sproto_wins (DUEL-ON-001: a 0.5–2 s forfeit used to count as a board win).
{
  const a = start();
  play(a, 2);
  a.m.loop([{ sender: a.guest, opCode: OP.FORFEIT, data: {} }]);
  const out = outcome(a)[0]!.body;
  assert.equal(out.status, 'forfeit');
  assert.equal(out.winnerSeat, a.hostSeat);
  assert.deepEqual(plain(out.paid), {});
  assert.equal(a.earns.length, 0);
  assert.equal(a.wins.length, 0, 'an early forfeit posts nothing to sproto_wins');
  assert.equal(a.payRows.length, 0, 'an early forfeit writes no result row');
}

// Leaving 1 s after START (no round) and staying gone → forfeit "left", and nothing is recorded.
{
  const a = start({ ranked: '1' });
  play(a, 1);
  a.m.leave([a.guest]);
  a.m.ticks(11 * TICK);
  const out = outcome(a)[0]!.body;
  assert.equal(out.status, 'forfeit');
  assert.equal(out.reason, 'left');
  assert.equal(a.wins.length, 0, 'a leave before any round posts nothing to sproto_wins');
  assert.equal(a.payRows.length, 0);
}

// A forfeit past MIN_PLAY with no finished round is not recorded either.
{
  const a = start();
  play(a, 20);
  a.m.loop([{ sender: a.host, opCode: OP.FORFEIT, data: {} }]);
  assert.equal(outcome(a)[0]?.body.status, 'forfeit');
  assert.equal(a.wins.length, 0, 'no finished round, no board');
}

/** Seat 0 wins round 1, then two drawn rounds: the sim's stale rule ends it 1–0 (sproto-duel world.ts nextRound). */
function staleWin(a: Arena, rounds: { round: number; winnerSeat: number | null; wins: number[] }[], result: { winnerSeat: number | null; wins: number[]; rounds: number }): void {
  for (const r of rounds) {
    play(a, 10);
    a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { ...r, reason: r.winnerSeat === null ? 'time' : 'ko' } }]);
  }
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: result },
    { sender: a.guest, opCode: OP.RESULT, data: result },
  ]);
}

// SRV-013 / DUEL-001: 1–0 after two drawn rounds is a legal end (the stale rule) and is verified.
{
  const a = start();
  staleWin(a, [
    { round: 1, winnerSeat: 0, wins: [1, 0] },
    { round: 2, winnerSeat: null, wins: [1, 0] },
    { round: 3, winnerSeat: null, wins: [1, 0] },
  ], { winnerSeat: 0, wins: [1, 0], rounds: 3 });
  const out = outcome(a)[0]!.body;
  assert.equal(out.status, 'verified', 'W-D-D ends 1-0 and is verified');
  assert.equal(out.winnerSeat, 0);
  assert.equal(a.wins.length, 1);
}
// A 1–0 that did not end on two draws is still implausible (the match was not over).
{
  const a = start();
  staleWin(a, [
    { round: 1, winnerSeat: 0, wins: [1, 0] },
    { round: 2, winnerSeat: null, wins: [1, 0] },
  ], { winnerSeat: 0, wins: [1, 0], rounds: 2 });
  assert.equal(outcome(a)[0]?.body.reason, 'implausible', 'W-D is not over');
}
{
  const a = start();
  staleWin(a, [
    { round: 1, winnerSeat: null, wins: [0, 0] },
    { round: 2, winnerSeat: 0, wins: [1, 0] },
    { round: 3, winnerSeat: null, wins: [1, 0] },
  ], { winnerSeat: 0, wins: [1, 0], rounds: 3 });
  assert.equal(outcome(a)[0]?.body.reason, 'implausible', 'D-W-D: the last two rounds are not both draws');
}
{
  // D-W-D-D: 1–0 after the third and fourth round were drawn.
  const a = start();
  staleWin(a, [
    { round: 1, winnerSeat: null, wins: [0, 0] },
    { round: 2, winnerSeat: 1, wins: [0, 1] },
    { round: 3, winnerSeat: null, wins: [0, 1] },
    { round: 4, winnerSeat: null, wins: [0, 1] },
  ], { winnerSeat: 1, wins: [0, 1], rounds: 4 });
  assert.equal(outcome(a)[0]?.body.status, 'verified');
  assert.equal(outcome(a)[0]?.body.winnerSeat, 1);
}

// SRV-013 / DUEL-003: a ROUND dropped on a reconnect no longer voids a match both players agree on.
{
  const a = start();
  play(a, 10);
  // Round 1's ROUND never arrived; round 2's did.
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: 0, reason: 'ko', wins: [2, 0] } }]);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  assert.equal(outcome(a)[0]?.body.status, 'verified', 'a missing ROUND with agreeing RESULTs');
}
{
  // The last ROUND missing: the RESULT's wins can't be checked against it, only against the ones received.
  const a = start();
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 0, reason: 'ko', wins: [1, 0] } }]);
  play(a, 10);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  assert.equal(outcome(a)[0]?.body.status, 'verified', 'the last ROUND missing');
}
{
  // Queued ROUNDs flushed together after a re-join arrive in one tick: not "too quick".
  const a = start();
  play(a, 20);
  a.m.loop([
    { sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 0, reason: 'ko', wins: [1, 0] } },
    { sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: 0, reason: 'ko', wins: [2, 0] } },
  ]);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  assert.equal(outcome(a)[0]?.body.status, 'verified', 'two queued ROUNDs in one tick');
}
{
  // A ROUND re-sent after a re-join (the same round twice) is ignored, not a reason to void.
  const a = start();
  agreeSeat0Resent(a);
  assert.equal(outcome(a)[0]?.body.status, 'verified', 'a duplicate ROUND');
}
{
  // Missing ROUNDs do not let a RESULT contradict the ones that did arrive.
  const a = start();
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 1, reason: 'ko', wins: [0, 1] } }]);
  play(a, 10);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  assert.equal(outcome(a)[0]?.body.reason, 'implausible', 'seat 1 won round 1, so 2-0 for seat 0 is impossible');
}
{
  // Rounds still can't come faster than MIN_ROUND_S each, counted from START.
  const a = start();
  play(a, 3);
  a.m.loop([
    { sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 0, reason: 'ko', wins: [1, 0] } },
    { sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: 0, reason: 'ko', wins: [2, 0] } },
  ]);
  play(a, 15);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  assert.equal(outcome(a)[0]?.body.reason, 'implausible', 'two rounds in 3 s');
}

// SRV-013 / DUEL-012: the longest legal match (D-W-D-L-D-D, about 514 s) is not cut off by MAX_PLAY_S.
{
  const a = start();
  const seq: { winnerSeat: number | null; wins: number[] }[] = [
    { winnerSeat: null, wins: [0, 0] },
    { winnerSeat: 0, wins: [1, 0] },
    { winnerSeat: null, wins: [1, 0] },
    { winnerSeat: 1, wins: [1, 1] },
    { winnerSeat: null, wins: [1, 1] },
    { winnerSeat: null, wins: [1, 1] },
  ];
  seq.forEach((r, i) => {
    play(a, 86);
    a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: i + 1, winnerSeat: r.winnerSeat, reason: 'time', wins: r.wins } }]);
  });
  assert.equal(outcome(a).length, 0, 'still playing after 516 s');
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: null, wins: [1, 1], rounds: 6 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: null, wins: [1, 1], rounds: 6 } },
  ]);
  assert.equal(outcome(a)[0]?.body.status, 'draw');
}
{
  // A match that never ends still times out.
  const a = start();
  play(a, 601);
  assert.equal(outcome(a)[0]?.body.reason, 'max_play');
}

// Stall: the guest stops sending input while the host streams → the host wins.
{
  const a = start();
  for (let i = 0; i < 11 * TICK; i++) a.m.loop([{ sender: a.host, opCode: OP.SNAPSHOT, data: '{}' }]);
  const out = outcome(a)[0]!.body;
  assert.equal(out.reason, 'guest_stalled');
  assert.equal(out.winnerSeat, a.hostSeat);
}

// Pair / daily caps reached → verified but paid:false, no earn, and the board does not count it.
{
  const a = start({ paid: false, ranked: '1' });
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 0, reason: 'ko', wins: [1, 0] } }]);
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: 0, reason: 'ko', wins: [2, 0] } }]);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  const out = outcome(a)[0]!.body;
  assert.equal(out.status, 'verified');
  assert.deepEqual(plain(out.paid), {});
  assert.equal(a.earns.length, 0);
  assert.equal(a.payRows.length, 1);
  assert.match(String(a.payRows[0]![0]), /GREATEST\(w, l\)\) < 5 AND .* AND r\.winner = w\) < 10 /, 'pair and daily caps');
  assert.equal(a.wins.length, 0, 'over the caps, sproto_wins is not posted');
}

// Only the host's RESULT arrives and the guest is gone: after RESULT_WAIT the host wins by forfeit.
{
  const a = start();
  play(a, 16);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: a.hostSeat, reason: 'ko', wins: a.hostSeat === 0 ? [1, 0] : [0, 1] } }]);
  a.m.loop([{ sender: a.host, opCode: OP.RESULT, data: { winnerSeat: a.hostSeat, wins: a.hostSeat === 0 ? [2, 0] : [0, 2], rounds: 2 } }]);
  a.m.leave([a.guest]);
  a.m.ticks(6 * TICK);
  assert.equal(outcome(a)[0]?.body.reason, 'left_before_result');
}

// Private rooms: create (code + matchId), join by code, label closes, unknown and version errors.
{
  const mod = loadModule();
  assert.throws(() => mod.call('sproto.room_create', { userId: A, vars: { scope: 'hub' } }, { v: V }), /wrong_scope/);
  assert.throws(() => mod.call('sproto.room_create', { userId: A, vars: vars(SID_A) }, { v: '0' }), /version_mismatch/);
  const room = mod.call<{ matchId: string; code: string }>('sproto.room_create', { userId: A, username: 'alice', vars: vars(SID_A) }, { v: V });
  assert.match(room.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
  const m = mod.driver(room.matchId);
  m.join([presence(A, 'alice')], { vars: vars(SID_A) });
  assert.deepEqual(JSON.parse(m.match.label), { game: 'sproto', kind: 'sproto_arena', v: V, open: true, code: room.code });
  const joined = mod.call<{ matchId: string }>('sproto.room_join', { userId: B, vars: vars(SID_B) }, { code: room.code.toLowerCase(), v: V });
  assert.equal(joined.matchId, room.matchId);
  assert.throws(() => mod.call('sproto.room_join', { userId: B, vars: vars(SID_B) }, { code: room.code, v: '0' }), /version_mismatch/);
  assert.throws(() => mod.call('sproto.room_join', { userId: B, vars: vars(SID_B) }, { code: 'ZZZZZZ', v: V }), /room_not_found/);
  assert.throws(() => mod.call('sproto.room_join', { userId: B, vars: vars(SID_B) }, { code: 'bad', v: V }), /room_not_found/);
  assert.equal(m.join([presence(B, 'bob')], { vars: vars(SID_B) })[0]!.accept, true);
  assert.equal(JSON.parse(m.match.label).open, false, 'a full room is no longer listed');
  assert.equal(m.joinAttempt(presence(C), { vars: vars(SID_A) }).rejectMessage, 'match_full');
  m.loop([{ sender: presence(A, 'alice'), opCode: OP.HELLO, data: { v: V } }, { sender: presence(B, 'bob'), opCode: OP.HELLO, data: { v: V } }]);
  assert.equal(m.dispatcher.sent(OP.START).length, 2);
  // An accepted join attempt that never becomes a join (the tab closed mid-join) does not hold the
  // second seat: after the hold, someone else can take it.
  {
    const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const F = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const held = mod.call<{ matchId: string; code: string }>('sproto.room_create', { userId: D, username: 'dee', vars: vars(SID_A) }, { v: V });
    const hm = mod.driver(held.matchId);
    hm.join([presence(D, 'dee')], { vars: vars(SID_A) });
    assert.equal(hm.joinAttempt(presence(E, 'eve'), { vars: vars(SID_B) }).accept, true);
    assert.equal(hm.joinAttempt(presence(F), { vars: vars(SID_A) }).rejectMessage, 'match_full', 'a join in flight keeps the seat');
    hm.ticks(16 * TICK);
    assert.equal(hm.joinAttempt(presence(F), { vars: vars(SID_A) }).accept, true, 'an abandoned join frees the seat');
    assert.equal(plain((hm.state as { players: string[] }).players).join(','), [D, F].join(','));
    hm.join([presence(F)], { vars: vars(SID_A) });
    assert.equal(hm.joinAttempt(presence(E, 'eve'), { vars: vars(SID_B) }).rejectMessage, 'match_full', 'a joined seat is never freed this way');
  }
  // The join timeout starts when the friend arrives, not when the room was made: network delay
  // before the friend's HELLO must not close an older room (HUB-02).
  for (const wait of [35, 290]) {
    const host = presence(`${wait}`.padStart(8, '0') + '-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const friend = presence(`${wait}`.padStart(8, '0') + '-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    const late = mod.call<{ matchId: string }>('sproto.room_create', { userId: host.userId, vars: vars(SID_A) }, { v: V });
    const rm = mod.driver(late.matchId);
    rm.join([host], { vars: vars(SID_A) });
    rm.loop([{ sender: host, opCode: OP.HELLO, data: { v: V } }]);
    rm.ticks(wait * TICK);
    assert.equal(rm.join([friend], { vars: vars(SID_B) })[0]!.accept, true);
    rm.ticks(3);
    assert.equal(rm.dispatcher.sent(OP.CANCEL).length, 0, `a friend after ${wait} s is not cancelled`);
    rm.loop([{ sender: friend, opCode: OP.HELLO, data: { v: V } }]);
    assert.equal(rm.dispatcher.sent(OP.START).length, 2, `a friend after ${wait} s starts the fight`);
  }
  // A friend who joins and never says HELLO still times out, 30 s after joining.
  {
    const host = presence('00000003-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const friend = presence('00000003-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    const quiet = mod.call<{ matchId: string }>('sproto.room_create', { userId: host.userId, vars: vars(SID_A) }, { v: V });
    const qm = mod.driver(quiet.matchId);
    qm.join([host], { vars: vars(SID_A) });
    qm.ticks(60 * TICK);
    qm.join([friend], { vars: vars(SID_B) });
    qm.ticks(29 * TICK);
    assert.equal(qm.dispatcher.sent(OP.CANCEL).length, 0);
    qm.ticks(2 * TICK);
    assert.equal(qm.dispatcher.sent<{ reason: string }>(OP.CANCEL)[0]?.body.reason, 'join_timeout');
  }
  // A room nobody joins expires.
  const lonely = mod.call<{ matchId: string }>('sproto.room_create', { userId: C, vars: vars(SID_A) }, { v: V });
  const lm = mod.driver(lonely.matchId);
  lm.join([presence(C)], { vars: vars(SID_A) });
  lm.ticks(301 * TICK);
  assert.equal(lm.dispatcher.sent<{ reason: string }>(OP.CANCEL)[0]?.body.reason, 'room_expired');
}

// Server shutdown mid-match.
{
  const a = start();
  play(a, 1);
  a.m.terminate(0);
  assert.equal(outcome(a)[0]?.body.status, 'server_shutdown');
}

/** Agreed 2-0 for seat 0, long enough to be a verified result. */
function agreeSeat0(a: Arena): void {
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 1, winnerSeat: 0, reason: 'ko', wins: [1, 0] } }]);
  play(a, 10);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: 0, reason: 'time', wins: [2, 0] } }]);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
}

/** agreeSeat0, with round 1's ROUND sent twice (a re-join resend). */
function agreeSeat0Resent(a: Arena): void {
  play(a, 10);
  const r1 = { round: 1, winnerSeat: 0, reason: 'ko', wins: [1, 0] };
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: r1 }]);
  play(a, 2);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: r1 }]);
  play(a, 8);
  a.m.loop([{ sender: a.host, opCode: OP.ROUND, data: { round: 2, winnerSeat: 0, reason: 'time', wins: [2, 0] } }]);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
}

/**
 * Missing, empty, "0", or any other value: 0 T, no earn, the win recorded once. Every ranked marker
 * now writes the result row, whose pair/daily cap decides the board post (DUEL-ON-001).
 */
function expectUnpaid(a: Arena, label: string): void {
  const out = outcome(a);
  assert.equal(out[0]?.body.status, 'verified', label);
  assert.equal(out[0]?.body.winnerSeat, 0, label);
  assert.deepEqual(plain(out[0]!.body.paid), {}, `${label} pays 0 T`);
  assert.equal(a.payRows.length, 1, `${label} writes the sproto_pvp_result cap row`);
  assert.equal(a.earns.length, 0, `${label} does not call earn`);
  assert.equal(a.wins.length, 1, `${label} records the win once`);
  a.m.loop([
    { sender: a.host, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
    { sender: a.guest, opCode: OP.RESULT, data: { winnerSeat: 0, wins: [2, 0], rounds: 2 } },
  ]);
  assert.equal(a.payRows.length, 1, label);
  assert.equal(a.earns.length, 0, label);
  assert.equal(a.wins.length, 1, `${label} replay does not record a second win or mint`);
}

// DUEL-ON-001: the pair/daily caps gate the board for every ranked marker. The sixth agreed win of a
// pair in a UTC day (the cap row comes back paid:false) posts nothing to sproto_wins.
for (const ranked of [undefined, '0', '1']) {
  const a = start({ paid: false, ranked });
  agreeSeat0(a);
  assert.equal(outcome(a)[0]?.body.status, 'verified');
  assert.equal(a.payRows.length, 1, `ranked ${String(ranked)}: cap row`);
  assert.equal(a.wins.length, 0, `ranked ${String(ranked)}: over the cap, no sproto_wins`);
}
{
  // The cap row failing to write is not a free board post either.
  const a = start();
  a.mod.nk.onSql('game.sproto_pvp_result', () => {
    throw new Error('db down');
  });
  agreeSeat0(a);
  assert.equal(outcome(a)[0]?.body.status, 'verified');
  assert.equal(a.wins.length, 0, 'no cap row, no sproto_wins');
}

// Pay only for ranked "1". Omitted, empty, "0", and any other value stay 0 T.
{
  const omitted = start();
  agreeSeat0(omitted);
  expectUnpaid(omitted, 'omitted ranked');
  for (const ranked of ['', '0', '2']) {
    const a = start({ ranked });
    agreeSeat0(a);
    expectUnpaid(a, `ranked ${JSON.stringify(ranked)}`);
  }
}

// HUB-W-1-02 staff ownership: a client may only bring a staff it owns (plan R.11 #8).
// Ownership is game.owned_item_ids (starter, relic-derived, item_owned) plus the
// Breakwater Coin, which Sproto Duel maps to the Nobu Staff. Anything else, and
// any read error, falls back to the starter. OP_START echoes the accepted staffs.
function staffMatch(mod: LoadedModule, helloA: unknown, helloB: unknown, via: 'hello' | 'accept' = 'hello'): { m: MatchDriver; staffs: string[] } {
  const pa = presence(A, 'alice'), pb = presence(B, 'bob');
  const id = mod.matchmake([
    { presence: pa, properties: { game: 'sproto', v: V } },
    { presence: pb, properties: { game: 'sproto', v: V } },
  ]);
  const m = mod.driver(id!);
  m.join([pa], { vars: vars(SID_A) });
  m.join([pb], { vars: vars(SID_B) });
  if (via === 'hello') {
    m.loop([
      { sender: pa, opCode: OP.HELLO, data: { v: V, staff: helloA } },
      { sender: pb, opCode: OP.HELLO, data: { v: V, staff: helloB } },
      { sender: pa, opCode: OP.ACCEPT, data: { v: V } },
      { sender: pb, opCode: OP.ACCEPT, data: { v: V } },
    ]);
  } else {
    m.loop([
      { sender: pa, opCode: OP.ACCEPT, data: { v: V, staff: helloA } },
      { sender: pb, opCode: OP.ACCEPT, data: { v: V, staff: helloB } },
    ]);
  }
  const starts = m.dispatcher.sent<{ staffs: string[] }>(OP.START);
  assert.equal(starts.length, 2);
  assert.deepEqual(plain(starts[0]!.body.staffs), plain(starts[1]!.body.staffs), 'both seats see the same staffs');
  return { m, staffs: plain(starts[0]!.body.staffs) };
}
{
  // Unowned staffs fall back to the starter; owned ones are kept and echoed.
  const mod = loadModule();
  const reads = ownStaffs(mod, { [A]: ['duel_staff_momentum', 'duel_staff_sproto'], [B]: ['duel_staff_sproto'] });
  const { staffs } = staffMatch(mod, 'duel_staff_momentum', 'duel_staff_moonward');
  assert.deepEqual(staffs, ['duel_staff_momentum', 'duel_staff_sproto'], 'an unowned listed staff is replaced by the starter');
  assert.deepEqual(reads.map((r) => r[0]).sort(), [A, B], 'one ownership read per player');
}
{
  // The starter needs no ownership row; an unknown id is the starter.
  const mod = loadModule();
  ownStaffs(mod, { [A]: [], [B]: [] });
  assert.deepEqual(staffMatch(mod, 'duel_staff_sproto', 'not_a_staff').staffs, ['duel_staff_sproto', 'duel_staff_sproto']);
}
{
  // Breakwater Coin owns the Nobu Staff (as in Sproto Duel's loadout); it does not own Moonward.
  const mod = loadModule();
  ownStaffs(mod, { [A]: ['duel_staff_sproto'], [B]: ['duel_staff_sproto'] }, { [A]: true, [B]: true });
  assert.deepEqual(staffMatch(mod, 'duel_staff_nobu', 'duel_staff_moonward').staffs, ['duel_staff_nobu', 'duel_staff_sproto']);
}
{
  // Fighter's Might: game.owned_item_ids lists it for a Tidebreaker Belt owner, so the owner keeps it
  // and a player without the Belt gets the starter.
  const mod = loadModule();
  ownStaffs(mod, { [A]: ['duel_staff_sproto', 'duel_staff_fighters_might'], [B]: ['duel_staff_sproto'] });
  assert.deepEqual(staffMatch(mod, 'duel_staff_fighters_might', 'duel_staff_fighters_might').staffs, ['duel_staff_fighters_might', 'duel_staff_sproto']);
}
{
  // A failed ownership read fails closed to the starter.
  const mod = loadModule();
  mod.nk.onSql('game.owned_item_ids', () => {
    throw new Error('db down');
  });
  assert.deepEqual(staffMatch(mod, 'duel_staff_nobu', 'duel_staff_momentum').staffs, ['duel_staff_sproto', 'duel_staff_sproto']);
}
{
  // No ownership row at all (empty result) is the starter too.
  const mod = loadModule();
  assert.deepEqual(staffMatch(mod, 'duel_staff_nobu', 'duel_staff_momentum').staffs, ['duel_staff_sproto', 'duel_staff_sproto']);
}
{
  // ACCEPT carries the staff too (first message and a later change): same check, one read per player.
  const mod = loadModule();
  const reads = ownStaffs(mod, { [A]: ['duel_staff_moonward', 'duel_staff_sproto'], [B]: ['duel_staff_sproto'] });
  assert.deepEqual(staffMatch(mod, 'duel_staff_moonward', 'duel_staff_nobu', 'accept').staffs, ['duel_staff_moonward', 'duel_staff_sproto']);
  const mod2 = loadModule();
  const reads2 = ownStaffs(mod2, { [A]: ['duel_staff_sproto'], [B]: ['duel_staff_sproto'] });
  const pa = presence(A, 'alice'), pb = presence(B, 'bob');
  const id = mod2.matchmake([{ presence: pa, properties: { game: 'sproto', v: V } }, { presence: pb, properties: { game: 'sproto', v: V } }]);
  const m = mod2.driver(id!);
  m.join([pa], { vars: vars(SID_A) });
  m.join([pb], { vars: vars(SID_B) });
  m.loop([{ sender: pa, opCode: OP.HELLO, data: { v: V, staff: 'duel_staff_sproto' } }]);
  m.loop([{ sender: pa, opCode: OP.ACCEPT, data: { v: V, staff: 'duel_staff_momentum' } }]);
  m.loop([{ sender: pa, opCode: OP.ACCEPT, data: { v: V, staff: 'duel_staff_moonward' } }]);
  m.loop([{ sender: pb, opCode: OP.ACCEPT, data: { v: V, staff: 'duel_staff_sproto' } }]);
  const starts = m.dispatcher.sent<{ staffs: string[] }>(OP.START);
  assert.deepEqual(plain(starts[0]!.body.staffs), ['duel_staff_sproto', 'duel_staff_sproto'], 'a later ACCEPT cannot swap in an unowned staff');
  assert.equal(reads.length, 2);
  assert.equal(reads2.filter((r) => r[0] === A).length, 1, 'ownership is read once per player per match');
  // The cached ownership is plain JSON in match state.
  const st = plain(m.state) as { ownedStaffs: Record<string, string[]> };
  assert.deepEqual(st.ownedStaffs[A], ['duel_staff_sproto']);
}

// A HELLO during play is ignored: a losing player cannot void the fight (no forfeit, no win
// row) with a bad version, and cannot swap the staff START already locked in.
{
  const a = start();
  a.m.loop([{ sender: a.pb, opCode: OP.HELLO, data: { v: 'not-the-version', staff: 'duel_staff_sproto' } }]);
  assert.equal(a.m.dispatcher.sent(OP.CANCEL).length, 0, 'no cancel during play');
  assert.equal((a.m.state as { phase: string }).phase, 'playing');
  a.m.loop([{ sender: a.pa, opCode: OP.HELLO, data: { v: V, staff: 'duel_staff_sproto' } }]);
  assert.equal((plain(a.m.state) as { staffs: Record<string, string> }).staffs[A], 'duel_staff_nobu', 'the staff stays as started');
}

console.log('sproto_arena tests ok');
