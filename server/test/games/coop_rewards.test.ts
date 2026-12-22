// H3-C: Coop boss eligibility is server-owned. One account, four seats, one
// award. God Mode, AFK, late join, and CPU takeover do not pay. The golden
// fight stays on its existing zero-reward path.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadModule, presence, type LoadedModule, type MatchDriver } from '../unit/harness';

const USER = '00000000-0000-4000-8000-000000000000';
const SID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
// Coop #26: four seats per match, so one account holds four of its devices.
const DEVICES = ['k1', 'k2', 'gp0', 'gp1'];
const FP = '215e37dfc3dde16f03aecea79e3180a340b057d10c1e8ac5dd5fa1e2bb7ea98f';
const OP = { HELLO: 1, READY: 3 };

function game(userId = USER) {
  return { userId, sessionId: `s-${userId}`, username: 'ada', vars: { scope: 'game', game: 'sproto-coop-battle', sid: SID } };
}

function loadCoop() {
  return loadModule({ env: { COOP_AUTHORITATIVE: '1' } });
}

interface CoopState {
  phase: string;
  session: {
    state: { t: number; god: boolean; mode: string; stageIdx: number; players: { ctrl: string }[]; boss?: { st?: string; t?: number; hp?: number } | null };
    seats: { human: boolean }[];
    encounter: { accounts: Record<string, { neutralAlive: number; presentAtStart?: boolean }> } | null;
  } | null;
  released: Record<string, number>;
  payFacts: { accounts: { slots: number; accountId: string; out?: number }[]; assistance: string; god: number } | null;
  hubSid: Record<string, string>;
}

function stateOf(m: MatchDriver): CoopState {
  return m.state as CoopState;
}

function hydrate(mod: LoadedModule, m: MatchDriver): CoopState {
  const st = m.state as CoopState & { cold?: boolean; simPacked?: unknown; matchId?: string };
  const bag = mod.global.CoopMatch as { liveSession?(id: string): CoopState['session'] };
  const held = st.matchId && bag.liveSession ? bag.liveSession(st.matchId) : null;
  if (held && held.state.players && held.state.players.length === 4) {
    st.session = held;
    st.cold = false;
    return st;
  }
  if (st.cold && st.simPacked && st.session) {
    const Sim = mod.global.Sim as { importState(data: unknown): CoopState['session'] extends infer S ? S extends { state: infer T } ? T : never : never };
    st.session.state = Sim.importState(st.simPacked) as CoopState['session'] extends infer S ? S extends { state: infer T } ? T : never : never;
    st.cold = false;
  }
  return st;
}

function settles(mod: LoadedModule) {
  return mod.nk.sqlCalls.filter((call) => call.sql.includes('SELECT game.settle_coop_clear'));
}

function start(mod: LoadedModule, userId = USER) {
  const created = mod.call<{ matchId: string; error?: string }>('coop.room_create', game(userId), {});
  assert.equal(created.error, undefined, JSON.stringify(created));
  const m = mod.driver(created.matchId);
  const p = presence(userId, 'ada', `s-${userId}`);
  assert.equal(m.join([p], game(userId))[0]?.accept, true);
  m.loop([{ sender: p, opCode: OP.HELLO, data: { t: 'hello', protocol: 1, fingerprint: FP, devices: DEVICES } }]);
  m.loop([{ sender: p, opCode: OP.READY, data: { t: 'ready' } }]);
  assert.equal(stateOf(m).phase, 'playing');
  return { m, p };
}

function killBoss(mod: LoadedModule, m: MatchDriver): void {
  const live = hydrate(mod, m);
  const boss = {
    bi: 0, phase: 1, hp: 0, maxHp: 100, x: 10, y: 10, z: 0, face: -1,
    st: 'dead', t: 200, row: 0, w: 40, cycle: 0, flash: 0, tx: 0, ty: 0, hitCd: 0, adds: 0,
  };
  (live.session!.state as { boss?: unknown; mode: string }).boss = boss;
  live.session!.state.mode = 'play';
  m.loop([]);
}

const mod = loadCoop();
const CoopRewards = mod.global.CoopRewards as {
  FINGERPRINT: string;
  FINGERPRINT_0041: string;
  FINGERPRINT_0063: string;
  FINGERPRINT_0071: string;
  FINGERPRINT_0072: string;
  FINGERPRINT_0073: string;
  FINGERPRINT_0075: string;
  FINGERPRINT_0086: string;
  PAY: number;
  SWEEP: number;
  BOSSES: string[];
  BOARD_ID: string;
  BANKED_REASON: string;
  BANKED_EVENT: string;
  decide(row: { accountId: string; slots: number; presentAtStart: number; nonNeutral: number; neutralAlive: number; downTicks: number; out?: number }, gates: { practice: boolean; god: boolean; stageSelect: boolean; released: boolean; knownBoss: boolean }, afkAlive: number): { eligible: boolean; reason: string };
  clientBlocked(name: string): boolean;
};
const gates = { practice: false, god: false, stageSelect: false, released: false, knownBoss: true };
const present = { accountId: USER, slots: 4, presentAtStart: 1, nonNeutral: 4, neutralAlive: 0, downTicks: 0 };

{
  assert.equal(CoopRewards.BOSSES.length, 12);
  assert.equal(CoopRewards.PAY, 20);
  assert.equal(CoopRewards.SWEEP, 240);
  const clear = CoopRewards.decide(present, gates, 300);
  assert.equal(clear.eligible, true);
  assert.equal(clear.reason, 'clear');
  const downed = CoopRewards.decide({ ...present, nonNeutral: 0, downTicks: 800, neutralAlive: 0 }, gates, 300);
  assert.equal(downed.reason, 'clear', 'downed support is not a damage miss');
  assert.equal(CoopRewards.decide({ ...present, nonNeutral: 0, neutralAlive: 300, downTicks: 0 }, gates, 300).reason, 'afk');
  assert.equal(CoopRewards.decide({ ...present, presentAtStart: 0 }, gates, 300).reason, 'late_join');
  assert.equal(CoopRewards.decide(present, { ...gates, released: true }, 300).reason, 'cpu_takeover');
  assert.equal(CoopRewards.decide(present, { ...gates, god: true }, 300).reason, 'god_mode');
  assert.equal(CoopRewards.decide(present, { ...gates, practice: true }, 300).reason, 'practice');
  assert.equal(CoopRewards.decide(present, { ...gates, stageSelect: true }, 300).reason, 'stage_select');
  assert.equal(CoopRewards.decide(present, { ...gates, knownBoss: false }, 300).reason, 'unknown_boss');
  assert.equal(CoopRewards.decide({ ...present, slots: 1 }, gates, 300).reason, 'clear');
  // Out for the kill: every seat of the account was dead when the boss fell.
  const out = CoopRewards.decide({ ...present, out: 1 }, gates, 300);
  assert.equal(out.eligible, false);
  assert.equal(out.reason, 'knocked_out');
  assert.equal(CoopRewards.decide({ ...present, out: 0 }, gates, 300).eligible, true);
  assert.equal(CoopRewards.decide({ ...present, downTicks: 900, out: 0 }, gates, 300).reason, 'clear', 'downed is not out');
  assert.equal(CoopRewards.decide(present, gates, 300).eligible, true, 'facts without out are not out');
  assert.equal(CoopRewards.decide({ ...present, presentAtStart: 0, out: 1 }, gates, 300).reason, 'late_join');
  assert.equal(CoopRewards.decide({ ...present, nonNeutral: 0, neutralAlive: 300, out: 1 }, gates, 300).reason, 'afk');
  assert.equal(CoopRewards.decide({ ...present, out: 1 }, { ...gates, god: true }, 300).reason, 'god_mode');
}

{
  const HubSchema = mod.global.HubSchema as { all(): { id: string; statements: string[] }[] };
  const all = HubSchema.all();
  const ids = all.map((row) => row.id);
  assert.equal(ids.some((id) => id.startsWith('0036_')), false);
  assert.equal(ids.some((id) => id.startsWith('0038_')), false);
  assert.ok(ids.indexOf('0041_coop_boss_receipt') > ids.indexOf('0040_shooter_boss_receipt'));
  const sql = all.find((row) => row.id === '0041_coop_boss_receipt')!.statements.join('\n');
  for (const boss of CoopRewards.BOSSES) assert.ok(sql.includes(`'${boss}'`), boss);
  assert.equal(sql.includes('event_rule'), false);
  assert.equal(sql.includes('game_session_game'), false);
  assert.equal(sql.includes('vcoin'), false);
  assert.match(sql, /tickets = 20/);
  assert.match(sql, /coop_stage_clear_ms_v1/);
  assert.match(sql, /shooter_story_clear_ms_v1/);
  assert.equal(sql.includes('p_slots *'), false);
  assert.equal(sql.includes('p_phase'), false);
  assert.match(sql, /phasesAreOneClear', 1/);
  const shooter = all.find((row) => row.id === '0040_shooter_boss_receipt')!.statements.join('\n');
  assert.match(shooter, /srv_shooter_boss_clear/);

  // The current fingerprint is separate from already-applied migrations.
  const CoopProto = mod.global.CoopProto as { FINGERPRINT: string };
  const pin = JSON.parse(readFileSync(fileURLToPath(new URL('../../modules/vendor/coop-sim.pin.json', import.meta.url)), 'utf8')) as { contentSha256: string };
  assert.equal(CoopProto.FINGERPRINT, pin.contentSha256);
  assert.equal(CoopRewards.FINGERPRINT, CoopProto.FINGERPRINT, 'receipts carry the label of the sim that settled them');
  assert.equal(CoopRewards.FINGERPRINT, FP);
  assert.equal(sql.includes(CoopRewards.FINGERPRINT_0041), true, '0041 is frozen with its own literal');
  assert.equal(sql.includes(CoopRewards.FINGERPRINT), false);
  const relabel = all.filter((row) => row.id === '0063_coop_settle_fingerprint');
  assert.equal(relabel.length, 1);
  assert.equal(relabel[0]!.statements.length, 1);
  const swap = relabel[0]!.statements[0]!;
  assert.ok(swap.includes(`replace(src, '${CoopRewards.FINGERPRINT_0041}', '${CoopRewards.FINGERPRINT_0063}')`));
  assert.ok(swap.includes("pg_get_functiondef('game.settle_coop_clear(uuid,uuid,text,text,text,date,bigint,bigint,smallint,text,integer,integer,text,text,text)'::regprocedure)"));
  assert.equal(/tickets|earn_window|coop_receipt|UPDATE|DELETE|INSERT/.test(swap), false, 'the migration rewrites no row and no amount');
  assert.ok(ids.indexOf('0063_coop_settle_fingerprint') > ids.indexOf('0062_hub_exchange_open'));
  const combat = all.filter(row => row.id === '0071_coop_combat_fingerprint');
  assert.equal(combat.length, 1);
  assert.equal(combat[0]!.statements.length, 1);
  const combatSwap = combat[0]!.statements[0]!;
  assert.ok(combatSwap.includes(`replace(src, quote_literal('${CoopRewards.FINGERPRINT_0063}'), quote_literal('${CoopRewards.FINGERPRINT_0071}'))`));
  assert.equal(/tickets|earn_window|coop_receipt|UPDATE|DELETE|INSERT/.test(combatSwap), false, 'the migration rewrites no row and no amount');
  assert.ok(ids.indexOf('0071_coop_combat_fingerprint') > ids.indexOf('0070_shooter_campaign_later_levels'));
  const mecha = all.filter(row => row.id === '0072_coop_mecha_fingerprint');
  assert.equal(mecha.length, 1);
  assert.equal(mecha[0]!.statements.length, 1);
  const mechaSwap = mecha[0]!.statements[0]!;
  assert.ok(mechaSwap.includes(`replace(src, quote_literal('${CoopRewards.FINGERPRINT_0071}'), quote_literal('${CoopRewards.FINGERPRINT_0072}'))`));
  assert.equal(/tickets|earn_window|coop_receipt|UPDATE|DELETE|INSERT/.test(mechaSwap), false, 'the migration rewrites no row and no amount');
  assert.ok(ids.indexOf('0072_coop_mecha_fingerprint') > ids.indexOf('0071_coop_combat_fingerprint'));
  const transform = all.filter(row => row.id === '0073_coop_transform_fingerprint');
  assert.equal(transform.length, 1);
  assert.equal(transform[0]!.statements.length, 1);
  const transformSwap = transform[0]!.statements[0]!;
  assert.ok(transformSwap.includes(`previous_label constant text := quote_literal('${CoopRewards.FINGERPRINT_0072}')`));
  assert.ok(transformSwap.includes(`current_label constant text := quote_literal('${CoopRewards.FINGERPRINT_0073}')`));
  assert.ok(transformSwap.includes('replace(src, previous_label, current_label)'));
  assert.equal(/tickets|earn_window|coop_receipt|UPDATE|DELETE|INSERT/.test(transformSwap), false, 'the migration rewrites no row and no amount');
  assert.ok(ids.indexOf('0073_coop_transform_fingerprint') > ids.indexOf('0072_coop_mecha_fingerprint'));
  const wire = all.filter(row => row.id === '0075_coop_wire_fingerprint');
  assert.equal(wire.length, 1);
  assert.equal(wire[0]!.statements.length, 1);
  const wireSwap = wire[0]!.statements[0]!;
  assert.ok(wireSwap.includes(`previous_label constant text := quote_literal('${CoopRewards.FINGERPRINT_0073}')`));
  assert.ok(wireSwap.includes(`current_label constant text := quote_literal('${CoopRewards.FINGERPRINT_0075}')`));
  const rosterSwap = all.find(row => row.id === '0086_coop_roster_fingerprint')!.statements[0]!;
  assert.ok(rosterSwap.includes(`previous_label constant text := quote_literal('${CoopRewards.FINGERPRINT_0075}')`));
  assert.ok(rosterSwap.includes(`current_label constant text := quote_literal('${CoopRewards.FINGERPRINT_0086}')`));
  const fullSwap = all.find(row => row.id === '0088_coop_full_roster_fingerprint')!.statements[0]!;
  assert.ok(fullSwap.includes(`previous_label constant text := quote_literal('${CoopRewards.FINGERPRINT_0086}')`));
  assert.ok(fullSwap.includes(`current_label constant text := quote_literal('${CoopRewards.FINGERPRINT}')`));
  assert.ok(fullSwap.includes("replay_guard constant text := '  -- Historic Coop fingerprint 0086: '"));
  assert.equal(/tickets|earn_window|coop_receipt|UPDATE|DELETE|INSERT/.test(fullSwap), false, 'the migration rewrites no row and no amount');
  assert.ok(ids.indexOf('0088_coop_full_roster_fingerprint') > ids.indexOf('0086_coop_roster_fingerprint'));
  assert.ok(wireSwap.includes("replay_guard constant text := '  -- Historic Coop fingerprint 0073: '"));
  assert.ok(wireSwap.includes('replace(src, previous_label, current_label)'));
  assert.equal(/tickets|earn_window|coop_receipt|UPDATE|DELETE|INSERT/.test(wireSwap), false, 'the migration rewrites no row and no amount');
  assert.ok(ids.indexOf('0075_coop_wire_fingerprint') > ids.indexOf('0073_coop_transform_fingerprint'));
}

{
  const ctx = { userId: USER, vars: { scope: 'game', game: 'sproto-coop-battle', sid: SID, ranked: '0' } };
  const earn = mod.call<{ error?: string }>('tickets.earn', ctx, { amount: 20, reason: CoopRewards.BANKED_REASON, key: 'k1' });
  assert.equal(earn.error, 'server_reason');
  const named = mod.call<{ error?: string }>('tickets.earn', ctx, { amount: 20, reason: CoopRewards.BANKED_EVENT, key: 'k2' });
  assert.equal(named.error, 'server_reason');
  const event = mod.call<{ error?: string; tickets?: number }>('session.event', ctx, { eventId: CoopRewards.BANKED_EVENT, key: 'k3', data: { boss: '01-marina-bront' } });
  assert.equal(event.error, 'server_reason');
  assert.equal(event.tickets, undefined);
  const score = mod.call<{ error?: string }>('score.submit', ctx, { boardId: CoopRewards.BOARD_ID, value: 10, meta: {} });
  assert.equal(score.error, 'bad_board');
  assert.deepEqual(
    mod.call('session.event', ctx, { eventId: 'sproto.boss_defeated', key: 'k4', data: { boss: 'sahil', elapsed: 60 } }),
    { error: 'rpc_failed', message: 'internal', status: 500 },
    'Duel boss events still reach SQL',
  );
  // The fake SQL has no row for it: the guard logs that and answers without the error text (SRV-017).
  assert.match(mod.logger.lines.filter((l) => l.level === 'error').at(-1)?.message ?? '', /^rpc failure Error: empty_result/);
  const economy = mod.global.HubEconomy as { earn(nk: unknown, who: { userId: string; sid: string; game: string }, amount: number, reason: string, key: string): { error?: string } };
  assert.equal(economy.earn(mod.nk, { userId: USER, sid: SID, game: 'sproto-coop-battle' }, 20, CoopRewards.BANKED_REASON, 'k5').error, 'server_reason');
}

{
  const run = start(mod);
  assert.equal(stateOf(run.m).hubSid[USER], SID);
  mod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  mod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":true,"tickets":20,"sealed":true,"reason":"clear"}' }]);
  killBoss(mod, run.m);
  const calls = settles(mod);
  assert.equal(calls.length, 1);
  const args = calls[0]!.args;
  assert.equal(args[0], USER);
  assert.equal(args[1], SID);
  assert.equal(args[4], '01-marina-bront');
  assert.equal(args[5], '2026-11-08');
  assert.equal(args[8], 1);
  assert.equal(args[9], 'clear');
  assert.equal(args[10], 4);
  assert.equal(args[11], 1);
  assert.equal(args[12], FP, 'the match settles under the vendored sim label');
  assert.equal(args[13], 'all_human');
  assert.equal(stateOf(run.m).payFacts?.assistance, 'all_human');
  run.m.loop([]);
  assert.equal(settles(mod).length, 1);
}

{
  const godMod = loadCoop();
  const run = start(godMod);
  godMod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  godMod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":false,"tickets":0,"sealed":true,"reason":"god_mode"}' }]);
  const live = hydrate(godMod, run.m);
  live.session!.state.god = true;
  killBoss(godMod, run.m);
  const call = settles(godMod).at(-1);
  assert.ok(call, 'god mode still seals a zero');
  assert.equal(call?.args[8], 0);
  assert.equal(call?.args[9], 'god_mode');
}

{
  const lateMod = loadCoop();
  const created = lateMod.call<{ matchId: string }>('coop.room_create', game(), {});
  const m = lateMod.driver(created.matchId);
  const first = presence(USER, 'ada', 's-a');
  const secondId = '00000000-0000-4000-8000-000000000001';
  const second = presence(secondId, 'bea', 's-b');
  m.join([first], game());
  m.loop([{ sender: first, opCode: OP.HELLO, data: { t: 'hello', protocol: 1, fingerprint: FP, devices: ['k1'] } }]);
  m.loop([{ sender: first, opCode: OP.READY, data: { t: 'ready' } }]);
  m.ticks(5);
  m.join([second], { userId: secondId, sessionId: 's-b', username: 'bea', vars: { scope: 'game', game: 'sproto-coop-battle', sid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' } });
  m.loop([{ sender: second, opCode: OP.HELLO, data: { t: 'hello', protocol: 1, fingerprint: FP, devices: ['k2'] } }]);
  lateMod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  lateMod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":false,"sealed":true,"tickets":0}' }]);
  killBoss(lateMod, m);
  const calls = settles(lateMod);
  const late = calls.find((row) => row.args[0] === secondId);
  const early = calls.find((row) => row.args[0] === USER);
  assert.equal(late?.args[9], 'late_join');
  assert.equal(late?.args[8], 0);
  assert.equal(early?.args[9], 'clear');
  assert.equal(early?.args[10], 1);
}

{
  const afkMod = loadCoop();
  const run = start(afkMod, USER);
  const row = hydrate(afkMod, run.m).session?.encounter?.accounts[USER];
  assert.ok(row);
  row.neutralAlive = 400;
  (row as { nonNeutral?: number }).nonNeutral = 0;
  afkMod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  afkMod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":false,"sealed":true,"tickets":0,"reason":"afk"}' }]);
  killBoss(afkMod, run.m);
  const call = settles(afkMod).at(-1);
  assert.equal(call?.args[9], 'afk');
  assert.equal(call?.args[8], 0);
}

{
  const cpuMod = loadCoop();
  const run = start(cpuMod);
  hydrate(cpuMod, run.m);
  stateOf(run.m).released[USER] = 1;
  cpuMod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  cpuMod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":false,"sealed":true,"tickets":0}' }]);
  killBoss(cpuMod, run.m);
  const call = settles(cpuMod).at(-1);
  assert.equal(call?.args[9], 'cpu_takeover');
}

{
  const grace = loadCoop();
  const run = start(grace);
  const before = hydrate(grace, run.m).session?.encounter?.accounts[USER]?.neutralAlive ?? 0;
  run.m.leave([run.p]);
  run.m.ticks(8);
  const after = hydrate(grace, run.m).session?.encounter?.accounts[USER]?.neutralAlive ?? 0;
  assert.equal(after, before, 'reconnect grace does not add AFK time');
  assert.equal(settles(grace).length, 0);
}

// Out for the kill. Two accounts, present from the start: A holds two seats, B one.
const OTHER = '00000000-0000-4000-8000-000000000001';
const OTHER_SID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
interface LivePlayer { st: string; dead?: boolean; lives?: number; hp?: number }
function pair(pairMod: LoadedModule) {
  const created = pairMod.call<{ matchId: string }>('coop.room_create', game(), {});
  const m = pairMod.driver(created.matchId);
  const a = presence(USER, 'ada', 's-a');
  const b = presence(OTHER, 'bea', 's-b');
  m.join([a], game());
  m.join([b], { userId: OTHER, sessionId: 's-b', username: 'bea', vars: { scope: 'game', game: 'sproto-coop-battle', sid: OTHER_SID } });
  m.loop([{ sender: a, opCode: OP.HELLO, data: { t: 'hello', protocol: 1, fingerprint: FP, devices: ['k1', 'k2'] } }]);
  m.loop([{ sender: b, opCode: OP.HELLO, data: { t: 'hello', protocol: 1, fingerprint: FP, devices: ['k1'] } }]);
  m.loop([{ sender: a, opCode: OP.READY, data: { t: 'ready' } }, { sender: b, opCode: OP.READY, data: { t: 'ready' } }]);
  assert.equal(stateOf(m).phase, 'playing');
  pairMod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  pairMod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":false,"sealed":true,"tickets":0}' }]);
  return m;
}
function playersOf(pairMod: LoadedModule, m: MatchDriver, userId: string): LivePlayer[] {
  const session = hydrate(pairMod, m).session as unknown as { seats: { slot: number; human: boolean; accountId: string | null }[]; state: { players: LivePlayer[] } };
  return session.seats.filter((seat) => seat.human && seat.accountId === userId).map((seat) => session.state.players[seat.slot]!);
}
function kill(player: LivePlayer): void {
  player.st = 'dead';
  player.dead = true;
  player.lives = 0;
  player.hp = 0;
}
function lastFor(pairMod: LoadedModule, userId: string) {
  return settles(pairMod).filter((row) => row.args[0] === userId).at(-1);
}

{
  // B's only seat is dead when the boss falls: B is sealed unpaid, A is paid.
  const outMod = loadCoop();
  const m = pair(outMod);
  assert.equal(playersOf(outMod, m, USER).length, 2);
  const seats = playersOf(outMod, m, OTHER);
  assert.equal(seats.length, 1);
  kill(seats[0]!);
  killBoss(outMod, m);
  assert.equal(lastFor(outMod, OTHER)?.args[8], 0);
  assert.equal(lastFor(outMod, OTHER)?.args[9], 'knocked_out');
  assert.equal(lastFor(outMod, USER)?.args[8], 1);
  assert.equal(lastFor(outMod, USER)?.args[9], 'clear');
  assert.equal(stateOf(m).payFacts?.accounts.find((row) => row.accountId === OTHER)?.out, 1);

  // The flag belongs to that boss. B plays the next stage and is eligible for its boss.
  const before = settles(outMod).length;
  for (let i = 0; i < 400 && stateOf(m).session?.state.stageIdx === 0; i += 1) m.loop([]);
  assert.equal(stateOf(m).session?.state.stageIdx, 1, 'the match moved to stage 2');
  const back = playersOf(outMod, m, OTHER)[0]!;
  assert.notEqual(back.st, 'dead', 'the sim brings the account back for the next stage');
  killBoss(outMod, m);
  assert.equal(settles(outMod).length, before + 2);
  assert.equal(lastFor(outMod, OTHER)?.args[4], '02-last-light-vela');
  assert.equal(lastFor(outMod, OTHER)?.args[8], 1);
  assert.equal(lastFor(outMod, OTHER)?.args[9], 'clear');
  assert.equal(lastFor(outMod, USER)?.args[9], 'clear');
}

{
  // One of A's two seats is dead and B is only downed: nobody is out.
  const upMod = loadCoop();
  const m = pair(upMod);
  kill(playersOf(upMod, m, USER)[0]!);
  playersOf(upMod, m, OTHER)[0]!.st = 'down';
  killBoss(upMod, m);
  assert.equal(lastFor(upMod, USER)?.args[9], 'clear');
  assert.equal(lastFor(upMod, USER)?.args[8], 1);
  assert.equal(lastFor(upMod, OTHER)?.args[9], 'clear');
  assert.equal(lastFor(upMod, OTHER)?.args[8], 1);

  // Both of A's seats dead: A is out.
  const bothMod = loadCoop();
  const m2 = pair(bothMod);
  for (const seat of playersOf(bothMod, m2, USER)) kill(seat);
  killBoss(bothMod, m2);
  assert.equal(lastFor(bothMod, USER)?.args[9], 'knocked_out');
  assert.equal(lastFor(bothMod, USER)?.args[8], 0);
  assert.equal(lastFor(bothMod, OTHER)?.args[9], 'clear');
}

{
  // Ticket QA: the player goes back through the portal mid-match (game.open_portal closes the
  // first session) and rejoins with the new one. Later clears settle against the new, open sid;
  // a stale tab rejoining with the closed sid does not take it back.
  const NEW_SID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const reMod = loadCoop();
  reMod.nk.onSql(/FROM game\.game_session WHERE session_id = \$1::uuid AND user_id = \$2::uuid AND game_id = \$3 AND state = 'open'/, (args) => (String((args as unknown[])[0]) === NEW_SID ? [{ open: 1 }] : []));
  const run = start(reMod);
  assert.equal(stateOf(run.m).hubSid[USER], SID);
  const fresh = { ...game(), vars: { ...game().vars, sid: NEW_SID } };
  assert.equal(run.m.joinAttempt(presence(USER, 'ada', `s-${USER}-2`), fresh).accept, true);
  assert.equal(stateOf(run.m).hubSid[USER], NEW_SID, 'the newer open session replaces the closed one');
  assert.equal(run.m.joinAttempt(presence(USER, 'ada', `s-${USER}-3`), game()).accept, true);
  assert.equal(stateOf(run.m).hubSid[USER], NEW_SID, 'a closed sid does not displace an open one');
  run.m.joinAttempt(presence(USER, 'ada', `s-${USER}-4`), { ...fresh, vars: { scope: 'game', game: 'sproto', sid: SID } });
  assert.equal(stateOf(run.m).hubSid[USER], NEW_SID, 'another game\'s token is ignored');
  reMod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  reMod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":true,"tickets":20,"sealed":true,"reason":"clear"}' }]);
  killBoss(reMod, run.m);
  const calls = settles(reMod);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.args[1], NEW_SID, 'the clear settles against the open session');
}

// Per-account receipt (OP 20): paid, already claimed, capped. rewards stays 0 on the wire.
for (const [answer, status, tickets] of [
  ['{"ok":true,"paid":true,"tickets":20,"sealed":true,"reason":"clear"}', 'paid', 20],
  ['{"ok":true,"paid":false,"tickets":0,"sealed":true,"reason":"already_paid"}', 'already_claimed', 0],
  ['{"error":"daily_ticket_cap","capLeft":0,"ok":false,"paid":false,"sealed":false,"tickets":0,"reason":"daily_ticket_cap"}', 'capped', 0],
  ['{"ok":true,"paid":false,"tickets":0,"sealed":true,"reason":"afk"}', 'not_paid', 0],
] as const) {
  const rMod = loadCoop();
  const run = start(rMod);
  rMod.nk.onSql(/AT TIME ZONE/, () => [{ day: '2026-11-08' }]);
  rMod.nk.onSql(/settle_coop_clear/, () => [{ result: answer }]);
  killBoss(rMod, run.m);
  const receipts = run.m.dispatcher.sent<{ t: string; status: string; tickets: number; boss: string; reason: string; rewards: number }>(20);
  assert.equal(receipts.length, 1, `one receipt for ${status}`);
  assert.equal(receipts[0]!.body.status, status);
  assert.equal(receipts[0]!.body.tickets, tickets);
  assert.equal(receipts[0]!.body.boss, '01-marina-bront');
  assert.equal(receipts[0]!.body.rewards, 0);
  assert.equal(receipts[0]!.to?.map((p) => p.userId).join(','), USER, 'only the account itself gets it');
}

console.log('coop rewards ok');
