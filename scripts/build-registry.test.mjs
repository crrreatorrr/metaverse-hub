// registry/games.json, its checks, and the files scripts/build-registry.mjs writes from it.
// Nothing here writes into the repo: --check and --write run on a copy in a temp folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from './build-registry.mjs';
import { ALIASES, GAMES } from './fetch-game-web.mjs';
import { checkRegistry, loadRegistry } from './registry.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');

// The committed registry is valid, and rendering its own output again changes no byte.
const registry = loadRegistry();
const files = render(registry, read);
assert.deepEqual(render(registry, (file) => files[file]), files);

/** Checks and renders the committed registry with one edit. */
function build(edit) {
  const data = structuredClone(registry);
  edit(data.games, (id) => data.games.find((game) => game.id === id));
  checkRegistry(data);
  return render(data, read);
}
const refused = (message, edit) => assert.throws(() => build(edit), message);

const newGame = {
  id: 'new-game',
  status: 'live',
  name: 'New Game',
  slug: 'new-page',
  category: 'arcade',
  entry: 'ring',
  mature: false,
  seats: 1,
  online: null,
  touch: 'none',
  sdkMin: '0.16.1',
  trust: 'reported',
  wallet: true,
  relic: 'new_relic',
  boards: [{ id: 'new_game_time', mode: 'asc', writer: 'client', sdk: true, feedsMeta: true }],
  feedbackPrefix: 'NEW',
  menu: { order: 10, blurb: 'Blurb', where: 'Where', goal: 'Goal', color: '#123456' },
  source: { repo: 'crrreatorrr/new-game' },
};

/** What docs/CONTRACTS.md section 4 says to leave of a game that left. */
function retire(games, id) {
  const at = games.findIndex((game) => game.id === id);
  const { name, wallet, relic, boards } = games[at];
  games[at] = { id, status: 'retired', name, wallet, relic, boards };
}

// A bad entry is refused, and the message names the game and the field.
refused(/games\[nobu\]: unknown field colour/, (_, game) => { game('nobu').colour = '#ffffff'; });
refused(/games\[nobu\]: missing slug/, (_, game) => { delete game('nobu').slug; });
refused(/games\[nobu\]\.menu\.color: "orange" does not match/, (_, game) => { game('nobu').menu.color = 'orange'; });
refused(/games\[nobu\]\.relic: "Cone Tip" does not match/, (_, game) => { game('nobu').relic = 'Cone Tip'; });
refused(/games\[sproto\]\.online\.match: "Arena" does not match/, (_, game) => { game('sproto').online.match = 'Arena'; });
refused(/games\[nobu\]: unknown field slug/, (_, game) => { game('nobu').status = 'retired'; });
refused(/nobu: id nobu is already used/, (games) => { games.push({ ...newGame, id: 'nobu' }); });
refused(/new-game: slug sproto-duel is already used by sproto$/m, (games) => { games.push({ ...newGame, slug: 'sproto-duel' }); });
refused(/new-game: slug sproto is another game's id/, (games) => { games.push({ ...newGame, slug: 'sproto' }); });
refused(/new-game: feedbackPrefix NOBU is already used by nobu/, (games) => { games.push({ ...newGame, feedbackPrefix: 'NOBU' }); });
refused(/new-game: feedbackPrefix HUB is already used by the hub/, (games) => { games.push({ ...newGame, feedbackPrefix: 'HUB' }); });
refused(/new-game: board pb_total_xp is already used by peoples-bitcoin/, (games) => { games.push({ ...newGame, boards: [{ ...newGame.boards[0], id: 'pb_total_xp' }] }); });
refused(/new-game: menu\.order 2 is already used by nobu/, (games) => { games.push({ ...newGame, menu: { ...newGame.menu, order: 2 } }); });
refused(/nobu: seats above 1 and "online" go together/, (_, game) => { game('nobu').seats = 2; });
refused(/nobu: a retired game with a wallet needs a name/, (games, game) => { retire(games, 'nobu'); delete game('nobu').name; });
refused(/hub: id or slug is reserved by the hub/, (games) => { games.push({ ...newGame, id: 'hub' }); });
refused(/new-game: id or slug is reserved by the hub/, (games) => { games.push({ ...newGame, slug: 'shared-assets' }); });
refused(/new-game: id or slug is reserved by the hub/, (games) => { games.push({ ...newGame, slug: 'hub-racer' }); });

// What stored rows and live links use cannot be dropped or renamed (registry/permanent.txt).
refused(/^ {2}id nobu$/m, (games) => { games.splice(1, 1); });
refused(/^ {2}id nobu$/m, (_, game) => { game('nobu').id = 'nobu-2'; });
refused(/^ {2}slug nobu nobu$/m, (_, game) => { game('nobu').slug = 'nobu-2'; });
refused(/^ {2}wallet nobu$/m, (_, game) => { game('nobu').wallet = false; });
refused(/^ {2}relic nobu cones_tip$/m, (_, game) => { game('nobu').relic = null; });
refused(/^ {2}board nobu nobu_trial_time$/m, (_, game) => { game('nobu').boards = []; });
refused(/^ {2}feedback nobu NOBU$/m, (_, game) => { game('nobu').feedbackPrefix = 'NOB'; });

// A game may retire. Its page goes, and nobody else gets its slug or its feedback prefix.
{
  const without = build((games) => retire(games, 'sproto'));
  assert.doesNotMatch(without['deploy/scripts/games.gen.sh'], /sproto-duel/);
  assert.equal(without['registry/permanent.txt'], files['registry/permanent.txt']);
  for (const [message, taken] of [
    [/new-game: slug sproto-duel already belongs to sproto /, { slug: 'sproto-duel' }],
    [/sproto-duel: id sproto-duel already belongs to sproto /, { id: 'sproto-duel' }],
    [/new-game: feedback DUEL already belongs to sproto /, { feedbackPrefix: 'DUEL' }],
  ]) refused(message, (games) => { retire(games, 'sproto'); games.push({ ...newGame, ...taken }); });
  // Sproto Shooter retired before the registry, so only permanent.txt holds its prefix.
  refused(/new-game: feedback SHOOTER already belongs to sproto-shooter /, (games) => { games.push({ ...newGame, feedbackPrefix: 'SHOOTER' }); });
}

const matches = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1] ?? match[0]);
const redirects = (text) => matches(text.slice(text.indexOf('\nplay.{$DOMAIN} {')), /^\tredir \/\S+ \/\S+ 308$/gm);
const pages = (text) => matches(text, /^\timport game .+$/gm);
const switches = (text) => matches(text, /^GAME_COOP_.+$/gm);
const slugs = (text) => matches(text, /^ {2}([a-z].*)$/gm);
const keys = (text) => matches(text, /^ {2}(GAME_COOP_.+)$/gm);

// A new game adds rows after the old ones and changes none of them.
{
  const added = build((games) => { games.push(newGame); });
  for (const [file, text] of Object.entries(added)) {
    // The last name of a TypeScript union hands its ";" to the new one.
    const bare = (line) => line?.replace(/';$/, "'");
    const old = files[file].split('\n');
    let kept = 0;
    for (const line of text.split('\n')) if (bare(line) === bare(old[kept])) kept += 1;
    assert.equal(kept, old.length, `${file}: line ${kept + 1} changed or moved: ${old[kept]}`);
    assert.notEqual(text, files[file], `${file} has the new game`);
  }
  for (const [file, list, row] of [
    ['deploy/Caddyfile', redirects, '\tredir /new-page /new-page/ 308'],
    ['deploy/Caddyfile', pages, '\timport game new-page {$GAME_COOP_NEW_PAGE:0} new_page'],
    ['deploy/.env.example', switches, 'GAME_COOP_NEW_PAGE=0'],
    ['deploy/scripts/games.gen.sh', slugs, 'new-page'],
    ['deploy/scripts/games.gen.sh', keys, 'GAME_COOP_NEW_PAGE'],
  ]) assert.deepEqual(list(added[file]), [...list(files[file]), row], file);
  assert.ok(added['registry/permanent.txt'].startsWith(files['registry/permanent.txt']));
}

// The command, on a copy: it names the stale file, and --write repairs it.
{
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'build-registry-')));
  const run = (mode) => {
    const res = spawnSync(process.execPath, [join(tmp, 'scripts/build-registry.mjs'), mode], { encoding: 'utf8' });
    return { status: res.status, out: res.stdout + res.stderr };
  };
  const edit = (file, from, to) => {
    const text = readFileSync(join(tmp, file), 'utf8');
    assert.ok(text.includes(from), `${file} has ${from}`);
    writeFileSync(join(tmp, file), text.replace(from, to));
  };
  try {
    for (const file of ['scripts/registry.mjs', 'scripts/build-registry.mjs', 'registry/games.json', 'registry/games.schema.json']) cpSync(join(root, file), join(tmp, file));
    for (const [file, text] of Object.entries(files)) {
      cpSync(join(root, file), join(tmp, file));
      writeFileSync(join(tmp, file), text);
    }
    assert.equal(run('--check').status, 0, run('--check').out);

    edit('deploy/scripts/games.gen.sh', '  nobu\n', '');
    edit('deploy/Caddyfile', 'redir /nobu /nobu/ 308', 'redir /nobu /nobu/ 302');
    const stale = run('--check');
    assert.equal(stale.status, 1);
    assert.match(stale.out, /stale: deploy\/scripts\/games\.gen\.sh, deploy\/Caddyfile\n.*npm run registry/);
    assert.equal(run('--write').status, 0);
    for (const [file, text] of Object.entries(files)) assert.equal(readFileSync(join(tmp, file), 'utf8'), text, file);

    // The handwritten part of such a file is free to change.
    edit('deploy/Caddyfile', '\n', '\n# a comment\n');
    assert.equal(run('--check').status, 0);

    edit('deploy/Caddyfile', '\t# <<< game pages\n', '');
    for (const mode of ['--check', '--write']) {
      const lost = run(mode);
      assert.equal(lost.status, 1);
      assert.match(lost.out, /^deploy\/Caddyfile: no "# >>> game pages .*" … "# <<< game pages" block$/m);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// The lists as they stood when they were still written by hand, in their order. Live links, the
// server's folders and live .env files depend on these values. Never edit a line to make this pass.
// Append one when a game is added; a line goes only when its game retires.
assert.deepEqual(Object.entries(GAMES), Object.entries({
  hpos10i: { repo: 'crrreatorrr/HPOS10I', artifact: 'web-build', pages: 'https://crrreatorrr.github.io/HPOS10I/', entry: 'ring' },
  nobu: { repo: 'crrreatorrr/nobu', artifact: 'web-build', entry: 'ring' },
  'peoples-bitcoin': { repo: 'crrreatorrr/peoples-bitcoin', artifact: 'web-build', entry: 'ring' },
  'sproto-duel': { repo: 'crrreatorrr/sproto-duel', artifact: 'web-build', entry: 'ring' },
  'sproto-fighter': { repo: 'crrreatorrr/Sproto-Fighter', artifact: 'web-build', entry: 'cabinet' },
  'sproto-arcade': { repo: 'crrreatorrr/Sproto-Arcade', artifact: 'web-build', entry: 'cabinet' },
  'sproto-coop-battle': { repo: 'crrreatorrr/Sproto-Coop-Battle.', entry: 'cabinet' },
  'sproto-open-world': { repo: 'crrreatorrr/Sproto-Open-World', entry: 'ring' },
  'sproto-racer': { repo: 'crrreatorrr/Sproto-Racer', entry: 'ring' },
}));
assert.deepEqual(ALIASES, { sproto: 'sproto-duel' });
// deploy-game.sh, deploy-server.sh and bootstrap.sh.
assert.deepEqual(slugs(read('deploy/scripts/games.gen.sh')), [
  'hpos10i',
  'nobu',
  'peoples-bitcoin',
  'sproto-duel',
  'sproto-fighter',
  'sproto-arcade',
  'sproto-coop-battle',
  'sproto-open-world',
  'sproto-racer',
]);
// check-env.sh and install-caddy.sh.
assert.deepEqual(keys(read('deploy/scripts/games.gen.sh')), [
  'GAME_COOP_HPOS10I',
  'GAME_COOP_NOBU',
  'GAME_COOP_PEOPLES_BITCOIN',
  'GAME_COOP_SPROTO_DUEL',
  'GAME_COOP_SPROTO_FIGHTER',
  'GAME_COOP_SPROTO_ARCADE',
  'GAME_COOP_SPROTO_COOP_BATTLE',
  'GAME_COOP_SPROTO_OPEN_WORLD',
  'GAME_COOP_SPROTO_RACER',
]);
assert.deepEqual(switches(read('deploy/.env.example')), [
  'GAME_COOP_HPOS10I=0',
  'GAME_COOP_NOBU=0',
  'GAME_COOP_PEOPLES_BITCOIN=0',
  'GAME_COOP_SPROTO_DUEL=0',
  'GAME_COOP_SPROTO_FIGHTER=0',
  'GAME_COOP_SPROTO_ARCADE=0',
  'GAME_COOP_SPROTO_COOP_BATTLE=0',
  'GAME_COOP_SPROTO_OPEN_WORLD=0',
  'GAME_COOP_SPROTO_RACER=0',
]);
assert.deepEqual(redirects(read('deploy/Caddyfile')), [
  '\tredir /hpos10i /hpos10i/ 308',
  '\tredir /nobu /nobu/ 308',
  '\tredir /peoples-bitcoin /peoples-bitcoin/ 308',
  '\tredir /sproto-duel /sproto-duel/ 308',
  '\tredir /sproto-fighter /sproto-fighter/ 308',
  '\tredir /sproto-arcade /sproto-arcade/ 308',
  '\tredir /sproto-coop-battle /sproto-coop-battle/ 308',
  '\tredir /sproto-open-world /sproto-open-world/ 308',
  '\tredir /sproto-racer /sproto-racer/ 308',
]);
assert.deepEqual(pages(read('deploy/Caddyfile')), [
  '\timport game hpos10i {$GAME_COOP_HPOS10I:0} hpos10i',
  '\timport game nobu {$GAME_COOP_NOBU:0} nobu',
  '\timport game peoples-bitcoin {$GAME_COOP_PEOPLES_BITCOIN:0} peoples_bitcoin',
  '\timport game sproto-duel {$GAME_COOP_SPROTO_DUEL:0} sproto_duel',
  '\timport game sproto-fighter {$GAME_COOP_SPROTO_FIGHTER:0} sproto_fighter',
  '\timport game sproto-arcade {$GAME_COOP_SPROTO_ARCADE:0} sproto_arcade',
  '\timport game sproto-coop-battle {$GAME_COOP_SPROTO_COOP_BATTLE:0} sproto_coop_battle',
  '\timport game sproto-open-world {$GAME_COOP_SPROTO_OPEN_WORLD:0} sproto_open_world',
  '\timport game sproto-racer {$GAME_COOP_SPROTO_RACER:0} sproto_racer',
]);

// What the shell makes of the list: every slug passes, an id that is not a slug does not, and both
// messages read as they always did. `id` is a function here, so deploy-game.sh gets as far as its usage.
{
  const bash = (script, ...args) => {
    const res = spawnSync('bash', ['-c', `set -euo pipefail; cd "$0"; ${script}`, join(root, 'deploy/scripts'), ...args], { encoding: 'utf8' });
    return [res.status, res.stdout, res.stderr];
  };
  assert.deepEqual(bash('source ./lib.sh; for id in "$@"; do assert_game_id "$id"; done', ...Object.keys(GAMES)), [0, '', '']);
  assert.deepEqual(bash('source ./lib.sh; assert_game_id sproto'), [1, '', 'unknown game id: sproto\nexpected hpos10i, nobu, peoples-bitcoin, sproto-duel, sproto-fighter, sproto-arcade, sproto-coop-battle, sproto-open-world, or sproto-racer\n']);
  assert.deepEqual(bash('id() { echo 0; }; export -f id; ./deploy-game.sh'), [2, '', 'usage: deploy-game.sh <hpos10i|nobu|peoples-bitcoin|sproto-duel|sproto-fighter|sproto-arcade|sproto-coop-battle|sproto-open-world|sproto-racer> <build-dir>\n']);
}

console.log('build-registry ok');
