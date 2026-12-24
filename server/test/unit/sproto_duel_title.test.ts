// Sproto Fighter `sproto_duel`: the Duelist title for the winner of an online duel
// (docs/contracts/items-rewards.md, section 5.4). It goes to a signed-in winner over a signed-in
// opponent when the server's simulation decided the duel, or when the opponent gave up after 30 s of
// play while behind on health. The wager is settled first, and a failed award changes nothing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadModule, plain, presence } from './harness';

const U0 = '00000000-0000-4000-8000-0000000000d0';
const U1 = '00000000-0000-4000-8000-0000000000d1';
const OP = { HELLO: 1, OUTCOME: 6, INPUTS: 8, DESYNC: 10 };

const mod = loadModule();
const sim = mod.global.SPROTO_SIM_VERSION as string;
const Duel = mod.global.SprotoDuel as { FRAME_LIMIT: number; TITLE_FORFEIT_FRAMES: number };
const Sim = mod.global.SprotoSim as {
  PLAYABLE_FIGHTERS: string[];
  createState(fighter: string, mode: string, opponent: string): { winner: number | null; [key: string]: unknown };
  step(state: Record<string, unknown>, inputs: [number, number]): void;
};
type DuelState = { phase: string; simFrame: number; inputBase: number; game: string | null; wager: boolean; outcome: Record<string, unknown> | null };
const create = mod.nk.matchCreate as (module: string, params: Record<string, string>) => string;

let awardAnswer = (): Record<string, unknown>[] => [{ result: JSON.stringify({ granted_items: ['fighter_duelist_title'] }) }];
mod.nk.onSql(/game\.award_event/, () => awardAnswer());
mod.nk.onSql(/game\.sproto_wager_settle/, () => [{ r: JSON.stringify({ status: 'settled' }) }]);

/** A duel that is being played. `guest` is a seat whose account has no email. */
function playing(opts: { guest?: number; wager?: boolean; fighters?: [string, string] } = {}) {
  [U0, U1].forEach((userId, seat) => {
    mod.nk.accounts.set(userId, { user: { userId, username: `seat${seat}` }, ...(seat === opts.guest ? {} : { email: `seat${seat}@example.test` }) });
    mod.nk.localcache.delete(`guest:${userId}`);
  });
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
  mod.logger.lines.length = 0;
  /** The server's copy of the duel at `frame`, with this health. */
  const at = (frame: number, hp: readonly [number, number]) => {
    const game = JSON.parse(state().game!) as { fighters: { hp: number }[] };
    game.fighters[0]!.hp = hp[0];
    game.fighters[1]!.hp = hp[1];
    state().game = JSON.stringify(game);
    state().simFrame = frame;
    state().inputBase = frame;
  };
  /** Both players send these inputs. */
  const send = (start: number, pairs: [number, number][]) => m.loop([
    { sender: a, opCode: OP.INPUTS, data: { start, masks: pairs.map((p) => p[0]) } },
    { sender: b, opCode: OP.INPUTS, data: { start, masks: pairs.map((p) => p[1]) } },
  ]);
  return { m, a, b, id, state, at, send };
}

const awards = () => mod.nk.sqlCalls.filter((c) => c.sql.includes('game.award_event'));
const winners = () => awards().map((c) => c.args[0]);
const outcome = (s: DuelState) => plain(s.outcome) as { status: string; reason: string; winnerSeat?: number | null; deltas?: Record<string, number> };

/** Seat 1 leaves and stays away past the reconnect window. */
function forfeit(run: ReturnType<typeof playing>, frame: number, hp: readonly [number, number]): void {
  run.at(frame, hp);
  run.m.leave([run.b]);
  run.m.ticks(202);
  assert.deepEqual([outcome(run.state()).reason, outcome(run.state()).winnerSeat], ['forfeit', 0]);
}

/** Seat 0 fights to a KO that the server's simulation sees. */
function knockout(opts: { guest?: number; wager?: boolean } = {}): ReturnType<typeof playing> {
  const fighters: [string, string] = [Sim.PLAYABLE_FIGHTERS[0]!, Sim.PLAYABLE_FIGHTERS[1]!];
  let seed = 11;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const local = Sim.createState(fighters[0], 'versus', fighters[1]);
  const run = playing({ ...opts, fighters });
  for (let f = 0; f < 36000 && local.winner === null; f += 6) {
    const chunk: [number, number][] = [];
    for (let i = 0; i < 6 && local.winner === null; i += 1) {
      const pair: [number, number] = [2 /* right */ | (rand() < 0.5 ? 64 /* heavy */ : 16 /* light */), rand() < 0.2 ? 1 /* left */ : 0];
      chunk.push(pair);
      Sim.step(local, pair);
    }
    run.send(f, chunk);
  }
  assert.equal(local.winner, 0, 'the script ends in a KO for seat 0');
  assert.deepEqual([outcome(run.state()).reason, outcome(run.state()).winnerSeat], ['verified', 0]);
  return run;
}

// A KO: one award for the winner, and it fits the rule in the catalog.
{
  const run = knockout();
  assert.equal(awards().length, 1);
  const args = plain(awards()[0]!.args);
  const key = `srv:fighter_duelist_title:${createHash('sha256').update(run.id, 'utf8').digest('hex').slice(0, 16)}`;
  assert.deepEqual(args.slice(0, 5), [U0, 'sproto-fighter', 'srv.fighter.duel_won', '{"online":true}', key]);
  const rule = plain((mod.global.ItemCatalog as { RULES: { itemId: string; game: string; event: string; match: object }[] }).RULES).find((row) => row.itemId === 'fighter_duelist_title')!;
  assert.deepEqual([rule.game, rule.event, rule.match], [args[1], args[2], JSON.parse(String(args[3]))]);
  run.m.ticks(60);
  assert.equal(awards().length, 1, 'one award per duel');
}

// The frame limit: more health wins the title too. Even health is a draw, and a draw gives nothing.
for (const [hp, expected] of [[[700, 400], [U0]], [[300, 900], [U1]], [[500, 500], []]] as const) {
  const run = playing();
  run.at(Duel.FRAME_LIMIT - 3, hp);
  run.send(Duel.FRAME_LIMIT - 3, [[0, 0], [0, 0], [0, 0]]);
  assert.equal(outcome(run.state()).reason, 'time_up');
  assert.deepEqual(winners(), expected, `time up at ${hp.join(' to ')}`);
}

// A forfeit counts after 30 s of play, and only for a winner who was ahead.
assert.equal(Duel.TITLE_FORFEIT_FRAMES, 1800);
for (const [label, frame, hp, expected] of [
  ['ahead after 30 s', 1800, [700, 400], [U0]],
  ['ahead, one frame early', 1799, [700, 400], []],
  ['behind on health', 1800, [400, 700], []],
  ['even health', 1800, [500, 500], []],
] as const) {
  const run = playing();
  forfeit(run, frame, hp);
  assert.deepEqual(winners(), expected, label);
}

// A cancelled duel gives nothing, however it stood.
{
  const run = playing();
  run.at(5000, [700, 100]);
  run.m.loop([{ sender: run.b, opCode: OP.DESYNC, data: { frame: 59, local: 1, remote: 2 } }]);
  assert.deepEqual([outcome(run.state()).status, outcome(run.state()).reason], ['cancelled', 'desync']);
  assert.deepEqual(winners(), []);
}
// Both players gone: refunded, no winner, no title.
{
  const run = playing();
  run.at(5000, [700, 100]);
  run.m.leave([run.a, run.b]);
  run.m.ticks(202);
  assert.equal(outcome(run.state()).reason, 'both_left');
  assert.deepEqual(winners(), []);
}

// A guest on either side: no title for the guest who won, and none for beating a guest.
for (const guest of [0, 1]) {
  knockout({ guest });
  assert.deepEqual(winners(), [], `seat ${guest} is a guest`);
  forfeit(playing({ guest }), 1800, [700, 400]);
  assert.deepEqual(winners(), [], `seat ${guest} is a guest, forfeit`);
}

// An account cannot be read as the duel ends. HubChat.isGuest says "guest" then. The log names the player and
// the item. A player who was read before still gets it, and the players are told the result either way.
{
  const { accountGetId } = mod.nk;
  const { isGuest } = mod.global.HubChat as { isGuest(nk: unknown, logger: unknown, userId: string): boolean };
  for (const known of [false, true]) {
    const run = playing();
    for (const id of [U0, U1]) {
      mod.nk.localcache.delete(`guest:${id}`);
      if (known) assert.equal(isGuest(mod.nk, mod.logger, id), false);
    }
    mod.nk.accountGetId = () => { throw new Error('accounts down'); };
    forfeit(run, 1800, [700, 400]);
    mod.nk.accountGetId = accountGetId;
    assert.deepEqual(winners(), known ? [U0] : []);
    const lost = mod.logger.lines.filter((l) => l.level === 'error' && l.message.includes('fighter_duelist_title') && l.message.includes(U0) && l.message.includes('accounts down'));
    assert.equal(lost.length, known ? 0 : 1);
    assert.equal(run.m.dispatcher.sent(OP.OUTCOME).length, 1);
  }
}

// A wager is settled before the award, and the duel is recorded after it, also when the award fails.
{
  const award = (mod.global.HubInventory as { award: unknown }).award;
  const answer = awardAnswer;
  for (const broken of ['', 'the database', 'the award itself']) {
    if (broken === 'the database') awardAnswer = () => { throw new Error('db down'); };
    if (broken === 'the award itself') (mod.global.HubInventory as { award: unknown }).award = () => { throw new Error('award broke'); };
    const run = playing({ wager: true });
    forfeit(run, 1800, [700, 400]);
    const calls = mod.nk.sqlCalls.map((c) => (/game\.(\w+)/.exec(c.sql) ?? [])[1]);
    assert.deepEqual(calls, broken === 'the award itself' ? ['sproto_wager_settle', 'fighter_duel_record'] : ['sproto_wager_settle', 'award_event', 'fighter_duel_record'], broken || 'works');
    assert.deepEqual(plain(mod.nk.sqlCalls[0]!.args), [run.id, U0, 'forfeit']);
    const expected = { status: 'settled', winnerSeat: 0, reason: 'forfeit', wager: true, stake: 10, deltas: { [U0]: 10, [U1]: -10 } };
    assert.deepEqual(outcome(run.state()), expected);
    assert.deepEqual(run.m.dispatcher.sent(OP.OUTCOME).map((s) => plain(s.body)), [expected], 'the players are told once');
    assert.equal(mod.logger.lines.some((l) => l.level === 'error' && /db down|award broke/.test(l.message)), !!broken, 'a failure is logged');
    assert.equal(run.m.match.ended, false, 'the match lingers as always');
    assert.equal(run.m.ticks(60), false, 'and then ends');
    awardAnswer = answer;
    (mod.global.HubInventory as { award: unknown }).award = award;
  }
}

console.log('sproto_duel title tests ok');
