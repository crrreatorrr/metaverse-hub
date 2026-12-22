// The dev server's worker control (apps/hub/feedback-worker-dev.ts): status from the worker's
// lock file, one worker at most, stop by signal, and POSTs only from the panel itself.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tail, trustedPost, workerControl } from '../feedback-worker-dev';

const logDir = mkdtempSync(join(tmpdir(), 'fwd-'));
const live = new Set<number>();
const started: string[] = [];
const signals: [number, string][] = [];
const control = workerControl({
  repoRoot: '/repo',
  logDir,
  hubUrl: 'http://127.0.0.1:7350',
  isAlive: (pid) => live.has(pid),
  sleep: async () => {},
  startProcess: (logFile) => {
    started.push(logFile);
    // The worker takes its lock and writes its first line.
    live.add(4242);
    writeFileSync(join(logDir, 'worker.pid'), '4242');
    writeFileSync(logFile, 'line 1\nfeedback worker test on http://127.0.0.1:7350\n');
  },
  signal: (pid, sig) => {
    signals.push([pid, sig]);
    live.delete(pid);
  },
});

// Nothing running: stopped, and stop is a no-op.
assert.deepEqual(control.status(), { available: true, running: false, pid: null, log: '' });
assert.equal((await control.stop()).running, false);
assert.equal(signals.length, 0);

// A stale lock (dead pid) reads as stopped.
writeFileSync(join(logDir, 'worker.pid'), '999');
assert.equal(control.status().running, false);

// Start: one process, then running with its pid and log.
const up = await control.start();
assert.equal(started.length, 1);
assert.equal(started[0], join(logDir, 'worker.log'));
assert.deepEqual([up.running, up.pid], [true, 4242]);
assert.match(up.log, /feedback worker test/);

// Start again while running (or a worker started in a terminal holds the lock): no second one.
await control.start();
assert.equal(started.length, 1);

// Stop: SIGTERM to the worker, which then exits.
const down = await control.stop();
assert.deepEqual(signals, [[4242, 'SIGTERM']]);
assert.equal(down.running, false);

// The log tail keeps the last lines only.
const big = join(logDir, 'big.log');
writeFileSync(big, Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n') + '\n');
const lines = tail(big, 5).split('\n');
assert.deepEqual(lines.slice(-2), ['line 98', 'line 99']);
assert.ok(lines.length <= 6);
assert.equal(tail(join(logDir, 'missing.log')), '');

// POSTs: the custom header, and our own origin when the browser sends one.
const req = (method: string, headers: Record<string, string>) => ({ method, headers: { host: '127.0.0.1:5173', ...headers } });
assert.equal(trustedPost(req('POST', { 'x-feedback-worker': '1', origin: 'http://127.0.0.1:5173' })), true);
assert.equal(trustedPost(req('POST', { 'x-feedback-worker': '1' })), true);
assert.equal(trustedPost(req('POST', { origin: 'http://127.0.0.1:5173' })), false);
assert.equal(trustedPost(req('POST', { 'x-feedback-worker': '1', origin: 'https://evil.example' })), false);
assert.equal(trustedPost(req('GET', { 'x-feedback-worker': '1' })), false);

console.log('feedback worker dev ok');

// The feedback admin panel's helpers (HUB-30, 62, 67).
{
  const { EXPORT_PAGE, fetchAllNotes, newestOnly, readSession, writeSession } = await import('../src/admin/notes');

  // HUB-30: blocked storage throws on access, and must not stop the panel from starting.
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('blocked'); } });
  assert.equal(readSession('t'), '');
  assert.doesNotThrow(() => writeSession('t', 'x'));
  if (saved) Object.defineProperty(globalThis, 'sessionStorage', saved);
  else Reflect.deleteProperty(globalThis, 'sessionStorage');
  assert.doesNotMatch(readFileSync(new URL('../src/admin/main.ts', import.meta.url), 'utf8'), /sessionStorage\./);

  // HUB-62: only the newest request paints.
  const start = newestOnly();
  const slow = start();
  assert.equal(slow(), true);
  const fast = start();
  assert.deepEqual([slow(), fast()], [false, true]);

  // HUB-67: the export reads every page, and a note that arrives meanwhile is not listed twice.
  const all = Array.from({ length: 1201 }, (_, i) => ({ id: `n${i}` }));
  const offsets: number[] = [];
  const notes = await fetchAllNotes(async (limit, offset) => {
    offsets.push(offset);
    if (offsets.length === 2) all.unshift({ id: 'new' });
    return { items: all.slice(offset, offset + limit), total: all.length };
  });
  assert.deepEqual(offsets, [0, EXPORT_PAGE, 2 * EXPORT_PAGE]);
  assert.equal(notes.length, 1201);
  assert.equal(new Set(notes.map((note) => note.id)).size, 1201);
  assert.deepEqual(await fetchAllNotes(async () => ({ items: [], total: 0 })), []);
  await assert.rejects(fetchAllNotes(async () => { throw new Error('offline'); }), /offline/);
}
console.log('feedback admin helpers ok');
