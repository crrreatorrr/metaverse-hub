#!/usr/bin/env node
// Classic-script build of @metaverse/hub-sdk/touch, global HubTouch, for the games with no bundler
// (Sproto Arcade and Sproto Coop Battle). vendor-sdk.mjs writes it as dist/hub-touch.iife.js, minified.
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
import { requireReleased, sdkRoot } from './build-sdk-iife.mjs';

export function writeTouchIife(outfile, { minify = false } = {}) {
  const { version } = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'));
  mkdirSync(dirname(outfile), { recursive: true });
  buildSync({
    absWorkingDir: sdkRoot,
    entryPoints: [join(sdkRoot, 'src/entry/touch.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'HubTouch',
    platform: 'browser',
    target: 'es2022',
    outfile,
    charset: 'utf8',
    minify,
    banner: {
      js: `/*! @metaverse/hub-sdk/touch ${version} IIFE global HubTouch. Built from packages/hub-sdk/src/entry/touch.ts. */`,
    },
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const out = at >= 0 ? args[at + 1] : undefined;
  if (!out || out.startsWith('--')) {
    console.error('usage: node scripts/build-touch-iife.mjs --out <file> [--minify] [--unreleased]');
    process.exit(1);
  }
  requireReleased(args);
  const outfile = resolve(out);
  writeTouchIife(outfile, { minify: args.includes('--minify') });
  const bytes = readFileSync(outfile);
  console.log(`${outfile}: ${bytes.length} bytes, ${gzipSync(bytes).length} gzipped`);
  console.log(createHash('sha256').update(bytes).digest('hex'));
}
