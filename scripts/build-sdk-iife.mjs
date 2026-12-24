#!/usr/bin/env node
// Reproducible classic-script build of @metaverse/hub-sdk.
// Coop Battle has no bundler, so it loads this IIFE. Do not point it at a CDN.
//
//   node scripts/build-sdk-iife.mjs --write   # refresh packages/hub-sdk/SOURCE.pin.json
//   node scripts/build-sdk-iife.mjs --check   # rebuild and compare the pin
//   node scripts/build-sdk-iife.mjs --out <file> [--unreleased]
//   node scripts/build-sdk-iife.mjs --pack [--unreleased]   # npm run pack:sdk: a tarball a game can install
//   node scripts/build-sdk-iife.mjs --release # this source is the release package.json names: record it in RELEASED.json
//   node scripts/build-sdk-iife.mjs --mock-out <file>   # hub-mock.iife.js, for tests and local play. Not pinned
//
// Like vendor-sdk.mjs, --out and --pack refuse source that is not the last release (RELEASED.json), because a
// game could keep the copy. --unreleased is for tests and local play.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { liveGames } from './registry.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const sdkRoot = join(repoRoot, 'packages/hub-sdk');
const pinPath = join(sdkRoot, 'SOURCE.pin.json');
const releasedPath = join(sdkRoot, 'RELEASED.json');
const pkg = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'));
const esbuildPkg = JSON.parse(readFileSync(join(repoRoot, 'node_modules/esbuild/package.json'), 'utf8'));

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (name.endsWith('.ts') || name.endsWith('.js')) out.push(full);
  }
  return out;
}

export function sourceHashes() {
  const hashes = {};
  for (const file of sourceFiles(join(sdkRoot, 'src'))) {
    const rel = relative(sdkRoot, file).replaceAll('\\', '/');
    hashes[rel] = createHash('sha256').update(readFileSync(file)).digest('hex');
  }
  return hashes;
}

/** What the last SDK release was built from. `sources` is one hash over every file in src/. */
function releaseRecord() {
  return { version: pkg.version, sources: createHash('sha256').update(JSON.stringify(sourceHashes())).digest('hex') };
}

/** Why a game may not vendor `now`, or null when it is the release. Main holds unreleased source most of the time. */
export function releaseProblem(now = releaseRecord(), released = JSON.parse(readFileSync(releasedPath, 'utf8'))) {
  if (now.version.includes('-')) return `SDK ${now.version} is not released yet. The last release is ${released.version}.`;
  if (now.version !== released.version) return `SDK ${now.version} is not released yet: packages/hub-sdk/RELEASED.json says ${released.version}.`;
  if (now.sources !== released.sources) return `packages/hub-sdk/src has changed since SDK ${released.version}. A copy of it would carry the wrong version.`;
  return null;
}

/** For the scripts that write a copy a game could keep: stops, unless this is the release or `args` has `--unreleased`. */
export function requireReleased(args) {
  const problem = args.includes('--unreleased') ? null : releaseProblem();
  if (problem) fail(`${problem}\nNothing was written. For tests and local play, add --unreleased.`);
}

export function writeIife(outFile) {
  mkdirSync(dirname(outFile), { recursive: true });
  buildSync({
    absWorkingDir: repoRoot, // esbuild writes paths into the file, relative to this folder
    entryPoints: [join(sdkRoot, 'src/index.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'HubSDK',
    platform: 'browser',
    target: 'es2022',
    outfile: outFile,
    // Keep license notices of bundled third-party code (src/third_party), at the end of the file.
    legalComments: 'eof',
    charset: 'utf8',
    sourcemap: false,
    minify: false,
    banner: {
      js: `/*! @metaverse/hub-sdk ${pkg.version} IIFE global HubSDK. Built from packages/hub-sdk/src. Not a CDN import. */`,
    },
  });
  const bytes = readFileSync(outFile);
  const text = bytes.toString('utf8');
  const missing = liveGames().filter(({ id }) => !text.includes(JSON.stringify(id)));
  if (missing.length) {
    throw new Error(`IIFE is missing a registered game id: ${missing.map(({ id }) => id).join(', ')}`);
  }
  if (!text.includes('createHubSdk') || !text.startsWith('/*! @metaverse/hub-sdk')) {
    throw new Error('IIFE is missing the HubSDK entry');
  }
  if (/NAKAMA_HTTP_KEY\s*=\s*['"][^'"]+['"]/.test(text) || /http[_-]?key\s*[:=]\s*['"][A-Za-z0-9]{8,}['"]/i.test(text)) {
    throw new Error('IIFE contains an HTTP key');
  }
  if (/function createMockHub\b/.test(text)) throw new Error('IIFE contains the mock hub');
  return createHash('sha256').update(bytes).digest('hex');
}

/** The mock hub as a script of its own, loaded after hub-sdk.iife.js. A game's published build never has it. */
export function writeMockIife(outFile) {
  mkdirSync(dirname(outFile), { recursive: true });
  buildSync({
    absWorkingDir: repoRoot,
    entryPoints: [join(sdkRoot, 'src/entry/mock.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'HubSDKMock',
    platform: 'browser',
    target: 'es2022',
    outfile: outFile,
    legalComments: 'eof',
    charset: 'utf8',
    banner: {
      js: `/*! @metaverse/hub-sdk/mock ${pkg.version} IIFE global HubSDKMock. For tests and local play only. */`,
    },
  });
}

export function pinDocument(iifeSha256) {
  return {
    package: pkg.name,
    version: pkg.version,
    entry: 'src/index.ts',
    format: 'iife',
    global: 'HubSDK',
    esbuild: esbuildPkg.version,
    sources: sourceHashes(),
    iifeSha256,
  };
}

/** Was the script at `url` started, not imported? Its path may lead through a link: node resolves that for `url` only. */
export function isStarted(url) {
  const started = process.argv[1];
  return Boolean(started) && existsSync(started) && realpathSync(started) === realpathSync(fileURLToPath(url));
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
const outFlag = args.indexOf('--out');
const mockFlag = args.indexOf('--mock-out');
const check = args.includes('--check');
const write = args.includes('--write');
const isMain = isStarted(import.meta.url);

if (isMain && (outFlag >= 0 || args.includes('--pack'))) requireReleased(args);

if (isMain && (outFlag >= 0 || check || write)) {
  const named = args[outFlag + 1];
  if (outFlag >= 0 && (!named || named.startsWith('--'))) fail('missing --out path');
  const outFile = outFlag >= 0 ? resolve(named) : join(tmpdir(), `hub-sdk-iife-${process.pid}.js`);
  const hash = writeIife(outFile);
  const next = pinDocument(hash);
  if (write) {
    writeFileSync(pinPath, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`wrote ${pinPath}`);
    console.log(`iife ${outFile}`);
    console.log(hash);
  }
  if (check) {
    const recorded = JSON.parse(readFileSync(pinPath, 'utf8'));
    const problems = [];
    if (recorded.version !== next.version) problems.push(`version ${recorded.version} != ${next.version}`);
    if (recorded.esbuild !== next.esbuild) problems.push(`esbuild ${recorded.esbuild} != ${next.esbuild}`);
    if (recorded.iifeSha256 !== next.iifeSha256) problems.push('iife sha256 does not match SOURCE.pin.json');
    const recordedSources = recorded.sources ?? {};
    const names = new Set([...Object.keys(recordedSources), ...Object.keys(next.sources)]);
    for (const name of names) {
      if (recordedSources[name] !== next.sources[name]) problems.push(`source hash drift ${name}`);
    }
    if (problems.length) fail(problems.join('\n'));
    console.log(`sdk iife pin ok ${next.version} ${hash}`);
  }
  if (outFlag >= 0 && !check && !write) console.log(hash);
}

if (isMain && args.includes('--pack')) {
  execFileSync('npm', ['pack', '-w', pkg.name], { cwd: repoRoot, stdio: 'inherit' });
}

if (isMain && args.includes('--release')) {
  if (pkg.version.includes('-')) fail(`${pkg.version} is a pre-release: set the version in packages/hub-sdk/package.json first`);
  writeFileSync(releasedPath, `${JSON.stringify(releaseRecord(), null, 2)}\n`);
  console.log(`wrote ${releasedPath}`);
}

if (isMain && mockFlag >= 0) {
  const mockFile = args[mockFlag + 1];
  if (!mockFile || mockFile.startsWith('--')) fail('missing --mock-out path');
  writeMockIife(resolve(mockFile));
}
