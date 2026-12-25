// H2-C authoritative Coop match: rooms, six seats, reconnect, version, malformed
// input, a full stage, and zero ledger writes. The Nakama load in
// scripts/load/coop-bots.ts repeats the live socket path.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRegistrations, loadModule, plain, presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const FP = '215e37dfc3dde16f03aecea79e3180a340b057d10c1e8ac5dd5fa1e2bb7ea98f';
const PROTO = 1;
const DEVICES = ['k1', 'k2', 'gp0', 'gp1', 'gp2', 'gp3'];
// Coop #26: four seats per match. One account may hold any four of the six devices.
const SEATS = 4;
const FOUR = DEVICES.slice(0, SEATS);
const USERS = [0, 1, 2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const OP = { HELLO: 1, WELCOME: 2, READY: 3, START: 4, INPUT: 10, SNAPSHOT: 11, SEATS: 12, REJECT: 13, RESUME: 14, END: 15, RELEASE: 16, PING: 17, PONG: 18, COMMAND: 19 };

function loadCoop() {
  return loadModule({ env: { COOP_AUTHORITATIVE: '1' } });
}

function loadCoopFault() {
  return loadModule({ env: { COOP_AUTHORITATIVE: '1', HUB_FAULT_INJECT: '1' } });
}

function game(userId: string, sessionId = `s-${userId}`) {
  return { userId, sessionId, username: 'ada', vars: { scope: 'game', game: 'sproto-coop-battle', sid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' } };
}

function ledgerCount(mod: LoadedModule): number {
  return mod.nk.sqlCalls.filter((call) => /earn_tickets|tickets_ledger|score_best|ranked_score|wallet|leaderboard/i.test(call.sql)).length;
}

interface Room {
  mod: LoadedModule;
  m: MatchDriver;
  p: Presence;
  matchId: string;
  code: string;
  ledger: number;
}

function room(userId = USERS[0]!, sessionId = `s-${userId}`): Room {
  const mod = loadCoop();
  const ledger = ledgerCount(mod);
  const created = mod.call<{ matchId: string; code: string; rewards: number; hostTakeover: number; error?: string }>('coop.room_create', game(userId, sessionId), {});
  assert.equal(created.error, undefined, JSON.stringify(created));
  assert.equal(created.rewards, 0);
  assert.equal(created.hostTakeover, 0);
  assert.equal(created.code.length, 12);
  const p = presence(userId, 'ada', sessionId);
  const m = mod.driver(created.matchId);
  assert.equal(m.join([p], game(userId, sessionId))[0]?.accept, true);
  return { mod, m, p, matchId: created.matchId, code: created.code, ledger };
}

function hello(m: MatchDriver, p: Presence, devices: string[] = ['k1'], extra: Record<string, unknown> = {}): void {
  m.loop([{ sender: p, opCode: OP.HELLO, data: { t: 'hello', protocol: PROTO, fingerprint: FP, devices, ...extra } }]);
}

function ready(m: MatchDriver, p: Presence): void {
  m.loop([{ sender: p, opCode: OP.READY, data: { t: 'ready' } }]);
}

interface CoopState {
  phase: string;
  broken: string;
  endReason: string;
  session: {
    state: { t: number; god: boolean; mode: string; stageIdx: number; players: { fid: number; lives: number; hp: number; ctrl: string; st: string }[] };
    seats: { human: boolean; accountId: string | null; device: string; generation: number }[];
    encounter: { accounts: Record<string, unknown> } | null;
  } | null;
  accounts: Record<string, { generation: number; devices: string[]; leftTick: number }>;
  lastFacts: { tickets?: number; scoreSubmitted?: number; accounts?: { accountId?: string; afk?: number; eligible?: number; slots?: number[]; downTicks?: number }[] } | null;
}

function stateOf(m: MatchDriver): CoopState {
  return m.state as CoopState;
}

// Every playable fighter keeps its wire index in human and CPU loadouts.
{
  const run = room(), { m, mod, p } = run;
  const fighters = (mod.global.MANIFEST as { fighters: { id: string }[] }).fighters;
  // Coop #58/#59 appended the rest of the roster; earlier fighters keep their wire index.
  assert.equal(fighters.length, 257);
  assert.equal(fighters[7]?.id, 'aktree');
  assert.equal(fighters[25]?.id, 'thesprotowholivedeth');
  assert.equal(fighters[256]?.id, 'twinnyneutron');
  const seats = () => m.dispatcher.sent<{ seats: { fighter: number }[] }>(OP.SEATS).at(-1)!.body.seats;
  for (const [fid, fighter] of fighters.entries()) {
    if (fid === 7) continue;
    hello(m, p, ['k1'], { loadouts: { k1: { fighter: fighter.id } }, cpuLoadouts: { '3': { fighter: fighter.id } } });
    assert.deepEqual([seats()[0]!.fighter, seats()[3]!.fighter], [fid, fid]);
  }
  for (const bad of [{ fighter: 'aktree' }, { loadouts: { k1: { fighter: 'aktree' } } },
    { cpuLoadouts: { '3': { fighter: 'aktree' } } }, { fighter: 'missing' }]) {
    const before = m.dispatcher.sent(OP.REJECT).length;
    hello(m, p, ['k1'], bad);
    assert.equal(m.dispatcher.sent(OP.REJECT).length, before + 1);
    assert.equal(m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)!.body.reason, 'fighter');
  }
  ready(m, p);
  assert.equal(stateOf(m).phase, 'playing');
  const players = hydrate(mod, m).session!.state.players;
  // The loop's last pick (the final roster entry) is the one that plays.
  assert.deepEqual([players[0]!.fid, players[3]!.fid], [fighters.length - 1, fighters.length - 1]);
}

function bag(mod: LoadedModule): { liveSession(id: string): CoopState['session']; releaseLive(id: string): void } {
  return mod.global.CoopMatch as { liveSession(id: string): CoopState['session']; releaseLive(id: string): void };
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function exportHash(mod: LoadedModule, sim: unknown): string {
  const Sim = mod.global.Sim as { exportState(state: unknown): unknown };
  return sha256(Sim.exportState(sim));
}

/** Past the 2 s linger the handler returns null and must already have dropped the sim. */
function finishLinger(m: MatchDriver): void {
  assert.equal(m.ticks(CoopProtoLinger), false);
}

const CoopProtoLinger = 2 * 20 + 5;

/** Nakama returns a packed sim. Rebuild it the way the next callback does, so assertions see players. */
function hydrate(mod: LoadedModule, m: MatchDriver): CoopState {
  const st = m.state as CoopState & { cold?: boolean; simPacked?: unknown; stateHash?: string; matchId?: string };
  const bag = mod.global.CoopMatch as { liveSession?(id: string): NonNullable<CoopState['session']> | null };
  const held = st.matchId && bag.liveSession ? bag.liveSession(st.matchId) : null;
  if (held && held.state.players && held.state.players.length === SEATS) {
    st.session = held;
    st.cold = false;
    return st;
  }
  if (st.cold && st.simPacked && st.session) {
    const Sim = mod.global.Sim as { importState(data: unknown): NonNullable<CoopState['session']>['state'] };
    st.session.state = Sim.importState(st.simPacked);
    st.cold = false;
  }
  return st;
}

interface StageActor { x: number; y: number; dead?: boolean; st?: string; hp?: number; face?: number; w?: number; slot?: number; ctrl?: string; powers?: unknown[] }
interface StageSim {
  t: number;
  mode: string;
  players: StageActor[];
  enemies?: StageActor[];
  items?: { x: number; y: number; kind: string; taken?: boolean }[];
  projs?: { x: number; y: number; enemy?: boolean }[];
  boss?: StageActor | null;
}

/** The C3 golden fight policy, packed into the seat mask. */
function policyMask(sim: StageSim, slot: number, tick: number): number {
  const p = sim.players[slot];
  if (!p || p.ctrl === 'cpu' || p.st === 'dead' || p.st === 'down') return 0;
  let foe: { x: number; y: number } | null = null;
  let best = 1e9;
  for (const enemy of sim.enemies ?? []) {
    if (enemy.dead || enemy.st === 'lying') continue;
    const dist = Math.abs(enemy.x - p.x) + Math.abs(enemy.y - p.y) * 2;
    if (dist < best) { best = dist; foe = enemy; }
  }
  const boss = sim.boss;
  if (boss && (boss.hp ?? 0) > 0 && boss.st !== 'enter' && boss.st !== 'dead') {
    const dist = Math.abs(boss.x - p.x) * 0.7 + 30;
    if (!foe || dist < best) foe = { x: boss.x - (boss.face || 1) * ((boss.w || 0) * 0.45), y: boss.y };
  }
  let ufo: { x: number; y: number } | null = null;
  let power: { x: number; y: number } | null = null;
  for (const item of sim.items ?? []) {
    if (item.taken) continue;
    if (!ufo && item.kind === 'ufo') ufo = item;
    if (!power && item.kind === 'power') power = item;
  }
  let goal: { x: number; y: number } | null = null;
  const chasingFoe = !ufo && !(power && (p.powers?.length ?? 0) < 3 && p.slot === tick % 6);
  if (ufo && slot === 0) goal = ufo;
  else if (power && (p.powers?.length ?? 0) < 3 && slot === tick % 6) goal = power;
  else if (foe) goal = foe;
  let l = 0, r = 0, u = 0, d = 0, a = 0, j = 0, special = 0;
  if (!goal) r = 1;
  else {
    const dx = goal.x - p.x;
    const dy = goal.y - p.y;
    if (dx > 18) r = 1; else if (dx < -18) l = 1;
    if (dy > 6) d = 1; else if (dy < -6) u = 1;
    const near = Math.abs(dx) < (chasingFoe && goal === foe ? 54 : 16) && Math.abs(dy) < 16;
    if (near && goal === foe && tick % 8 === slot % 8) a = 1;
  }
  if ((p.powers?.length ?? 0) > 0 && tick % 240 === slot * 3) special = 1;
  if (tick % 5 === 0) {
    for (const proj of sim.projs ?? []) {
      if (proj.enemy && Math.abs(proj.y - p.y) < 12 && Math.abs(proj.x - p.x) < 40) { j = 1; break; }
    }
  }
  return l | (r << 1) | (u << 2) | (d << 3) | (a << 4) | (j << 5) | (special << 7);
}

function assertNoLedger(room: Room, label: string): void {
  assert.equal(ledgerCount(room.mod), room.ledger, label);
}

// Registration, pin RPC, and scope.
{
  const mod = loadCoop();
  const { issues } = checkRegistrations(mod.source);
  assert.deepEqual(issues, [], JSON.stringify(issues));
  assert.ok(mod.registered.matches.has('sproto_coop'));
  for (const id of ['coop.version', 'coop.room_create', 'coop.room_join', 'coop.queue_cancel', 'coop.resume', 'coop.metrics', 'coop.golden']) {
    assert.ok(mod.registered.rpcs.has(id), id);
  }
  const version = mod.call<{ protocol: number; fingerprint: string; rewards: number; hostTakeover: number; match: string; snapshotHz: number; error?: string }>(
    'coop.version',
    game(USERS[0]!),
    {},
  );
  assert.equal(version.protocol, PROTO);
  assert.equal(version.fingerprint, FP);
  assert.equal(version.rewards, 0);
  assert.equal(version.hostTakeover, 0);
  assert.equal(version.match, 'sproto_coop');
  assert.equal(version.snapshotHz, 10);
  assert.equal((mod.call<{ error?: string }>('coop.golden', game(USERS[0]!), { id: 'human-seed3' })).error, 'not_found');
  const faulted = loadCoopFault();
  const golden = faulted.call<{ matchId?: string; rewards?: number; error?: string }>('coop.golden', game(USERS[0]!), { id: 'human-seed3' });
  assert.equal(golden.error, undefined, JSON.stringify(golden));
  assert.equal(golden.rewards, 0);
  assert.equal(typeof golden.matchId, 'string');
  assert.equal((faulted.call<{ error?: string }>('coop.golden', game(USERS[0]!), { id: 'other' })).error, 'bad_json');
  assert.equal((mod.call<{ error?: string }>('coop.room_create', { userId: USERS[0]!, vars: { scope: 'hub' } }, {})).error, 'wrong_scope');
  assert.equal((mod.call<{ error?: string }>('coop.room_create', { userId: USERS[0]!, vars: { scope: 'game', game: 'sproto', sid: 'x' } }, {})).error, 'wrong_scope');
  assert.equal((mod.call<{ error?: string }>('coop.room_create', game(USERS[0]!), { seed: 3, stage: 4 })).error, 'rejected');
  const listed = (mod.global.HubGames as { list(): string[] }).list();
  assert.equal(listed.filter((id) => id === 'sproto-coop-battle').length, 1);
  const HubGames = mod.global.HubGames as { matchmakingAllowed(scope: string, game: string, target: string): boolean };
  assert.equal(HubGames.matchmakingAllowed('game', 'sproto-coop-battle', 'sproto-coop-battle'), true);
  assert.equal(HubGames.matchmakingAllowed('hub', '', 'sproto-coop-battle'), false);
  const source = ['coop_match.ts', 'coop_matchmaking.ts', 'coop_protocol.ts'].map((name) => readFileSync(join(root, 'server/modules/src/games', name), 'utf8')).join('\n');
  assert.equal(/nk\.sql|earn_tickets|walletUpdate|leaderboardRecord|score\.submit/.test(source), false);
}

// Private code is a locator. A second account joins. Wrong version and expiry fail.
{
  const first = room();
  const joined = first.mod.call<{ matchId: string; rewards: number; error?: string }>('coop.room_join', game(USERS[1]!), { code: first.code.toLowerCase(), v: PROTO, sim: FP });
  assert.equal(joined.matchId, first.matchId);
  assert.equal(joined.rewards, 0);
  assert.equal((first.mod.call<{ error?: string }>('coop.room_join', game(USERS[1]!), { code: first.code, v: 0 })).error, 'version_mismatch');
  assert.equal((first.mod.call<{ error?: string }>('coop.room_join', game(USERS[1]!), { code: 'not-a-code' })).error, 'room_not_found');
  const key = `sproto_coop/code:${first.code}/00000000-0000-0000-0000-000000000000`;
  const row = first.mod.nk.storage.get(key);
  assert.ok(row);
  row!.value.expiresAt = 1;
  assert.equal((first.mod.call<{ error?: string }>('coop.room_join', game(USERS[2]!), { code: first.code })).error, 'room_not_found');
  for (let i = 0; i < 8; i += 1) first.mod.call('coop.room_join', game(USERS[3]!), { code: 'ZZZZZZZZZZZZ' });
  assert.equal((first.mod.call<{ error?: string }>('coop.room_join', game(USERS[3]!), { code: 'ZZZZZZZZZZZZ' })).error, 'rate_limited');
  const other = presence(USERS[1]!, 'bea', 's-b');
  assert.equal(first.m.join([other], game(USERS[1]!, 's-b'))[0]?.accept, true);
  assert.equal(first.m.joinAttempt(presence(USERS[4]!, 'cy', 's-c'), { vars: { scope: 'hub' } }).rejectMessage, 'wrong_scope');
  assertNoLedger(first, 'room join');
}

// Quick queue: version, same account, idempotent pair, cancel, roster.
{
  const mod = loadCoop();
  const a = presence(USERS[0]!, 'ada', 'sa');
  const b = presence(USERS[1]!, 'bea', 'sb');
  const props = { game: 'sproto-coop-battle', v: String(PROTO), sim: FP };
  // The current Coop client still asks for up to six; the hub caps the group at four seats.
  const queued = mod.rtBefore('MatchmakerAdd', game(USERS[0]!, 'sa'), { matchmakerAdd: { minCount: 1, maxCount: 6, stringProperties: props } }) as { matchmakerAdd: { minCount: number; maxCount: number } };
  assert.equal(queued.matchmakerAdd.maxCount, SEATS);
  assert.equal(queued.matchmakerAdd.minCount, 1);
  assert.throws(() => mod.rtBefore('MatchmakerAdd', game(USERS[0]!, 'sa'), { matchmakerAdd: { minCount: 1, maxCount: 6, stringProperties: props } }), /already_queued/);
  mod.rtBefore('MatchmakerRemove', game(USERS[0]!, 'sa'), { matchmakerRemove: { ticket: 't1' } });
  mod.rtBefore('MatchmakerRemove', game(USERS[0]!, 'sa'), { matchmakerRemove: { ticket: 't1' } });
  assert.equal((mod.call<{ ok: boolean; queued: boolean }>('coop.queue_cancel', game(USERS[0]!, 'sa'), {})).queued, false);
  assert.equal((mod.call<{ ok: boolean }>('coop.queue_cancel', game(USERS[0]!, 'sa'), {})).ok, true);
  assert.throws(() => mod.rtBefore('MatchmakerAdd', game(USERS[0]!, 'sa'), { matchmakerAdd: { minCount: 1, maxCount: 6, stringProperties: { ...props, v: '0' } } }), /version_mismatch/);
  const id = mod.matchmake([
    { presence: a, properties: props },
    { presence: b, properties: props },
  ]);
  assert.ok(id);
  assert.equal(mod.nk.matches.get(id!)?.module, 'sproto_coop');
  assert.equal(mod.matchmake([{ presence: a, properties: props }, { presence: b, properties: props }]), id);
  assert.equal(mod.matchmake([{ presence: a, properties: props }, { presence: b, properties: { ...props, v: '9' } }]), undefined);
  assert.equal(mod.matchmake([{ presence: a, properties: props }, { presence: presence(USERS[0]!, 'ada', 'other'), properties: props }]), undefined);
  const stranger = presence(USERS[2]!, 'cy', 'sc');
  const m = mod.driver(id!);
  m.join([a], game(USERS[0]!, 'sa'));
  assert.equal(m.joinAttempt(stranger, game(USERS[2]!, 'sc')).rejectMessage, 'not_in_roster');
  assert.throws(() => mod.rtBefore('MatchmakerAdd', { userId: USERS[3]!, vars: { scope: 'hub' } }, { matchmakerAdd: { minCount: 1, maxCount: 6, stringProperties: props } }), /wrong_scope/);
}

// Four local seats on one account, then four accounts. God, stage, score, and pause do nothing.
{
  const six = room();
  hello(six.m, six.p, FOUR, { fighter: 'nope' });
  assert.equal(six.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'fighter');
  six.m.dispatcher.clear();
  hello(six.m, six.p, DEVICES);
  assert.equal(six.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'match_full');
  assert.equal(stateOf(six.m).session?.seats.filter((seat) => seat.human).length, 0);
  six.m.dispatcher.clear();
  hello(six.m, six.p, FOUR);
  const welcome = six.m.dispatcher.sent<{ rewards: number; hostTakeover: number; yours: string[] }>(OP.WELCOME);
  assert.equal(welcome.length, 1);
  assert.equal(welcome[0]?.body.rewards, 0);
  assert.equal(welcome[0]?.body.hostTakeover, 0);
  assert.deepEqual(welcome[0]?.body.yours, FOUR);
  assert.equal(stateOf(six.m).session?.seats.length, SEATS);
  assert.equal(stateOf(six.m).session?.seats.filter((seat) => seat.human).length, SEATS);
  assert.equal(new Set(stateOf(six.m).session?.seats.map((seat) => seat.accountId)).size, 1);
  ready(six.m, six.p);
  assert.equal(six.m.dispatcher.sent<{ rewards: number; stageIndex: number; mode: string }>(OP.START)[0]?.body.stageIndex, 0);
  assert.equal(six.m.dispatcher.sent<{ mode: string }>(OP.START)[0]?.body.mode, 'banked');
  six.m.loop([{ sender: six.p, opCode: OP.COMMAND, data: { t: 'god' } }]);
  six.m.loop([{ sender: six.p, opCode: OP.INPUT, data: { t: 'stage', index: 11 } }]);
  six.m.loop([{ sender: six.p, opCode: OP.INPUT, data: { t: 'state', state: { hp: 1 } } }]);
  six.m.loop([{ sender: six.p, opCode: OP.INPUT, data: { t: 'score', score: 999 } }]);
  six.m.loop([{ sender: six.p, opCode: OP.INPUT, data: { t: 'earn', amount: 20 } }]);
  six.m.loop([{ sender: six.p, opCode: OP.INPUT, data: { t: 'pause' } }]);
  six.m.loop([{ sender: six.p, opCode: OP.INPUT, data: { t: 'snapshot', snapshot: { t: 1 } } }]);
  assert.equal(stateOf(six.m).session?.state.god, false);
  assert.equal(stateOf(six.m).session?.state.stageIdx, 0);
  const reasons = six.m.dispatcher.sent<{ reason: string }>(OP.REJECT).map((row) => row.body.reason);
  assert.ok(reasons.every((reason) => reason === 'rejected'));
  assertNoLedger(six, 'banned commands');

  const mod = loadCoop();
  const created = mod.call<{ matchId: string; code: string }>('coop.room_create', game(USERS[0]!), {});
  const m = mod.driver(created.matchId);
  const players = USERS.slice(0, SEATS).map((id, index) => presence(id, `p${index}`, `s-${id}`));
  for (const p of players) {
    assert.equal(m.join([p], game(p.userId, p.sessionId))[0]?.accept, true);
    hello(m, p, ['k1']);
    ready(m, p);
  }
  assert.equal(stateOf(m).session?.seats.filter((seat) => seat.human).length, SEATS);
  assert.equal(new Set(stateOf(m).session?.seats.map((seat) => seat.accountId).filter(Boolean)).size, SEATS);
  assert.equal(m.joinAttempt(presence('00000000-0000-4000-8000-000000000099', 'late', 's-late'), game('00000000-0000-4000-8000-000000000099', 's-late')).rejectMessage, 'match_full');
}

// Malformed input is rejected. A bad frame does not get applied; neutral steps still run.
{
  const run = room();
  hello(run.m, run.p, ['k1']);
  ready(run.m, run.p);
  run.m.dispatcher.clear();
  const at = () => stateOf(run.m).session?.state.t ?? 0;
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 1, frame: at() + 1, seats: [{ slot: 0, device: 'k1', mask: 1.5 }] } }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'mask');
  run.m.loop([{
    sender: run.p,
    opCode: OP.INPUT,
    data: `{"t":"input","seq":2,"frame":${at() + 1},"seats":[{"slot":0,"device":"k1","mask":1e309}]}`,
  }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'nan');
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 3, frame: at(), seats: [{ slot: 0, device: 'k1', mask: 1 }] } }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'stale');
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 4, frame: at() + 9, seats: [{ slot: 0, device: 'k1', mask: 1 }] } }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'future');
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 5, frame: at() + 1, seats: [{ slot: 1, device: 'k1', mask: 1 }] } }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'owner');
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: '{' }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'schema');
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: 'x'.repeat(900) }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'oversized');
  // The limits are bytes: 300 three-byte characters are 900 bytes, over the 768 of one input (SCB-L6).
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: '\u20bf'.repeat(300) }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'oversized');
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: '\u20bf'.repeat(250) }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'schema', '750 bytes is within the limit');
  const before = stateOf(run.m).session?.state.t ?? 0;
  run.m.loop([]);
  assert.ok((stateOf(run.m).session?.state.t ?? 0) >= before);
  assert.equal(stateOf(run.m).session?.state.god, false);
  assertNoLedger(run, 'malformed input');
}

// Reconnect keeps lives. A new socket invalidates the old one. Grace then frees the seat.
{
  const run = room();
  hello(run.m, run.p, ['k1', 'k2']);
  const seated = hydrate(run.mod, run.m).session!.state.players;
  seated[0]!.lives = 1;
  seated[0]!.hp = 40;
  seated[1]!.lives = 1;
  const next = presence(USERS[0]!, 'ada', 's-next');
  assert.equal(run.m.join([next], game(USERS[0]!, 's-next'))[0]?.accept, true);
  run.m.loop([{ sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 1, frame: 1, seats: [{ slot: 0, device: 'k1', mask: 1 }] } }]);
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason, 'stale-socket');
  assert.equal(hydrate(run.mod, run.m).session!.state.players[0]?.lives, 1);
  hello(run.m, next);
  assert.equal(run.m.dispatcher.sent<{ generation: number; rewards: number; hostTakeover: number; acceptClientState: number }>(OP.RESUME).at(-1)?.body.generation, 2);
  assert.equal(run.m.dispatcher.sent<{ acceptClientState: number }>(OP.RESUME).at(-1)?.body.acceptClientState, 0);
  assert.equal(hydrate(run.mod, run.m).session!.state.players[0]?.lives, 1);
  assert.equal(hydrate(run.mod, run.m).session!.state.players[1]?.lives, 1);
  assert.equal(stateOf(run.m).broken, '');
  ready(run.m, next);
  run.m.leave([next]);
  assert.equal(hydrate(run.mod, run.m).session?.state.players[0]?.ctrl, 'away', 'a disconnected Sproto stands idle; no CPU plays it');
  assert.equal(hydrate(run.mod, run.m).session!.state.players[0]?.lives, 1);
  const back = presence(USERS[0]!, 'ada', 's-back');
  run.m.join([back], game(USERS[0]!, 's-back'));
  hello(run.m, back);
  assert.equal(hydrate(run.mod, run.m).session!.state.players[0]?.lives, 1);
  assert.notEqual(hydrate(run.mod, run.m).session!.state.players[0]?.lives, 2);
  run.m.leave([back]);
  const leftAt = stateOf(run.m).accounts[USERS[0]!]!.leftTick;
  run.m.ticks(15 * 20 - 1);
  assert.equal(stateOf(run.m).session?.seats[0]?.human, true);
  const held = hydrate(run.mod, run.m).session!.state.players[0]!;
  held.lives = 1;
  held.hp = 40;
  run.m.loop([]);
  assert.ok(stateOf(run.m).phase === 'done' || stateOf(run.m).session?.seats[0]?.human === false);
  assert.equal(hydrate(run.mod, run.m).session!.state.players[0]?.lives, 1);
  assert.equal(hydrate(run.mod, run.m).session!.state.players[0]?.hp, 40);
  assert.ok(stateOf(run.m).accounts[USERS[0]!]!.leftTick !== leftAt || stateOf(run.m).phase === 'done');
  assertNoLedger(run, 'reconnect');
}

// Lobby idle cancels. Snapshots are render-only. Shutdown checkpoints and resume keeps lives.
{
  // The create answer announces the code for ttlS (600 s), so a friend may arrive late (HUB-09).
  const waiting = room();
  hello(waiting.m, waiting.p, ['k1']);
  waiting.m.ticks(290 * 20);
  assert.equal(stateOf(waiting.m).phase, 'lobby');
  const friend = presence(USERS[1]!, 'bo', 's-late');
  assert.equal(waiting.m.join([friend], game(USERS[1]!, 's-late'))[0]?.accept, true, 'a friend joins after 290 s');
  hello(waiting.m, friend, ['k1']);
  ready(waiting.m, waiting.p);
  ready(waiting.m, friend);
  assert.equal(stateOf(waiting.m).phase, 'playing');

  // A player who leaves the lobby can make another room at once, and the empty lobby closes (HUB-10).
  const gone = room();
  hello(gone.m, gone.p, ['k1']);
  gone.m.ticks(40 * 20);
  gone.m.leave([gone.p]);
  const fresh = gone.mod.call<{ matchId: string; error?: string }>('coop.room_create', game(USERS[0]!), {});
  assert.equal(fresh.error, undefined, JSON.stringify(fresh));
  assert.notEqual(fresh.matchId, gone.matchId);
  gone.m.ticks(29 * 20);
  assert.equal(stateOf(gone.m).phase, 'lobby');
  gone.m.ticks(2 * 20);
  assert.equal(stateOf(gone.m).phase, 'done');
  assert.equal(gone.mod.call<{ error?: string }>('coop.room_create', game(USERS[0]!), {}).error, 'already_in_match', 'closing the old lobby keeps the new room');

  const idle = room();
  hello(idle.m, idle.p, ['k1']);
  idle.m.ticks(599 * 20);
  assert.equal(stateOf(idle.m).phase, 'lobby');
  idle.m.ticks(20);
  const ended = idle.m.dispatcher.sent<{ reason: string; rewards: number; hostTakeover: number }>(OP.END);
  assert.equal(ended.at(-1)?.body.reason, 'room_expired');
  assert.equal(ended.at(-1)?.body.rewards, 0);
  assert.equal(ended.at(-1)?.body.hostTakeover, 0);

  const run = room();
  hello(run.m, run.p, ['k1']);
  ready(run.m, run.p);
  run.m.loop([
    { sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 1, frame: 1, seats: [{ slot: 0, device: 'k1', mask: 2 }] } },
    { sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 2, frame: 2, seats: [{ slot: 0, device: 'k1', mask: 2 }] } },
    { sender: run.p, opCode: OP.INPUT, data: { t: 'input', seq: 3, frame: 3, seats: [{ slot: 0, device: 'k1', mask: 2 }] } },
  ]);
  const snap = run.m.dispatcher.sent<{ kind: string; restart: number; protocol: number }>(OP.SNAPSHOT).at(-1);
  assert.ok(snap);
  assert.equal(snap?.body.kind, 'sproto-coop-battle-snapshot');
  assert.equal(snap?.body.restart, 0);
  assert.equal(snap?.body.protocol, PROTO);
  const tick = stateOf(run.m).session!.state.t;
  const wounded = hydrate(run.mod, run.m).session!.state.players[0]!;
  wounded.lives = 1;
  wounded.hp = 40;
  run.m.terminate(1);
  const shutdown = run.m.dispatcher.sent<{ reason: string; hostTakeover: number; rewards: number; resume: string; acceptClientState: number }>(OP.END).at(-1);
  assert.equal(shutdown?.body.reason, 'server_shutdown');
  assert.equal(shutdown?.body.hostTakeover, 0);
  assert.equal(shutdown?.body.rewards, 0);
  assert.equal(shutdown?.body.resume, 'server');
  assert.equal(shutdown?.body.acceptClientState, 0);
  assert.equal((run.mod.call<{ error?: string }>('coop.resume', game(USERS[0]!), { matchId: run.matchId, state: { hp: 100 } })).error, 'rejected');
  const resumed = run.mod.call<{ matchId: string; rewards: number; hostTakeover: number; error?: string }>('coop.resume', game(USERS[0]!), { matchId: run.matchId });
  assert.equal(resumed.error, undefined, JSON.stringify(resumed));
  assert.equal(resumed.rewards, 0);
  assert.equal(resumed.hostTakeover, 0);
  assert.notEqual(resumed.matchId, run.matchId);
  const again = run.mod.call<{ matchId: string }>('coop.resume', game(USERS[0]!), { matchId: run.matchId });
  assert.equal(again.matchId, resumed.matchId);
  const next = run.mod.driver(resumed.matchId);
  assert.equal(stateOf(next).session?.state.t, tick);
  assert.equal(hydrate(run.mod, next).session?.state.players[0]?.lives, 1);
  assert.equal(hydrate(run.mod, next).session?.state.players[0]?.hp, 40);
  assert.equal(stateOf(next).session?.state.god, false);
  assertNoLedger(run, 'resume');
}

// One account, four seats, the golden fight policy, seed 3, until the stage ends.
{
  const mod = loadCoop();
  const ledger = ledgerCount(mod);
  const matchId = (mod.nk.matchCreate as (name: string, params: Record<string, string>) => string)('sproto_coop', {
    private: '1', seed: '3', seedSource: 'server',
  });
  const m = mod.driver(matchId);
  const p = presence(USERS[0]!, 'ada', 's-stage');
  assert.equal(m.join([p], game(USERS[0]!, 's-stage'))[0]?.accept, true);
  hello(m, p, FOUR);
  ready(m, p);
  let seq = 1;
  let mode = 'play';
  const started = Date.now();
  for (let i = 0; i < 5000 && mode === 'play'; i += 1) {
    const sim = hydrate(mod, m).session!.state as unknown as StageSim;
    const base = sim.t;
    const seatsFor = (tick: number) => FOUR.map((device, slot) => ({ slot, device, mask: policyMask(sim, slot, tick) }));
    m.loop([0, 1, 2].map((offset) => ({
      sender: p,
      opCode: OP.INPUT,
      data: { t: 'input', seq: seq++, frame: base + 1 + offset, seats: seatsFor(base + offset) },
    })));
    mode = stateOf(m).session?.state.mode || stateOf(m).phase;
    if (stateOf(m).phase === 'done') break;
  }
  const finalMode = stateOf(m).session?.state.mode || stateOf(m).endReason;
  const facts = stateOf(m).lastFacts;
  const externalTick = stateOf(m).session?.state.t;
  const externalHash = (stateOf(m) as { stateHash?: string }).stateHash || '';
  console.log(`four-seat stage mode=${finalMode} tick=${externalTick} hash=${externalHash} ms=${Date.now() - started}`);
  assert.equal(finalMode, 'gameover');
  assert.equal(externalTick, 11232);
  assert.equal(externalHash, 'a202dba8dffc173eef859ffc9b50d78f18d119a86f0163ddcb87880eda0f6865');
  assert.equal(facts?.tickets ?? 0, 0);
  assert.equal(facts?.scoreSubmitted ?? 0, 0);
  assert.equal(facts?.accounts?.length, 1);
  assert.equal(facts?.accounts?.[0]?.slots?.length, SEATS);
  assert.equal(ledgerCount(mod), ledger);

  const packed = loadCoop();
  const packedLedger = ledgerCount(packed);
  const packedId = (packed.nk.matchCreate as (name: string, params: Record<string, string>) => string)('sproto_coop', {
    private: '1', seed: '3', seedSource: 'server', golden: 'human-seed3',
  });
  const packedMatch = packed.driver(packedId);
  let packedMode = 'play';
  const packedStarted = Date.now();
  for (let i = 0; i < 5000 && packedMode === 'play'; i += 1) {
    packedMatch.loop([]);
    packedMode = stateOf(packedMatch).session?.state.mode || stateOf(packedMatch).phase;
    if (stateOf(packedMatch).phase === 'done') break;
  }
  const packedTick = stateOf(packedMatch).session?.state.t;
  const packedHash = (stateOf(packedMatch) as { stateHash?: string }).stateHash || '';
  console.log(`golden driver mode=${stateOf(packedMatch).endReason} tick=${packedTick} hash=${packedHash} ms=${Date.now() - packedStarted}`);
  assert.equal(packedTick, 11232);
  assert.equal(stateOf(packedMatch).endReason, 'gameover');
  assert.equal(packedHash, externalHash);
  assert.equal(ledgerCount(packed), packedLedger);
}

// AFK and downed facts stay unpaid. Two accounts can input the same frame.
{
  const run = room();
  hello(run.m, run.p, ['k1']);
  ready(run.m, run.p);
  run.m.ticks(200);
  const afk = stateOf(run.m).lastFacts;
  const CoopProtocol = run.mod.global.CoopProtocol as { participationFacts(session: unknown): { tickets: number; accounts: { afk: number; presentAtStart: number; downTicks: number }[] } };
  const afkFacts = CoopProtocol.participationFacts(hydrate(run.mod, run.m).session);
  assert.equal(afkFacts.tickets, 0);
  assert.equal(afkFacts.accounts[0]?.presentAtStart, 1);
  assert.equal(afkFacts.accounts[0]?.afk, 1);
  assert.equal(afk?.tickets ?? 0, 0);

  const down = room();
  hello(down.m, down.p, ['k1']);
  ready(down.m, down.p);
  for (let i = 0; i < 200; i += 1) {
    hydrate(down.mod, down.m).session!.state.players[0]!.st = 'down';
    down.m.loop([]);
  }
  const downFacts = CoopProtocol.participationFacts(hydrate(down.mod, down.m).session);
  assert.equal(downFacts.accounts[0]?.afk, 0);
  assert.ok((downFacts.accounts[0]?.downTicks ?? 0) > 0);
  assert.equal(downFacts.tickets, 0);

  const mod = loadCoop();
  const created = mod.call<{ matchId: string }>('coop.room_create', game(USERS[0]!), {});
  const m = mod.driver(created.matchId);
  const a = presence(USERS[0]!, 'ada', 'sa');
  const b = presence(USERS[1]!, 'bea', 'sb');
  m.join([a], game(USERS[0]!, 'sa'));
  m.join([b], game(USERS[1]!, 'sb'));
  hello(m, a, ['k1']);
  hello(m, b, ['k1']);
  ready(m, a);
  ready(m, b);
  m.loop([
    { sender: a, opCode: OP.INPUT, data: { t: 'input', seq: 1, frame: 1, seats: [{ slot: 0, device: 'k1', mask: 2 }] } },
    { sender: b, opCode: OP.INPUT, data: { t: 'input', seq: 1, frame: 1, seats: [{ slot: 1, device: 'k1', mask: 1 }] } },
  ]);
  const both = (mod.global.CoopProtocol as { participationFacts(session: unknown): { tickets: number; accounts: unknown[] } }).participationFacts(hydrate(mod, m).session);
  assert.equal(both.accounts.length, 2);
  assert.equal(both.tickets, 0);
  assert.equal(stateOf(m).session?.state.god, false);
}

// Version mismatch never starts the sim.
{
  const run = room();
  hello(run.m, run.p, ['k1'], { protocol: 0, fingerprint: 'deadbeef' });
  assert.equal(run.m.dispatcher.sent<{ reason: string }>(OP.REJECT)[0]?.body.reason, 'version_mismatch');
  assert.equal(run.m.dispatcher.sent(OP.WELCOME).length, 0);
  assert.equal(stateOf(run.m).session?.seats.some((seat) => seat.human), false);
  run.m.loop([{ sender: run.p, opCode: OP.PING, data: { t: 'ping', c: 7 } }]);
  assert.equal(run.m.dispatcher.sent<{ c: number; rewards: number }>(OP.PONG)[0]?.body.c, 7);
  assertNoLedger(run, 'version');
}

// The in-VM sim is released when the fight ends, when everyone leaves, on
// matchTerminate, and when the step fails. A soak of many matches stays empty.
{
  const ended = room();
  hello(ended.m, ended.p, ['k1']);
  ready(ended.m, ended.p);
  assert.ok(bag(ended.mod).liveSession(ended.matchId));
  hydrate(ended.mod, ended.m).session!.state.mode = 'gameover';
  ended.m.loop([]);
  assert.equal(stateOf(ended.m).endReason, 'gameover');
  assert.ok(bag(ended.mod).liveSession(ended.matchId));
  finishLinger(ended.m);
  assert.equal(bag(ended.mod).liveSession(ended.matchId), null);

  const left = room();
  hello(left.m, left.p, ['k1']);
  ready(left.m, left.p);
  left.m.leave([left.p]);
  assert.equal(left.m.ticks(15 * 20 + 5), true);
  assert.equal(stateOf(left.m).endReason, 'abandoned');
  assert.ok(bag(left.mod).liveSession(left.matchId));
  finishLinger(left.m);
  assert.equal(bag(left.mod).liveSession(left.matchId), null);

  const stopped = room();
  hello(stopped.m, stopped.p, ['k1']);
  ready(stopped.m, stopped.p);
  stopped.m.terminate(1);
  assert.equal(stopped.m.dispatcher.sent<{ reason: string }>(OP.END).at(-1)?.body.reason, 'server_shutdown');
  assert.equal(bag(stopped.mod).liveSession(stopped.matchId), null);

  const faulted = room();
  hello(faulted.m, faulted.p, ['k1']);
  ready(faulted.m, faulted.p);
  (stateOf(faulted.m) as CoopState & { broken: string }).broken = 'test';
  faulted.m.loop([]);
  assert.equal(stateOf(faulted.m).endReason, 'sim_fault');
  assert.ok(bag(faulted.mod).liveSession(faulted.matchId));
  finishLinger(faulted.m);
  assert.equal(bag(faulted.mod).liveSession(faulted.matchId), null);

  const soak = loadCoop();
  const gc = (globalThis as { gc?: () => void }).gc;
  const heap = () => {
    gc?.();
    return process.memoryUsage().heapUsed;
  };
  const wave = () => {
    const ids: string[] = [];
    for (let n = 0; n < 40; n += 1) {
      const matchId = (soak.nk.matchCreate as (name: string, params: Record<string, string>) => string)('sproto_coop', {
        private: '1', seed: '3', seedSource: 'server',
      });
      const driver = soak.driver(matchId);
      const seat = presence(USERS[n % USERS.length]!, 'ada', `soak-${n}`);
      driver.join([seat], game(USERS[n % USERS.length]!, `soak-${n}`));
      hello(driver, seat, ['k1']);
      ready(driver, seat);
      driver.ticks(8);
      driver.terminate(0);
      ids.push(matchId);
    }
    for (const id of ids) assert.equal(bag(soak).liveSession(id), null);
  };
  wave();
  const afterFirst = heap();
  wave();
  wave();
  const afterLast = heap();
  if (gc) assert.ok(afterLast < afterFirst + 8 * 1024 * 1024, `heap ${afterFirst} -> ${afterLast}`);
  console.log(`coop sim soak heap ${afterFirst} -> ${afterLast} gc=${Boolean(gc)}`);
}

// A shutdown checkpoint and an in-place rehydrate both rebuild the live sim from exportState.
{
  const run = room();
  hello(run.m, run.p, ['k1']);
  ready(run.m, run.p);
  run.m.ticks(30);
  const wounded = hydrate(run.mod, run.m).session!.state.players[0]!;
  wounded.lives = 1;
  wounded.hp = 40;
  run.m.terminate(1);
  const shutdown = run.m.dispatcher.sent<{ stateHash: string; reason: string }>(OP.END).at(-1);
  assert.equal(shutdown?.body.reason, 'server_shutdown');
  assert.equal(bag(run.mod).liveSession(run.matchId), null);
  const resumed = run.mod.call<{ matchId: string; error?: string }>('coop.resume', game(USERS[0]!), { matchId: run.matchId });
  assert.equal(resumed.error, undefined, JSON.stringify(resumed));
  const saved = run.mod.nk.storage.get(`sproto_coop/ckpt:${run.matchId}/00000000-0000-0000-0000-000000000000`);
  assert.ok(saved);
  const exported = saved.value['exported'];
  assert.equal(sha256(exported), shutdown?.body.stateHash);
  const Sim = run.mod.global.Sim as { importState(data: unknown): { players: { ctrl: string }[] }; exportState(state: unknown): unknown };
  assert.equal(sha256(Sim.exportState(Sim.importState(exported))), shutdown?.body.stateHash);
  const next = run.mod.driver(resumed.matchId);
  const rebuilt = hydrate(run.mod, next).session!;
  assert.equal(rebuilt.state.players.length, SEATS);
  assert.equal(rebuilt.state.players[0]?.lives, 1);
  assert.equal(rebuilt.state.players[0]?.hp, 40);
  assert.equal(rebuilt.state.players[0]?.ctrl, 'away');
  const packedPlayers = (exported as { state: { players: { ctrl: string }[] } }).state.players;
  const livePlayers = rebuilt.state.players as { ctrl: string }[];
  for (let i = 0; i < packedPlayers.length; i += 1) livePlayers[i]!.ctrl = packedPlayers[i]!.ctrl;
  assert.equal(exportHash(run.mod, rebuilt.state), shutdown?.body.stateHash);
  assert.equal(stateOf(next).session?.state.t, stateOf(run.m).session?.state.t);

  const again = room();
  hello(again.m, again.p, ['k1']);
  ready(again.m, again.p);
  again.m.ticks(12);
  const live = hydrate(again.mod, again.m).session!.state as { events?: unknown[] };
  if (live.events) live.events.length = 0;
  const snap = SimExport(again.mod, live);
  const hash = exportHash(again.mod, live);
  bag(again.mod).releaseLive(again.matchId);
  const parked = again.m.state as { simPacked: unknown; cold: boolean; phase: string; doneTick: number };
  parked.simPacked = snap;
  parked.cold = true;
  parked.phase = 'done';
  parked.doneTick = 1_000_000_000;
  again.m.loop([]);
  const restored = hydrate(again.mod, again.m).session!;
  assert.equal(restored.state.players.length, SEATS);
  assert.equal(exportHash(again.mod, restored.state), hash);
  assert.ok(bag(again.mod).liveSession(again.matchId));
}

function SimExport(mod: LoadedModule, sim: unknown): unknown {
  return (mod.global.Sim as { exportState(state: unknown): unknown }).exportState(sim);
}

// ---------------------------------------------------------------- party rooms
// docs/contracts/social-travel.md §7.1, tests 20 to 24. The rooms are made by the adapter, and each
// callback gets the state as Nakama's JS runtime hands it back (gojaState).

interface PartyRoom {
  game: string; room: string; min: number; seats: number; flag: string;
  versions(): Record<string, string>;
  member(nk: unknown, logger: unknown, userId: string): string;
  check(ctx: unknown, logger: unknown, nk: unknown, options: Record<string, string | number>): string;
  open(ctx: unknown, logger: unknown, nk: unknown, req: Record<string, unknown>): string;
  drop(nk: unknown, logger: unknown, matchId: string, userId: string): boolean;
}

interface Party { mod: LoadedModule; m: MatchDriver; matchId: string; adapter: PartyRoom }

const WAIT = 60 * 20;

function adapterOf(mod: LoadedModule): PartyRoom {
  return (mod.global.CoopMatch as { partyRoom: PartyRoom }).partyRoom;
}

/** A party room for USERS[0..size-1]. Nobody has arrived yet. */
function party(size: number): Party {
  const mod = loadModule({ env: { COOP_AUTHORITATIVE: '1' }, gojaState: true });
  const adapter = adapterOf(mod);
  const roster = USERS.slice(0, size);
  const matchId = adapter.open(mod.ctx(game(USERS[0]!)), mod.logger, mod.nk, {
    travelId: 't', leaderId: USERS[0], roster, names: Object.fromEntries(roster.map((id, n) => [id, `friend${n}`])), options: {},
  });
  return { mod, m: mod.driver(matchId), matchId, adapter };
}

const friend = (n: number, socket = 'a') => presence(USERS[n]!, `f${n}`, `s-${n}-${socket}`);
const come = (run: Party, n: number, socket = 'a') => run.m.join([friend(n, socket)], game(USERS[n]!, `s-${n}-${socket}`))[0]!;
const devicesOf = (run: Party, n: number) => stateOf(run.m).session!.seats.filter((seat) => seat.human && seat.accountId === USERS[n]).map((seat) => seat.device);
const phaseOf = (run: Party) => stateOf(run.m).phase;
const rosterOf = (run: Party) => plain((run.m.state as { roster: string[] }).roster);
const lastReject = (run: Party) => run.m.dispatcher.sent<{ reason: string }>(OP.REJECT).at(-1)?.body.reason;
const dropped = (run: Party, n: number) => run.adapter.drop(run.mod.nk, run.mod.logger, run.matchId, USERS[n]!);
const REFUSED = { accept: false, rejectMessage: 'not_in_roster' };

function seat(run: Party, n: number, devices = ['k1'], socket = 'a'): void {
  assert.equal(come(run, n, socket).accept, true, `friend ${n} joins`);
  hello(run.m, friend(n, socket), devices);
}

/** The room coop.resume makes from this one's checkpoint. */
function resumed(run: Party, n = 0): Party {
  const answer = run.mod.call<{ matchId: string; error?: string }>('coop.resume', game(USERS[n]!), { matchId: run.matchId });
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  return { ...run, matchId: answer.matchId, m: run.mod.driver(answer.matchId) };
}

// The adapter: its values, its refusals, and a room without a code.
{
  const { mod, adapter, matchId } = party(2);
  assert.equal((mod.global.PartyTravel as { adapterOf(game: string): PartyRoom | null }).adapterOf('sproto-coop-battle'), adapter);
  assert.deepEqual([adapter.game, adapter.room, adapter.min, adapter.seats, adapter.flag], ['sproto-coop-battle', 'private', 1, SEATS, 'party_coop_battle']);
  assert.ok(adapter.seats <= (mod.global.GameRegistry as { get(id: string): { seats: number } }).get(adapter.game).seats);
  assert.deepEqual(plain(adapter.versions()), { protocol: String(PROTO), fingerprint: FP });
  assert.equal(adapter.member(mod.nk, mod.logger, USERS[0]!), '');

  const check = (options: Record<string, string | number> = {}, ctx = {}) => adapter.check(mod.ctx(ctx), mod.logger, mod.nk, options);
  assert.equal(check(), '');
  assert.equal(check({ level: 2 }), 'bad_options');
  const coop = mod.global.CoopMatch as { ENABLED: boolean };
  coop.ENABLED = false;
  assert.equal(check({}, { env: {} }), 'capacity_dark');
  coop.ENABLED = true;
  const pin = mod.global.CoopProto as { FINGERPRINT: string };
  pin.FINGERPRINT = 'other';
  assert.equal(check(), 'version_mismatch');
  pin.FINGERPRINT = FP;
  mod.call('maint.begin', {}, { deadline: Math.floor(Date.now() / 1000) + 60 });
  assert.equal(check(), 'maintenance');
  mod.call('maint.end', {}, {});
  assert.equal(check(), '');

  // Nothing leads to the room but its id: no code, no queue group, and a label that is not open.
  assert.deepEqual([...mod.nk.storage.keys()].filter((key) => /code:|group:/.test(key)), []);
  const label = JSON.parse(mod.nk.matches.get(matchId)!.label) as Record<string, unknown>;
  assert.deepEqual([label.open, label.private, 'code' in label, 'roster' in label], [false, 1, false, false]);
  const props = { game: 'sproto-coop-battle', v: String(PROTO), sim: FP };
  assert.notEqual(mod.matchmake([{ presence: friend(0), properties: props }, { presence: friend(1), properties: props }]), matchId);
  // Opening does not mark the caller as in a match: the trip may keep another room.
  const other = party(2);
  assert.equal(other.mod.call<{ error?: string }>('coop.room_create', game(USERS[0]!), {}).error, undefined);

  // Only a parsed {"ok":true} is a yes. Older matches echo the signal back or answer nothing.
  const answers = (answer: () => string) => adapter.drop({ matchSignal: answer }, mod.logger, 'm', USERS[1]!);
  assert.equal(answers(() => '{"ok":true}'), true);
  for (const no of [`drop:${USERS[1]}`, '', '{}', '{"ok":1}', '{"ok":false}', 'true', 'null']) assert.equal(answers(() => no), false, no);
  assert.equal(answers(() => { throw new Error('match not found'); }), false);
  (mod.nk as unknown as { matchCreate: unknown }).matchCreate = () => { throw new Error('version_mismatch'); };
  assert.throws(() => adapter.open(mod.ctx({}), mod.logger, mod.nk, { roster: [USERS[0]], names: {}, options: {} }), /version_mismatch/);
}

// 20. The match id alone lets nobody in: not before the start, not mid-run, not after coop.resume.
{
  const run = party(3);
  assert.deepEqual(plain(come(run, 4)), REFUSED);
  seat(run, 0);
  // Messages from someone who is not in the room claim nothing.
  hello(run.m, friend(4));
  assert.equal(lastReject(run), 'not_in_roster');
  ready(run.m, friend(4));
  assert.equal(lastReject(run), 'hello_required');
  assert.deepEqual([devicesOf(run, 4), USERS[4]! in stateOf(run.m).accounts, USERS[4]! in (run.m.state as { present: object }).present], [[], false, false]);
  run.m.ticks(WAIT);
  ready(run.m, friend(0));
  assert.equal(phaseOf(run), 'playing');
  assert.deepEqual(plain(come(run, 4)), REFUSED);
  assert.equal(dropped(run, 2), true);
  run.m.terminate(1);

  const next = resumed(run);
  assert.deepEqual(plain(come(next, 4)), REFUSED, 'an outsider in the resumed room');
  assert.deepEqual(plain(come(next, 2)), REFUSED, 'a friend who was dropped before the restart');
  assert.equal(come(next, 1).accept, true, 'a friend on the roster');
  assert.equal(come(next, 0).accept, true);
}

// 20. After the last drop the empty roster means nobody.
{
  const run = party(2);
  assert.equal(dropped(run, 0), true);
  assert.equal(dropped(run, 1), true);
  assert.deepEqual(rosterOf(run), []);
  for (const n of [0, 1, 4]) assert.deepEqual(plain(come(run, n)), REFUSED);
  // The lobby is empty and closes like any private one.
  run.m.ticks(29 * 20);
  assert.equal(phaseOf(run), 'lobby');
  run.m.ticks(2 * 20);
  assert.deepEqual([phaseOf(run), stateOf(run.m).endReason], ['done', 'room_expired']);
}

// A drop mid-run is in the next checkpoint, so a crash cannot bring the old roster back.
{
  const run = party(2);
  seat(run, 0);
  run.m.ticks(WAIT);
  ready(run.m, friend(0));
  run.m.ticks(3);
  assert.equal(dropped(run, 1), true);
  run.m.loop([]);
  assert.deepEqual(plain(come(resumed(run), 1)), REFUSED);
}

// A player gives one device back and takes another, both in one server step. The answer names the device that plays,
// and the hub knows it as theirs: in the lobby, and in a run, where nothing but the answer says so.
{
  const yours = (run: Party) => run.m.dispatcher.sent<{ yours: string[] }>(OP.WELCOME).at(-1)!.body.yours;
  const swap = (run: Party, back: string, take: string[]) => run.m.loop([
    { sender: friend(0), opCode: OP.RELEASE, data: { t: 'release', device: back } },
    { sender: friend(0), opCode: OP.HELLO, data: { t: 'hello', protocol: PROTO, fingerprint: FP, devices: take } },
  ]);
  const known = (run: Party) => plain(stateOf(run.m).accounts[USERS[0]!]!.devices);
  const run = party(2);
  seat(run, 0);
  swap(run, 'k1', ['gp0']);
  assert.deepEqual([yours(run), known(run), devicesOf(run, 0)], [['gp0'], ['gp0'], ['gp0']]);
  // One that stays, and one that is new.
  hello(run.m, friend(0), ['gp0', 'k1']);
  swap(run, 'gp0', ['k1', 'k2']);
  assert.deepEqual([yours(run), known(run).sort(), devicesOf(run, 0).sort()], [['k1', 'k2'], ['k1', 'k2'], ['k1', 'k2']]);

  const live = party(2);
  for (const n of [0, 1]) seat(live, n);
  for (const n of [0, 1]) ready(live.m, friend(n));
  live.m.ticks(2);
  assert.equal(phaseOf(live), 'playing');
  swap(live, 'k1', ['gp0']);
  live.m.ticks(2);
  assert.deepEqual([yours(live), known(live), devicesOf(live, 0)], [['gp0'], ['gp0'], ['gp0']]);
  // So a lost connection keeps the seat for as long as any other.
  live.m.leave([friend(0)]);
  assert.ok(stateOf(live.m).accounts[USERS[0]!]!.leftTick >= 0);
}

// 21. The first of four asks for four devices. Each friend still gets a place.
{
  const run = party(4);
  seat(run, 0, FOUR);
  assert.deepEqual(devicesOf(run, 0), ['k1'], 'the extra devices wait');
  assert.equal(lastReject(run), 'match_full');
  const welcome = run.m.dispatcher.sent<{ yours: string[]; seats: { name: string }[] }>(OP.WELCOME).at(-1)!.body;
  assert.deepEqual([welcome.yours, welcome.seats[0]!.name], [['k1'], 'friend0']);
  // The client sends every device again with each pick. The pick still counts.
  hello(run.m, friend(0), FOUR, { loadouts: { k1: { fighter: 'thesprotowholivedeth' } } });
  assert.equal(run.m.dispatcher.sent<{ seats: { fighter: number }[] }>(OP.SEATS).at(-1)!.body.seats[0]!.fighter, 25);
  for (const n of [1, 2, 3]) {
    seat(run, n, ['k1', 'gp0']);
    assert.deepEqual(devicesOf(run, n), ['k1'], `friend ${n}`);
  }
  // Everyone is there and ready: at once.
  for (const n of [0, 1, 2]) ready(run.m, friend(n));
  assert.equal(phaseOf(run), 'lobby');
  ready(run.m, friend(3));
  assert.equal(phaseOf(run), 'playing');
}

// 21. Places nobody is waiting for are free: the third for two friends, a dropped friend's, all after waitS.
{
  const two = party(2);
  seat(two, 0, FOUR);
  assert.deepEqual(devicesOf(two, 0), FOUR.slice(0, 3));
  seat(two, 1, FOUR);
  assert.deepEqual(devicesOf(two, 1), ['k1']);

  const dropping = party(2);
  seat(dropping, 0, FOUR);
  assert.equal(dropped(dropping, 1), true);
  hello(dropping.m, friend(0), FOUR);
  assert.deepEqual(devicesOf(dropping, 0), FOUR);

  const late = party(2);
  seat(late, 0, FOUR);
  late.m.ticks(WAIT);
  hello(late.m, friend(0), FOUR);
  assert.deepEqual(devicesOf(late, 0), FOUR);
  assert.equal(come(late, 1).rejectMessage, 'match_full');
}

// 22. A missing friend holds the start for 60 s, and can still join the running match.
{
  const run = party(3);
  seat(run, 0);
  seat(run, 1);
  ready(run.m, friend(0));
  ready(run.m, friend(1));
  const at = () => run.m.match.tick;
  while (at() < WAIT - 1) run.m.loop([]);
  assert.equal(phaseOf(run), 'lobby');
  run.m.loop([]);
  assert.equal(phaseOf(run), 'playing');
  seat(run, 2);
  assert.deepEqual(devicesOf(run, 2), ['k1']);
}

// 22. After waitS it still waits until everyone there is ready. A friend without a place counts as missing.
{
  const run = party(3);
  seat(run, 0);
  seat(run, 1);
  assert.equal(come(run, 2).accept, true);
  ready(run.m, friend(0));
  run.m.ticks(WAIT);
  assert.equal(phaseOf(run), 'lobby');
  ready(run.m, friend(1));
  assert.equal(phaseOf(run), 'playing');

  const waiting = party(2);
  seat(waiting, 0);
  assert.equal(come(waiting, 1).accept, true);
  ready(waiting.m, friend(0));
  waiting.m.ticks(20);
  assert.equal(phaseOf(waiting), 'lobby', 'in the room, no place yet');
}

// 22. When the missing friends are dropped it starts at once.
{
  const run = party(4);
  seat(run, 0);
  seat(run, 1);
  ready(run.m, friend(0));
  ready(run.m, friend(1));
  assert.equal(dropped(run, 2), true);
  run.m.loop([]);
  assert.equal(phaseOf(run), 'lobby');
  assert.equal(dropped(run, 3), true);
  run.m.loop([]);
  assert.equal(phaseOf(run), 'playing');
}

// 23. Kicked before arriving, or after leaving the lobby: the direct join is refused.
{
  const run = party(3);
  assert.equal(run.m.signal(`drop:${USERS[1]}`), '{"ok":true}');
  assert.deepEqual(plain(come(run, 1)), REFUSED);
  seat(run, 0);
  seat(run, 2);
  run.m.leave([friend(2)]);
  assert.equal(come(run, 2, 'b').accept, true, 'a reload in the lobby');
  run.m.leave([friend(2, 'b')]);
  assert.equal(dropped(run, 2), true);
  assert.equal(USERS[2]! in stateOf(run.m).accounts, false);
  assert.deepEqual(plain(come(run, 2, 'c')), REFUSED);
  // The match no longer waits for either.
  ready(run.m, friend(0));
  assert.equal(phaseOf(run), 'playing');
}

// Dropped while in the room: they stay and keep their seat, so the start still waits until they are ready.
{
  const run = party(2);
  seat(run, 0);
  seat(run, 1);
  assert.equal(dropped(run, 1), true);
  assert.deepEqual([rosterOf(run), devicesOf(run, 1)], [[USERS[0]], ['k1']]);
  hello(run.m, friend(1), ['k1'], { loadouts: { k1: { fighter: 'thesprotowholivedeth' } } });
  assert.equal(run.m.dispatcher.sent<{ seats: { fighter: number }[] }>(OP.SEATS).at(-1)!.body.seats[1]!.fighter, 25, 'a pick still counts');
  ready(run.m, friend(0));
  assert.equal(phaseOf(run), 'lobby', 'still waits for them');
  ready(run.m, friend(1));
  assert.equal(phaseOf(run), 'playing');
}

// 23. Kicked while in the lobby, then left it: the match id does not bring them back.
{
  const run = party(2);
  seat(run, 0);
  seat(run, 1);
  assert.equal(dropped(run, 1), true);
  run.m.leave([friend(1)]);
  assert.deepEqual(plain(come(run, 1, 'b')), REFUSED);
  ready(run.m, friend(0));
  assert.equal(phaseOf(run), 'playing', 'and nobody waits for them');
}

// Dropped while in the room without a seat: HELLO gets none, and the lobby does not wait.
{
  const run = party(3);
  seat(run, 0);
  assert.equal(come(run, 1).accept, true);
  seat(run, 2);
  // Friend 2 is known to the match, but gave the seat back.
  run.m.loop([{ sender: friend(2), opCode: OP.RELEASE, data: { t: 'release', device: 'k1' } }]);
  ready(run.m, friend(0));
  for (const n of [1, 2]) {
    assert.equal(phaseOf(run), 'lobby');
    assert.equal(dropped(run, n), true);
    run.m.dispatcher.clear();
    hello(run.m, friend(n));
    assert.deepEqual([lastReject(run), devicesOf(run, n)], ['not_in_roster', []]);
  }
  assert.equal(phaseOf(run), 'playing', 'at once');
  // Leaving mid-run is final, and frees them for another room.
  run.m.leave([friend(1), friend(2)]);
  for (const n of [1, 2]) {
    assert.deepEqual(plain(come(run, n, 'b')), REFUSED);
    assert.equal(run.mod.call<{ error?: string }>('coop.room_create', game(USERS[n]!), {}).error, undefined);
  }
}

// Dropped while playing: they play on, and a lost connection still has its 15 s. The checkpoint has the new roster.
{
  const run = party(2);
  seat(run, 0);
  seat(run, 1);
  ready(run.m, friend(0));
  ready(run.m, friend(1));
  run.m.ticks(3);
  assert.equal(dropped(run, 1), true);
  run.m.loop([]);
  assert.deepEqual(rosterOf(resumed(run)), [USERS[0]], 'after a crash');

  const live = party(2);
  seat(live, 0);
  seat(live, 1);
  ready(live.m, friend(0));
  ready(live.m, friend(1));
  assert.equal(dropped(live, 1), true);
  live.m.leave([friend(1)]);
  live.m.ticks(14 * 20);
  assert.equal(come(live, 1, 'b').accept, true);
  hello(live.m, friend(1, 'b'));
  assert.deepEqual(devicesOf(live, 1), ['k1']);
  live.m.leave([friend(1, 'b')]);
  live.m.ticks(16 * 20);
  assert.deepEqual(plain(come(live, 1, 'c')), REFUSED);
}

// Dropped while disconnected mid-run: the seats wait out the 15 s, then the door is closed.
{
  const start = () => {
    const run = party(2);
    seat(run, 0);
    seat(run, 1);
    ready(run.m, friend(0));
    ready(run.m, friend(1));
    run.m.leave([friend(1)]);
    assert.equal(dropped(run, 1), true);
    return run;
  };
  const back = start();
  back.m.ticks(14 * 20);
  assert.equal(come(back, 1, 'b').accept, true);
  hello(back.m, friend(1, 'b'));
  assert.deepEqual(devicesOf(back, 1), ['k1']);

  const gone = start();
  gone.m.ticks(16 * 20);
  assert.deepEqual(devicesOf(gone, 1), []);
  assert.deepEqual(plain(come(gone, 1, 'b')), REFUSED);
  // A resumed room does not count them as a member either, so they are free for another room.
  gone.m.terminate(1);
  assert.equal(gone.mod.call<{ error?: string }>('coop.resume', game(USERS[1]!), { matchId: gone.matchId }).error, 'not_in_roster');
  assert.deepEqual(plain(come(resumed(gone), 1, 'c')), REFUSED);
  assert.equal(gone.mod.call<{ error?: string }>('coop.room_create', game(USERS[1]!), {}).error, undefined);
}

// Left the running match without a seat, then dropped: the old room does not keep them from another.
{
  const run = party(2);
  seat(run, 0);
  seat(run, 1);
  ready(run.m, friend(0));
  ready(run.m, friend(1));
  run.m.loop([{ sender: friend(1), opCode: OP.RELEASE, data: { t: 'release', device: 'k1' } }]);
  run.m.leave([friend(1)]);
  assert.equal(dropped(run, 1), true);
  assert.deepEqual(plain(come(run, 1, 'b')), REFUSED);
  assert.equal(run.mod.call<{ error?: string }>('coop.room_create', game(USERS[1]!), {}).error, undefined);
}

// A drop between the accepted attempt and the join: the socket is sent away and holds nothing.
{
  const run = party(2);
  assert.equal(run.m.joinAttempt(friend(1), game(USERS[1]!, 's-1-a')).accept, true);
  assert.equal(dropped(run, 1), true);
  run.mod.registered.matches.get('sproto_coop')!.matchJoin!(run.mod.ctx({ matchId: run.matchId }), run.mod.logger, run.mod.nk, run.m.dispatcher, run.m.match.tick, run.m.match.state, [friend(1)]);
  assert.deepEqual(plain(run.m.dispatcher.kicks.flat().map((p) => p.sessionId)), ['s-1-a']);
  assert.equal(USERS[1]! in (run.m.state as { present: object }).present, false);
  assert.equal(run.mod.call<{ error?: string }>('coop.room_create', game(USERS[1]!), {}).error, undefined);
}

// Nakama answers a join before it calls matchJoin, and a loop that was already queued runs in between. So a HELLO can come
// before the matchJoin of its own socket, and Nakama drops whatever is sent to that socket until then.
{
  const answers = (run: Party, op: number, socket: string) => run.m.dispatcher.sent(op).filter((one) => one.to?.some((p) => p.sessionId === socket)).length;
  const letIn = (run: Party, n: number, socket = 'a') => assert.equal(run.m.joinAttempt(friend(n, socket), game(USERS[n]!, `s-${n}-${socket}`)).accept, true);

  const run = party(2);
  seat(run, 0);
  letIn(run, 1);
  hello(run.m, friend(1));
  assert.deepEqual([answers(run, OP.WELCOME, 's-1-a'), devicesOf(run, 1)], [0, []], 'nothing is said to a socket that hears nothing yet');
  come(run, 1);
  assert.deepEqual([answers(run, OP.WELCOME, 's-1-a'), devicesOf(run, 1)], [1, ['k1']], 'welcomed as soon as it is in the room');
  run.m.ticks(2);
  assert.equal(answers(run, OP.WELCOME, 's-1-a'), 1, 'once');
  for (const n of [0, 1]) ready(run.m, friend(n));
  assert.equal(phaseOf(run), 'playing');

  // The page loads again while its old connection is still open.
  letIn(run, 1, 'b');
  hello(run.m, friend(1, 'b'));
  assert.equal(answers(run, OP.RESUME, 's-1-b'), 0);
  come(run, 1, 'b');
  assert.deepEqual([answers(run, OP.RESUME, 's-1-b'), devicesOf(run, 1)], [1, ['k1']]);
  // Words of the old connection that come late change nothing, now or at the next join.
  hello(run.m, friend(1));
  assert.deepEqual([answers(run, OP.RESUME, 's-1-a'), stateOf(run.m).accounts[USERS[1]!]!.generation], [0, 2]);

  // A friend who is dropped before matchJoin gets no place by an early HELLO.
  const gone = party(2);
  letIn(gone, 1);
  hello(gone.m, friend(1));
  assert.equal(dropped(gone, 1), true);
  assert.deepEqual(plain(come(gone, 1)), REFUSED);
  assert.deepEqual([devicesOf(gone, 1), answers(gone, OP.WELCOME, 's-1-a')], [[], 0]);
}

// A lobby that coop.resume brought back keeps the wait, and a friend who never returns does not block it.
{
  const start = () => {
    const run = party(2);
    seat(run, 0);
    seat(run, 1);
    ready(run.m, friend(1));
    run.m.terminate(1);
    const next = resumed(run);
    assert.equal(phaseOf(next), 'lobby');
    seat(next, 0, ['k1'], 'b');
    ready(next.m, friend(0, 'b'));
    assert.deepEqual([phaseOf(next), devicesOf(next, 1)], ['lobby', ['k1']]);
    return next;
  };
  const waited = start();
  waited.m.ticks(WAIT);
  assert.deepEqual([phaseOf(waited), devicesOf(waited, 1)], ['playing', []]);
  assert.equal(come(waited, 1, 'b').accept, true, 'still on the roster');

  const told = start();
  assert.equal(dropped(told, 1), true);
  assert.deepEqual(devicesOf(told, 1), []);
  told.m.loop([]);
  assert.equal(phaseOf(told), 'playing');
  assert.deepEqual(plain(come(told, 1, 'b')), REFUSED);

  // Extra devices taken after the first wait are still there after the restart. The next friend gets the last place.
  const crowded = party(3);
  seat(crowded, 0);
  crowded.m.ticks(WAIT);
  hello(crowded.m, friend(0), FOUR.slice(0, 3));
  crowded.m.terminate(1);
  const after = resumed(crowded);
  seat(after, 1, FOUR);
  assert.deepEqual([devicesOf(after, 0), devicesOf(after, 1)], [FOUR.slice(0, 3), ['k1']]);
}

// 24. Rooms with a code and matchmade rooms do not know the signal: they echo it and change nothing.
{
  const coded = room();
  assert.equal(coded.m.signal(`drop:${USERS[1]}`), `drop:${USERS[1]}`);
  assert.equal(adapterOf(coded.mod).drop(coded.mod.nk, coded.mod.logger, coded.matchId, USERS[1]!), false);
  assert.equal(coded.m.join([friend(1)], game(USERS[1]!, 's-1-a'))[0]?.accept, true);

  const mod = loadCoop();
  const props = { game: 'sproto-coop-battle', v: String(PROTO), sim: FP };
  const id = mod.matchmake([{ presence: friend(0), properties: props }, { presence: friend(1), properties: props }])!;
  const m = mod.driver(id);
  assert.equal(m.signal(`drop:${USERS[1]}`), `drop:${USERS[1]}`);
  assert.equal(m.join([friend(1)], game(USERS[1]!, 's-1-a'))[0]?.accept, true);
}

console.log('coop_match tests ok');
