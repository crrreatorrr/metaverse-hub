// Sproto Arcade co-op rooms on the live stack, and what they hand to the check (docs/contracts/result-checks.md): real
// accounts, real sockets through the SDK, the real queue. Run it like realtime.test.ts:
//   docker compose -f server/docker-compose.yml up --build -d && npm run test:rt
// The flags are on only while it runs. With a word after the file name, only the tests with that word in their name run.
//
// With ARCADE_REPO=<a checkout of the game, with its packages installed> the game's own pages play too: its online
// client and its simulation in two sessions, with the inputs its scripted player finds for the seed of the room. The
// record they leave goes through the game's own check file. Without it those two tests are left out, and it says so.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { createRealtime, type HubRealtime, type MatchData, type MatchHandle } from '../../../packages/hub-sdk/src/index.ts';
import { BASE, call, guest, openGame, psql, sleep, sqlId, waitReady } from '../dup/harness.ts';

const GAME = 'sproto-arcade';
const TITLE = 'arcade_player_two_title';
const SIM = '0a5eecd1cd944362';
const OP = { HELLO: 1, START: 3, READY: 4, GO: 5, INPUT: 10, HASH: 11, RESULT: 14, OUTCOME: 15, SEAT_DROP: 17 };
const FLAGS = ['check_arcade', 'check_pays'];

let failures = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  if (!name.includes(process.argv[2] ?? '')) return;
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}`);
  }
}

async function until<T>(what: string, look: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

const open: HubRealtime[] = [];

/** A player on the game's page: a game session and its socket. */
interface Page {
  id: string;
  name: string;
  rt: HubRealtime;
}

async function page(name: string, account = true): Promise<Page> {
  const who = await guest();
  const username = `${name}${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
  if (account) {
    const claimed = await call('account.claim', { username, email: `${username}@example.test`, password: 'correct-horse-1' }, who.token);
    assert.equal(claimed.body.error, undefined, JSON.stringify(claimed.body));
  }
  const { gameToken } = await openGame(who.token, GAME);
  const rt = createRealtime({ serverUrl: BASE, getToken: () => gameToken, reconnect: false });
  open.push(rt);
  await rt.connect();
  return { id: who.userId, name: username, rt };
}

interface Seat {
  match: MatchHandle;
  mail: MatchData[];
  heard<T>(op: number, ms?: number): Promise<T>;
}

async function sit(who: Page, matchId: string, sim: string | undefined, level: number): Promise<Seat> {
  const match = await who.rt.joinMatch({ matchId });
  const mail: MatchData[] = [];
  match.onMessage((message) => mail.push(message));
  match.send(OP.HELLO, { v: 1, pilot: 'rivet', level, ...(sim === undefined ? {} : { sim }) });
  return { match, mail, heard: async <T>(op: number, ms?: number) => (await until(`message ${op}`, () => mail.find((message) => message.opCode === op), ms)).json() as T };
}

interface Outcome { status: string; reason?: string; rewards: { tickets: number; relics: string[] } }
interface Start { seed: number; pilots: string[]; seat: number }

/** A short match with made-up inputs, cleared on tick 130. Resolves when both have their outcome and have left. */
async function play(a: Page, b: Page, level: number, sims: [string?, string?]): Promise<{ matchId: string; start: Start; outcomes: Outcome[] }> {
  const { match_id: matchId } = await a.rt.rpc<{ match_id: string }>('arcade.coop_create', { level, pilot: 'rivet' });
  const seats = [await sit(a, matchId, sims[0], level), await sit(b, matchId, sims[1], level)];
  const start = await seats[0]!.heard<Start>(OP.START);
  await seats[1]!.heard(OP.START);
  for (const seat of seats) seat.match.send(OP.READY, {});
  for (const seat of seats) await seat.heard(OP.GO);
  // A few long messages, as after a break: sent all at once, the many short ones of a page would not fit the match's queue.
  for (let from = 5; from <= 130; from += 21) for (const [n, { match }] of seats.entries()) match.send(OP.INPUT, { seat: n, from, frames: Array.from({ length: 21 }, () => n + 1) });
  for (const tick of [60, 120]) for (const { match } of seats) match.send(OP.HASH, { tick, hash: `h${tick}` });
  for (const { match } of seats) match.send(OP.RESULT, { status: 'clear', level, tick: 130, god: false });
  const outcomes = [await seats[0]!.heard<Outcome>(OP.OUTCOME), await seats[1]!.heard<Outcome>(OP.OUTCOME)];
  for (const { match } of seats) match.leave();
  return { matchId, start, outcomes };
}

const stored = (matchId: string): boolean => psql(`SELECT count(*) FROM game.result_check WHERE match_id = '${matchId.replace(/[^A-Za-z0-9.-]/g, '')}'`) === '1';
interface Claimed { id: string; lease: string; game: string; sim: string; record: Record<string, unknown> & { inputs: number[][]; hashes: unknown[][]; rejoined: boolean; drops: { seat: number; tick: number }[] } }
/** The one row in the queue, as the check worker gets it: over HTTP with the server's key. */
const claim = (): Promise<Claimed> => until('a row in the queue', async () => {
  const answer = await call('check.claim', { worker: 'rt', limit: 5 });
  const { rows } = answer.body as unknown as { rows: Claimed[] };
  assert.ok(Array.isArray(rows), JSON.stringify(answer.body));
  assert.ok(rows.length < 2, `${rows.length} rows`);
  return rows[0];
});
const done = async (row: Claimed, outcome: string, ticks: number): Promise<void> => {
  const answer = await call('check.done', { id: row.id, lease: row.lease, outcome, winnerSeat: null, ticks, reason: '' });
  assert.deepEqual(answer.body, { ok: true });
};
const titles = (who: Page): string => psql(`SELECT COALESCE(string_agg(trust || ' ' || delta, ', '), '') FROM game.item_ledger WHERE user_id = '${sqlId(who.id)}' AND item_id = '${TITLE}'`);

await waitReady();
const before = psql(`SELECT string_agg(key || '=' || state, ' ' ORDER BY key) FROM game.server_flags WHERE key IN ('${FLAGS.join("','")}')`);
psql('DELETE FROM game.result_check');

try {
  const [ann, ben, visitor] = await Promise.all([page('ann'), page('ben'), page('vis', false)]);

  await test('off, a match pays as ever and leaves nothing behind', async () => {
    assert.equal(before, 'check_arcade=off check_pays=off', 'the flags came switched off');
    const { matchId, outcomes } = await play(ann, ben, 1, [SIM, SIM]);
    assert.deepEqual(outcomes.map((one) => [one.status, one.rewards.tickets, one.rewards.relics]), [['clear', 20, ['breakwater_coin']], ['clear', 20, ['breakwater_coin']]]);
    await sleep(1500);
    assert.equal(stored(matchId), false);
  });

  psql(`UPDATE game.server_flags SET state = 'on' WHERE key IN ('${FLAGS.join("','")}')`);
  // A node keeps a flag for five seconds.
  await sleep(5_500);

  await test('a cleared match waits for the worker with its record, and confirmed it gives the title', async () => {
    const { matchId, start, outcomes } = await play(ann, visitor, 2, [SIM, SIM]);
    assert.deepEqual(outcomes.map((one) => [one.status, one.rewards.tickets]), [['clear', 20], ['clear', 20]], 'paid at once, as ever');
    const row = await claim();
    assert.equal(stored(matchId), true);
    const result = { status: 'clear', level: 2, tick: 130, god: false };
    assert.deepEqual([row.game, row.sim, row.record], [GAME, SIM, {
      format: 1, sim: SIM, level: 2, seed: start.seed, pilots: ['rivet', 'rivet'], inputs: [[-1, 4, 1, 126], [-1, 4, 2, 126]], drops: [],
      hashes: [[60, 'h60'], [120, 'h120']], results: [result, result], rejoined: false,
    }]);
    const text = psql(`SELECT said::text || record::text FROM game.result_check WHERE match_id = '${matchId.replace(/[^A-Za-z0-9.-]/g, '')}'`);
    for (const who of [ann, visitor]) for (const part of [who.id, who.name]) assert.equal(text.includes(part), false, 'no ids and no names');

    assert.equal(titles(ann), '', 'not before it is confirmed');
    await done(row, 'passed', 130);
    assert.equal(titles(ann), 'verified 1');
    assert.equal(titles(visitor), '', 'a guest wins no item');
    assert.equal(psql(`SELECT status FROM game.item_def WHERE item_id = '${TITLE}'`), 'unreleased');
  });

  await test('pages that name no version, or two different ones, play as ever and nothing is kept', async () => {
    for (const sims of [[undefined, undefined], [SIM, undefined], [SIM, 'f'.repeat(16)]] as [string?, string?][]) {
      const { matchId, outcomes } = await play(ann, ben, 3, sims);
      assert.deepEqual(outcomes.map((one) => one.status), ['clear', 'clear']);
      await sleep(1000);
      assert.equal(stored(matchId), false, JSON.stringify(sims));
    }
  });

  await test('quick rooms pair pages of the same version, whatever its digits look like', async () => {
    // The search reads digits as a number too, and `12e4…` is one.
    const sims = [SIM, '1234567890123456', '12e4567890123456', '0000000000000001', '0000000000000010', '1e00000000000000', '10e0000000000000'];
    const quick = async (who: Page, sim?: string): Promise<string> => (await who.rt.rpc<{ match_id: string }>('arcade.coop_quick', { level: 9, pilot: 'rivet', ...(sim ? { sim } : {}) })).match_id;
    const askers = await Promise.all([page('qa', false), page('qb', false), page('qc', false)]);
    const rooms = new Map<string, string>();
    for (const sim of sims) rooms.set(sim, await quick(askers[0]!, sim));
    assert.equal(new Set(rooms.values()).size, sims.length, 'one room for each version');
    // A new room shows in the search after a moment.
    await sleep(1500);
    for (const sim of sims) assert.equal(await quick(askers[1]!, sim), rooms.get(sim), sim);
    assert.ok([...rooms.values()].includes(await quick(askers[2]!)), 'a page that names none takes any room');
    const other = await quick(askers[2]!, 'abcdefabcdefabcd');
    assert.equal([...rooms.values()].includes(other), false);
  });

  const repo = process.env.ARCADE_REPO;
  if (!repo) console.log('left out: the two tests with the real game (set ARCADE_REPO to a checkout of it)');
  else {
    const game = await loadGame(path.resolve(repo));
    try {
      await test('the real game: a level two pages clear together passes its own check file', async () => {
        const { record, ticks } = await game.play(ann, ben, 1);
        assert.deepEqual([record.rejoined, record.drops], [false, []]);
        const need = Array.from({ length: Math.floor((ticks - 1) / 60) }, (_, i) => (i + 1) * 60);
        assert.deepEqual(need.filter((tick) => !record.hashes.some((row) => row[0] === tick && row.length === 2)), [], 'a fingerprint of both for every 60th tick up to the clear');
        assert.deepEqual(game.check(record), { passed: true, winnerSeat: null, ticks, reason: null });
        // And it is the check that decides.
        const [one, two] = record.inputs;
        assert.equal(game.check({ ...record, inputs: [two, one] }).passed, false);
      });
      await test('the real game: so does one that a page finishes alone', async () => {
        const { record, ticks } = await game.play(ann, ben, 1, 1800);
        assert.equal(record.rejoined, false);
        assert.deepEqual(record.drops, [{ seat: 1, tick: 1815 }]);
        assert.deepEqual(game.check(record), { passed: true, winnerSeat: null, ticks, reason: null });
      });
    } finally {
      game.away();
    }
  }
} finally {
  for (const rt of open) rt.disconnect();
  psql(`UPDATE game.server_flags SET state = 'off' WHERE key IN ('${FLAGS.join("','")}')`);
}

// ---------------------------------------------------------------- the game's own files

interface Answer { passed: boolean; winnerSeat: number | null; ticks: number; reason: string | null }
interface Coop {
  start(level: number, pilots: string[], seed: number): boolean;
  step(a: number, b: number): string;
  state(): { tick: number; mode: string };
  snapshot(): string;
  restore(state: string): void;
  hash(): string;
  dropSeat(seat: number): void;
}
interface Session {
  state: { phase: string; code: string; message: string; outcome: Outcome | null };
  create(): Promise<void>;
  join(code: string): Promise<void>;
  sample(tick: number, input: { mask: number }): void;
  ready(tick: number): boolean;
  take(tick: number): { mask: number }[] & { dropSeat?: number };
  afterTick(tick: number, hash: () => string, mode: string): void;
  sendResult(result: object): void;
}
interface Net {
  INPUT_DELAY: number;
  createSession(opts: object): Session;
}

/** `root`: a checkout of the game. Nothing is written in it. */
async function loadGame(root: string) {
  const require = createRequire(path.join(root, 'package.json'));
  const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');
  const out = mkdtempSync(path.join(tmpdir(), 'arcade-check-'));
  const { writeCheck } = await import(pathToFileURL(path.join(root, 'tools/build-check.mjs')).href) as { writeCheck(dir: string): string };
  const { check } = require(path.join(out, writeCheck(out))) as { check(record: unknown): Answer };
  // As the page loads them: its version first, then its online client.
  vm.runInThisContext(read('runtime/story/sim-version.js'));
  const net = require(path.join(root, 'coop-net.js')) as Net;
  const bundle = read('dist/arcade-sim.server.js');

  /** Inputs of both seats that clear the level from this seed, by tick. It takes a minute or two, and a socket must not wait for it. */
  const solve = (level: number, seed: number, last?: number): Promise<{ masks: number[][]; clearedAt: number }> => new Promise((resolve, reject) => {
    const drop = last === undefined ? null : { seat: 1, last, tick: last + 15 };
    const code = `import(${JSON.stringify(pathToFileURL(path.join(root, 'tools/coop-bot.mjs')).href)}).then(({ playRun }) => {
      const run = playRun(${JSON.stringify({ level, seed, drop })}); console.log(JSON.stringify({ masks: run.masks, clearedAt: run.clearedAt })); });`;
    execFile(process.execPath, ['-e', code], { maxBuffer: 1 << 26, timeout: 115_000 }, (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as { masks: number[][]; clearedAt: number })));
  });

  /** One page: the game's online client, with the loop of its story mode around the simulation. `last`: it is gone after this frame. */
  function client(who: Page, level: number, run: (seed: number) => Promise<number[][]>, last = Infinity) {
    const context = vm.createContext({ structuredClone });
    vm.runInContext(bundle, context);
    const { coop } = (context as unknown as { ArcadeSim: { coop: Coop } }).ArcadeSim;
    let masks: number[] = [], mode = 'idle', tick = 0, error = '';
    const transport = {
      rpc: (id: string, body: object) => who.rt.rpc(id, body),
      join: async (matchId: string) => {
        const match = await who.rt.joinMatch({ matchId });
        return {
          send: (op: number, payload: object) => match.send(op, JSON.stringify(payload)),
          onMessage: (hear: (op: number, body: unknown) => void) => match.onMessage((message) => hear(Number(message.opCode), message.json())),
          leave: () => match.leave(),
        };
      },
    };
    const hooks = {
      level: () => level, pilot: () => 'rivet', maskOf: (frame: { mask: number }) => frame.mask, frameOf: (mask: number) => ({ mask }),
      start: async ({ pilots, seed, seat }: Start) => {
        masks = (await run(seed))[seat]!;
        return { go() { assert.equal(coop.start(level, pilots, seed), true); mode = 'play'; } };
      },
      tick: () => tick, snapshot: () => coop.snapshot(), restore: (state: string) => { coop.restore(state); ({ tick, mode } = coop.state()); }, mode: () => mode,
      lost: (text: string) => { error = text; }, cancel: (why: { reason?: string }) => { error = `cancelled: ${why?.reason}`; },
    };
    const session = net.createSession({ transport, hooks });
    const sample = (): void => { if (tick + 1 + net.INPUT_DELAY <= last) session.sample(tick + 1, { mask: masks[tick + net.INPUT_DELAY] ?? 0 }); };
    const frame = (): boolean => {
      if (mode !== 'play') return false;
      sample();
      if (!session.ready(tick + 1)) return false;
      const frames = session.take(tick + 1);
      if (frames.dropSeat !== undefined) coop.dropSeat(frames.dropSeat);
      mode = coop.step(frames[0]!.mask, frames[1]!.mask);
      tick = coop.state().tick;
      if (mode !== 'play' && mode !== 'lost') {
        // The page shows 'won' after every level, and then reports the clear.
        mode = 'won';
        const state = JSON.parse(coop.snapshot()) as { $o: [string, unknown][] };
        state.$o.find(([key]) => key === 'mode')![1] = 'won';
        coop.restore(JSON.stringify(state));
        session.sendResult({ status: 'clear', level, tick, god: false });
      }
      sample();
      session.afterTick(tick, () => coop.hash(), mode);
      return true;
    };
    return {
      session,
      /** Plays to the end of the run, or to the frame after which it is gone. */
      async run(): Promise<number> {
        await until('GO', () => mode === 'play' || error, 125_000);
        while (mode === 'play' && !error && tick + net.INPUT_DELAY < last) {
          for (let n = 0; n < 4 && frame(); n += 1);
          await sleep(8);
        }
        if (error) throw new Error(error);
        return tick;
      },
    };
  }

  return {
    check,
    away: () => rmSync(out, { recursive: true, force: true }),
    /** Plays one level through the live hub and takes its row out of the queue. `last`: the second player's last frame. */
    async play(a: Page, b: Page, level: number, last?: number) {
      for (let tries = 0; ; tries += 1) {
        let solved: ReturnType<typeof solve> | undefined;
        const run = async (seed: number): Promise<number[][]> => (await (solved ??= solve(level, seed, last))).masks;
        // One who leaves for good takes the socket along, so each try has its own pages.
        const mates = last === undefined ? [a, b] : [a, await page('mate')];
        const one = client(mates[0]!, level, run), two = client(mates[1]!, level, run, last);
        await one.session.create();
        await two.session.join(one.session.state.code);
        await until('the seed', () => solved);
        const { clearedAt } = await solved!;
        if (clearedAt < 0 && tries < 4) {
          console.log('     no clear found for this seed, another room');
          for (const mate of mates) mate.rt.disconnect();
          [a, b] = await Promise.all([page('ann'), page('ben')]);
          continue;
        }
        const began = Date.now();
        const gone = two.run().then(async (tick) => {
          if (last === undefined) return tick;
          await sleep(500);
          mates[1]!.rt.disconnect();
          return tick;
        });
        const ticks = await one.run();
        await gone;
        assert.equal(ticks, clearedAt);
        await until('the outcome', () => one.session.state.outcome);
        assert.equal(one.session.state.outcome!.status, 'clear');
        const row = await claim();
        const t0 = performance.now();
        const answer = check(row.record);
        console.log(`     ${ticks} ticks in ${Math.round((Date.now() - began) / 1000)} s, a record of ${JSON.stringify(row.record).length} characters, checked in ${Math.round(performance.now() - t0)} ms: ${JSON.stringify(answer)}`);
        await done(row, answer.passed ? 'passed' : 'not_confirmed', answer.ticks);
        return { record: row.record, ticks };
      }
    },
  };
}

if (failures) process.exit(1);
console.log('Sproto Arcade and the check on the live stack ok');
process.exit(0);
