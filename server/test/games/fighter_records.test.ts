// Sproto Fighter duel records (games/fighter_records.ts): which ends of a duel are written down, what
// goes into the row, that a write which fails changes nothing for the players, and who may read what.
// The SQL itself runs in server/test/pg/fighter_records.test.ts.
import assert from 'node:assert/strict';
import { loadModule, plain, presence, type LoadedModule } from '../unit/harness';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';
const OP = { HELLO: 1, START: 2, OUTCOME: 6, CANCEL: 7, INPUTS: 8, DESYNC: 10 };
type DuelState = { phase: string; simFrame: number; inputBase: number; game: string | null; outcome: Record<string, unknown> | null };

const mod = loadModule({ gojaState: true });
const sim = String(mod.global.SPROTO_SIM_VERSION);
const { FRAME_LIMIT } = mod.global.SprotoDuel as { FRAME_LIMIT: number };
for (const [id, name] of [[A, 'ada'], [B, 'bea']] as const) mod.nk.accounts.set(id, { user: { userId: id, username: name }, email: `${name}@example.test` });
mod.nk.onSql('FROM game.server_flags', () => [{ result: JSON.stringify({ state: 'on', allowlist: [], percent: 0 }) }]);
mod.nk.onSql('game.sproto_wager_hold', () => [{ r: JSON.stringify({ wagerId: 'w1', status: 'held', stake: 10 }) }]);
mod.nk.onSql('game.sproto_wager_settle', () => [{ r: JSON.stringify({ status: 'settled' }) }]);
mod.nk.onSql('game.sproto_wager_refund', () => [{ r: JSON.stringify({ status: 'refunded' }) }]);
mod.nk.onSql('game.award_event', () => [{ result: JSON.stringify({ granted_items: ['fighter_duelist_title'] }) }]);
let broken = false;
let watch = () => {};
mod.nk.onSql('game.fighter_duel_record', () => {
  watch();
  if (broken) throw new Error('database is down');
  return [{ result: '{"recorded": true}' }];
});

/** Puts a step function in front of the game's simulation, whose own is read-only. */
const realSim = mod.global.SprotoSim as object;
function fight(winner: 0 | 1 | 2 | null): void {
  mod.global.SprotoSim = Object.create(realSim, { step: { value: (game: { winner: number | null }) => { if (winner !== null) game.winner = winner; } } }) as object;
}

function playing(wager = false) {
  const m = mod.startMatch('sproto_duel', { players: JSON.stringify([A, B]), names: '{}', wager: wager ? '1' : '0', sim });
  const a = presence(A, 'ada', `a-${m.match.matchId}`);
  const b = presence(B, 'bea', `b-${m.match.matchId}`);
  m.join([a, b], { vars: { scope: 'hub' } });
  m.loop([
    { sender: a, opCode: OP.HELLO, data: { fighter: 'rivet', stage: 'ranch', sim } },
    { sender: b, opCode: OP.HELLO, data: { fighter: 'vela', stage: 'ranch', sim } },
  ]);
  const state = () => m.state as DuelState;
  assert.equal(state().phase, 'playing');
  mod.nk.sqlCalls.length = 0;
  mod.logger.lines.length = 0;
  const frames = (count: number) => {
    const start = state().inputBase;
    const masks = new Array<number>(count).fill(0);
    m.loop([{ sender: a, opCode: OP.INPUTS, data: { start, masks } }, { sender: b, opCode: OP.INPUTS, data: { start, masks } }]);
  };
  return { m, a, b, id: m.match.matchId, state, frames };
}
type Duel = ReturnType<typeof playing>;
const records = () => mod.nk.sqlCalls.filter((call) => call.sql.includes('game.fighter_duel_record')).map((call) => plain(call.args));
const reason = (duel: Duel) => String(duel.state().outcome?.reason);

function timeUp(duel: Duel, hp: [number, number]): void {
  const game = JSON.parse(duel.state().game!) as { fighters: { hp: number }[] };
  game.fighters.forEach((fighter, seat) => { fighter.hp = hp[seat]!; });
  Object.assign(duel.m.state as DuelState, { game: JSON.stringify(game), simFrame: FRAME_LIMIT - 3, inputBase: FRAME_LIMIT - 3 });
  duel.frames(3);
}

// ---- every end of a duel. A winner or a draw is one row; anything else is none.
const ends: [reason: string, winner: string | null | undefined, frames: number, end: (duel: Duel) => void][] = [
  ['verified', A, 1, (duel) => { fight(0); duel.frames(6); }],
  ['verified', B, 1, (duel) => { fight(1); duel.frames(6); }],
  ['draw', null, 1, (duel) => { fight(2); duel.frames(6); }],
  ['time_up', A, FRAME_LIMIT, (duel) => timeUp(duel, [700, 400])],
  ['time_up', B, FRAME_LIMIT, (duel) => timeUp(duel, [300, 400])],
  ['time_up', null, FRAME_LIMIT, (duel) => timeUp(duel, [400, 400])],
  ['forfeit', A, 30, (duel) => { duel.frames(30); duel.m.leave([duel.b]); duel.m.ticks(202); }],
  ['forfeit', B, 30, (duel) => { duel.frames(30); duel.m.leave([duel.a]); duel.m.ticks(202); }],
  ['forfeit', B, 0, (duel) => { duel.m.loop(Array.from({ length: 100 }, () => ({ sender: duel.a, opCode: 99, data: {} }))); }],
  ['both_left', undefined, 0, (duel) => { duel.m.leave([duel.a, duel.b]); duel.m.ticks(202); }],
  ['timeout', undefined, 0, (duel) => { duel.m.match.tick += 18_010; duel.m.loop([]); }],
  ['desync', undefined, 0, (duel) => { duel.m.loop([{ sender: duel.a, opCode: OP.DESYNC, data: { frame: 1, local: 1, remote: 2 } }]); }],
  ['input_mismatch', undefined, 0, (duel) => {
    const masks = new Array<number>(60).fill(0);
    duel.m.loop([{ sender: duel.a, opCode: OP.INPUTS, data: { start: 0, masks, checks: [[59, 1]] } }, { sender: duel.b, opCode: OP.INPUTS, data: { start: 0, masks } }]);
  }],
  ['server_shutdown', undefined, 0, (duel) => { duel.m.terminate(10); }],
  ['server_error', undefined, 0, (duel) => {
    mod.global.SprotoSim = Object.create(realSim, { step: { value: () => { throw new Error('simulation broke'); } } }) as object;
    duel.frames(3);
  }],
];
for (const wager of [false, true]) {
  for (const [why, winner, frames, end] of ends) {
    fight(null);
    const duel = playing(wager);
    end(duel);
    const label = `${wager ? 'wager' : 'quick'} ${why} ${String(winner)}`;
    assert.equal(reason(duel), why, label);
    assert.deepEqual(records(), winner === undefined ? [] : [[duel.id, A, B, winner, why, wager ? 'wager' : 'quick', 'rivet', 'vela', frames]], label);
    duel.m.ticks(60);
    assert.equal(records().length, winner === undefined ? 0 : 1, `${label}: once`);
  }
}
// A duel that never starts has none either.
{
  const m = mod.startMatch('sproto_duel', { players: JSON.stringify([A, B]), names: '{}', wager: '0', sim });
  mod.nk.sqlCalls.length = 0;
  m.ticks(601);
  assert.equal((m.state as DuelState).outcome?.reason, 'join_timeout');
  assert.deepEqual(records(), []);
}

// ---- the database does not take the record: the wager, the outcome and the title are as they are with it.
for (const wager of [false, true]) {
  const seen = [false, true].map((fails) => {
    broken = fails;
    fight(0);
    const duel = playing(wager);
    duel.frames(6);
    broken = false;
    const calls = mod.nk.sqlCalls.map((call) => (/game\.(\w+)/.exec(call.sql) ?? [])[1]);
    const errors = mod.logger.lines.filter((line) => line.level === 'error').map((line) => line.message);
    assert.equal(errors.length, fails ? 1 : 0, JSON.stringify(errors));
    if (fails) assert.match(errors[0]!, /record not written: Error: database is down/);
    const messages = duel.m.dispatcher.broadcasts.map((message) => [message.opCode, message.data, (message.presences ?? []).map((p) => p.userId)]);
    assert.equal(duel.m.match.ended, false);
    assert.equal(duel.m.ticks(60), false, 'the match ends as always');
    return { calls, messages };
  });
  assert.deepEqual(seen[1], seen[0], wager ? 'wager' : 'quick');
  assert.deepEqual(seen[0]!.calls, [...(wager ? ['sproto_wager_settle'] : []), 'award_event', 'fighter_duel_record'], 'the wager and the title come before the record');
  assert.deepEqual(JSON.parse(String(seen[0]!.messages.at(-1)![1])), {
    status: 'settled', winnerSeat: 0, reason: 'verified', wager, stake: 10, deltas: wager ? { [A]: 10, [B]: -10 } : {},
  });
}

// ---- the database is slow: when the record is written, both players have the result. Nothing they see waits for it.
for (const wager of [false, true]) {
  for (const [why, winner, , end] of ends) {
    if (winner === undefined) continue;
    fight(null);
    const duel = playing(wager);
    let told: unknown[] = [];
    watch = () => { told = duel.m.dispatcher.sent<{ reason: string }>(OP.OUTCOME).map((message) => message.body.reason); };
    end(duel);
    watch = () => {};
    assert.deepEqual(told, [why], `${wager ? 'wager' : 'quick'} ${why}: OUTCOME is out before the record`);
  }
}

// ---- fighter.record
const answer = {
  wins: 12, losses: 9, draws: 1,
  last: [
    { result: 'win', reason: 'verified', mode: 'quick', opponent: 'bea <b>', fighter: 'rivet', opponentFighter: 'vela', seconds: 42, at: 1_700_000_000_000 },
    { result: 'loss', reason: 'forfeit', mode: 'wager', opponent: null, fighter: 'vela', opponentFighter: 'rivet', seconds: 3, at: 1_699_999_000_000 },
  ],
};
mod.nk.onSql('FROM game.fighter_duel', () => [{ result: JSON.stringify(answer) }]);
const ask = (target: LoadedModule, userId: string | undefined, vars: Record<string, string> | null, body: unknown = {}) => {
  target.nk.sqlCalls.length = 0;
  return target.call<{ error?: string }>('fighter.record', { userId, vars }, body);
};
const hub = { scope: 'hub' };
const game = { scope: 'game', game: 'sproto-fighter', sid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
for (const vars of [hub, null, game]) {
  const got = ask(mod, A, vars);
  assert.deepEqual(got, { ...answer, last: [{ ...answer.last[0], opponent: 'bea b' }, { ...answer.last[1], opponent: '' }] }, 'names are cleaned, and an account that is gone has none');
}
// Whatever the request says, the account is the session's.
for (const body of [{ userId: B, user: B, user_id: B, player: B }, 'not json', [B]]) {
  ask(mod, A, hub, body);
  assert.deepEqual(mod.nk.sqlCalls.map((call) => plain(call.args)), [[A, 10]]);
}
assert.equal(ask(mod, A, { ...game, game: 'sproto-racer' }).error, 'wrong_scope');
assert.equal(ask(mod, A, { scope: 'odd' }).error, 'wrong_scope');
assert.equal(ask(mod, undefined, null).error, 'unauthorized');
assert.equal(mod.nk.sqlCalls.length, 0, 'a refusal reads nothing');
// Thirty reads a minute for each account.
{
  const limited = loadModule({ clock: 1_700_000_000_000 });
  limited.nk.onSql('FROM game.fighter_duel', () => [{ result: JSON.stringify(answer) }]);
  for (let i = 0; i < 30; i += 1) assert.equal(ask(limited, A, hub).error, undefined, `read ${i + 1}`);
  assert.equal(ask(limited, A, hub).error, 'rate_limited');
  assert.equal(ask(limited, B, hub).error, undefined);
  limited.clock!.now += 61_000;
  assert.equal(ask(limited, A, hub).error, undefined);
}
// A database that is down is a failure to try again, never an empty record.
mod.nk.onSql('FROM game.fighter_duel', () => { throw new Error('database is down'); });
assert.deepEqual(ask(mod, B, hub), { error: 'rpc_failed', message: 'internal', status: 500 });

console.log('fighter records tests ok');
