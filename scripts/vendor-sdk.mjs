#!/usr/bin/env node
// Vendor @metaverse/hub-sdk into a game repo:
//
//   npm run vendor:sdk -- <game-repo> [--with-mock] [--branch <name>] [--allow-unmerged]
//
//   0. refuses, and changes nothing, unless this checkout holds the released SDK (packages/hub-sdk/RELEASED.json),
//      without uncommitted changes and on origin/main, and the game is on a branch with nothing uncommitted in the copy
//   1. builds packages/hub-sdk into an empty dist, and checks the classic script against SOURCE.pin.json
//   2. replaces <repo>/vendor/hub-sdk/dist with dist/**/*.js and *.d.ts (no maps, sourceMappingURL stripped)
//      and the classic scripts hub-sdk.iife.js and hub-touch.iife.js
//   3. copies package.json, README.md and SOURCE.pin.json
//   4. replaces src/ too, for a game that keeps one (Sproto Fighter builds from it)
//   5. rewrites the header block of VENDOR.md (game-specific notes below it are kept)
//   6. prints the file manifest
//
// --with-mock adds the mock hub: createMockHub on the path /mock, and dist/hub-mock.iife.js. For a game whose
// tests or local play use it. Without the option, /mock has the realtime mock of 0.16.1 only.
// --allow-unmerged is for a trial from a branch of the hub. VENDOR.md then says so.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseProblem, sdkRoot, sourceHashes, writeIife, writeMockIife } from './build-sdk-iife.mjs';
import { writeTouchIife } from './build-touch-iife.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The mock hub's files, below dist/ or src/. */
const isMockHub = (path) => /^(mock\/|entry\/mock\.)/.test(path);

function gitIn(dir) {
  return (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Why nobody could find the source of a copy made from this hub checkout later, or null. */
export function hubProblem(hub = root) {
  const git = gitIn(hub);
  if (git('status', '--porcelain', '--', 'packages/hub-sdk', 'scripts')) return 'The hub has uncommitted changes in packages/hub-sdk or scripts.';
  try {
    git('merge-base', '--is-ancestor', 'HEAD', 'origin/main');
    return null;
  } catch {
    return 'This hub commit is not on origin/main. Merge it first, or use --allow-unmerged for a trial.';
  }
}

/** Why the copy in `repo` may not be replaced now, or null. */
export function gameProblem(repo) {
  if (!existsSync(join(repo, '.git'))) return null;
  const git = gitIn(repo);
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch === 'main' || branch === 'master') return `The game is on ${branch}. Make a branch there first.`;
  if (git('status', '--porcelain', '--', 'vendor/hub-sdk')) return 'The game has uncommitted changes in vendor/hub-sdk.';
  return null;
}

/** Replaces the copy in `repo` with the built SDK. Returns the files it wrote, without VENDOR.md. */
export function copySdk(repo, { branch, sha, withMock = false, unmerged = false }) {
  const pkg = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'));
  const outDir = join(repo, 'vendor/hub-sdk');
  const manifest = [];

  /** Replaces outDir/<folder> with the files below sdkRoot/<folder> that `wanted` lets through. */
  function replace(folder, wanted, change = (text) => text) {
    rmSync(join(outDir, folder), { recursive: true, force: true });
    const walk = (dir) => {
      for (const name of readdirSync(dir).sort()) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          walk(full);
          continue;
        }
        const rel = relative(join(sdkRoot, folder), full).replaceAll('\\', '/');
        if (!wanted(rel) || (!withMock && isMockHub(rel))) continue;
        const dest = join(outDir, folder, rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, change(readFileSync(full, 'utf8')));
        manifest.push(`${folder}/${rel}`);
      }
    };
    walk(join(sdkRoot, folder));
  }

  const hasSource = existsSync(join(outDir, 'src'));
  replace('dist', (path) => path.endsWith('.js') || path.endsWith('.d.ts'), (text) => text.replace(/^\/\/# sourceMappingURL=.*$\n?/gm, ''));
  const iifeHash = writeIife(join(outDir, 'dist/hub-sdk.iife.js'));
  writeTouchIife(join(outDir, 'dist/hub-touch.iife.js'), { minify: true });
  manifest.push('dist/hub-sdk.iife.js', 'dist/hub-touch.iife.js');
  if (withMock) {
    writeMockIife(join(outDir, 'dist/hub-mock.iife.js'));
    manifest.push('dist/hub-mock.iife.js');
  } else {
    for (const [kind, file] of Object.entries(pkg.exports['./mock'])) pkg.exports['./mock'][kind] = file.replace('/mock.', '/mock-realtime.');
  }
  if (hasSource) {
    replace('src', () => true);
    mkdirSync(join(outDir, 'scripts'), { recursive: true });
    copyFileSync(join(sdkRoot, 'scripts/copy-third-party.mjs'), join(outDir, 'scripts/copy-third-party.mjs'));
    manifest.push('scripts/copy-third-party.mjs');
  }
  writeFileSync(join(outDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  copyFileSync(join(sdkRoot, 'README.md'), join(outDir, 'README.md'));
  copyFileSync(join(sdkRoot, 'SOURCE.pin.json'), join(outDir, 'SOURCE.pin.json'));
  manifest.unshift('README.md', 'package.json', 'SOURCE.pin.json');

  const header = [
    '# Vendored @metaverse/hub-sdk',
    '',
    '- repo: https://github.com/crrreatorrr/metaverse-hub',
    `- branch: ${branch}${unmerged ? ' (a trial: this commit was not on main)' : ''}`,
    `- sha: ${sha}`,
    `- package: packages/hub-sdk @ ${pkg.version}`,
    `- built with: \`node scripts/vendor-sdk.mjs${withMock ? ' --with-mock' : ''}\``,
    '- iife: dist/hub-sdk.iife.js (global HubSDK; classic script, not a CDN import)',
    `- iife sha256: ${iifeHash}`,
    ...Object.entries(sourceHashes()).map(([file, hash]) => `- source ${file}: ${hash}`),
  ].join('\n');
  const vendorMd = join(outDir, 'VENDOR.md');
  let rest = '';
  if (existsSync(vendorMd)) {
    const old = readFileSync(vendorMd, 'utf8');
    // The header is the title plus its bullet list; everything after the first blank line that follows the bullets stays.
    const m = /^# [^\n]*\n\n(?:- [^\n]*\n)+/.exec(old);
    rest = m ? old.slice(m[0].length) : old;
  }
  rest = rest.replace(/^\n+/, '');
  writeFileSync(vendorMd, `${header}\n${rest ? `\n${rest}` : ''}`);
  return manifest;
}

function main(args) {
  const stop = (message, code = 1) => {
    console.error(message);
    process.exit(code);
  };
  const flags = ['--with-mock', '--allow-unmerged', '--branch'];
  const unknown = args.find((a) => a.startsWith('--') && !flags.includes(a));
  const branchAt = args.indexOf('--branch');
  const targets = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--branch');
  if (unknown || targets.length !== 1) {
    stop(`${unknown ? `unknown option ${unknown}\n` : ''}usage: npm run vendor:sdk -- <path-to-game-repo> [--with-mock] [--branch <name>] [--allow-unmerged]`, 2);
  }
  const repo = resolve(targets[0]);
  if (!existsSync(repo)) stop(`no such repo: ${repo}`, 2);
  const problem = releaseProblem();
  if (problem) stop(`${problem}\nNothing was copied. To copy a release again, use a checkout of its commit.`);
  const unmerged = hubProblem();
  const refused = (unmerged && !args.includes('--allow-unmerged') ? unmerged : null) ?? gameProblem(repo);
  if (refused) stop(`${refused}\nNothing was copied.`);

  execFileSync('npm', ['run', 'prepack', '-w', '@metaverse/hub-sdk'], { cwd: root, stdio: 'inherit' });
  const trial = mkdtempSync(join(tmpdir(), 'vendor-sdk-'));
  const pinned = JSON.parse(readFileSync(join(sdkRoot, 'SOURCE.pin.json'), 'utf8')).iifeSha256;
  const same = writeIife(join(trial, 'hub-sdk.iife.js')) === pinned;
  rmSync(trial, { recursive: true, force: true });
  if (!same) stop('The classic script does not match SOURCE.pin.json. Run `npm ci` in the hub.\nNothing was copied.');

  const git = gitIn(root);
  const branch = branchAt >= 0 ? args[branchAt + 1] : git('rev-parse', '--abbrev-ref', 'HEAD');
  const sha = git('rev-parse', '--short', 'HEAD');
  const manifest = copySdk(repo, { branch, sha, withMock: args.includes('--with-mock'), unmerged: Boolean(unmerged) });
  const { version } = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'));
  console.log(`vendored @metaverse/hub-sdk ${version} (${branch} ${sha}) into ${join(repo, 'vendor/hub-sdk')}`);
  for (const file of manifest) console.log(file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main(process.argv.slice(2));
