#!/usr/bin/env node
// What the SDK weighs in a game, and how much it may: node scripts/check-sdk-size.mjs
// Every player of nine games loads this. A change may raise a limit, and says why in its pull request.
// Needs packages/hub-sdk/dist, which `npm test` builds first.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import { sdkRoot } from './build-sdk-iife.mjs';
import { copySdk } from './vendor-sdk.mjs';

const folder = (path) => (statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + folder(join(path, name)), 0) : statSync(path).size);
const file = (path) => statSync(path).size;
const gzip = (bytes) => gzipSync(bytes, { level: 9 }).length;
/** The bytes a bundler puts in a game that has only this line. */
const bundled = (contents, minify) =>
  buildSync({ stdin: { contents, resolveDir: join(sdkRoot, 'src') }, bundle: true, format: 'esm', platform: 'browser', minify, write: false }).outputFiles[0].contents;

const tmp = mkdtempSync(join(tmpdir(), 'sdk-size-'));
try {
  /** A game's vendor/hub-sdk after `npm run vendor:sdk`. */
  const copy = (name, { source = false, ...options } = {}) => {
    const dir = join(tmp, name, 'vendor/hub-sdk');
    mkdirSync(dir, { recursive: true });
    if (source) cpSync(join(sdkRoot, 'src'), join(dir, 'src'), { recursive: true });
    copySdk(join(tmp, name), { branch: 'main', sha: 'abc1234', ...options });
    return dir;
  };
  const plain = copy('plain');
  const rows = [
    // [what, bytes, limit]
    ['hub-sdk.iife.js', file(join(plain, 'dist/hub-sdk.iife.js')), 340_000],
    ['hub-sdk.iife.js, gzip', gzip(readFileSync(join(plain, 'dist/hub-sdk.iife.js'))), 85_000],
    ['the whole module, minified, gzip', gzip(bundled("export * from './index';", true)), 60_000],
    ['createHubSdk from /core, minified, gzip', gzip(bundled("export { createHubSdk } from './entry/core';", true)), 20_000],
    ['/touch with its imports', bundled("export * from './entry/touch';", false).length, 24_000],
    ['hub-touch.iife.js', file(join(plain, 'dist/hub-touch.iife.js')), 14_000],
    ['registry.gen.js', file(join(plain, 'dist/registry.gen.js')), 4_000],
    ['a game\'s copy', folder(plain), 1_000_000],
    ['a game\'s copy with the mock hub', folder(copy('mock', { withMock: true })), 1_400_000],
    ['a game\'s copy with src/ (Sproto Fighter)', folder(copy('source', { source: true })), 1_550_000],
  ];
  for (const [what, bytes, limit] of rows) console.log(`${bytes > limit ? 'TOO LARGE' : 'ok       '} ${String(bytes).padStart(9)} of ${String(limit).padStart(9)}  ${what}`);
  if (rows.some(([, bytes, limit]) => bytes > limit)) process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
