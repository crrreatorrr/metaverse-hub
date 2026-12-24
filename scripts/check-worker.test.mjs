// check-worker.mjs against a pretend hub: which settings it refuses, what it claims and reports, what a
// check that hangs, crashes or eats memory does to the rows beside it, how it finds and copies the
// games' check files, what the child process can see, that no log line has the key or a lease, and how
// it stops. Also the unit file. No fixed ports: the worker only ever asks for 127.0.0.1:7350, and the
// tests hand it a fetch that goes to the pretend hub's port. The check files here are small made-up ones.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker, HEAP_MB, KEEP_MS, LIMIT, NAKAMA, readSettings, slugsById, TIMES } from './check-worker.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const main = join(root, 'scripts/check-worker.mjs');

const KEY = `test-http-key_${randomBytes(12).toString('hex')}`;
const SIM = '0123456789abcdef';
const closers = [];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, test) {
  for (const end = Date.now() + 30_000; Date.now() < end; await wait(5)) if (test()) return;
  assert.fail(`waited 30 s for: ${what}`);
}

/** Folders of its own for one test: the games' releases and the worker's copies. */
function disk() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'check-worker-')));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const [playDir, stateDir] = [join(dir, 'play'), join(dir, 'state')];
  mkdirSync(playDir);
  mkdirSync(stateDir);
  return {
    dir, playDir, stateDir,
    copy: (slug, sim) => join(stateDir, slug, `${sim}.js`),
    /** A release as deploy-game.sh leaves it, with the compressed files beside each check file. */
    release(slug, stamp, files) {
      const check = join(playDir, slug, 'releases', stamp, 'check');
      mkdirSync(check, { recursive: true });
      for (const [sim, text] of Object.entries(files)) for (const end of ['.js', '.js.gz', '.js.br']) writeFileSync(join(check, sim + end), end === '.js' ? text : 'compressed');
    },
    remove: (slug, stamp) => rmSync(join(playDir, slug, 'releases', stamp), { recursive: true }),
  };
}

/**
 * The hub's side of the contract, in memory: a claim leases waiting rows, a report needs that lease and
 * may be repeated, and 3 times "retry" ends a row. `script.claim` and `script.done` hold answers that
 * come first: a number is a bare status, a string is sent as it is, a function does what it wants.
 */
async function pretendHub(...rows) {
  const hub = {
    rows: new Map(), claims: [], reports: [], script: { claim: [], done: [] },
    add(game, sim, record = {}) {
      const id = randomUUID();
      hub.rows.set(id, { id, game, sim, record, state: 'waiting', tries: 0, lease: '' });
      return id;
    },
    /** What the lease running out does, and the wait after "no_file". */
    again() {
      for (const row of hub.rows.values()) if (['leased', 'no_file'].includes(row.state)) row.state = 'waiting';
    },
    answers: {
      claim({ worker, limit }) {
        const taken = [...hub.rows.values()].filter((row) => row.state === 'waiting').slice(0, limit);
        for (const row of taken) Object.assign(row, { state: 'leased', worker, lease: `lease-${randomBytes(12).toString('hex')}` });
        return { rows: taken.map(({ id, lease, game, sim, record }) => ({ id, lease, game, sim, record })) };
      },
      done(body) {
        const row = hub.rows.get(body.id);
        if (!row || row.lease !== body.lease) return { ok: false, error: 'lease_lost' };
        if (row.state !== 'leased') return { ok: true };
        const { id: _id, lease: _lease, ...outcome } = body;
        row.outcome = outcome;
        if (outcome.outcome === 'retry') row.tries += 1;
        row.state = outcome.outcome !== 'retry' ? outcome.outcome : row.tries < 3 ? 'waiting' : 'unchecked';
        return { ok: true };
      },
    },
    outcome: (id) => hub.rows.get(id).outcome,
  };
  for (const row of rows) hub.add(...row);
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const name = /^\/v2\/rpc\/check\.(claim|done)\?/.exec(req.url)?.[1];
    // The key comes in a header: addresses are logged.
    const authorization = `Basic ${Buffer.from(`${KEY}:`).toString('base64')}`;
    if (req.method !== 'POST' || req.url !== `/v2/rpc/check.${name}?unwrap=true` || req.headers.authorization !== authorization) return res.writeHead(400).end();
    const body = JSON.parse(text);
    hub[name === 'claim' ? 'claims' : 'reports'].push(body);
    const next = hub.script[name].shift() ?? hub.answers[name];
    if (typeof next === 'number') return res.writeHead(next).end();
    if (typeof next === 'string') return res.end(next);
    const answer = next(body, req, res);
    if (answer) res.end(JSON.stringify(answer));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  hub.close = () => (server.closeAllConnections(), server.close());
  closers.push(hub.close);
  hub.base = `http://127.0.0.1:${server.address().port}`;
  return hub;
}

const QUICK = { ...TIMES, pollMs: 20, doneWaitMs: 5 };
const lines = [];
function workerOn(hub, { playDir, stateDir }, over = {}) {
  const own = [];
  const fetchImpl = (url, init) => {
    assert.ok(String(url).startsWith(`${NAKAMA}/`), 'the worker calls 127.0.0.1:7350 only');
    return fetch(String(url).replace(NAKAMA, hub.base), init);
  };
  const say = (line) => (own.push(line), lines.push(line));
  const worker = { ...createWorker({ httpKey: KEY, playDir, stateDir, times: QUICK, fetchImpl, say, ...over }), lines: own };
  closers.push(() => worker.endChild());
  return worker;
}

/** Made-up check files. `did` is what the record asks for. */
const GOOD = `export const check = (record) => ({ passed: record.good !== false, winnerSeat: record.winner ?? null, ticks: record.ticks ?? 10, reason: record.reason ?? '' });`;
const ODD = `import { getHeapStatistics } from 'node:v8';
export function check(record) {
  if (record.did === 'heap') return { passed: true, winnerSeat: null, ticks: getHeapStatistics().heap_size_limit };
  if (record.did === 'loop') for (;;);
  if (record.did === 'exit') process.exit(0);
  if (record.did === 'late') return new Promise(() => setTimeout(() => { throw new Error('later'); }, 5));
  if (record.did === 'throw') throw new Error('it never should');
  if (record.did === 'nothing') return undefined;
  if (record.did === 'eat') { const all = []; for (;;) all.push({ at: all.length, text: 'x' + all.length }); }
  if (record.did === 'answer') return record.answer;
  return { passed: true, winnerSeat: 1, ticks: process.pid, reason: '' };
}`;
const plain = (outcome, reason) => ({ outcome, winnerSeat: null, ticks: 0, reason });

// ---- as a process
const reroute = `data:text/javascript,${encodeURIComponent(`const real = globalThis.fetch;
globalThis.fetch = (url, init) => real(String(url).replace(${JSON.stringify(NAKAMA)}, process.env.STAND_IN), init);
if (process.env.STRAY) setTimeout(() => Promise.reject(new Error(process.env.STRAY)), 100);
if (process.env.CRASH) setTimeout(() => { throw new Error(process.env.CRASH); }, 100);`)}`;
function start(env, { file = main, before = [], ...options } = {}) {
  const [command, ...args] = [...before, process.execPath, '--import', reroute, file];
  const child = spawn(command, args, { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  closers.push(() => child.kill('SIGKILL'));
  // A process that should have ended fails its test in place of holding up the run.
  setTimeout(() => child.kill('SIGKILL'), 90_000).unref();
  const proc = { child, out: '', ended: new Promise((done) => child.on('close', (code, signal) => done({ code, signal, out: proc.out }))) };
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (proc.out += chunk));
  return proc;
}
const envOf = (hub, { playDir, stateDir }) => ({ NAKAMA_HTTP_KEY: KEY, PLAY_DIR: playDir, STATE_DIRECTORY: stateDir, STAND_IN: hub.base });

const tests = {
  async 'settings'() {
    const { stateDir } = disk();
    const refusals = (over, ...rest) => readSettings({ NAKAMA_HTTP_KEY: KEY, STATE_DIRECTORY: stateDir, ...over }, ...rest).problems.join();
    assert.equal(refusals({}), '');
    assert.equal(refusals({ NAKAMA_URL: 'http://127.0.0.1:7350' }), '');
    assert.equal(readSettings({}).playDir, '/srv/play');
    for (const NAKAMA_URL of ['', 'https://hub.example.test', 'http://127.0.0.1:7351', 'http://localhost:7350', 'http://127.0.0.1:7350@example.test', 'http://127.0.0.1:7350/x']) {
      assert.match(refusals({ NAKAMA_URL }), /^NAKAMA_URL must be /, NAKAMA_URL);
    }
    for (const NAKAMA_HTTP_KEY of [undefined, '', 'two words', 'a&b', 'a#b', 'a\nb']) assert.match(refusals({ NAKAMA_HTTP_KEY }), /^NAKAMA_HTTP_KEY is missing/);
    for (const STATE_DIRECTORY of [undefined, '', 'state', join(stateDir, 'missing')]) assert.match(refusals({ STATE_DIRECTORY }), /^STATE_DIRECTORY must be /);
    assert.match(refusals({ PLAY_DIR: 'play' }), /^PLAY_DIR must be /);
    assert.match(refusals({}, false), /^this needs Node 22\.13/);
  },

  async 'the two calls, and both kinds of result'() {
    const files = disk();
    // `sproto` is the registry id, `sproto-duel` the folder.
    files.release('sproto-duel', '20261201T000000Z-1', { [SIM]: GOOD });
    files.release('sproto-arcade', '20261201T000000Z-1', { [SIM]: `(function () { module.exports = { check: function () { return { passed: true, winnerSeat: null, ticks: 7, reason: '' }; } }; })();` });
    const hub = await pretendHub();
    const won = hub.add('sproto', SIM, { winner: 1, ticks: 4210 });
    const other = hub.add('sproto', SIM, { good: false, winner: 0, ticks: 99, reason: 'Other winner!' });
    const mute = hub.add('sproto', SIM, { good: false });
    const coop = hub.add('sproto-arcade', SIM);
    const leases = () => [...hub.rows.values()].map((row) => row.lease);
    const worker = workerOn(hub, files);
    assert.equal(await worker.tick(), true, 'there may be more');
    assert.deepEqual(hub.claims, [{ worker: worker.name, limit: 5 }]);
    assert.match(worker.name, /^[\w-]{1,40}$/);
    assert.deepEqual(hub.outcome(won), { outcome: 'passed', winnerSeat: 1, ticks: 4210, reason: 'ok' });
    assert.deepEqual(hub.outcome(other), { outcome: 'not_confirmed', winnerSeat: 0, ticks: 99, reason: 'other_winner' });
    assert.deepEqual(hub.outcome(mute), { outcome: 'not_confirmed', winnerSeat: null, ticks: 10, reason: 'unknown' });
    assert.deepEqual(hub.outcome(coop), { outcome: 'passed', winnerSeat: null, ticks: 7, reason: 'ok' }, 'a CommonJS file too');
    assert.equal(hub.reports.length, 4);
    for (const report of hub.reports) assert.deepEqual(Object.keys(report).sort(), ['id', 'lease', 'outcome', 'reason', 'ticks', 'winnerSeat']);
    assert.equal(await worker.tick(), false, 'nothing is left');
    assert.equal(worker.lines.length, 4, 'one line a row');
    for (const lease of leases()) assert.ok(!worker.lines.join().includes(lease));
  },

  async 'a check that never ends costs its own row only'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: ODD });
    const hub = await pretendHub();
    const before = hub.add('sproto-arcade', SIM);
    const loops = hub.add('sproto-arcade', SIM, { did: 'loop' });
    const after = hub.add('sproto-arcade', SIM);
    const worker = workerOn(hub, files, { times: { ...QUICK, checkMs: 3000 } });
    const at = Date.now();
    await worker.tick();
    const took = Date.now() - at;
    assert.ok(took >= 3000 && took < 3000 + 15_000, `${took} ms`);
    assert.deepEqual(hub.outcome(loops), plain('retry', 'time'));
    for (const id of [before, after]) assert.equal(hub.outcome(id).outcome, 'passed');
    const [first, second] = [before, after].map((id) => hub.outcome(id).ticks);
    assert.notEqual(first, second, 'the next row gets a new process');
    for (const pid of [first, second]) await until('the end of both processes', () => !alive(pid));
    // Three tries, and the row is not offered again.
    await worker.tick();
    await worker.tick();
    assert.equal(hub.rows.get(loops).state, 'unchecked');
    assert.equal(await worker.tick(), false);
  },

  async 'crashes, exceptions and answers that are none'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: ODD });
    const hub = await pretendHub();
    const cases = [
      [{ did: 'exit' }, 'crash'], [{ did: 'late' }, 'crash'], [{ did: 'throw' }, 'threw'], [{ did: 'nothing' }, 'bad_answer'],
      ...[{ passed: 'yes', winnerSeat: 0, ticks: 1 }, { passed: true, winnerSeat: 2, ticks: 1 }, { passed: true, winnerSeat: 0 }, { passed: true, winnerSeat: 0, ticks: -1 }, { passed: true, winnerSeat: 0, ticks: null }].map((answer) => [{ did: 'answer', answer }, 'bad_answer']),
    ].map(([record, reason]) => ({ id: hub.add('sproto-arcade', SIM, record), reason }));
    const good = hub.add('sproto-arcade', SIM);
    const worker = workerOn(hub, files);
    await worker.tick();
    assert.equal(hub.reports.length, LIMIT);
    for (let round = 0; round < 6; round += 1) await worker.tick();
    for (const { id, reason } of cases) assert.deepEqual(hub.outcome(id), plain('retry', reason));
    assert.equal(hub.outcome(good).outcome, 'passed');
  },

  async 'the worker takes no long answer, and only the one it asked for'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: `import { writeSync } from 'node:fs';
const send = (text) => process.send ? process.send(text) : writeSync(3, text);
export async function check({ did }) {
  if (did === 'long') return { passed: true, winnerSeat: 'x'.repeat(100_000_000), ticks: 1 };
  if (did === 'flood') for (;;) send('x'.repeat(100_000));
  if (did === 'words') return { passed: true, winnerSeat: null, ticks: 1, reason: 'long '.repeat(10_000) };
  if (did === 'leaves') setTimeout(() => send('{"n":0,"result":{"passed":true,"ticks":666}}\\n'), 100);
  if (did === 'waits') await new Promise((done) => setTimeout(done, 1000));
  return { passed: true, winnerSeat: null, ticks: 1, reason: '' };
}` });
    const cases = [['long', plain('retry', 'bad_answer')], ['flood', plain('retry', 'bad_answer')], ['words', { ...plain('passed', 'long_long_long_long_long_long_long_long'), ticks: 1 }], ['leaves', { ...plain('passed', 'ok'), ticks: 1 }], ['waits', plain('retry', 'bad_answer')]];
    const hub = await pretendHub(...cases.map(([did]) => ['sproto-arcade', SIM, { did }]));
    const ids = [...hub.rows.keys()];
    // With little memory of its own. The child does not inherit this.
    const proc = start({ ...envOf(hub, files), NODE_OPTIONS: '--max-old-space-size=48' });
    await until('all answers', () => ids.every((id) => hub.outcome(id)) || proc.child.exitCode !== null || proc.child.signalCode !== null);
    assert.deepEqual(ids.map((id) => hub.outcome(id)), cases.map(([, outcome]) => outcome), proc.out);
    proc.child.kill('SIGTERM');
    assert.equal((await proc.ended).code, 0, proc.out);
  },

  async 'no signal from a check reaches the worker'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: `import { ChildProcess } from 'node:child_process';
import { constants } from 'node:os';
import { kill } from 'node:process';
export function check({ signal }) {
  const got = [];
  const number = constants.signals[signal];
  const ways = {
    kill: () => process.kill(process.ppid, signal), named: () => kill(process.ppid, signal), raw: () => { if (process._kill(process.ppid, number)) throw new Error(); },
    debug: () => { if (signal === 'SIGUSR1') process._debugProcess(process.ppid); else throw new Error(); },
    // The handle of a process that never started has no number of its own: 0, the whole group, or any other.
    handle: () => { if (signal === 'SIGTERM') new ChildProcess()._handle.kill(number); else throw new Error(); },
  };
  for (const [name, run] of Object.entries(ways)) try { run(); got.push(name); } catch { /* as it should be */ }
  return { passed: got.length === 0, winnerSeat: null, ticks: 0, reason: got.join('_') };
}` });
    const hub = await pretendHub();
    const proc = start(envOf(hub, files), { detached: true });
    for (const signal of ['SIGUSR1', 'SIGTERM', 'SIGSTOP']) {
      const id = hub.add('sproto-arcade', SIM, { signal });
      await until(`the answer after ${signal}`, () => hub.outcome(id));
      assert.deepEqual(hub.outcome(id), plain('passed', 'ok'), signal);
      const claims = hub.claims.length;
      await until(`the next claims after ${signal}`, () => hub.claims.length >= claims + 2);
    }
    // Nor does the one that opens node's debugger, wherever it comes from.
    process.kill(proc.child.pid, 'SIGUSR1');
    const claims = hub.claims.length;
    await until('the claims after it', () => hub.claims.length >= claims + 2);
    process.kill(proc.child.pid, 'SIGTERM');
    const { code, out } = await proc.ended;
    assert.equal(code, 0, out);
    assert.doesNotMatch(out, /debugger|inspector/i);
  },

  async 'a check that eats memory ends by itself'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: ODD });
    const hub = await pretendHub();
    const eats = hub.add('sproto-arcade', SIM, { did: 'eat' });
    const after = hub.add('sproto-arcade', SIM, { did: 'heap' });
    await workerOn(hub, files, { heapMb: 64 }).tick();
    assert.deepEqual(hub.outcome(eats), plain('retry', 'memory'));
    assert.equal(hub.outcome(after).outcome, 'passed');
    // V8 adds some room for new objects. Without a limit it is 2 GB and more.
    assert.ok(hub.outcome(after).ticks < 256 * 1024 * 1024);
  },

  async 'a version without a file waits, and is found without a restart'() {
    const files = disk();
    files.release('sproto-arcade', '20261201T000000Z-1', { [SIM]: GOOD });
    const hub = await pretendHub();
    const worker = workerOn(hub, files);
    const running = worker.run();
    const later = hub.add('sproto-arcade', 'feedfacefeedface');
    const retired = hub.add('no-such-game', SIM);
    await until('both answers', () => hub.outcome(later) && hub.outcome(retired));
    for (const id of [later, retired]) assert.deepEqual(hub.outcome(id), plain('no_file', 'no_file'));
    // The next look by the clock is a minute away: the row itself makes the worker look.
    files.release('sproto-arcade', '20261202T000000Z-1', { feedfacefeedface: GOOD });
    hub.again();
    await until('the check', () => hub.outcome(later).outcome === 'passed');
    worker.stop();
    await running;
    assert.equal(worker.lines.filter((line) => line.startsWith('no check file for')).length, 2, 'said once a version');
    // Rows without a file are no reason to hurry: the server may offer them again at once.
    files.release('sproto-arcade', '20261203T000000Z-1', { broken: 'export const check = (', mute: 'export const chek = 1;' });
    const broken = [hub.add('sproto-arcade', 'broken'), hub.add('sproto-arcade', 'mute')];
    const next = workerOn(hub, files);
    assert.equal(await next.tick(), false);
    for (const id of broken) assert.deepEqual(hub.outcome(id), plain('no_file', 'bad_file'), 'a file that does not load can be mended');
  },

  async 'a version that can be no file name'() {
    const files = disk();
    writeFileSync(join(files.dir, 'outside.js'), GOOD);
    files.release('sproto-arcade', '1', { [SIM]: GOOD });
    const hub = await pretendHub();
    const ids = ['../../outside', '..', '', `${SIM}/../${SIM}`, 'a'.repeat(65), null, 7, `${SIM}\n`].map((sim) => hub.add('sproto-arcade', sim));
    const worker = workerOn(hub, files);
    while (await worker.tick());
    for (const id of ids) assert.deepEqual(hub.outcome(id), plain('not_confirmed', 'version'));
    for (const line of worker.lines) assert.ok(!/[\n/]/.test(line), line);
  },

  async 'copies: every version, before a row wants it, and the newest one'() {
    const files = disk();
    const DAY = 24 * 60 * 60_000;
    files.release('sproto-arcade', '20261201T000000Z-1', { old: GOOD, same: GOOD.replace("?? ''", "?? 'before'") });
    files.release('sproto-arcade', '20261202T000000Z-1', { same: GOOD });
    const hub = await pretendHub();
    const worker = workerOn(hub, files, { times: { ...QUICK, sweepMs: 0 } });
    await worker.tick();
    assert.deepEqual(readdirSync(join(files.stateDir, 'sproto-arcade')), ['old.js', 'same.js'], 'the .js files, and nothing left over');
    // The release goes, the copy stays.
    files.remove('sproto-arcade', '20261201T000000Z-1');
    const old = hub.add('sproto-arcade', 'old');
    const same = hub.add('sproto-arcade', 'same');
    await worker.tick();
    assert.equal(hub.outcome(old).outcome, 'passed');
    assert.equal(hub.outcome(same).reason, 'ok');
    // Mended in a later release, with the same sim version.
    files.release('sproto-arcade', '20261203T000000Z-1', { same: GOOD.replace("?? ''", "?? 'mended'") });
    const mended = hub.add('sproto-arcade', 'same');
    await worker.tick();
    assert.equal(hub.outcome(mended).reason, 'mended');
    // 60 days after its last release a copy goes. One that is still in a release never does.
    for (const [sim, age] of [['old', KEEP_MS + DAY], ['same', KEEP_MS + DAY]]) {
      const then = new Date(Date.now() - age);
      utimesSync(files.copy('sproto-arcade', sim), then, then);
    }
    await worker.tick();
    assert.deepEqual(readdirSync(join(files.stateDir, 'sproto-arcade')), ['same.js']);
    assert.ok(Date.now() - statSync(files.copy('sproto-arcade', 'same')).mtimeMs < DAY);
    assert.ok(KEEP_MS > 30 * DAY);
  },

  async 'copies: only files that lie in the releases'() {
    const files = disk();
    const outside = join(files.dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'settings.js'), `NAKAMA_HTTP_KEY=${KEY}`);
    files.release('sproto-arcade', '1', { [SIM]: GOOD });
    const check = join(files.playDir, 'sproto-arcade/releases/1/check');
    symlinkSync(join(outside, 'settings.js'), join(check, 'linked.js'));
    symlinkSync('../../../../../outside/settings.js', join(check, 'relative.js'));
    mkdirSync(join(check, 'folder.js'));
    // Something writes into the pipe, so that a worker that reads it does not wait for ever.
    execFileSync('mkfifo', [join(check, 'pipe.js')]);
    const writer = spawn('/bin/sh', ['-c', 'echo text > "$0"', join(check, 'pipe.js')], { stdio: 'ignore' });
    closers.push(() => writer.kill('SIGKILL'));
    // The whole folder, in another release and in another game.
    mkdirSync(join(files.playDir, 'sproto-arcade/releases/2'));
    symlinkSync(outside, join(files.playDir, 'sproto-arcade/releases/2/check'));
    mkdirSync(join(files.playDir, 'sproto-duel/releases/1'), { recursive: true });
    symlinkSync(outside, join(files.playDir, 'sproto-duel/releases/1/check'));
    // The games' folder itself may be a link: that one is the owner's.
    symlinkSync(files.playDir, join(files.dir, 'play-link'));
    const hub = await pretendHub();
    const [good, linked] = [hub.add('sproto-arcade', SIM), hub.add('sproto-arcade', 'linked')];
    const worker = workerOn(hub, { ...files, playDir: join(files.dir, 'play-link') });
    await worker.tick();
    assert.deepEqual([hub.outcome(good).outcome, hub.outcome(linked).outcome], ['passed', 'no_file']);
    assert.deepEqual(readdirSync(files.stateDir, { recursive: true }).filter((name) => name.endsWith('.js') || name.endsWith('.part')), [`sproto-arcade/${SIM}.js`]);
    assert.match(worker.lines[0], /^a check file was not copied: \S+\.js: no_file_of_a_release$/);
  },

  async 'a copy that did not fit on the disk is no copy'() {
    const files = disk();
    // Cut off anywhere after its first line, this file would still load and pass everything.
    files.release('sproto-arcade', '1', { [SIM]: `${GOOD}\n//${'x'.repeat(2_000_000)}` });
    const hub = await pretendHub();
    const id = hub.add('sproto-arcade', SIM);
    // `ulimit -f` lets the process write a file up to that size and no further, as a full disk would.
    const proc = start(envOf(hub, files), { before: ['/bin/sh', '-c', 'ulimit -f 200; exec "$@"', 'sh'] });
    await until('an answer', () => hub.outcome(id));
    // Asked again, so that the second look at the folder counts too.
    hub.again();
    const asked = hub.claims.length;
    await until('two more claims', () => hub.claims.length >= asked + 2);
    proc.child.kill('SIGTERM');
    const { code, out } = await proc.ended;
    assert.equal(code, 0, out);
    assert.deepEqual(hub.outcome(id), plain('no_file', 'no_file'));
    assert.match(out, /a check file was not copied: sproto-arcade\/0123456789abcdef\.js: EFBIG\n/);
    assert.ok(!existsSync(files.copy('sproto-arcade', SIM)));
    // With room again, the same folder works.
    hub.again();
    await workerOn(hub, files).tick();
    assert.equal(hub.outcome(id).outcome, 'passed');
    assert.equal(readFileSync(files.copy('sproto-arcade', SIM)).length, GOOD.length + 3 + 2_000_000);
  },

  async 'the hub is away, and comes back'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: GOOD });
    const hub = await pretendHub();
    const gone = await pretendHub();
    gone.close();
    const away = workerOn(gone, files);
    for (let i = 0; i < 3; i += 1) assert.equal(await away.tick(), false);
    assert.deepEqual(away.lines, ['no rows from Nakama: ECONNREFUSED'], 'said once');

    const id = hub.add('sproto-arcade', SIM);
    hub.script.claim = [500, 404, 'no json', '[]', '{"rows":[{"id":1}]}', '{"error":"off"}', (_body, req) => void req.socket.destroy()];
    const worker = workerOn(hub, files);
    const rounds = hub.script.claim.length;
    for (let i = 0; i < rounds; i += 1) assert.equal(await worker.tick(), false);
    assert.deepEqual(worker.lines.map((line) => line.replace('no rows from Nakama: ', '')), ['HTTP 500', 'HTTP 404', 'an answer that is not JSON', 'an answer without rows', 'refused: off', worker.lines.at(-1).replace('no rows from Nakama: ', '')]);
    // The report is tried again: first refused by a hub that is starting, then the answer gets lost.
    hub.script.done = [503, (body, req) => (hub.answers.done(body), void req.socket.destroy())];
    assert.equal(await worker.tick(), true);
    assert.equal(hub.reports.length, 3);
    assert.deepEqual(hub.reports[0], hub.reports[2]);
    assert.equal(hub.rows.get(id).state, 'passed');
    assert.ok(worker.lines.includes('it works again'));

    // Not taken after three tries: the row is given out again, and the worker goes on.
    const lost = hub.add('sproto-arcade', SIM);
    hub.script.done = [500, 500, 500];
    assert.equal(await worker.tick(), false);
    assert.equal(hub.rows.get(lost).state, 'leased');
    hub.again();
    await worker.tick();
    assert.equal(hub.rows.get(lost).state, 'passed');
    // Somebody else has the row by now. Said once and not repeated.
    const late = hub.add('sproto-arcade', SIM);
    hub.script.done = [(body) => hub.answers.done({ ...body, lease: 'older' })];
    const reports = hub.reports.length;
    assert.equal(await worker.tick(), false);
    assert.equal(hub.reports.length, reports + 1);
    assert.equal(worker.lines.at(-1), `row ${late}: the server did not take the result (refused: lease_lost)`);
  },

  async 'the redirect of a call is not followed'() {
    const files = disk();
    const elsewhere = await pretendHub();
    const hub = await pretendHub();
    hub.script.claim = [(_body, _req, res) => void res.writeHead(307, { Location: `${elsewhere.base}/v2/rpc/check.claim?unwrap=true` }).end()];
    await workerOn(hub, files).tick();
    assert.equal(hub.claims.length, 1);
    assert.equal(elsewhere.claims.length, 0);
  },

  async 'the process of the check files has no key and no environment'() {
    const files = disk();
    // What it finds comes back as the reason: a list of what it should not have got.
    files.release('sproto-arcade', '1', { [SIM]: `import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
export function check({ secret, settings, own }) {
  const got = [];
  // macOS and node itself set one each.
  const names = Object.keys(process.env).filter((name) => !['__CF_USER_TEXT_ENCODING', 'UV_USE_IO_URING'].includes(name));
  if (names.length) got.push('env');
  if (JSON.stringify([process.env, process.argv, process.execArgv]).includes(secret)) got.push('key');
  if (process.execArgv.includes('--import')) got.push('options');
  const tries = {
    settings: () => readFileSync(settings), folder: () => readdirSync('/'), passwd: () => readFileSync('/etc/passwd'),
    parent: () => readFileSync('/proc/' + process.ppid + '/environ'), write: () => writeFileSync(own, 'x'),
    program: () => { const { error } = spawnSync(process.execPath, ['-v']); if (error) throw error; },
    database: () => { const sqlite = process.getBuiltinModule('node:sqlite'); if (!sqlite) throw { code: 'ERR_ACCESS_DENIED' }; new sqlite.DatabaseSync(own + '.db').exec('CREATE TABLE t (a)'); },
  };
  for (const [name, run] of Object.entries(tries)) try { run(); got.push(name); } catch (error) { if (error.code !== 'ERR_ACCESS_DENIED') got.push(name + error.code); }
  return { passed: got.length === 0, winnerSeat: null, ticks: names.length, reason: got.join('_') };
}` });
    const settings = join(files.dir, 'check.env');
    writeFileSync(settings, `NAKAMA_HTTP_KEY=${KEY}\n`);
    const hub = await pretendHub();
    const id = hub.add('sproto-arcade', SIM, { secret: KEY, settings, own: files.copy('sproto-arcade', SIM) });
    // The real process, with the key in its environment.
    const proc = start({ ...envOf(hub, files), NODE_OPTIONS: '--no-warnings', OTHER: 'x' });
    await until('the answer', () => hub.outcome(id));
    proc.child.kill('SIGTERM');
    const { code, out } = await proc.ended;
    assert.equal(code, 0, out);
    assert.deepEqual(hub.outcome(id), { outcome: 'passed', winnerSeat: null, ticks: 0, reason: 'ok' });
    assert.ok(!out.includes(KEY));
  },

  async 'no process for the check files, no claim'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: GOOD });
    const hub = await pretendHub(['sproto-arcade', SIM]);
    const worker = workerOn(hub, files, { childFile: join(files.dir, 'missing.mjs') });
    for (let i = 0; i < 2; i += 1) assert.equal(await worker.tick(), false);
    assert.equal(hub.claims.length, 0, 'a row would only lose a try');
    assert.deepEqual(worker.lines, ['the process for the check files does not start']);
  },

  async 'one process a batch, and the next one waits idle'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: ODD });
    const hub = await pretendHub();
    const ids = Array.from({ length: LIMIT + 1 }, () => hub.add('sproto-arcade', SIM));
    const worker = workerOn(hub, files);
    await worker.tick();
    await worker.tick();
    const pids = ids.map((id) => hub.outcome(id).ticks);
    assert.equal(new Set(pids.slice(0, LIMIT)).size, 1);
    assert.notEqual(pids[0], pids[LIMIT]);
    for (const pid of new Set(pids)) await until('the end of the process', () => !alive(pid));
    // Told to stop while the process starts: it takes no new rows.
    hub.add('sproto-arcade', SIM);
    const claims = hub.claims.length;
    const round = worker.tick();
    worker.stop();
    assert.equal(await round, false);
    assert.equal(hub.claims.length, claims);
  },

  async 'times'() {
    // A claimed row is given out again after 2 minutes. Reports go out while the next check runs.
    const longest = TIMES.callMs + LIMIT * TIMES.checkMs + TIMES.callMs;
    assert.ok(longest <= 110_000, `${longest} ms at most until the last report, plus the starts of the process`);
    assert.equal(TIMES.checkMs, 20_000);
    assert.equal(LIMIT, 5);
    // All waiting rows are to be done within 10 s of the last one.
    assert.ok(TIMES.pollMs <= 5000);
    const unit = read('deploy/systemd/metaverse-check.service');
    const stop = TIMES.callMs + LIMIT * TIMES.checkMs + TIMES.doneTries * TIMES.callMs + (TIMES.doneTries - 1) * TIMES.doneWaitMs;
    assert.ok(Number(/^TimeoutStopSec=(\d+)$/m.exec(unit)[1]) * 1000 > stop + TIMES.startMs);
    assert.ok(HEAP_MB + 200 <= Number(/^MemoryMax=(\d+)M$/m.exec(unit)[1]), 'the child reaches its own limit first');

    // Work is followed by the next claim at once, everything else by the pause.
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: ODD });
    const hub = await pretendHub(...Array.from({ length: 2 * LIMIT }, () => ['sproto-arcade', SIM]));
    const worker = workerOn(hub, files, { times: { ...QUICK, pollMs: 60_000 } });
    const running = worker.run();
    await until('both batches and the empty claim', () => hub.claims.length === 3);
    hub.add('sproto-arcade', SIM);
    await wait(200);
    assert.equal(hub.claims.length, 3);
    worker.stop();
    await running;
    const waiting = await pretendHub(['sproto-arcade', 'none'], ['sproto-arcade', SIM, { did: 'throw' }]);
    waiting.script.claim = [(body) => (waiting.again(), waiting.answers.claim(body))];
    const idle = workerOn(waiting, files, { times: { ...QUICK, pollMs: 60_000 } });
    const round = idle.run();
    await until('the reports', () => waiting.reports.length === 2);
    await wait(200);
    assert.equal(waiting.claims.length, 1, 'rows that only wait or fail are no reason to hurry');
    idle.stop();
    await round;
    // But a full batch of them hides what is due behind it.
    const behind = await pretendHub(...Array.from({ length: 2 * LIMIT }, () => ['sproto-arcade', 'none']));
    const good = behind.add('sproto-arcade', SIM);
    const busy = workerOn(behind, files, { times: { ...QUICK, pollMs: 60_000 } });
    const rounds = busy.run();
    await until('the row behind them', () => behind.outcome(good));
    busy.stop();
    await rounds;
    // Unless the hub did not take the reports: it would only give out the same rows again.
    const deaf = await pretendHub(...Array.from({ length: 2 * LIMIT }, () => ['sproto-arcade', 'none']));
    deaf.script.done = [(body) => deaf.answers.done({ ...body, lease: 'older' })];
    assert.equal(await workerOn(deaf, files).tick(), false);
  },

  async 'refused settings end the process with 2, and no value is shown'() {
    const files = disk();
    const hub = await pretendHub();
    for (const over of [{ NAKAMA_URL: 'http://secret.example.test' }, { NAKAMA_HTTP_KEY: 'secret key' }, { STATE_DIRECTORY: '/secret/folder' }]) {
      const { code, out } = await start({ ...envOf(hub, files), ...over }).ended;
      assert.equal(code, 2, out);
      assert.ok(out.startsWith('[check-worker] ') && !out.includes('secret'), out);
    }
    assert.equal(hub.claims.length, 0);
  },

  async 'SIGTERM between two rounds ends it at once'() {
    const hub = await pretendHub();
    const proc = start(envOf(hub, disk()));
    await until('the first claim', () => hub.claims.length === 1);
    await wait(100);
    const at = Date.now();
    proc.child.kill('SIGTERM');
    const { code, signal, out } = await proc.ended;
    assert.deepEqual([code, signal], [0, null], out);
    assert.ok(Date.now() - at < TIMES.pollMs - 500);
    assert.match(out, /^\[check-worker\] started as check-[\w-]+\n\[check-worker\] stopped\n$/);
  },

  async 'SIGTERM to the whole group finishes the rows in hand first'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: `export function check() { for (const end = Date.now() + 700; Date.now() < end;); return { passed: true, winnerSeat: null, ticks: process.pid, reason: '' }; }` });
    const hub = await pretendHub(['sproto-arcade', SIM], ['sproto-arcade', SIM]);
    const proc = start(envOf(hub, files), { detached: true });
    await until('the first report', () => hub.reports.length === 1);
    hub.add('sproto-arcade', SIM);
    process.kill(-proc.child.pid, 'SIGTERM');
    const { code, out } = await proc.ended;
    assert.equal(code, 0, out);
    assert.deepEqual([...hub.rows.values()].map((row) => row.state), ['passed', 'passed', 'waiting']);
    await until('the end of the child', () => !alive(hub.reports[0].ticks));
  },

  async 'killed in the middle, the next worker does the rest'() {
    const files = disk();
    // In the second row the timer would keep the child alive after the worker is gone.
    files.release('sproto-arcade', '1', { [SIM]: `export const check = ({ hangs }) => hangs ? new Promise(() => setInterval(() => {}, 1000)) : { passed: true, winnerSeat: null, ticks: process.pid, reason: '' };` });
    const hub = await pretendHub(['sproto-arcade', SIM], ['sproto-arcade', SIM, { hangs: true }], ['sproto-arcade', SIM]);
    const proc = start(envOf(hub, files));
    await until('the first report', () => hub.reports.length === 1);
    proc.child.kill('SIGKILL');
    await proc.ended;
    await until('the end of the child', () => !alive(hub.reports[0].ticks));
    const states = () => [...hub.rows.values()].map((row) => row.state);
    assert.deepEqual(states(), ['passed', 'leased', 'leased']);
    for (const row of hub.rows.values()) row.record = {};
    hub.again();
    await workerOn(hub, files).tick();
    assert.deepEqual(states(), ['passed', 'passed', 'passed']);
    assert.equal(hub.reports.length, new Set(hub.reports.map((report) => report.id)).size, 'none was reported twice');
  },

  async 'an error nobody caught is logged by name only'() {
    const hub = await pretendHub();
    const text = `failed: ${NAKAMA}/v2/rpc/check.claim?http_key=${KEY}`;
    const stray = start({ ...envOf(hub, disk()), STRAY: text });
    await until('the stray error', () => stray.out.includes('nobody handled: Error'));
    assert.equal(stray.child.exitCode, null, 'and the worker goes on');
    stray.child.kill('SIGTERM');
    assert.equal((await stray.ended).code, 0);
    const crash = await start({ ...envOf(hub, disk()), CRASH: text }).ended;
    assert.equal(crash.code, 1);
    for (const out of [stray.out, crash.out]) assert.ok(!out.includes(KEY), out);
  },

  async 'it runs from a checkout behind a symlink'() {
    const files = disk();
    files.release('sproto-arcade', '1', { [SIM]: GOOD });
    symlinkSync(root, join(files.dir, 'link'));
    symlinkSync(files.stateDir, join(files.dir, 'state-link'));
    const hub = await pretendHub(['sproto-arcade', SIM]);
    // systemd's STATE_DIRECTORY is a symlink too when the unit has DynamicUser.
    const proc = start({ ...envOf(hub, files), STATE_DIRECTORY: join(files.dir, 'state-link') }, { file: join(files.dir, 'link/deploy/../scripts/check-worker.mjs') });
    await until('the check', () => hub.reports.length === 1);
    assert.equal(hub.reports[0].outcome, 'passed');
    proc.child.kill('SIGTERM');
    assert.equal((await proc.ended).code, 0);
  },

  async 'the unit, the example and the registry'() {
    const unit = read('deploy/systemd/metaverse-check.service');
    const exec = /^ExecStart=\/usr\/bin\/node @DEPLOY_ROOT@(\S+)$/m.exec(unit)[1];
    assert.equal(resolve(join(root, 'deploy') + exec), main);
    // Its limits, and SIGTERM for the worker alone: the child would lose the row in hand.
    for (const line of ['DynamicUser=yes', 'StateDirectory=metaverse-check', 'Nice=10', 'CPUQuota=100%', 'MemoryMax=768M', 'KillMode=mixed', 'OOMPolicy=continue', 'RestartPreventExitStatus=2', 'EnvironmentFile=/etc/metaverse/check.env']) {
      assert.ok(unit.split('\n').includes(line), line);
    }
    assert.ok(Number(/^CPUWeight=(\d+)$/m.exec(unit)[1]) < 100, 'below the default');
    // Starting it is the owner's decision.
    for (const file of [...readdirSync(join(root, 'deploy/scripts')).map((name) => `deploy/scripts/${name}`), 'deploy/cloud-init.yaml']) {
      assert.ok(!read(file).includes('metaverse-check'), `${file} leaves the unit alone`);
    }
    assert.deepEqual(read('deploy/check.env.example').split('\n').filter((line) => line && !line.startsWith('#')), ['NAKAMA_HTTP_KEY=']);
    assert.equal(slugsById().get('sproto'), 'sproto-duel');
    assert.equal(slugsById().get('sproto-arcade'), 'sproto-arcade');
  },
};

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const only = process.argv[2];
const chosen = Object.entries(tests).filter(([name]) => !only || name.includes(only));
const results = await Promise.allSettled(chosen.map(([, run]) => run()));
for (const close of closers) close();
let failed = 0;
results.forEach((result, i) => {
  if (result.status !== 'rejected') return;
  failed += 1;
  console.error(`FAILED ${chosen[i][0]}\n`, result.reason);
});
// Every line any worker above has logged.
for (const line of lines) assert.ok(!line.includes(KEY) && !line.includes('lease-') && !line.includes('http://'), line);
if (failed > 0) process.exit(1);
assert.ok(only || lines.length > 20);
console.log('check worker ok');
