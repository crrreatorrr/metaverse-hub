// HUB-029: the load and acceptance scripts in scripts/load used to fall back to
// http://127.0.0.1:7350, which on a dev machine is the developer's own Nakama. They now refuse to
// start until the target is named with --url or NAKAMA_URL. A host that is not this computer also
// needs --test-server with exactly that host: bots leave accounts behind, so the live server is no target.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CI_TARGET, nakamaTarget, TargetError } from '../../../scripts/load/target';

const refused = (fn: () => unknown, pattern: RegExp) =>
  assert.throws(fn, (error: unknown) => error instanceof TargetError && pattern.test(error.message));

// No target named: refused, and the message says how to name one.
refused(() => nakamaTarget([], {}), /--url.*NAKAMA_URL/);
refused(() => nakamaTarget(['--bots', '5'], { NAKAMA_URL: '  ' }), /--url.*NAKAMA_URL/);
// A --url without a value is refused, not read as "no flag".
refused(() => nakamaTarget(['--url'], { NAKAMA_URL: 'http://127.0.0.1:17350' }), /--url needs a value/);
refused(() => nakamaTarget(['--url', '--bots', '5'], {}), /--url needs a value/);
// Not a URL, or not http(s).
refused(() => nakamaTarget(['--url', 'localhost:7350'], {}), /http/);
refused(() => nakamaTarget([], { NAKAMA_URL: 'ws://127.0.0.1:7350' }), /http/);

// Named targets are used as given, without a trailing slash. --url wins over NAKAMA_URL.
assert.equal(nakamaTarget(['--url', 'http://127.0.0.1:17350/'], {}), 'http://127.0.0.1:17350');
assert.equal(nakamaTarget(['--url', 'http://127.0.0.1:1'], { NAKAMA_URL: 'http://127.0.0.1:2' }), 'http://127.0.0.1:1');
// Naming the dev stack on purpose still works: the refusal is about a silent default.
assert.equal(nakamaTarget([], { NAKAMA_URL: 'http://127.0.0.1:7350' }), 'http://127.0.0.1:7350');

// This computer needs no --test-server, in each of its spellings.
for (const url of ['http://127.0.0.1:7350', 'http://127.0.0.2:7350', 'http://localhost:7350', 'http://LOCALHOST', 'http://[::1]:7350']) {
  assert.equal(nakamaTarget(['--url', url], {}), url);
}

// Any other address is refused until --test-server names it, whether it comes from --url or NAKAMA_URL,
// and also when it only looks like this computer.
const LIVE = /leave accounts behind and must never see the live server/;
for (const url of [
  'https://staging.example.test',
  'http://192.168.1.20:7350',
  'http://0.0.0.0:7350',
  'http://127.0.0.1.example.test:7350',
  'http://localhost.example.test',
  'http://127.0.0.1:7350@example.test/',
  'http://example.test\\@127.0.0.1:7350',
]) {
  refused(() => nakamaTarget(['--url', url], {}), LIVE);
  refused(() => nakamaTarget([], { NAKAMA_URL: url }), LIVE);
  refused(() => nakamaTarget(['--url', url], { GITHUB_ACTIONS: 'true' }), LIVE);
  refused(() => nakamaTarget(['--url', url, '--test-server', '127.0.0.1'], {}), LIVE);
}
// Exactly that host, with or without the port; the case does not matter.
const TEST_URL = 'https://load.example.test:8443';
for (const host of ['load.example.test', 'load.example.test:8443', 'LOAD.Example.test']) {
  assert.equal(nakamaTarget(['--url', TEST_URL, '--test-server', host], {}), TEST_URL);
  assert.equal(nakamaTarget(['--test-server', host], { NAKAMA_URL: `${TEST_URL}/` }), TEST_URL);
}
assert.equal(nakamaTarget(['--url', 'http://203.0.113.7:7350', '--test-server', '203.0.113.7'], {}), 'http://203.0.113.7:7350');
for (const host of ['example.test', 'test', 'xload.example.test', 'load.example.test:9', 'load.example.test.', 'https://load.example.test', '*.example.test']) {
  refused(() => nakamaTarget(['--url', TEST_URL, '--test-server', host], {}), LIVE);
}
refused(() => nakamaTarget(['--url', TEST_URL, '--test-server'], {}), /--test-server needs a value/);
refused(() => nakamaTarget(['--test-server', '--url', TEST_URL], {}), /--test-server needs a value/);
// The flag alone names no address, and an address that goes elsewhere than the flag says is refused.
refused(() => nakamaTarget(['--test-server', 'load.example.test'], {}), /--url.*NAKAMA_URL/);
refused(() => nakamaTarget(['--url', 'http://127.0.0.1:7350', '--test-server', 'load.example.test'], {}), LIVE);

// On a GitHub Actions runner the loopback Nakama is the job's own throwaway compose stack, which
// ci.yml starts before it runs coop-bots.ts and coop-acceptance.ts without NAKAMA_URL.
assert.equal(nakamaTarget([], { GITHUB_ACTIONS: 'true' }), CI_TARGET);
assert.equal(CI_TARGET, 'http://127.0.0.1:7350');
refused(() => nakamaTarget([], { CI: 'true' }), /--url.*NAKAMA_URL/);

// Each script exits before any request when no target is named. The guard runs at import, ahead
// of server/test/dup/harness.ts, which reads NAKAMA_URL when it loads. fetch and WebSocket are
// stubbed to throw, so a script that got past the guard would fail loudly here, not reach a server.
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const tsxCli = join(dirname(createRequire(import.meta.url).resolve('tsx/package.json')), 'dist/cli.mjs');
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
function run(script: string, args: string[]): { status: number; stderr: string } {
  try {
    execFileSync(process.execPath, ['--import', join(here, 'no-network.mjs'), tsxCli, join(root, 'scripts/load', script), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
    return { status: 0, stderr: '' };
  } catch (error) {
    const failed = error as { status?: number; stderr?: string };
    return { status: failed.status ?? -1, stderr: failed.stderr ?? '' };
  }
}
for (const script of ['plaza-bots.ts', 'coop-bots.ts', 'coop-acceptance.ts', 'mixed.ts', 'open-world-bots.ts']) {
  const silent = run(script, []);
  assert.equal(silent.status, 2, `${script} refuses to start without a target (stderr: ${silent.stderr.trim()})`);
  assert.match(silent.stderr, /--url.*NAKAMA_URL/, `${script} says how to name the target`);
  assert.doesNotMatch(silent.stderr, /network blocked/, `${script} made no request`);

  const elsewhere = run(script, ['--url', 'https://play.example.test']);
  assert.equal(elsewhere.status, 2, `${script} refuses another host without --test-server (stderr: ${elsewhere.stderr.trim()})`);
  assert.match(elsewhere.stderr, LIVE, `${script} says why`);
  assert.doesNotMatch(elsewhere.stderr, /network blocked/, `${script} made no request`);
}
// Past the target rule, a misspelled option still stops the mixed test: it would run with a default.
const misspelled = run('mixed.ts', ['--url', 'http://127.0.0.1:1', '--plazza', '5']);
assert.equal(misspelled.status, 2);
assert.match(misspelled.stderr, /Unknown option --plazza/);
assert.doesNotMatch(misspelled.stderr, /network blocked/);
// A test server has its own key; the stock one would only fail for every bot.
const keyless = run('mixed.ts', ['--url', 'https://load.example.test', '--test-server', 'load.example.test']);
assert.equal(keyless.status, 2);
assert.match(keyless.stderr, /NAKAMA_SERVER_KEY is not set/);
assert.doesNotMatch(keyless.stderr, /network blocked/);
console.log('load target ok');
