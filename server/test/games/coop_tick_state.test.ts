// Coop tick cost. The state a Coop handler returns to Nakama, which copies it between callbacks,
// must not carry the content MANIFEST, and settle() skips its terminalFacts work in steady play.
// Both changes must leave the match exactly as it was: every scenario runs twice, once on this
// build and once on a reference build with both changes undone, and every callback must send the
// same messages and leave the same state (apart from the manifest itself).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadModule, presence, type LoadedModule, type MatchDriver, type Presence } from '../unit/harness';

const SYSTEM_USER = '00000000-0000-0000-0000-000000000000';
const USER = '00000000-0000-4000-8000-000000000000';
const SID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const FP = '215e37dfc3dde16f03aecea79e3180a340b057d10c1e8ac5dd5fa1e2bb7ea98f';
const OP = { HELLO: 1, READY: 3, END: 15 };
const STATE_BYTES = 10_000;

// The compiled forms of the two changes (tsc keeps these lines as written).
const GUARD = /\n[ \t]*if \(session\.encounter && session\.state\.mode === "play" && session\.state\.stageIdx === beforeStage\)\n[ \t]*return;/g;
const ADOPT_SKIP = 'key !== "state" && key !== "manifest"';
const REATTACH = 'state.session.manifest = MANIFEST;';

function once(source: string, needle: string | RegExp, label: string): void {
  const count = typeof needle === 'string' ? source.split(needle).length - 1 : (source.match(needle) ?? []).length;
  assert.equal(count, 1, `expected the ${label} exactly once in the built module`);
}

/** Same Math.random in both builds, so room seeds and the like cannot differ between them. */
function seeded(source: string): string {
  return `Math.random = (function () { var s = 12345; return function () { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; })();\n${source}`;
}

/** The build before this change: settle() without the early return, adopt() copying the manifest. */
function reference(source: string): string {
  once(source, GUARD, 'settle() early return');
  once(source, ADOPT_SKIP, 'adopt() manifest skip');
  once(source, REATTACH, 'thaw() manifest re-attach');
  return seeded(source.replace(GUARD, '').replace(ADOPT_SKIP, 'key !== "state"').replace(REATTACH, ''));
}

type Calls = { terminalFacts: number; beginEncounter: number; endEncounter: number };

function load(kind: 'fixed' | 'reference'): { mod: LoadedModule; calls: Calls } {
  const mod = loadModule({
    env: { COOP_AUTHORITATIVE: '1' },
    clock: 1_700_000_000_000,
    // Nakama hands the state back as plain data on every callback.
    jsonState: true,
    transform: kind === 'fixed' ? seeded : reference,
  });
  mod.nk.onSql(/settle_coop_clear/, () => [{ result: '{"ok":true,"paid":false,"sealed":true,"tickets":0,"reason":"afk"}' }]);
  const calls: Calls = { terminalFacts: 0, beginEncounter: 0, endEncounter: 0 };
  const api = mod.global.CoopProtocol as Record<string, (...args: unknown[]) => unknown>;
  for (const name of Object.keys(calls) as (keyof Calls)[]) {
    const real = api[name]!;
    api[name] = (...args: unknown[]) => {
      calls[name] += 1;
      return real(...args);
    };
  }
  return { mod, calls };
}

interface Live { state: { t: number; mode: string; stageIdx: number; events?: unknown[]; boss?: unknown; players: unknown[] } }
interface Coop { matchId: string; phase: string; cold: boolean; simPacked: unknown; session: (Live & { manifest?: unknown; encounter: unknown }) | null }

function live(mod: LoadedModule, matchId: string): Live {
  const held = (mod.global.CoopMatch as { liveSession(id: string): Live | null }).liveSession(matchId);
  assert.ok(held, 'the live sim is in the VM');
  return held;
}

function exportHash(mod: LoadedModule, sim: unknown): string {
  const Sim = mod.global.Sim as { exportState(state: unknown): unknown };
  return createHash('sha256').update(JSON.stringify(Sim.exportState(sim))).digest('hex');
}

/** One build's run of a scenario: everything a callback sent and returned, with match ids named in order. */
class Trace {
  readonly rows: string[] = [];
  readonly sizes: number[] = [];
  readonly ids = new Map<string, string>();
  readonly manifestInState: number[] = [];
  constructor(readonly mod: LoadedModule, readonly calls: Calls) {}

  name(text: string): string {
    return text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.nakama/g, (id) => {
      if (!this.ids.has(id)) this.ids.set(id, `match${this.ids.size}`);
      return this.ids.get(id)!;
    });
  }

  /** Call after every callback. */
  note(m: MatchDriver, label: string): void {
    const state = m.state as Coop | null;
    const raw = state === null || state === undefined ? 'null' : JSON.stringify(state);
    this.sizes.push(raw.length);
    let comparable = raw;
    if (state && state.session && 'manifest' in state.session) {
      this.manifestInState.push(this.rows.length);
      const copy = JSON.parse(raw) as Coop;
      delete copy.session!.manifest;
      comparable = JSON.stringify(copy);
    }
    const sent = m.dispatcher.broadcasts.map((b) => `${b.opCode} ${(b.presences ?? []).map((p) => p.userId).join(',')} ${b.data}`);
    m.dispatcher.clear();
    const errors = this.mod.logger.lines.filter((line) => line.level === 'error').map((line) => line.message);
    this.mod.logger.lines.length = 0;
    this.rows.push(this.name(`${label}\n${comparable}\n${sent.join('\n')}\n${errors.join('\n')}`));
  }

  hash(matchId: string, label: string): void {
    this.rows.push(`${label} ${exportHash(this.mod, live(this.mod, matchId).state)}`);
  }
}

function game(userId = USER) {
  return { userId, sessionId: `s-${userId}`, username: 'ada', vars: { scope: 'game', game: 'sproto-coop-battle', sid: SID } };
}

function create(mod: LoadedModule, params: Record<string, string>): string {
  return (mod.nk.matchCreate as (name: string, params: Record<string, string>) => string)('sproto_coop', params);
}

function ticks(t: Trace, m: MatchDriver, count: number, label: string): boolean {
  for (let i = 0; i < count; i += 1) {
    const alive = m.loop([]);
    t.note(m, `${label} ${i}`);
    if (!alive) return false;
  }
  return true;
}

/** A boss that has fallen: the next loop clears the stage (the same move coop_rewards.test.ts makes). */
function killBoss(mod: LoadedModule, matchId: string): void {
  const sim = live(mod, matchId).state;
  sim.boss = { bi: 0, phase: 1, hp: 0, maxHp: 100, x: 10, y: 10, z: 0, face: -1, st: 'dead', t: 200, row: 0, w: 40, cycle: 0, flash: 0, tx: 0, ty: 0, hitCd: 0, adds: 0 };
  sim.mode = 'play';
}

function untilStage(t: Trace, m: MatchDriver, matchId: string, stage: number, label: string): void {
  for (let i = 0; i < 600 && live(t.mod, matchId).state.stageIdx < stage; i += 1) {
    m.loop([]);
    t.note(m, `${label} ${i}`);
  }
  assert.equal(live(t.mod, matchId).state.stageIdx, stage, `${label}: reached stage ${stage + 1}`);
}

/**
 * The CI bench match (one seat, three CPU Sprotos), then: a boss clear, the next stage, a cold thaw
 * from a packed sim, a clear on the thawed sim, a shutdown checkpoint, a resume, and a clear after it.
 */
function benchScenario(t: Trace): void {
  const { mod } = t;
  const matchId = create(mod, { private: '1', seed: '7', seedSource: 'server' });
  const m = mod.driver(matchId);
  const p: Presence = presence(USER, 'ada', `s-${USER}`);
  assert.equal(m.join([p], game())[0]?.accept, true);
  t.note(m, 'join');
  m.loop([{ sender: p, opCode: OP.HELLO, data: { t: 'hello', protocol: 1, fingerprint: FP, devices: ['k1'] } }]);
  t.note(m, 'hello');
  m.loop([{ sender: p, opCode: OP.READY, data: { t: 'ready' } }]);
  t.note(m, 'ready');
  assert.equal((m.state as Coop).phase, 'playing');
  m.signal('reset-metrics');
  t.note(m, 'reset-metrics');
  ticks(t, m, 300, 'play');
  t.hash(matchId, 'after play');

  killBoss(mod, matchId);
  untilStage(t, m, matchId, 1, 'clear 1');
  ticks(t, m, 100, 'stage 2');
  t.hash(matchId, 'stage 2');

  // Cold thaw: the VM lost the live sim and the state carries only the packed export.
  const sim = live(mod, matchId).state;
  if (sim.events) sim.events.length = 0;
  const packed = (mod.global.Sim as { exportState(state: unknown): unknown }).exportState(sim);
  (mod.global.CoopMatch as { releaseLive(id: string): void }).releaseLive(matchId);
  const parked = m.state as Coop;
  parked.simPacked = packed;
  parked.cold = true;
  ticks(t, m, 150, 'thawed');
  t.hash(matchId, 'thawed');
  // terminalFacts and beginEncounter read session.manifest: the thawed session must have it back.
  killBoss(mod, matchId);
  untilStage(t, m, matchId, 2, 'clear 2 after thaw');
  ticks(t, m, 50, 'stage 3');

  const metrics = m.signal('metrics');
  t.note(m, 'metrics');
  t.rows.push(t.name(`metrics ${metrics}`));

  // Restart: shutdown checkpoint, then coop.resume makes a new match from it.
  m.terminate(1);
  t.note(m, 'terminate');
  const resumed = mod.call<{ matchId: string; error?: string }>('coop.resume', game(), { matchId });
  assert.equal(resumed.error, undefined, JSON.stringify(resumed));
  const saved = mod.nk.storage.get(`sproto_coop/ckpt:${matchId}/${SYSTEM_USER}`);
  assert.ok(saved, 'shutdown checkpoint');
  assert.equal('manifest' in (saved.value as Record<string, unknown>), false);
  t.rows.push(t.name(`checkpoint ${JSON.stringify({ ...saved.value, savedAt: 0 })}`));
  const next = mod.driver(resumed.matchId);
  t.note(next, 'resumed');
  const again = presence(USER, 'ada', `s2-${USER}`);
  assert.equal(next.join([again], { ...game(), sessionId: again.sessionId })[0]?.accept, true);
  t.note(next, 'rejoin');
  next.loop([{ sender: again, opCode: OP.HELLO, data: { t: 'hello', protocol: 1, fingerprint: FP, devices: ['k1'] } }]);
  t.note(next, 'rehello');
  ticks(t, next, 100, 'after resume');
  t.hash(resumed.matchId, 'after resume');
  killBoss(mod, resumed.matchId);
  untilStage(t, next, resumed.matchId, 3, 'clear 3 after resume');
  ticks(t, next, 50, 'stage 4');
  t.hash(resumed.matchId, 'end');
}

/** The golden driver: four seats, the C3 fight policy, seed 3, played out to game over. */
function goldenScenario(t: Trace): void {
  const { mod } = t;
  const matchId = create(mod, { private: '1', seed: '3', seedSource: 'server', golden: 'human-seed3' });
  const m = mod.driver(matchId);
  for (let i = 0; i < 5000; i += 1) {
    m.loop([]);
    t.note(m, `golden ${i}`);
    if ((m.state as Coop).phase === 'done') break;
  }
  const end = m.state as { endReason: string; stateHash: string; session: { state: { t: number } } };
  assert.equal(end.endReason, 'gameover');
  assert.equal(end.session.state.t, 10593);
  assert.equal(end.stateHash, 'fdff232f3aa412fa8aea5cccc83ded463fe8135756ff6bbb2ddfa9e5285e0707');
}

function compare(name: string, scenario: (t: Trace) => void): { fixed: Trace; ref: Trace } {
  const a = load('fixed');
  const b = load('reference');
  const fixed = new Trace(a.mod, a.calls);
  const ref = new Trace(b.mod, b.calls);
  scenario(fixed);
  scenario(ref);
  assert.equal(fixed.rows.length, ref.rows.length, `${name}: same number of callbacks`);
  for (let i = 0; i < fixed.rows.length; i += 1) {
    if (fixed.rows[i] !== ref.rows[i]) {
      assert.equal(fixed.rows[i], ref.rows[i], `${name}: callback ${i} differs from the reference build`);
    }
  }
  assert.deepEqual(
    { begin: fixed.calls.beginEncounter, end: fixed.calls.endEncounter },
    { begin: ref.calls.beginEncounter, end: ref.calls.endEncounter },
    `${name}: same encounters`,
  );

  // The returned state never carries the manifest and stays small; the reference shows what it saved.
  assert.deepEqual(fixed.manifestInState, [], `${name}: no returned state carries session.manifest`);
  const biggest = Math.max(...fixed.sizes);
  assert.ok(biggest < STATE_BYTES, `${name}: returned state up to ${biggest} bytes, bound ${STATE_BYTES}`);
  assert.ok(ref.manifestInState.length > 0 && Math.max(...ref.sizes) > 70_000, `${name}: the reference build returned the manifest`);
  console.log(`${name}: ${fixed.rows.length} callbacks identical; state <= ${biggest} B (reference ${Math.max(...ref.sizes)} B); ` +
    `terminalFacts ${fixed.calls.terminalFacts} vs ${ref.calls.terminalFacts}; encounters begun ${fixed.calls.beginEncounter}, ended ${fixed.calls.endEncounter}`);
  return { fixed, ref };
}

{
  const { fixed, ref } = compare('bench match', benchScenario);
  // Three forced clears, each ending one encounter and beginning the next stage's.
  assert.ok(fixed.calls.endEncounter >= 3, 'the scenario cleared stages');
  assert.ok(fixed.calls.beginEncounter >= 4, 'the scenario began encounters');
  // Steady play skips terminalFacts; the clear screens and stage changes still call it.
  assert.ok(fixed.calls.terminalFacts > 0 && fixed.calls.terminalFacts * 4 < ref.calls.terminalFacts, 'steady play skips terminalFacts');
}

{
  const { fixed } = compare('golden run', goldenScenario);
  assert.ok(fixed.calls.endEncounter >= 1, 'the golden run ends its encounter');
}

console.log('coop_tick_state tests ok');
