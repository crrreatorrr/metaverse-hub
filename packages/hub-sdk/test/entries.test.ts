// 0.9.0 sub-paths: together they cover every root export, and neither core nor realtime pulls in
// the mock realtime server. The touch sub-path is the exception: it is optional, so nothing else has it.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import * as root from '../src/index';
import * as core from '../src/entry/core';
import * as realtime from '../src/entry/realtime';
import * as mock from '../src/entry/mock';
import * as feedback from '../src/entry/feedback';
import * as progress from '../src/entry/progress';
import * as inventory from '../src/entry/inventory';
import * as social from '../src/entry/social';
import * as pbShop from '../src/entry/pb-shop';

const union = new Set([core, realtime, mock, feedback, progress, inventory, social].flatMap((m) => Object.keys(m)));
assert.deepEqual(Object.keys(root).filter((k) => !union.has(k)), [], 'every root export is on a sub-path');
for (const [name, m] of [['core', core], ['realtime', realtime]] as const) {
  assert.equal('createMockRealtimeServer' in m, false, `${name} has no mock server`);
}
for (const m of [root, core, realtime, progress, inventory, social]) assert.equal('createMockHub' in m, false, 'the mock hub is only on /mock');
assert.equal(typeof mock.createMockHub, 'function');
assert.equal(typeof mock.mockArrival, 'function');
assert.equal(typeof mock.seedSocial, 'function');
assert.equal(typeof inventory.reportGoal, 'function');
assert.equal(typeof core.createHubSdk, 'function');
assert.equal(typeof progress.createProgressStore, 'function');
assert.equal(typeof pbShop.pbShopRow, 'function');

// Touch: loading it with no DOM adds no global and starts no timer, and every helper still answers.
{
  assert.equal(typeof globalThis.document, 'undefined');
  const globals = Object.getOwnPropertyNames(globalThis);
  const realTimeout = globalThis.setTimeout;
  let timers = 0;
  globalThis.setTimeout = ((...args: Parameters<typeof realTimeout>) => {
    timers += 1;
    return realTimeout(...args);
  }) as typeof realTimeout;
  const touch = await import('../src/entry/touch');
  globalThis.setTimeout = realTimeout;
  assert.equal(timers, 0);
  assert.deepEqual(Object.getOwnPropertyNames(globalThis), globals);

  for (const [name, m] of [['root', root], ['core', core], ['realtime', realtime]] as const) {
    assert.deepEqual(Object.keys(touch).filter((k) => k in m), [], `${name} exports nothing from touch`);
  }

  assert.equal(touch.isTouchFirst(), false);
  assert.equal(touch.graphicsHint(), null);
  touch.onInputKind(() => undefined)();
  touch.onSafeAreaChange(() => undefined)();
  assert.deepEqual(touch.safeAreaInsets(), { top: 0, right: 0, bottom: 0, left: 0 });
  const prompt = touch.rotatePrompt({ want: 'landscape', text: '', always: true });
  assert.equal(prompt.blocked, false);
  prompt.dispose();
  assert.equal(touch.fullscreen.available(), false);
  assert.equal(touch.fullscreen.active(), false);
  touch.fullscreen.onChange(() => undefined)();
  assert.equal(await touch.fullscreen.toggle(), 'unsupported');
  const awake = touch.keepAwake();
  assert.equal(await awake.active(), false);
  awake.release();
}

// The files each entry pulls in. A game that skips touch gets none of it, and touch brings nothing else.
const inputs = (entry: string): string[] => Object.keys(buildSync({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: [`src/${entry}.ts`],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outdir: 'dist',
  write: false,
  metafile: true,
}).metafile.inputs);
for (const entry of ['index', 'entry/core', 'entry/realtime']) {
  assert.deepEqual(inputs(entry).filter((f) => f.includes('touch')), [], `${entry} includes nothing from touch`);
}
assert.deepEqual(inputs('entry/touch').filter((f) => !/^src\/(touch\/\w+|entry\/touch)\.ts$/.test(f)), [], 'touch stands alone');

console.log('hub-sdk entries ok');
