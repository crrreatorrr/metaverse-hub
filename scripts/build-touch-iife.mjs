#!/usr/bin/env node
// Classic-script build of @metaverse/hub-sdk/touch, global HubTouch, for the games with no bundler
// (Sproto Arcade and Sproto Coop Battle).
//
//   node scripts/build-touch-iife.mjs --out <file> [--minify] [--unreleased]
//
// It refuses source that is not the last release (RELEASED.json). --unreleased is for tests and local play.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import { requireReleased } from './build-sdk-iife.mjs';

const sdkRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../packages/hub-sdk');
const { version } = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'));

const args = process.argv.slice(2);
const at = args.indexOf('--out');
const out = at >= 0 ? args[at + 1] : undefined;
if (!out || out.startsWith('--')) {
  console.error('usage: node scripts/build-touch-iife.mjs --out <file> [--minify] [--unreleased]');
  process.exit(1);
}
requireReleased(args);

const outfile = resolve(out);
mkdirSync(dirname(outfile), { recursive: true });
buildSync({
  entryPoints: [join(sdkRoot, 'src/entry/touch.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'HubTouch',
  platform: 'browser',
  target: 'es2022',
  outfile,
  charset: 'utf8',
  minify: args.includes('--minify'),
  banner: {
    js: `/*! @metaverse/hub-sdk/touch ${version} IIFE global HubTouch. Built from packages/hub-sdk/src/entry/touch.ts. */`,
  },
});
const bytes = readFileSync(outfile);
console.log(`${outfile}: ${bytes.length} bytes, ${gzipSync(bytes).length} gzipped`);
console.log(createHash('sha256').update(bytes).digest('hex'));
