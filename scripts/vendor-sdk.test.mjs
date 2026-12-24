// What `npm run vendor:sdk` puts in a game's repo. The mock hub is there only when somebody asked for it.
// Needs packages/hub-sdk/dist, which `npm test` builds first.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { checkNoMockHub } from './check-prod-bundle.mjs';
import { branchName, clearLeftovers, copySdk, gameProblem, hiddenNote, hubProblem, isMerged } from './vendor-sdk.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'vendor-sdk-test-'));
const from = { branch: 'main', sha: 'abc1234' };

/** Every file below `dir`, as relative path → text. */
function read(dir) {
  const files = {};
  const walk = (at) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(dir, path)] = readFileSync(path, 'utf8');
    }
  };
  walk(dir);
  return files;
}

/** A game that installed the SDK as `file:vendor/hub-sdk`. */
function game(name, files = {}) {
  const repo = join(tmp, name);
  mkdirSync(join(repo, 'node_modules/@metaverse'), { recursive: true });
  mkdirSync(join(repo, 'vendor/hub-sdk'), { recursive: true });
  symlinkSync(join(repo, 'vendor/hub-sdk'), join(repo, 'node_modules/@metaverse/hub-sdk'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  return repo;
}

function leave(repo, path) {
  mkdirSync(join(repo, path, '..'), { recursive: true });
  writeFileSync(join(repo, path), 'left');
}

/** A process that has ended, as the owner of a folder that a stopped run left. */
const gone = spawnSync(process.execPath, ['-e', '']).pid;

/** A run's own folder below vendor/ with one file in it. */
function leaveRun(repo, name, path, owner = gone) {
  leave(repo, `vendor/${name}/${path}`);
  writeFileSync(join(repo, 'vendor', name, '.owner'), String(owner));
}

/** What a game's page gets from one path of the package. Fails when a file that path needs was left out. */
function exportsOf(repo, path) {
  const { outputFiles } = buildSync({
    stdin: { contents: `export * from '${path}';`, resolveDir: repo },
    bundle: true, format: 'iife', globalName: 'sdk', platform: 'browser', write: false,
  });
  return Object.keys(runInNewContext(`${outputFiles[0].text};sdk`, { URL, TextEncoder, TextDecoder, setTimeout, clearTimeout }));
}

/**
 * The files a declaration or script in `files` imports that are not there. Scripts are read as Sproto Racer's
 * Node tests do: `.js` is added only to a name without a dot, so `./registry.gen` is taken for a whole file name.
 */
function missingImports(files) {
  const missing = [];
  for (const [path, text] of Object.entries(files)) {
    if (!/\.(js|ts)$/.test(path) || /iife|third_party/.test(path)) continue;
    for (const [, target] of text.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const at = join(path, '..', target);
      if (path.endsWith('.js')) {
        if (files[/\.[a-z0-9]+$/i.test(target) ? at : `${at}.js`] === undefined) missing.push(`${path} → ${target}`);
        continue;
      }
      if (!['.d.ts', '.ts', '.js'].some((end) => files[at + end] !== undefined || files[at.replace(/\.js$/, '') + end] !== undefined)) missing.push(`${path} → ${target}`);
    }
  }
  return missing;
}

const mockFiles = (files) => Object.keys(files).filter((path) => /(^|\/)(mock\/|entry\/mock\.|hub-mock)/.test(path));
const REALTIME_MOCK = ['createMockRealtimeServer', 'mockLabelMatches'];

try {
  // --- As always: no mock hub, and every path of the package works. ---
  const notes = 'Our own notes.\n\n- a list\n';
  const plain = game('plain', {
    'vendor/hub-sdk/dist/mock/items.data.js': 'left from an older copy',
    'vendor/hub-sdk/VENDOR.md': `# Vendored @metaverse/hub-sdk\n\n- sha: old\n\n${notes}`,
  });
  const listed = copySdk(plain, from);
  const files = read(join(plain, 'vendor/hub-sdk'));
  assert.deepEqual(mockFiles(files), []);
  assert.deepEqual(Object.keys(files).sort(), [...listed, 'VENDOR.md'].sort(), 'the list it prints is what is there');
  const code = /function createMockHub\b|https:\/\/hub\.test\//;
  assert.deepEqual(Object.keys(files).filter((path) => /\.(js|ts)$/.test(path) && code.test(files[path])), []);
  checkNoMockHub(join(plain, 'vendor/hub-sdk/dist'));
  assert.deepEqual(missingImports(files), []);
  const source = JSON.parse(readFileSync(join(root, 'packages/hub-sdk/package.json'), 'utf8'));
  const { exports } = JSON.parse(files['package.json']);
  assert.deepEqual(Object.keys(exports), Object.keys(source.exports), 'no path of the package is gone');
  for (const [path, targets] of Object.entries(exports)) {
    for (const target of Object.values(targets)) assert.ok(files[target.slice(2)] !== undefined, `${path}: ${target} is there`);
    assert.ok(exportsOf(plain, `@metaverse/hub-sdk${path.slice(1)}`).length > 0, path);
  }
  // Sproto Racer's tests load these two from here since 0.10.0.
  assert.deepEqual(exportsOf(plain, '@metaverse/hub-sdk/mock').sort(), REALTIME_MOCK);
  assert.match(files['VENDOR.md'], /^# Vendored @metaverse\/hub-sdk\n\n- repo: /);
  assert.match(files['VENDOR.md'], /\n- sha: abc1234\n/);
  assert.doesNotMatch(files['VENDOR.md'], /src\/(entry\/mock\.|mock\/)/, 'no hashes of files it does not have');
  assert.match(files['VENDOR.md'], /- source src\/entry\/mock-realtime\.ts: /);
  assert.ok(files['VENDOR.md'].endsWith(`\n\n${notes}`), 'the notes of the game stay');
  for (const name of ['hub-sdk.iife.js', 'hub-touch.iife.js']) assert.ok(listed.includes(`dist/${name}`), name);
  assert.equal(Object.keys(files).some((path) => path.startsWith('src/')), false);

  copySdk(plain, from);
  assert.deepEqual(read(join(plain, 'vendor/hub-sdk')), files, 'a second run changes nothing');

  // --- With the option: the mock hub too, for bundlers and as a classic script. ---
  copySdk(plain, { ...from, withMock: true });
  const mocked = read(join(plain, 'vendor/hub-sdk'));
  for (const path of ['dist/mock/hub.js', 'dist/mock/hub.d.ts', 'dist/entry/mock.js', 'dist/entry/mock.d.ts', 'dist/hub-mock.iife.js']) assert.ok(mocked[path], path);
  assert.deepEqual(missingImports(mocked), []);
  const names = exportsOf(plain, '@metaverse/hub-sdk/mock');
  for (const name of [...REALTIME_MOCK, 'createMockHub']) assert.ok(names.includes(name), name);
  assert.equal(JSON.stringify(JSON.parse(mocked['package.json'])), JSON.stringify(source));
  assert.throws(() => checkNoMockHub(join(plain, 'vendor/hub-sdk/dist')), /The mock hub is in/);
  assert.match(mocked['VENDOR.md'], /vendor-sdk\.mjs --with-mock`/);
  copySdk(plain, { ...from, withMock: true, mockScript: false });
  const { 'dist/hub-mock.iife.js': _script, 'VENDOR.md': _notes, ...modules } = mocked;
  const { 'VENDOR.md': said, ...copied } = read(join(plain, 'vendor/hub-sdk'));
  assert.deepEqual(copied, modules, 'the same without the classic script');
  assert.match(said, /vendor-sdk\.mjs --with-mock-module`/);
  copySdk(plain, from);
  assert.deepEqual(read(join(plain, 'vendor/hub-sdk')), files, 'without the option it is gone again');

  // --- Sproto Fighter keeps the source as well, and builds from it. ---
  const withSource = game('with-source', {
    'vendor/hub-sdk/src/index.ts': 'the source of 0.16.1',
    'vendor/hub-sdk/src/mock/hub.ts': 'left from a copy with the mock',
    'vendor/hub-sdk/scripts/copy-third-party.mjs': 'old',
    'vendor/hub-sdk/tsconfig.build.json': 'its own',
  });
  copySdk(withSource, from);
  const built = read(join(withSource, 'vendor/hub-sdk'));
  assert.deepEqual(mockFiles(built), []);
  assert.deepEqual(missingImports(built), []);
  for (const path of ['src/index.ts', 'src/third_party/modern-screenshot.js', 'scripts/copy-third-party.mjs']) {
    assert.equal(built[path], readFileSync(join(root, 'packages/hub-sdk', path), 'utf8'), path);
  }
  assert.equal(built['tsconfig.build.json'], 'its own');
  copySdk(withSource, { ...from, withMock: true });
  assert.ok(existsSync(join(withSource, 'vendor/hub-sdk/src/mock/hub.ts')));

  // --- What it refuses. Nothing is written before all of these pass. ---
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: 'pipe' });
  const commit = (dir, path, text) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', path);
  };
  const origin = join(tmp, 'origin');
  execFileSync('git', ['init', '-q', '-b', 'main', origin]);
  commit(origin, 'packages/hub-sdk/src/index.ts', 'one');
  const hub = join(tmp, 'hub');
  execFileSync('git', ['clone', '-q', origin, hub]);
  assert.equal(hubProblem(hub), null);
  // The branch in VENDOR.md. A commit that is on main came from main, also when it is checked out without a branch.
  git(hub, 'checkout', '-q', '--detach');
  assert.deepEqual([branchName(hub), branchName(hub, 'HEAD'), branchName(hub, 'named')], ['main', 'main', 'named']);
  git(hub, 'switch', '-qc', 'merged');
  assert.equal(branchName(hub), 'main');
  git(hub, 'switch', '-q', 'main');
  writeFileSync(join(hub, 'packages/hub-sdk/src/index.ts'), 'two');
  assert.match(hubProblem(hub), /uncommitted changes/);
  git(hub, 'commit', '-qam', 'two');
  assert.match(hubProblem(hub), /not on origin\/main/);
  assert.equal(isMerged(hub), false);
  git(hub, 'switch', '-qc', 'trial');
  assert.deepEqual([branchName(hub), branchName(hub, 'HEAD')], ['trial', 'trial']);
  git(hub, 'switch', '-q', 'main');
  assert.equal(hubProblem(hub, { allowUnmerged: true }), null);
  writeFileSync(join(hub, 'packages/hub-sdk/src/index.ts'), 'three');
  assert.match(hubProblem(hub, { allowUnmerged: true }), /uncommitted changes/, 'a trial is of a commit too');
  git(hub, 'checkout', '-q', '.');
  assert.equal(gameProblem(hub), 'The game is on main. Make a branch there first.');
  git(hub, 'switch', '-qc', 'sdk');
  assert.equal(gameProblem(hub), null);
  commit(hub, 'vendor/hub-sdk/README.md', 'a copy');
  assert.equal(gameProblem(hub), null);
  writeFileSync(join(hub, 'vendor/hub-sdk/README.md'), 'changed by hand');
  assert.match(gameProblem(hub), /uncommitted changes in vendor\/hub-sdk/);
  assert.equal(gameProblem(plain), null, 'a folder without git');
  git(hub, 'checkout', '-q', '.');
  // Some people have git leave new files out of its status.
  git(hub, 'config', 'status.showUntrackedFiles', 'no');
  leave(hub, 'vendor/hub-sdk/dist/new.js');
  assert.match(gameProblem(hub), /uncommitted changes in vendor\/hub-sdk/, 'a new file');
  rmSync(join(hub, 'vendor/hub-sdk/dist'), { recursive: true });
  leave(hub, 'packages/hub-sdk/new.ts');
  assert.match(hubProblem(hub, { allowUnmerged: true }), /uncommitted changes/, 'a new file in the hub');
  rmSync(join(hub, 'packages/hub-sdk/new.ts'));
  git(hub, 'config', '--unset', 'status.showUntrackedFiles');
  assert.match(gameProblem(join(hub, 'vendor')), /a folder inside the game's repository/);
  git(hub, 'checkout', '-q', '--detach');
  assert.match(gameProblem(hub), /on no branch/);
  // Only one answer of git says that there is no repository. After any other, nobody knows what a copy would destroy.
  // It gives that answer for a damaged repository too, so the folder is looked for as well.
  for (const [broken, text] of [['.git/config', 'not a config'], ['.git', `gitdir: ${join(tmp, 'removed')}`], ['.git/HEAD', '']]) {
    const repo = join(tmp, `broken-${broken.replaceAll(/\W/g, '')}`);
    if (broken !== '.git') execFileSync('git', ['init', '-q', repo]);
    mkdirSync(join(repo, 'vendor/hub-sdk'), { recursive: true });
    writeFileSync(join(repo, broken), text);
    assert.match(gameProblem(repo), /^git cannot read .*fatal: /s, broken);
    assert.match(gameProblem(join(repo, 'vendor')), /^git cannot read .*fatal: /s, `${broken}, from a folder below`);
  }

  for (const args of [[], ['--branch'], ['--branch', '--with-mock', plain], ['--mock', plain], [plain, plain]]) {
    const { status, stderr } = spawnSync(process.execPath, [join(root, 'scripts/vendor-sdk.mjs'), ...args], { encoding: 'utf8' });
    assert.equal(status, 2, `${args.join(' ')}: ${stderr}`);
    assert.match(stderr, /usage: /);
  }

  // --- Through a link the scripts do their work too. macOS has one: /tmp. They did nothing and said that all was well. ---
  const link = join(tmp, 'link');
  symlinkSync(root, link);
  const linked = (script, ...args) => spawnSync(process.execPath, [join(link, 'scripts', script), ...args], { encoding: 'utf8' });
  assert.equal(linked('vendor-sdk.mjs', join(tmp, 'no-such-game'), '--branch', 'main', '--with-mock').status, 2);
  assert.match(linked('build-sdk-iife.mjs', '--check').stdout, /pin ok/);
  assert.match(linked('build-touch-iife.mjs').stderr, /usage: /);

  // --- Sproto Coop Battle ignores every folder called dist, and added the files of 0.16.1 by force. ---
  git(hub, 'switch', '-q', 'sdk');
  commit(hub, '.gitignore', 'dist/\n.DS_Store\n');
  mkdirSync(join(hub, 'vendor/hub-sdk/dist'));
  writeFileSync(join(hub, 'vendor/hub-sdk/dist/live.js'), 'old');
  git(hub, 'add', '-f', 'vendor/hub-sdk/dist/live.js');
  git(hub, 'commit', '-qm', 'the copy of 0.16.1');
  writeFileSync(join(hub, 'vendor/hub-sdk/.DS_Store'), 'not a file of the copy');
  const wrote = copySdk(hub, from);
  const hidden = hiddenNote(hub, wrote);
  const missed = wrote.filter((path) => path.startsWith('dist/') && path !== 'dist/live.js');
  assert.match(hidden, new RegExp(`hides ${missed.length} of these files, vendor/hub-sdk/dist/\\S+ for one`));
  execFileSync('sh', ['-c', hidden.match(/^ {2}(git .*)$/m)[1]], { stdio: 'pipe' });
  assert.equal(hiddenNote(hub, wrote), null, 'the line it prints adds them');
  git(hub, 'add', 'vendor/hub-sdk');
  assert.equal(git(hub, 'ls-files', '--', 'vendor/hub-sdk/.DS_Store'), '', 'and nothing else');
  rmSync(join(hub, 'vendor/hub-sdk/.DS_Store'));
  assert.equal(hiddenNote(plain, wrote), null, 'a folder without git');
  // Outside dist and src the folder may have files of the game, so only the copied one is named.
  const scripts = game('hidden-scripts', { '.gitignore': 'scripts/\n', 'vendor/hub-sdk/scripts/own.log': 'the game\'s' });
  execFileSync('git', ['init', '-q', scripts]);
  leave(scripts, 'vendor/hub-sdk/scripts/copy-third-party.mjs');
  assert.match(hiddenNote(scripts, ['scripts/copy-third-party.mjs']), /hides 1 of these.* add -f vendor\/hub-sdk\/scripts\/copy-third-party\.mjs$/s);

  // --- git's status says nothing about a file that the game ignores. The copy would delete it. ---
  {
    const repo = game('own-files', { '.gitignore': 'dist/\n*.log\n.DS_Store\n', 'vendor/hub-sdk/README.md': 'the copy', 'vendor/hub-sdk/src/index.ts': 'the copy' });
    git(tmp, 'init', '-q', '-b', 'sdk', repo);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'the copy');
    assert.equal(gameProblem(repo), null);
    for (const path of ['vendor/hub-sdk/dist/own patch.js', 'vendor/hub-sdk/src/own.log']) {
      leave(repo, path);
      const problem = gameProblem(repo);
      assert.ok(problem?.includes(`"${path}"`), `${path}: ${problem}`);
      assert.match(problem, /ignores .* would delete/);
      rmSync(join(repo, path));
    }
    // The copy leaves the first alone, and nobody misses the second.
    for (const path of ['vendor/hub-sdk/own.log', 'vendor/hub-sdk/dist/.DS_Store']) leave(repo, path);
    assert.equal(gameProblem(repo), null);
    // A run that was stopped halfway has put its new files there. The lines that bring the old copy back remove them too.
    leaveRun(repo, '.hub-sdk-Mn12Op', '.old/README.md');
    leave(repo, 'vendor/hub-sdk/dist/new.js');
    writeFileSync(join(repo, 'vendor/hub-sdk/README.md'), 'the new copy');
    const lines = gameProblem(repo).split('\n').slice(1);
    for (const line of lines) execFileSync('sh', ['-c', line], { stdio: 'pipe' });
    assert.equal(gameProblem(repo), null, lines.join('\n'));
    assert.equal(readFileSync(join(repo, 'vendor/hub-sdk/README.md'), 'utf8'), 'the copy');
    assert.ok(existsSync(join(repo, 'vendor/hub-sdk/own.log')));
  }

  // --- A copy that cannot be finished puts the old one back, and leaves nothing beside it. ---
  if (process.getuid?.() !== 0) {
    const before = read(join(withSource, 'vendor'));
    // The scripts folder is the last to be replaced.
    const locked = join(withSource, 'vendor/hub-sdk/scripts');
    chmodSync(locked, 0o555);
    try {
      assert.throws(() => copySdk(withSource, { ...from, sha: 'fffffff' }), /EACCES/);
    } finally {
      chmodSync(locked, 0o755);
    }
    assert.deepEqual(read(join(withSource, 'vendor')), before);
    assert.deepEqual(readdirSync(join(withSource, 'vendor')), ['hub-sdk']);
  }

  // --- A run that was stopped from outside leaves its folder. The next one removes it. ---
  assert.deepEqual(clearLeftovers(game('fresh')), []);
  assert.deepEqual(clearLeftovers(join(tmp, 'no-vendor-folder')), []);
  leaveRun(hub, '.hub-sdk-Ab12Cd', 'dist/index.js');
  // Somebody else's folders: they have no owner that this command wrote.
  const foreign = ['.hub-sdk-0_16_1', '.hub-sdk-backup', '.hub-sdk-notes'];
  for (const name of foreign) leave(hub, `vendor/${name}/README.md`);
  leave(hub, 'vendor/.hub-sdk-backup/.old/README.md');
  leave(hub, 'vendor/.hub-sdk-0_16_1/.owner');
  assert.deepEqual(clearLeftovers(hub), ['vendor/.hub-sdk-Ab12Cd']);
  assert.deepEqual(readdirSync(join(hub, 'vendor')).sort(), [...foreign, 'hub-sdk'], 'nothing else');
  // Stopped while it put the new files in place: the folder has parts of the old copy. git has them too.
  git(hub, 'commit', '-qam', 'the new copy');
  leaveRun(hub, '.hub-sdk-Ef34Gh', '.old/README.md');
  assert.deepEqual([gameProblem(hub), clearLeftovers(hub)], [null, ['vendor/.hub-sdk-Ef34Gh']]);
  leaveRun(hub, '.hub-sdk-Ef34Gh', '.old/README.md');
  rmSync(join(hub, 'vendor/hub-sdk/README.md'));
  leave(hub, 'vendor/hub-sdk/new.md');
  const halfway = gameProblem(hub);
  assert.match(halfway, /uncommitted changes in vendor\/hub-sdk.*stopped halfway/s);
  assert.match(halfway, /throw away every other change in that folder, your notes in VENDOR\.md too:\n {2}git /);
  for (const [line] of halfway.matchAll(/^ {2}git .*$/gm)) execFileSync('sh', ['-c', line], { stdio: 'pipe' });
  assert.equal(gameProblem(hub), null, 'the lines it prints bring the old copy back');
  assert.equal(readFileSync(join(hub, 'vendor/hub-sdk/README.md'), 'utf8'), git(hub, 'show', 'HEAD:vendor/hub-sdk/README.md'));
  // A file that git does not have, because the game ignores it, may be there and nowhere else.
  leaveRun(hub, '.hub-sdk-Gh78Ij', '.old/ignored.md');
  assert.deepEqual(clearLeftovers(hub), ['vendor/.hub-sdk-Ef34Gh']);
  assert.match(gameProblem(hub), /vendor\/\.hub-sdk-Gh78Ij has parts of the old copy/);
  rmSync(join(hub, 'vendor/.hub-sdk-Gh78Ij'), { recursive: true });
  // Without git, those parts are all there is.
  leaveRun(plain, '.hub-sdk-Ij56Kl', '.old/README.md');
  assert.deepEqual(clearLeftovers(plain), []);
  assert.match(gameProblem(plain), /vendor\/\.hub-sdk-Ij56Kl has parts of the old copy/);
  rmSync(join(plain, 'vendor/.hub-sdk-Ij56Kl'), { recursive: true });

  // --- A run that is still copying keeps its folder, and no second one starts beside it. ---
  for (const repo of [hub, plain]) {
    const copyBefore = read(join(repo, 'vendor/hub-sdk'));
    // Process 1 always runs, and it is another user's.
    leaveRun(repo, '.hub-sdk-Kl90Mn', 'dist/index.js', 1);
    assert.match(gameProblem(repo), /Another run of this command, process 1, is copying/);
    leaveRun(repo, '.hub-sdk-Kl90Mn', 'dist/index.js', process.pid);
    const busy = new RegExp(`Another run of this command, process ${process.pid}, is copying into vendor/\\.hub-sdk-Kl90Mn`);
    assert.match(gameProblem(repo), busy);
    assert.deepEqual(clearLeftovers(repo), []);
    // Both had asked before either had a folder.
    assert.throws(() => copySdk(repo, from), busy);
    assert.deepEqual(read(join(repo, 'vendor/hub-sdk')), copyBefore);
    assert.deepEqual(readdirSync(join(repo, 'vendor')).filter((name) => name !== 'hub-sdk' && !foreign.includes(name)), ['.hub-sdk-Kl90Mn']);
    rmSync(join(repo, 'vendor/.hub-sdk-Kl90Mn'), { recursive: true });
  }
  assert.equal(gameProblem(hub), null);
  {
    // A real run, seen by a second one while it writes VENDOR.md.
    let seen;
    const sha = { toString: () => {
      seen = [gameProblem(plain), clearLeftovers(plain)];
      return 'abc1234';
    } };
    copySdk(plain, { ...from, sha });
    assert.match(seen[0], new RegExp(`Another run of this command, process ${process.pid}, is copying`));
    assert.deepEqual(seen[1], []);
  }

  // --- Something took a new file away before the swap: the old copy stays. ---
  {
    const before = read(join(plain, 'vendor'));
    // `sha` is written into VENDOR.md, after the last other file.
    const sha = { toString: () => {
      const [mine] = readdirSync(join(plain, 'vendor')).filter((name) => name.startsWith('.hub-sdk-'));
      rmSync(join(plain, 'vendor', mine, 'dist/live.js'));
      return 'abc1234';
    } };
    assert.throws(() => copySdk(plain, { ...from, sha }), /dist\/live\.js is missing/);
    assert.deepEqual(read(join(plain, 'vendor')), before);
    assert.deepEqual(readdirSync(join(plain, 'vendor')), ['hub-sdk']);
  }

  // The same classic script from any folder: esbuild writes paths into it.
  const elsewhere = spawnSync(process.execPath, [join(root, 'scripts/build-sdk-iife.mjs'), '--check'], { cwd: tmp, encoding: 'utf8' });
  assert.equal(elsewhere.status, 0, elsewhere.stderr);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('vendored sdk ok');
