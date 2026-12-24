#!/usr/bin/env node
// Vendor @metaverse/hub-sdk into a game repo:
//
//   npm run vendor:sdk -- <game-repo> [--with-mock | --with-mock-module] [--branch <name>] [--allow-unmerged]
//
//   0. refuses, and changes nothing, unless this checkout holds the released SDK (packages/hub-sdk/RELEASED.json),
//      without uncommitted changes and on origin/main, and the game is on a branch with nothing uncommitted in the copy
//   1. builds packages/hub-sdk into an empty dist, and checks the classic script against SOURCE.pin.json.
//      Steps 2 to 5 are done beside the old copy and swapped in at the end, so a failure leaves the old one as it was.
//      A run that is stopped from outside leaves its folder, vendor/.hub-sdk-XXXXXX. The next run removes it, and
//      refuses while the run is still going: the file .owner in it has the process id. Without that file it is not ours
//   2. replaces <repo>/vendor/hub-sdk/dist with dist/**/*.js and *.d.ts (no maps, sourceMappingURL stripped)
//      and the classic scripts hub-sdk.iife.js and hub-touch.iife.js
//   3. copies package.json, README.md and SOURCE.pin.json
//   4. replaces src/ too, for a game that keeps one (Sproto Fighter builds from it)
//   5. rewrites the header block of VENDOR.md (game-specific notes below it are kept)
//   6. prints the file manifest, and says when the game's .gitignore would keep some of it out of a commit
//
// --with-mock adds the mock hub: createMockHub on the path /mock, and dist/hub-mock.iife.js. For a game whose
// tests or local play use it. Without the option, /mock has the realtime mock of 0.16.1 only.
// --with-mock-module does the same without the classic script, for a game that imports the SDK.
// --allow-unmerged is for a trial from a commit on a branch of the hub. VENDOR.md then says so.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isStarted, releaseProblem, sdkRoot, sourceHashes, writeIife, writeMockIife } from './build-sdk-iife.mjs';
import { writeTouchIife } from './build-touch-iife.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The mock hub's files, below dist/ or src/. */
const isMockHub = (path) => /^(mock\/|entry\/mock\.)/.test(path);

function gitIn(dir) {
  // In English, because one of its answers is read below.
  return (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } }).trim();
}

/** Is the commit of this hub checkout on origin/main? */
export function isMerged(hub = root) {
  try {
    gitIn(hub)('merge-base', '--is-ancestor', 'HEAD', 'origin/main');
    return true;
  } catch {
    return false;
  }
}

/** The branch for VENDOR.md. A commit on origin/main came from main, whatever is checked out: a release is copied from its commit. */
export function branchName(hub = root, named = undefined) {
  // A game's own tool may pass on what git says about a checkout without a branch.
  if (named && named !== 'HEAD') return named;
  return isMerged(hub) ? 'main' : gitIn(hub)('rev-parse', '--abbrev-ref', 'HEAD');
}

/** Why nobody could find the source of a copy made from this hub checkout later, or null. */
export function hubProblem(hub = root, { allowUnmerged = false } = {}) {
  if (gitIn(hub)('status', '--porcelain', '--untracked-files=all', '--', 'packages/hub-sdk', 'scripts')) return 'The hub has uncommitted changes in packages/hub-sdk or scripts.';
  if (allowUnmerged || isMerged(hub)) return null;
  return 'This hub commit is not on origin/main. Merge it first, or use --allow-unmerged for a trial.';
}

/** The file in a run's folder that names its process. */
const OWNER = '.owner';

/** The process whose run made this folder, or null when no run did. */
function ownerOf(folder) {
  try {
    const pid = Number(readFileSync(join(folder, OWNER), 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another user's process is there too.
    return error.code === 'EPERM';
  }
}

/**
 * The folders of other runs: `running`, or stopped from outside. `half`: it had begun to replace the old copy, and has
 * parts of it in .old. `only`: the last commit does not have all of those, so they may be nowhere else.
 */
function leftovers(repo) {
  const vendor = join(repo, 'vendor');
  if (!existsSync(vendor)) return [];
  const folders = readdirSync(vendor).filter((name) => /^\.hub-sdk-\w{6}$/.test(name) && ownerOf(join(vendor, name)));
  if (!folders.length) return [];
  let committed = [];
  try {
    committed = gitIn(repo)('ls-tree', '-r', '--name-only', 'HEAD', '--', 'vendor/hub-sdk').split('\n');
  } catch {
    // Not a repository, or nothing is committed yet.
  }
  return folders.map((name) => {
    const old = join(vendor, name, '.old');
    const half = existsSync(old);
    const pid = ownerOf(join(vendor, name));
    return { path: `vendor/${name}`, pid, running: isRunning(pid), half, only: half && filesIn(old).some((file) => !committed.includes(`vendor/hub-sdk/${file}`)) };
  });
}

/** What to say while another run is copying into this game, or null. `mine`: the folder of the run that asks. */
function busyProblem(repo, mine = null) {
  const other = leftovers(repo).find(({ path, running }) => running && path !== mine);
  if (!other) return null;
  const { path, pid } = other;
  return `Another run of this command, process ${pid}, is copying into ${path}. Wait until it is done. If process ${pid} is something else by now, that run was stopped: ${other.half ? `${path}/.old has parts of the old copy, so move them back first, then ` : ''}delete ${path}.`;
}

/** Removes the folders of stopped runs, but not one that may have the only copy of something, and returns their names. */
export function clearLeftovers(repo) {
  const gone = leftovers(repo).filter(({ running, only }) => !running && !only).map(({ path }) => path);
  for (const path of gone) rmSync(join(repo, path), { recursive: true, force: true });
  return gone;
}

/** Throws when git says anything else than yes or "not a git repository", and when it says that of a damaged one. */
function isRepository(dir) {
  try {
    gitIn(dir)('rev-parse', '--git-dir');
    return true;
  } catch (error) {
    if (!/^fatal: not a git repository \(or any /m.test(error.stderr ?? '')) throw error;
    // git gives the same answer when .git has no readable HEAD or no objects.
    for (let at = resolve(dir); ; at = dirname(at)) {
      if (existsSync(join(at, '.git'))) throw error;
      if (at === dirname(at)) return false;
    }
  }
}

/** Why the copy in `repo` may not be replaced now, or null. */
export function gameProblem(repo) {
  try {
    return repositoryProblem(repo);
  } catch (error) {
    // Nobody knows then what a new copy would destroy.
    return `git cannot read ${repo}: ${String(error.stderr || error.message).trim()}`;
  }
}

/** The files in the copy that the game ignores and no commit has. git's status says nothing about them. */
const ignoredFiles = (repo) => gitIn(repo)('ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', 'vendor/hub-sdk').split('\0').filter(Boolean);

/** Does a new copy delete or replace this file? Finder's own files are nobody's work. */
const isReplaced = (path) => /^vendor\/hub-sdk\/((dist|src)\/|(README|VENDOR)\.md$|package\.json$|SOURCE\.pin\.json$|scripts\/copy-third-party\.mjs$)/.test(path) && basename(path) !== '.DS_Store';

function repositoryProblem(repo) {
  const git = gitIn(repo);
  const busy = busyProblem(repo);
  if (busy) return busy;
  const left = leftovers(repo);
  const only = left.find((folder) => folder.only);
  const rescue = only ? `A run of this command was stopped halfway: ${only.path} has parts of the old copy, in .old. Move them back or delete that folder.` : null;
  // Not a repository: nothing in it can be lost from a commit.
  if (!isRepository(repo)) return rescue;
  const inside = git('rev-parse', '--show-prefix');
  if (inside) return `${repo} is a folder inside the game's repository. Name the repository's own folder.`;
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch === 'main' || branch === 'master' || branch === 'HEAD') return `The game is on ${branch === 'HEAD' ? 'no branch' : branch}. Make a branch there first.`;
  if (rescue) return rescue;
  const changed = git('status', '--porcelain', '--untracked-files=all', '--', 'vendor/hub-sdk');
  const hidden = ignoredFiles(repo).filter(isReplaced);
  if (!changed && !hidden.length) return null;
  const back = [`git -C "${repo}" checkout HEAD -- vendor/hub-sdk`, `git -C "${repo}" clean -fdq -- vendor/hub-sdk`];
  // What the game ignores needs a line of its own, which leaves out the files that no copy touches.
  if (hidden.length) back.push(`git -C "${repo}" clean -fdqx -- vendor/hub-sdk/dist vendor/hub-sdk/src`);
  const what = changed ? 'The game has uncommitted changes in vendor/hub-sdk.' : `The game ignores ${hidden.length} of its files in vendor/hub-sdk, "${hidden[0]}" for one, and no commit has them. A new copy would delete them. Commit them with \`git add -f\`, move them away or delete them.`;
  return `${what}${left.some(({ half }) => half) ? ` A run of this command was stopped halfway. These lines bring the last commit's copy back. They throw away every other change in that folder, your notes in VENDOR.md too:\n  ${back.join('\n  ')}` : ''}`;
}

/** What to say when `git add` skips some of the copied `files`, because the game ignores a folder of that name and nobody has added them yet. Or null. */
export function hiddenNote(repo, files) {
  if (!isRepository(repo)) return null;
  const ignored = new Set(ignoredFiles(repo));
  const hidden = [...files, 'VENDOR.md'].map((file) => `vendor/hub-sdk/${file}`).filter((path) => ignored.has(path));
  if (!hidden.length) return null;
  // `dist` and `src` are replaced whole, so nothing else is in them.
  const add = new Set(hidden.map((path) => path.replace(/^(vendor\/hub-sdk\/(dist|src))\/.*/, '$1')));
  return `The game's .gitignore hides ${hidden.length} of these files, ${hidden[0]} for one. A normal \`git add\` leaves them out, and the game would break. Add them with:\n  git -C "${repo}" add -f ${[...add].join(' ')}`;
}

/** Every file below `dir`, as sorted relative paths. */
function filesIn(dir, at = '') {
  return readdirSync(join(dir, at)).sort().flatMap((name) => {
    const path = at ? `${at}/${name}` : name;
    return statSync(join(dir, path)).isDirectory() ? filesIn(dir, path) : [path];
  });
}

/** Moves each of `paths` from `next` into `outDir`. When one cannot be moved, the old ones go back. */
function swap(outDir, next, paths) {
  const old = join(next, '.old');
  const undo = [];
  const move = (from, to) => {
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
    undo.unshift(() => renameSync(to, from));
  };
  try {
    for (const path of paths) {
      if (existsSync(join(outDir, path))) move(join(outDir, path), join(old, path));
      move(join(next, path), join(outDir, path));
    }
  } catch (error) {
    for (const back of undo) back();
    throw error;
  }
}

/** Replaces the copy in `repo` with the built SDK. Returns the files it wrote, without VENDOR.md. */
export function copySdk(repo, { branch, sha, withMock = false, mockScript = withMock, unmerged = false }) {
  const pkg = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'));
  const outDir = join(repo, 'vendor/hub-sdk');
  const hasSource = existsSync(join(outDir, 'src'));
  const manifest = [];

  const wanted = (folder, ends) => filesIn(join(sdkRoot, folder)).filter((path) => ends.test(path) && (withMock || !isMockHub(path)));
  const source = wanted('src', /\.(ts|js)$/);
  const built = wanted('dist', /\.(js|d\.ts)$/);
  // Something else may have built or emptied dist in the meantime.
  const missing = source.filter((path) => path.endsWith('.ts') && !path.endsWith('.d.ts')).flatMap((path) => ['.js', '.d.ts'].map((end) => path.replace(/\.ts$/, end))).filter((path) => !built.includes(path));
  if (missing.length) throw new Error(`packages/hub-sdk/dist is not complete, ${missing[0]} is missing. Run the command again.`);

  mkdirSync(outDir, { recursive: true });
  const next = mkdtempSync(join(repo, 'vendor/.hub-sdk-'));
  try {
    writeFileSync(join(next, OWNER), String(process.pid));
    // Two runs may both have found nobody when they were asked to start.
    const busy = busyProblem(repo, `vendor/${basename(next)}`);
    if (busy) throw new Error(busy);
    const put = (path, text) => {
      mkdirSync(dirname(join(next, path)), { recursive: true });
      writeFileSync(join(next, path), text);
      manifest.push(path);
    };
    const copy = (path) => put(path, readFileSync(join(sdkRoot, path)));

    for (const path of built) put(`dist/${path}`, readFileSync(join(sdkRoot, 'dist', path), 'utf8').replace(/^\/\/# sourceMappingURL=.*$\n?/gm, ''));
    const iifeHash = writeIife(join(next, 'dist/hub-sdk.iife.js'));
    writeTouchIife(join(next, 'dist/hub-touch.iife.js'), { minify: true });
    manifest.push('dist/hub-sdk.iife.js', 'dist/hub-touch.iife.js');
    if (mockScript) {
      writeMockIife(join(next, 'dist/hub-mock.iife.js'));
      manifest.push('dist/hub-mock.iife.js');
    }
    if (!withMock) {
      for (const [kind, file] of Object.entries(pkg.exports['./mock'])) pkg.exports['./mock'][kind] = file.replace('/mock.', '/mock-realtime.');
    }
    if (hasSource) {
      for (const path of source) copy(`src/${path}`);
      copy('scripts/copy-third-party.mjs');
    }
    put('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
    copy('README.md');
    copy('SOURCE.pin.json');

    const header = [
      '# Vendored @metaverse/hub-sdk',
      '',
      '- repo: https://github.com/crrreatorrr/metaverse-hub',
      `- branch: ${branch}${unmerged ? ' (a trial: this commit was not on main)' : ''}`,
      `- sha: ${sha}`,
      `- package: packages/hub-sdk @ ${pkg.version}`,
      `- built with: \`node scripts/vendor-sdk.mjs${mockScript ? ' --with-mock' : withMock ? ' --with-mock-module' : ''}\``,
      '- iife: dist/hub-sdk.iife.js (global HubSDK; classic script, not a CDN import)',
      `- iife sha256: ${iifeHash}`,
      ...Object.entries(sourceHashes()).filter(([file]) => withMock || !isMockHub(file.replace(/^src\//, ''))).map(([file, hash]) => `- source ${file}: ${hash}`),
    ].join('\n');
    let rest = '';
    if (existsSync(join(outDir, 'VENDOR.md'))) {
      const old = readFileSync(join(outDir, 'VENDOR.md'), 'utf8');
      // The header is the title plus its bullet list; everything after the first blank line that follows the bullets stays.
      const m = /^# [^\n]*\n\n(?:- [^\n]*\n)+/.exec(old);
      rest = (m ? old.slice(m[0].length) : old).replace(/^\n+/, '');
    }
    writeFileSync(join(next, 'VENDOR.md'), `${header}\n${rest ? `\n${rest}` : ''}`);

    const lost = manifest.find((path) => !existsSync(join(next, path)));
    if (lost) throw new Error(`${lost} is missing in ${next}, so something else has removed it. The old copy is as it was. Run the command again.`);
    swap(outDir, next, ['dist', 'package.json', 'README.md', 'SOURCE.pin.json', 'VENDOR.md', ...(hasSource ? ['src', 'scripts/copy-third-party.mjs'] : [])]);
  } finally {
    rmSync(next, { recursive: true, force: true });
  }
  return manifest;
}

function main(args) {
  const stop = (message, code = 1) => {
    console.error(message);
    process.exit(code);
  };
  let read;
  try {
    read = parseArgs({ args, allowPositionals: true, options: { 'with-mock': { type: 'boolean' }, 'with-mock-module': { type: 'boolean' }, 'allow-unmerged': { type: 'boolean' }, branch: { type: 'string' } } });
    if (read.positionals.length !== 1) throw new Error('Name one game folder.');
  } catch (error) {
    stop(`${error.message}\nusage: npm run vendor:sdk -- <path-to-game-repo> [--with-mock | --with-mock-module] [--branch <name>] [--allow-unmerged]`, 2);
  }
  const { 'with-mock': mockScript = false, 'with-mock-module': mockModule = false, 'allow-unmerged': allowUnmerged = false, branch: namedBranch } = read.values;
  const repo = resolve(read.positionals[0]);
  if (!existsSync(repo)) stop(`no such repo: ${repo}`, 2);
  const problem = releaseProblem();
  if (problem) stop(`${problem}\nNothing was copied. To copy a release again, use a checkout of its commit.`);
  const refused = hubProblem(root, { allowUnmerged }) ?? gameProblem(repo);
  if (refused) stop(`${refused}\nNothing was copied.`);
  for (const path of clearLeftovers(repo)) console.log(`Removed ${path}: a run that was stopped had left it.`);

  execFileSync('npm', ['run', 'prepack', '-w', '@metaverse/hub-sdk'], { cwd: root, stdio: 'inherit' });
  const trial = mkdtempSync(join(tmpdir(), 'vendor-sdk-'));
  const pinned = JSON.parse(readFileSync(join(sdkRoot, 'SOURCE.pin.json'), 'utf8')).iifeSha256;
  const same = writeIife(join(trial, 'hub-sdk.iife.js')) === pinned;
  rmSync(trial, { recursive: true, force: true });
  if (!same) stop('The classic script does not match SOURCE.pin.json. Run `npm ci` in the hub.\nNothing was copied.');

  const branch = branchName(root, namedBranch);
  const sha = gitIn(root)('rev-parse', '--short', 'HEAD');
  const manifest = copySdk(repo, { branch, sha, withMock: mockScript || mockModule, mockScript, unmerged: !isMerged() });
  const { version } = JSON.parse(readFileSync(join(sdkRoot, 'package.json'), 'utf8'));
  console.log(`vendored @metaverse/hub-sdk ${version} (${branch} ${sha}) into ${join(repo, 'vendor/hub-sdk')}`);
  for (const file of manifest) console.log(file);
  const hidden = hiddenNote(repo, manifest);
  if (hidden) console.log(`\n${hidden}`);
}

if (isStarted(import.meta.url)) main(process.argv.slice(2));
