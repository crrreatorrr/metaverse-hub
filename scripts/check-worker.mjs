#!/usr/bin/env node
// Plays finished online matches again from the records the hub keeps, and tells the hub what came out.
// It runs on the server, beside Nakama, from deploy/systemd/metaverse-check.service; deploy/README.md,
// "Checking results", says how to start it. Plain node, no build step and no packages. No game waits
// for it: when it stops or falls behind, the rows wait in the hub.
//
// Every 3 s it asks Nakama for up to 5 rows (check.claim), runs each through the check file of its game
// and version, and reports each at once (check.done). While there is work it asks again without a
// pause. The claim is also the heartbeat.
//
// A check file is check/<sim version>.js in a game's web build: one file without imports of its own,
// that exports check(record) and returns { passed, winnerSeat, ticks, reason }. Only 3 releases of a
// game stay on disk, so the worker keeps a copy of every check file it sees, wanted or not. It looks
// once a minute, and at once when a row names a version it does not have. No restart is needed.
//
// The files run in a process of their own (check-worker-child.mjs), without the key.
//
//   NAKAMA_HTTP_KEY  the runtime HTTP key of this Nakama
//   STATE_DIRECTORY  where the copies are kept. systemd sets it (StateDirectory=)
//   PLAY_DIR         where the games' releases are, /srv/play when left out
//   NAKAMA_URL       leave it out. Anything but http://127.0.0.1:7350 is refused
//
// A setting it does not accept ends it with exit code 2, which the unit does not restart.
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync, closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { liveGames } from './registry.mjs';

/** @typedef {{ id: string, lease: string, game: string, sim: string, record: unknown }} Row */
/** @typedef {{ outcome: 'passed' | 'not_confirmed' | 'no_file' | 'retry', winnerSeat: 0 | 1 | null, ticks: number, reason: string }} Outcome */

/** The key goes there on every call, so no setting may point it anywhere else. */
export const NAKAMA = 'http://127.0.0.1:7350';

/** Rows per claim. */
export const LIMIT = 5;

/**
 * A claimed row is given out again after 2 minutes. So a claim, 5 checks that all run into their limit
 * and the report on the last one must fit in that time together.
 */
export const TIMES = { pollMs: 3000, sweepMs: 60_000, callMs: 5000, startMs: 10_000, checkMs: 20_000, doneTries: 3, doneWaitMs: 1000 };

/** The child's heap. Under MemoryMax in the unit, so that a check that wants more ends by itself. */
export const HEAP_MB = 512;

/** A copy stays this long after its version was last in a release. A row waits 14 days at most. */
export const KEEP_MS = 60 * 24 * 60 * 60_000;

/** The version is a file name here, and the player's page has sent it. */
const SIM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const CHILD = fileURLToPath(new URL('./check-worker-child.mjs', import.meta.url));

/**
 * The settings, or every reason to refuse them. A reason never repeats a value.
 * @param {Record<string, string | undefined>} env
 */
export function readSettings(env, canConfine = process.allowedNodeEnvironmentFlags.has('--permission')) {
  const problems = [];
  if (!canConfine) problems.push('this needs Node 22.13 or newer');
  if ((env.NAKAMA_URL ?? NAKAMA) !== NAKAMA) problems.push(`NAKAMA_URL must be ${NAKAMA}, or left out`);

  const httpKey = env.NAKAMA_HTTP_KEY ?? '';
  if (!/^[A-Za-z0-9_-]+$/.test(httpKey)) problems.push('NAKAMA_HTTP_KEY is missing, or has other characters than letters, digits, _ and -');

  const playDir = env.PLAY_DIR ?? '/srv/play';
  if (!isAbsolute(playDir)) problems.push('PLAY_DIR must be a full path, or left out');

  const stateDir = env.STATE_DIRECTORY ?? '';
  try {
    if (!isAbsolute(stateDir)) throw new Error('not a full path');
    accessSync(stateDir, constants.W_OK);
  } catch {
    problems.push('STATE_DIRECTORY must be the full path of a folder this process can write to');
  }
  return { problems, httpKey, playDir, stateDir };
}

/** What another side sent, fit for a log line. @param {unknown} text */
const tidy = (text) => String(text).replace(/[^\w.-]+/g, '?').slice(0, 80);

/** @param {string} dir */
function list(dir) {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/**
 * The worker's own copies of the check files, <stateDir>/<slug>/<sim version>.js.
 * @param {{ playDir: string, stateDir: string, slugs: Map<string, string>, say: (line: string) => void }} options
 */
export function createCopies({ playDir, stateDir, slugs, say }) {
  /** What each copy was made from, so that a file that stays the same is read once. @type {Map<string, string>} */
  const madeFrom = new Map();
  let trouble = '';

  /** Whole or not at all: under its name a copy only ever appears finished. @param {string} source @param {string} target */
  function copy(source, target) {
    const { size, mtimeMs } = statSync(source);
    const from = `${source} ${size} ${mtimeMs}`;
    if (madeFrom.get(target) !== from || !existsSync(target)) {
      const text = readFileSync(source);
      if (!existsSync(target) || !readFileSync(target).equals(text)) {
        mkdirSync(dirname(target), { recursive: true });
        const part = `${target}.part`;
        const file = openSync(part, 'w');
        try {
          writeFileSync(file, text);
          fsyncSync(file);
        } finally {
          closeSync(file);
        }
        renameSync(part, target);
      }
      madeFrom.set(target, from);
    }
    const now = new Date();
    if (now.getTime() - statSync(target).mtimeMs > 24 * 60 * 60_000) utimesSync(target, now, now);
  }

  return {
    sweep() {
      let problem = '';
      for (const slug of slugs.values()) {
        const releases = join(playDir, slug, 'releases');
        /** @type {Map<string, string>} */
        const newest = new Map();
        // A release is named after its time. The last one wins: a check file can be mended while the
        // sim, and with it the version, stays the same.
        for (const release of list(releases)) {
          for (const name of list(join(releases, release, 'check'))) {
            if (name.endsWith('.js') && SIM.test(name.slice(0, -3))) newest.set(name, join(releases, release, 'check', name));
          }
        }
        const own = join(stateDir, slug);
        for (const [name, source] of newest) {
          try {
            copy(source, join(own, name));
          } catch (error) {
            problem ||= `${slug}/${name}: ${tidy(/** @type {any} */ (error)?.code)}`;
          }
        }
        for (const name of list(own)) {
          const file = join(own, name);
          if (Date.now() - statSync(file).mtimeMs <= KEEP_MS) continue;
          rmSync(file, { force: true });
          madeFrom.delete(file);
        }
      }
      if (problem && problem !== trouble) say(`a check file was not copied: ${problem}`);
      trouble = problem;
    },
    /** The copy for a game and version, or null. @param {string} game @param {string} sim */
    find(game, sim) {
      const slug = slugs.get(game);
      if (!slug || !SIM.test(sim)) return null;
      const file = join(stateDir, slug, `${sim}.js`);
      return existsSync(file) ? file : null;
    },
  };
}

class CallError extends Error {
  /** @param {string} code @param {boolean} again whether the same call may go through later */
  constructor(code, again) {
    super(code);
    this.again = again;
  }
}

/** Registry id to the folder under /srv/play: `sproto` is in `sproto-duel`. */
export const slugsById = () => new Map(liveGames().map((/** @type {any} */ game) => [game.id, game.slug]));

/** An outcome that says nothing about the match. @param {'not_confirmed' | 'no_file' | 'retry'} outcome @param {string} reason @returns {Outcome} */
const without = (outcome, reason) => ({ outcome, winnerSeat: null, ticks: 0, reason });

/**
 * @param {{
 *   httpKey: string, playDir: string, stateDir: string, slugs?: Map<string, string>, times?: typeof TIMES,
 *   heapMb?: number, childFile?: string, fetchImpl?: typeof fetch, say?: (line: string) => void,
 * }} options
 */
export function createWorker({
  httpKey, playDir, stateDir, slugs = slugsById(), times = TIMES, heapMb = HEAP_MB, childFile = CHILD, fetchImpl = fetch, say = (line) => console.log(`[check-worker] ${line}`),
}) {
  const name = `check-${process.pid}-${randomBytes(3).toString('hex')}`;
  // The child may read this folder, and node compares real paths.
  const copiesDir = realpathSync(stateDir);
  const copies = createCopies({ playDir, stateDir: copiesDir, slugs, say });
  let sweptAt = -Infinity;
  let stopping = false;
  let wake = () => {};
  let trouble = '';
  /** Versions already reported as missing or broken, so that a waiting row is no line every time. @type {Set<string>} */
  const known = new Set();

  /** @param {number} ms */
  const pause = (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
    });

  /** Said once, not every 3 s for as long as it lasts. @param {string} what */
  function troubled(what) {
    if (what !== trouble) say(what);
    trouble = what;
    return false;
  }

  /**
   * One RPC with the HTTP key. `unwrap` makes the body and the answer plain JSON. The key is part of the
   * address, so no line here may ever show one.
   * @param {string} rpc @param {object} body
   */
  async function call(rpc, body) {
    let status;
    let text;
    try {
      const response = await fetchImpl(`${NAKAMA}/v2/rpc/${rpc}?http_key=${httpKey}&unwrap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(times.callMs),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      const { name: kind, cause } = /** @type {any} */ (error);
      throw new CallError(kind === 'TimeoutError' ? 'timeout' : /^[A-Z_]+$/.test(cause?.code) ? cause.code : 'network error', true);
    }
    if (status !== 200) throw new CallError(`HTTP ${status}`, status >= 500);
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      // Falls through: not an object.
    }
    if (!answer || typeof answer !== 'object') throw new CallError('an answer that is not JSON', true);
    if (answer.error) throw new CallError(`refused: ${/^[a-z_]{1,40}$/.test(answer.error) ? answer.error : 'unknown'}`, false);
    return answer;
  }

  /** @returns {Promise<Row[]>} */
  async function claim() {
    const { rows } = await call('check.claim', { worker: name, limit: LIMIT });
    // Without an id and a lease there is nothing to report on. The row is given out again by itself.
    if (!Array.isArray(rows) || !rows.every((row) => typeof row?.id === 'string' && typeof row.lease === 'string')) throw new CallError('an answer without rows', true);
    return rows;
  }

  /** The process for the next rows. It waits idle until there are some. @type {import('node:child_process').ChildProcess | null} */
  let child = null;

  function endChild() {
    child?.kill('SIGKILL');
    child = null;
  }

  /** @returns {Promise<boolean>} */
  function startChild() {
    return new Promise((resolve) => {
      // `env` and `execArgv` are given in full, or the child would inherit the worker's. Without
      // --permission it could read the worker's environment, and the key in it, from /proc.
      const proc = fork(childFile, [], {
        env: {},
        execArgv: ['--permission', `--allow-fs-read=${childFile}`, `--allow-fs-read=${copiesDir}/`, `--max-old-space-size=${heapMb}`],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      const timer = setTimeout(() => proc.kill('SIGKILL'), times.startMs);
      proc.once('message', () => {
        clearTimeout(timer);
        child = proc;
        resolve(true);
      });
      const ended = () => {
        clearTimeout(timer);
        if (child === proc) child = null;
        resolve(false);
      };
      proc.once('exit', ended);
      proc.on('error', ended);
    });
  }

  let count = 0;
  /** What the child answered, or what became of it. @param {string} file @param {unknown} record @returns {Promise<any>} */
  function runCheck(file, record) {
    const proc = /** @type {import('node:child_process').ChildProcess} */ (child);
    const n = (count += 1);
    return new Promise((resolve) => {
      /** @param {any} answer */
      const finish = (answer) => {
        clearTimeout(timer);
        proc.off('message', onMessage);
        proc.off('exit', onExit);
        resolve(answer);
      };
      /** @param {any} answer */
      const onMessage = (answer) => {
        if (answer?.n === n) finish(answer);
      };
      // V8 aborts when the heap is full, and the kernel kills when the unit's memory is.
      /** @param {number | null} _code @param {string | null} signal */
      const onExit = (_code, signal) => finish({ fault: signal === 'SIGABRT' || signal === 'SIGKILL' ? 'memory' : 'crash' });
      const timer = setTimeout(() => {
        finish({ fault: 'time' });
        endChild();
      }, times.checkMs);
      proc.on('message', onMessage);
      proc.on('exit', onExit);
      // A row that cannot be sent has lost its process, and onExit hears of that.
      proc.send({ n, file: pathToFileURL(file).href, record }, () => {});
    });
  }

  /** What to report for a row. Null: no process starts, which is not the row's fault. @param {Row} row @returns {Promise<Outcome | null>} */
  async function judge({ game, sim, record }) {
    // No file can ever have such a name, so there is nothing to wait for.
    if (typeof sim !== 'string' || !SIM.test(sim)) return without('not_confirmed', 'version');
    const file = copies.find(game, sim);
    if (!file) return without('no_file', 'no_file');
    if (!child && !(await startChild())) return null;
    const { result, fault } = await runCheck(file, record);
    // A file that does not load is the same as none: a later release can bring one that does.
    if (fault === 'bad_file') return without('no_file', fault);
    if (fault) return without('retry', fault);
    const { passed, winnerSeat = null, ticks } = result;
    if (typeof passed !== 'boolean' || ![0, 1, null].includes(winnerSeat) || !Number.isSafeInteger(ticks) || ticks < 0) return without('retry', 'bad_answer');
    const reason = String(result.reason ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40).replace(/^_|_$/g, '');
    return { outcome: passed ? 'passed' : 'not_confirmed', winnerSeat, ticks, reason: reason || (passed ? 'ok' : 'unknown') };
  }

  /**
   * Tried a few times. If the server never hears of a result, it gives the row out again later.
   * @param {Row} row @param {Outcome} outcome @returns {Promise<boolean>} whether the server took it
   */
  async function done({ id, lease }, outcome) {
    for (let left = times.doneTries; ; left -= 1) {
      try {
        await call('check.done', { id, lease, ...outcome });
        return true;
      } catch (error) {
        const { message, again } = /** @type {CallError} */ (error);
        if (!again || left <= 1) {
          say(`row ${tidy(id)}: the server did not take the result (${message})`);
          return false;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, times.doneWaitMs));
    }
  }

  function sweep() {
    sweptAt = Date.now();
    copies.sweep();
  }

  /** @param {Row} row @param {Outcome} outcome @param {number} ms */
  function log({ id, game, sim }, { outcome, reason, ticks }, ms) {
    const what = `${tidy(game)} ${tidy(sim)}`;
    if (outcome !== 'no_file') {
      say(`row ${tidy(id)}, ${what}: ${outcome} (${reason}), ${ticks} ticks, ${ms} ms`);
      return;
    }
    const line = reason === 'bad_file' ? `the check file for ${what} does not load; its rows wait` : `no check file for ${what} yet; its rows wait`;
    if (known.has(line)) return;
    if (known.size >= 1000) known.clear();
    known.add(line);
    say(line);
  }

  /** One round: at most 5 rows. True: some are settled, and there may be more. */
  async function tick() {
    if (Date.now() - sweptAt >= times.sweepMs) sweep();
    // Before the claim: a row that nothing can check would only lose one of its tries.
    if (!child && !(await startChild())) return troubled('the process for the check files does not start');
    if (stopping) return false;
    let rows;
    try {
      rows = await claim();
    } catch (error) {
      return troubled(`no rows from Nakama: ${/** @type {Error} */ (error).message}`);
    }
    if (trouble) say('it works again');
    trouble = '';
    if (rows.length === 0) return false;
    if (rows.some(({ game, sim }) => !copies.find(game, sim))) sweep();

    let settled = false;
    const reports = [];
    for (const row of rows) {
      const at = Date.now();
      const outcome = await judge(row);
      if (!outcome) {
        // Nothing is reported for this row and the ones after it: the server gives them out again.
        troubled('the process for the check files does not start');
        break;
      }
      log(row, outcome, Date.now() - at);
      // Not waited for: the next row's lease runs meanwhile.
      reports.push(done(row, outcome).then((taken) => {
        if (taken && (outcome.outcome === 'passed' || outcome.outcome === 'not_confirmed')) settled = true;
      }));
    }
    await Promise.all(reports);
    // One process per batch, so that nothing a check leaves behind lasts longer.
    endChild();
    return settled;
  }

  return {
    name,
    tick,
    /** Rounds until stop(). The rows in hand are finished first. */
    async run() {
      while (!stopping) {
        let more = false;
        try {
          more = await tick();
        } catch (error) {
          say(`round failed: ${/** @type {any} */ (error)?.name}`);
        }
        if (!stopping && !more) await pause(times.pollMs);
      }
      endChild();
    },
    stop() {
      stopping = true;
      wake();
    },
    /** For an exit that waits for nothing. */
    endChild,
  };
}

async function main() {
  const { problems, ...settings } = readSettings(process.env);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[check-worker] ${problem}`);
    process.exit(2);
  }
  // Node prints an error nobody caught with its whole text, which may quote an address with the key.
  process.on('unhandledRejection', (error) => console.error(`[check-worker] an error nobody handled: ${/** @type {any} */ (error)?.name}`));
  process.on('uncaughtException', (error) => {
    console.error(`[check-worker] stopped by an error: ${error?.name}`);
    process.exit(1);
  });
  const worker = createWorker(settings);
  process.on('exit', () => worker.endChild());
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => worker.stop());
  console.log(`[check-worker] started as ${worker.name}`);
  await worker.run();
  console.log('[check-worker] stopped');
  process.exit(0);
}

// realpath: node resolves a symlinked checkout for import.meta.url, but not for argv.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
