// What keeps unreleased SDK source and the mock hub away from players: the guard on every script that
// writes a copy of the SDK, and check-prod-bundle.mjs on a game's build.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { releaseProblem, writeIife, writeMockIife } from './build-sdk-iife.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'sdk-release-test-'));
const script = (name, ...args) => spawnSync(process.execPath, [join(root, 'scripts', name), ...args], { encoding: 'utf8' });

try {
  const released = { version: '1.2.0', sources: 'aaaa' };
  assert.equal(releaseProblem(released, released), null);
  assert.match(releaseProblem({ version: '1.3.0-dev', sources: 'bbbb' }, released), /1\.3\.0-dev is not released yet\. The last release is 1\.2\.0/);
  assert.match(releaseProblem({ version: '1.3.0-dev', sources: 'bbbb' }, { version: '1.3.0-dev', sources: 'bbbb' }), /not released yet/);
  assert.match(releaseProblem({ version: '1.3.0', sources: 'bbbb' }, released), /RELEASED\.json says 1\.2\.0/);
  assert.match(releaseProblem({ version: '1.2.0', sources: 'bbbb' }, released), /has changed since SDK 1\.2\.0/);

  // Between releases the source is newer than the last release, and no script copies it.
  const pin = JSON.parse(readFileSync(join(root, 'packages/hub-sdk/SOURCE.pin.json'), 'utf8'));
  if (releaseProblem()) {
    const vendored = join(tmp, 'game/vendor/hub-sdk/dist');
    mkdirSync(vendored, { recursive: true });
    writeFileSync(join(vendored, 'index.js'), 'the copy the game has');
    const { status, stderr } = script('vendor-sdk.mjs', join(tmp, 'game'));
    assert.equal(status, 1);
    assert.ok(stderr.includes(releaseProblem()) && stderr.includes('Nothing was copied'), stderr);
    assert.deepEqual(readdirSync(join(tmp, 'game/vendor/hub-sdk')), ['dist']);
    assert.equal(readFileSync(join(vendored, 'index.js'), 'utf8'), 'the copy the game has');
    assert.match(pin.version, /-/, 'unreleased source has a pre-release version');

    // The other ways to a copy: one file, and a tarball.
    const copy = join(tmp, 'copy/hub.js');
    for (const [name, ...args] of [['build-sdk-iife.mjs', '--out', copy], ['build-touch-iife.mjs', '--out', copy], ['build-sdk-iife.mjs', '--pack']]) {
      const refused = script(name, ...args);
      assert.equal(refused.status, 1, `${name} ${args[0]}`);
      assert.ok(refused.stderr.includes(releaseProblem()) && refused.stderr.includes('--unreleased'), refused.stderr);
      assert.equal(existsSync(copy), false);
      if (args[0] === '--pack') continue;
      const asked = script(name, ...args, '--unreleased');
      assert.equal(asked.status, 0, asked.stderr);
      rmSync(copy);
    }
    assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['pack:sdk'], 'node scripts/build-sdk-iife.mjs --pack');
  }

  // --- A game's published folder never has the mock hub, whatever the game loads and however it is built. ---
  const sdk = join(root, 'packages/hub-sdk/src');
  const bundle = (name, code, options) => {
    const outdir = join(tmp, name);
    buildSync({ stdin: { contents: code, resolveDir: sdk, loader: 'ts' }, outfile: join(outdir, 'assets/game.js'), bundle: true, format: 'esm', platform: 'browser', ...options });
    return outdir;
  };
  const plays = "import { createHubSdk } from './index'; createHubSdk().init('nobu');";
  const mocks = "import { createHubSdk } from './index'; import { createMockHub } from './entry/mock'; createHubSdk(createMockHub().page('nobu').env);";
  for (const minify of [true, false]) {
    const clean = script('check-prod-bundle.mjs', bundle(`plays-${minify}`, plays, { minify }));
    assert.equal(clean.status, 0, clean.stderr);
    const dirty = script('check-prod-bundle.mjs', bundle(`mocks-${minify}`, mocks, { minify }));
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /The mock hub is in .*game\.js/);
  }
  // A wrong folder is no pass.
  mkdirSync(join(tmp, 'empty'));
  assert.equal(script('check-prod-bundle.mjs', join(tmp, 'empty')).status, 1);
  // A mock that a build loads later is in a file of its own.
  const later = join(tmp, 'later');
  buildSync({ stdin: { contents: "if (location.hash === '#mock') void import('./entry/mock').then((m) => m.createMockHub());", resolveDir: sdk }, outdir: later, bundle: true, splitting: true, minify: true, format: 'esm' });
  assert.equal(script('check-prod-bundle.mjs', later).status, 1);
  // The classic scripts of Arcade and Coop Battle.
  writeIife(join(tmp, 'classic/hub-sdk.iife.js'));
  assert.equal(script('check-prod-bundle.mjs', join(tmp, 'classic')).status, 0);
  writeMockIife(join(tmp, 'classic/hub-mock.iife.js'));
  assert.equal(script('check-prod-bundle.mjs', join(tmp, 'classic')).status, 1);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('sdk release guard and mock check ok');
