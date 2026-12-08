// HUB-029: the load and acceptance scripts in scripts/load used to fall back to
// http://127.0.0.1:7350, which on a dev machine is the developer's own Nakama. They now refuse to
// start until the target is named with --url or NAKAMA_URL.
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
assert.equal(nakamaTarget([], { NAKAMA_URL: 'https://staging.example.test' }), 'https://staging.example.test');
assert.equal(nakamaTarget(['--url', 'http://a.test:1'], { NAKAMA_URL: 'http://b.test:2' }), 'http://a.test:1');
// Naming the dev stack on purpose still works: the refusal is about a silent default.
assert.equal(nakamaTarget([], { NAKAMA_URL: 'http://127.0.0.1:7350' }), 'http://127.0.0.1:7350');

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
for (const script of ['plaza-bots.ts', 'coop-bots.ts', 'coop-acceptance.ts']) {
  let status = 0;
  let stderr = '';
  try {
    execFileSync(process.execPath, ['--import', join(here, 'no-network.mjs'), tsxCli, join(root, 'scripts/load', script)], {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
  } catch (error) {
    const failed = error as { status?: number; stderr?: string };
    status = failed.status ?? -1;
    stderr = failed.stderr ?? '';
  }
  assert.equal(status, 2, `${script} refuses to start without a target (stderr: ${stderr.trim()})`);
  assert.match(stderr, /--url.*NAKAMA_URL/, `${script} says how to name the target`);
  assert.doesNotMatch(stderr, /network blocked/, `${script} made no request`);
}
console.log('load target ok');
