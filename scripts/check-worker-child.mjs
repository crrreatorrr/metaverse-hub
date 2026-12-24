// The process in which check-worker.mjs runs the check files. It gets one row at a time, as a line on
// stdin, and answers on descriptor 3 with one short line: what check(record) returned. It has no
// environment, reads no file but this one and the check files, and starts no process: check-worker.mjs
// sets that when it starts it. A check that hangs or crashes ends this process and not the worker.
import { ChildProcess } from 'node:child_process';
import { writeSync } from 'node:fs';

// Before the first check file is loaded: the worker runs under the same account, so a signal would reach it.
const handles = Object.getPrototypeOf(/** @type {any} */ (new ChildProcess())._handle);
for (const [from, name] of [[process, 'kill'], [process, '_kill'], [process, '_debugProcess'], [handles, 'kill']]) {
  Object.defineProperty(from, name, { value: undefined, writable: false, configurable: false });
}

// A signal for the whole group, such as Ctrl+C, is the worker's to handle: it finishes its rows first.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {});
// The worker is gone.
process.stdin.on('end', () => process.exit(0));

/** @param {object} answer */
const say = (answer) => writeSync(3, `${JSON.stringify(answer)}\n`);

/** @param {{ n: number, file: string, record: unknown }} question */
async function run({ n, file, record }) {
  let check;
  try {
    const found = await import(file);
    check = found.check ?? found.default?.check;
  } catch {
    // Falls through: a file that does not load has no check.
  }
  if (typeof check !== 'function') return say({ n, fault: 'bad_file' });
  try {
    const { passed, winnerSeat, ticks, reason } = (await check(record)) ?? {};
    // Cut here: the worker takes no long line.
    return say({ n, result: { passed, winnerSeat, ticks, reason: String(reason ?? '').slice(0, 200) } });
  } catch {
    return say({ n, fault: 'threw' });
  }
}

let line = '';
process.stdin.setEncoding('utf8').on('data', (chunk) => {
  line += chunk;
  if (!line.endsWith('\n')) return;
  const question = JSON.parse(line);
  line = '';
  void run(question);
});

say({ n: 0 });
